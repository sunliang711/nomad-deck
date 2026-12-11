package migration

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclparse"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/consul"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/integration"
	"nomad-deck/internal/jobs"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/snapstore"
	"nomad-deck/internal/vault"
	"nomad-deck/internal/vaultbackup"
)

const (
	workloadMagic       = "NDWL"
	workloadVersion     = 1
	allWorkloadsVersion = 2
	// MaxWorkloadBundle bounds portable bundles processed in memory.
	MaxWorkloadBundle = 64 << 20
)

var (
	workloadName      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	workloadSecretRef = regexp.MustCompile(`\bsecret\s+"([^"]+)"`)
)

// Workloads transfers Jobs and their Vault/Consul dependencies between existing clusters.
type Workloads struct {
	DB           *db.DB
	Keys         *crypto.Keyring
	Audit        *audit.Recorder
	DataDir      string
	Jobs         *jobs.Service
	Nomad        *nomad.Service
	Vault        *vault.Service
	Consul       *consul.Service
	Integrations *integration.Service

	mu       sync.Mutex
	applyMu  sync.Mutex
	previews map[string]workloadConfirmation
}

// WorkloadScope binds a migration to a Nomad/Vault integration or cluster and namespace.
type WorkloadScope struct {
	IntegrationID   string `json:"integration_id,omitempty"`
	NomadClusterID  string `json:"nomad_cluster_id,omitempty"`
	VaultClusterID  string `json:"vault_cluster_id,omitempty"`
	ConsulClusterID string `json:"consul_cluster_id,omitempty"`
	Namespace       string `json:"namespace"`
}

// WorkloadExport chooses exact Vault KV paths and optional records.
type WorkloadExport struct {
	WorkloadScope
	Review     string   `json:"review"`
	Paths      []string `json:"paths"`
	Include    []string `json:"include"`
	Passphrase string   `json:"passphrase"`
}

type workloadKV struct {
	Mount string         `json:"mount,omitempty"`
	Path  string         `json:"path"`
	Data  map[string]any `json:"data"`
}

type workloadRole struct {
	Mount string         `json:"mount,omitempty"`
	Name  string         `json:"name"`
	Data  map[string]any `json:"data"`
}

type workloadConsulKV struct {
	Key   string `json:"key"`
	Value string `json:"value"`
	Flags uint64 `json:"flags,omitempty"`
}

func (kv workloadConsulKV) item() WorkloadItem {
	return workloadItem("consul_kv", kv.Key)
}

type workloadArchive struct {
	Version       int                          `json:"version"`
	Namespace     string                       `json:"namespace"`
	MountAccessor string                       `json:"mount_accessor"`
	Jobs          []jobs.MigrationJob          `json:"jobs"`
	Secrets       []workloadKV                 `json:"secrets"`
	ConsulSecrets []workloadConsulKV           `json:"consul_secrets,omitempty"`
	Roles         []workloadRole               `json:"roles"`
	Policies      map[string]string            `json:"policies"`
	Records       workloadRecords              `json:"records"`
	AuthMounts    map[string]workloadAuthMount `json:"auth_mounts,omitempty"`
	Sources       []workloadSourceGroup        `json:"sources,omitempty"`
}

// WorkloadSource lists only identifiers and formats for the export review.
type WorkloadSource struct {
	Review   string         `json:"review"`
	Jobs     []WorkloadItem `json:"jobs"`
	Roles    []string       `json:"roles"`
	Paths    []string       `json:"paths"`
	Warnings []string       `json:"warnings"`
}

// workloadIntegration resolves a managed Nomad/Vault pair without reading secrets.
func (s *Workloads) workloadIntegration(ctx context.Context, id string) (*db.Integration, error) {
	i, err := db.GetIntegration(ctx, s.DB.Reader, id)
	if err != nil || i.Type != integration.TypeNomadVault {
		return nil, badRequest("请选择 Nomad → Vault 联动")
	}
	return i, nil
}

// splitWorkloadPath accepts a concrete KV v2 mount and logical path.
func splitWorkloadPath(value string) (string, string, bool) {
	mount, path, ok := strings.Cut(value, "/")
	if !ok || !workloadName.MatchString(mount) || len(value) > 1024 || strings.ContainsAny(path, "*+{}\\\r\n\t%?#\x00") {
		return "", "", false
	}
	for _, segment := range strings.Split(path, "/") {
		if segment == "" || segment == "." || segment == ".." || strings.TrimSpace(segment) != segment {
			return "", "", false
		}
	}
	return mount, path, true
}

// workloadRolePath builds an endpoint under the selected JWT auth mount.
func workloadRolePath(mount, name string) string {
	return "auth/" + escapeWorkloadPath(mount) + "/role/" + url.PathEscape(name)
}

// workloadRolePolicies normalizes both current and legacy Vault role fields.
func workloadRolePolicies(role map[string]any) []string {
	for _, field := range []string{"token_policies", "policies"} {
		switch value := role[field].(type) {
		case string:
			if value != "" {
				return strings.Split(value, ",")
			}
		case []any:
			out := make([]string, 0, len(value))
			for _, v := range value {
				if name, ok := v.(string); ok {
					out = append(out, name)
				}
			}
			if len(out) != 0 {
				return out
			}
		}
	}
	return nil
}

// workloadRoleInNamespace includes roles whose namespace claim can match the export scope.
func workloadRoleInNamespace(role map[string]any, namespace string) bool {
	if namespace == "*" {
		return true
	}
	claims, _ := role["bound_claims"].(map[string]any)
	claim, ok := claims["nomad_namespace"]
	if !ok {
		return true
	}
	values, ok := claim.([]any)
	if !ok {
		values = []any{claim}
	}
	for _, value := range values {
		pattern, _ := value.(string)
		if pattern == namespace {
			return true
		}
		if role["bound_claims_type"] == "glob" {
			if matched, _ := path.Match(pattern, namespace); matched {
				return true
			}
		}
	}
	return false
}

// workloadJobItem reports a source job without exposing its definition.
func workloadJobItem(j jobs.MigrationJob) WorkloadItem {
	format := "json"
	if j.HCL != "" {
		format = "hcl"
	}
	return WorkloadItem{Kind: "job", Name: j.Namespace + "/" + j.ID, Format: format, Status: j.Status, Stopped: j.Stopped, ParentID: j.ParentID}
}

// workloadPaths collects literal path suggestions and flags dynamic references.
func workloadPaths(items []jobs.MigrationJob, roles []*db.IntegrationRole, policies map[string]string) ([]string, bool) {
	paths := map[string]bool{}
	dynamic := false
	add := func(value string, fromTemplate bool) {
		if mount, p, ok := strings.Cut(value, "/data/"); fromTemplate && ok {
			value = mount + "/" + p
		}
		if _, _, ok := splitWorkloadPath(value); ok {
			paths[value] = true
		} else {
			dynamic = true
		}
	}
	for _, j := range items {
		groups, _ := j.Job["TaskGroups"].([]any)
		for _, group := range groups {
			g, _ := group.(map[string]any)
			tasks, _ := g["Tasks"].([]any)
			for _, task := range tasks {
				t, _ := task.(map[string]any)
				templates, _ := t["Templates"].([]any)
				for _, template := range templates {
					tm, _ := template.(map[string]any)
					text, _ := tm["EmbeddedTmpl"].(string)
					if strings.Contains(text, "secret ") && len(workloadSecretRef.FindAllStringSubmatch(text, -1)) == 0 {
						dynamic = true
					}
					for _, match := range workloadSecretRef.FindAllStringSubmatch(text, -1) {
						add(match[1], true)
					}
					if src, _ := tm["SourcePath"].(string); src != "" {
						dynamic = true
					}
				}
			}
		}
	}
	for _, role := range roles {
		var values []string
		_ = json.Unmarshal([]byte(role.SecretPathsJSON), &values)
		for _, value := range values {
			add(value, false)
		}
		if role.PolicyMode == "templated" || role.CustomPolicyHCL != "" {
			dynamic = true
		}
	}
	for _, policy := range policies {
		parser := hclparse.NewParser()
		var file *hcl.File
		var diagnostics hcl.Diagnostics
		if strings.HasPrefix(strings.TrimSpace(policy), "{") {
			file, diagnostics = parser.ParseJSON([]byte(policy), "policy.json")
		} else {
			file, diagnostics = parser.ParseHCL([]byte(policy), "policy.hcl")
		}
		if diagnostics.HasErrors() {
			dynamic = true
			continue
		}
		content, _, diagnostics := file.Body.PartialContent(&hcl.BodySchema{Blocks: []hcl.BlockHeaderSchema{{Type: "path", LabelNames: []string{"path"}}}})
		if diagnostics.HasErrors() {
			dynamic = true
			continue
		}
		for _, block := range content.Blocks {
			if _, _, ok := strings.Cut(block.Labels[0], "/data/"); ok {
				add(block.Labels[0], true)
			}
		}
	}
	out := make([]string, 0, len(paths))
	for p := range paths {
		out = append(out, p)
	}
	sort.Strings(out)
	return out, dynamic
}

// workloadSource reads the selected Jobs and the effective JWT roles from Vault.
func (s *Workloads) workloadSource(ctx context.Context, scope WorkloadScope, selection *Selection) (*workloadArchive, *WorkloadSource, *vault.Client, error) {
	jobsSelected := selection == nil || selection.has(SelectJobs)
	rolesSelected := selection == nil || selection.has(SelectRoles)
	kvSelected := selection == nil || selection.has(SelectKV)
	i, err := s.resolveWorkloadScope(ctx, scope, jobsSelected, kvSelected, rolesSelected)
	if err != nil {
		return nil, nil, nil, err
	}
	if scope.Namespace == "" {
		scope.Namespace = "*"
	}
	archive := &workloadArchive{Version: workloadVersion, Namespace: scope.Namespace, Policies: map[string]string{}}
	rep := &WorkloadSource{Jobs: []WorkloadItem{}, Roles: []string{}, Paths: []string{}, Warnings: []string{}}
	if jobsSelected {
		items, err := s.Jobs.MigrationJobs(ctx, i.SourceClusterID, scope.Namespace)
		if err != nil {
			return nil, nil, nil, err
		}
		sort.Slice(items, func(a, b int) bool {
			if items[a].Namespace != items[b].Namespace {
				return items[a].Namespace < items[b].Namespace
			}
			return items[a].ID < items[b].ID
		})
		archive.Jobs = items
		for _, job := range items {
			rep.Jobs = append(rep.Jobs, workloadJobItem(job))
		}
	}
	if !rolesSelected && !kvSelected {
		rep.Review = s.workloadSourceReview(i, archive, nil)
		return archive, rep, nil, nil
	}
	vc, err := s.Vault.AdminClient(ctx, i.TargetClusterID)
	if err != nil {
		return nil, nil, nil, err
	}
	var inScope []*db.IntegrationRole
	if rolesSelected {
		mounts, err := vc.ListAuth(ctx)
		if err != nil || mounts[i.AuthPath+"/"].Type != "jwt" || mounts[i.AuthPath+"/"].Accessor == "" {
			return nil, nil, nil, badRequest("源 Vault 的 JWT Auth 挂载不可用")
		}
		archive.MountAccessor = mounts[i.AuthPath+"/"].Accessor
		var list struct {
			Data struct {
				Keys []string `json:"keys"`
			} `json:"data"`
		}
		err = vc.Request(ctx, "LIST", "auth/"+url.PathEscape(i.AuthPath)+"/role", nil, &list)
		if err != nil && vault.StatusOf(err) != 404 {
			return nil, nil, nil, badRequest("无法列出源 Vault JWT Role")
		}
		sort.Strings(list.Data.Keys)
		for _, name := range list.Data.Keys {
			var role struct {
				Data map[string]any `json:"data"`
			}
			if !workloadName.MatchString(name) || vc.Request(ctx, http.MethodGet, workloadRolePath(i.AuthPath, name), nil, &role) != nil || role.Data == nil {
				return nil, nil, nil, badRequest("无法读取源 Vault JWT Role")
			}
			if role.Data["role_type"] != "jwt" || !workloadRoleInNamespace(role.Data, scope.Namespace) {
				continue
			}
			archive.Roles = append(archive.Roles, workloadRole{Name: name, Data: role.Data})
			rep.Roles = append(rep.Roles, name)
		}
		desired, err := db.ListRoles(ctx, s.DB.Reader, i.ID)
		if err != nil {
			return nil, nil, nil, err
		}
		selected := make(map[string]bool, len(rep.Roles))
		for _, name := range rep.Roles {
			selected[name] = true
		}
		inScope = desired[:0]
		for _, role := range desired {
			if selected[role.RoleName] {
				inScope = append(inScope, role)
			}
		}
		for _, role := range archive.Roles {
			for _, name := range workloadRolePolicies(role.Data) {
				if name == "default" {
					continue
				}
				if !workloadName.MatchString(name) || name == "root" || name == vault.AdminPolicyName {
					return nil, nil, nil, badRequest("JWT Role 引用了不支持迁移的 Policy")
				}
				if _, exists := archive.Policies[name]; exists {
					continue
				}
				policy, err := vc.GetPolicy(ctx, name)
				if err != nil {
					return nil, nil, nil, badRequest("无法读取 Vault Policy %s", name)
				}
				archive.Policies[name] = policy
			}
		}
	}
	if !kvSelected {
		rep.Review = s.workloadSourceReview(i, archive, nil)
		return archive, rep, vc, nil
	}
	var dynamic bool
	rep.Paths, dynamic = workloadPaths(archive.Jobs, inScope, archive.Policies)
	kvMounts, err := vc.ListMounts(ctx)
	if err != nil {
		return nil, nil, nil, badRequest("无法读取源 Vault KV 挂载")
	}
	paths := rep.Paths[:0]
	for _, value := range rep.Paths {
		mount, _, _ := splitWorkloadPath(value)
		if kvMounts[mount+"/"].Type == "kv" && kvMounts[mount+"/"].Options["version"] == "2" {
			paths = append(paths, value)
		}
	}
	rep.Paths = paths
	rep.Review = s.workloadSourceReview(i, archive, rep.Paths)
	if dynamic {
		rep.Warnings = append(rep.Warnings, "发现动态引用或通配授权，请确认并填写需要迁移的具体 KV 路径")
	}
	return archive, rep, vc, nil
}

// workloadSourceReview binds the reviewed resource scope without exposing definitions.
func (s *Workloads) workloadSourceReview(i *db.Integration, a *workloadArchive, paths []string) string {
	state := []any{i.ID, i.SourceClusterID, i.TargetClusterID, a.Namespace, a.MountAccessor, a.Roles, a.Policies, paths}
	for _, job := range a.Jobs {
		state = append(state, []any{job.Namespace, job.ID, job.ParentID, job.Stopped, job.Job["JobModifyIndex"]})
	}
	mac := hmac.New(sha256.New, s.Keys.Subkey("workload-export-review"))
	_, _ = mac.Write([]byte(workloadFingerprint(state)))
	return hex.EncodeToString(mac.Sum(nil))
}

// SourcePreview prepares the export review without returning secret values.
func (s *Workloads) SourcePreview(ctx context.Context, scope WorkloadScope) (*WorkloadSource, error) {
	_, report, _, err := s.workloadSource(ctx, scope, nil)
	return report, err
}

// Export seals the confirmed archive when a migration passphrase was provided.
func (s *Workloads) Export(ctx context.Context, actor audit.Actor, opt WorkloadExport) ([]byte, error) {
	if opt.Passphrase != "" && len(opt.Passphrase) < vaultbackup.MinPassphrase {
		return nil, badRequest("迁移口令至少 %d 个字符", vaultbackup.MinPassphrase)
	}
	archive, err := s.collectWorkload(ctx, opt, nil)
	if err != nil {
		return nil, err
	}
	plain, err := json.Marshal(archive)
	if err != nil {
		return nil, err
	}
	if len(plain) > MaxWorkloadBundle-(1<<20) {
		return nil, badRequest("工作负载迁移包超过大小上限")
	}
	var out bytes.Buffer
	if err := snapstore.SealStream(&out, bytes.NewReader(plain), workloadMagic, map[string]int{"version": workloadVersion}, opt.Passphrase); err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "migration.workload_export", ResourceType: "integration", ResourceID: opt.IntegrationID,
		Summary: map[string]any{"jobs": len(archive.Jobs), "secrets": len(archive.Secrets), "roles": len(archive.Roles), "encrypted": opt.Passphrase != ""}})
	return out.Bytes(), nil
}

// collectWorkload reads the selected live resources before the bundle is written.
func (s *Workloads) collectWorkload(ctx context.Context, opt WorkloadExport, selection *Selection) (*workloadArchive, error) {
	archive, report, vc, err := s.workloadSource(ctx, opt.WorkloadScope, selection)
	if err != nil {
		return nil, err
	}
	if (selection == nil || opt.Review != "") && !hmac.Equal([]byte(opt.Review), []byte(report.Review)) {
		return nil, conflict("source_review_stale", "源资源已变化，请重新检查导出范围")
	}
	if len(opt.Paths) > 0 && (selection == nil || selection.has(SelectKV)) {
		mounts, err := vc.ListMounts(ctx)
		if err != nil {
			return nil, badRequest("无法读取源 Vault KV 挂载")
		}
		seen := map[string]bool{}
		for _, value := range opt.Paths {
			mount, path, ok := splitWorkloadPath(value)
			if !ok || mounts[mount+"/"].Type != "kv" || mounts[mount+"/"].Options["version"] != "2" {
				return nil, badRequest("请填写已有的 KV v2 路径（mount/path）")
			}
			if seen[value] {
				continue
			}
			seen[value] = true
			secret, err := vc.KVReadMigrationData(ctx, mount, path)
			if err != nil || secret == nil {
				return nil, badRequest("无法读取 KV 路径 %s 的当前版本", value)
			}
			archive.Secrets = append(archive.Secrets, workloadKV{Path: value, Data: secret})
		}
	}
	archive.Records, err = s.exportWorkloadRecords(ctx, opt.Include)
	if err != nil {
		return nil, err
	}
	if err := validateWorkload(archive); err != nil {
		return nil, err
	}
	return archive, nil
}

// openWorkload authenticates the payload and rejects unsupported or oversized archives.
func openWorkload(data []byte, passphrase string) (*workloadArchive, error) {
	if len(data) > MaxWorkloadBundle {
		return nil, badRequest("工作负载迁移包超过大小上限")
	}
	// Accept only the KDF parameters emitted by this archive version.
	if len(data) > 0 && data[0] == '{' {
		return decodeWorkload(bytes.NewReader(data))
	}
	if len(data) >= 5 && data[4] == 1 && (len(data) < 15 || binary.BigEndian.Uint32(data[5:9]) != vaultbackup.DefaultTime ||
		binary.BigEndian.Uint32(data[9:13]) != vaultbackup.DefaultMemory || data[13] != vaultbackup.DefaultThreads || data[14] != 16) {
		return nil, badRequest("工作负载迁移包加密参数无效")
	}
	_, body, err := snapstore.OpenStream(io.NopCloser(bytes.NewReader(data)), workloadMagic, passphrase)
	if err != nil {
		return nil, badRequest("工作负载迁移包损坏、格式不符或口令有误")
	}
	defer body.Close()
	return decodeWorkload(body)
}

// decodeWorkload checks the JSON payload of either bundle format.
func decodeWorkload(body io.Reader) (*workloadArchive, error) {
	var archive workloadArchive
	dec := json.NewDecoder(io.LimitReader(body, MaxWorkloadBundle+1))
	dec.DisallowUnknownFields()
	dec.UseNumber()
	if err := dec.Decode(&archive); err != nil || dec.InputOffset() > MaxWorkloadBundle || dec.Decode(new(any)) != io.EOF {
		return nil, badRequest("工作负载迁移包损坏或口令有误")
	}
	if err := validateWorkload(&archive); err != nil {
		return nil, err
	}
	return &archive, nil
}

// workloadFingerprint yields a stable fingerprint without exposing target content.
func workloadFingerprint(value any) string {
	if data, ok := value.([]byte); ok {
		return fmt.Sprintf("%x", sha256.Sum256(data))
	}
	data, _ := json.Marshal(value)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

// validateWorkload checks resource refs and rejects duplicate or incomplete entries.
func validateWorkload(a *workloadArchive) error {
	if a.Version == allWorkloadsVersion {
		return validateWorkloadSources(a)
	}
	if a.Version != workloadVersion || len(a.Sources)+len(a.AuthMounts) != 0 || (a.MountAccessor != "" || len(a.Roles)+len(a.Policies) > 0) && !workloadName.MatchString(a.MountAccessor) {
		return badRequest("工作负载迁移包格式不受支持")
	}
	return validateWorkloadResources(a, false)
}

// validateWorkloadResources validates the identities of resources within one source.
func validateWorkloadResources(a *workloadArchive, all bool) error {
	seen := map[string]bool{}
	for _, j := range a.Jobs {
		key := "job:" + j.Namespace + "/" + j.ID
		if jobs.ValidateMigrationJob(j) != nil || seen[key] {
			return badRequest("工作负载迁移包包含无效或重复 Job")
		}
		seen[key] = true
	}
	for _, kv := range a.Secrets {
		key := kv.item().Key
		_, _, valid := splitWorkloadPath(kv.Path)
		if all {
			valid = validWorkloadPath(kv.Mount) && validWorkloadPath(kv.Path)
		} else {
			valid = valid && kv.Mount == ""
		}
		if !valid || kv.Data == nil || seen[key] {
			return badRequest("工作负载迁移包包含无效或重复 KV 路径")
		}
		seen[key] = true
	}
	for _, ckv := range a.ConsulSecrets {
		k := strings.TrimSpace(ckv.Key)
		itemKey := ckv.item().Key
		if k == "" || strings.Contains(k, "..") || len(k) > 4096 || seen[itemKey] {
			return badRequest("工作负载迁移包包含无效或重复 Consul KV 路径")
		}
		seen[itemKey] = true
	}
	for name := range a.Policies {
		if all && !validWorkloadSegment(name) || !all && (!workloadName.MatchString(name) || protectedWorkloadPolicy(name)) {
			return badRequest("工作负载迁移包包含无效或受保护的 Policy")
		}
	}
	for _, r := range a.Roles {
		key := r.item().Key
		valid := r.Mount == "" && workloadName.MatchString(r.Name) && r.Data["role_type"] == "jwt"
		if all {
			_, knownMount := a.AuthMounts[r.Mount]
			valid = knownMount && validWorkloadSegment(r.Name) && (r.Data["role_type"] == "jwt" || r.Data["role_type"] == "oidc")
		}
		if !valid || seen[key] {
			return badRequest("工作负载迁移包包含无效或重复 JWT Role")
		}
		seen[key] = true
		for _, name := range workloadRolePolicies(r.Data) {
			if _, ok := a.Policies[name]; !ok && (all || name != "default") {
				return badRequest("工作负载迁移包缺少 Role 引用的 Policy")
			}
		}
	}
	return a.Records.validate()
}
