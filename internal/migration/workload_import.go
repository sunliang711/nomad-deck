package migration

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/vault"
)

// WorkloadItem describes a job or a sanitized import decision.
type WorkloadItem struct {
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Key      string `json:"key,omitempty"`
	Format   string `json:"format,omitempty"`
	Status   string `json:"status,omitempty"`
	ParentID string `json:"parent_id,omitempty"`
	Stopped  bool   `json:"stopped,omitempty"`
	Conflict bool   `json:"conflict,omitempty"`
	Skip     bool   `json:"skip,omitempty"`
	state    string
	index    uint64
}

// WorkloadPreview lists resource decisions without exposing any archive values.
type WorkloadPreview struct {
	Token    string         `json:"preview_token,omitempty"`
	Items    []WorkloadItem `json:"items"`
	Warnings []string       `json:"warnings"`
	Blocked  []string       `json:"blocked"`
	History  map[string]int `json:"history"`
}

type workloadConfirmation struct {
	admin, session, target, source, bundle, state string
	expires                                       time.Time
}

type workloadTarget struct {
	integration  *db.Integration
	vault        *vault.Client
	consul       *consul.Client
	accessor     string
	accessors    map[string]string
	createMounts []string
}

// kvMountOverlap returns the conflicting existing mount path when mount nests under or wraps it.
func kvMountOverlap(mounts map[string]vault.Mount, mount string) string {
	candidate := mount + "/"
	for _, existing := range slices.Sorted(maps.Keys(mounts)) {
		if strings.HasPrefix(candidate, existing) || strings.HasPrefix(existing, candidate) {
			return strings.TrimSuffix(existing, "/")
		}
	}
	return ""
}

// workloadItem returns a stable choice key for an import resource.
func workloadItem(kind, name string) WorkloadItem {
	return WorkloadItem{Kind: kind, Name: name, Key: kind + ":" + name}
}

// inspectWorkload checks cluster mappings, Vault trust and target resource versions.
func (s *Workloads) inspectWorkload(ctx context.Context, target string, a *workloadArchive) (*WorkloadPreview, *workloadTarget, error) {
	scope := WorkloadScope{IntegrationID: target}
	if id, ok := strings.CutPrefix(target, "nomad:"); ok {
		scope = WorkloadScope{NomadClusterID: id}
	} else if id, ok := strings.CutPrefix(target, "vault:"); ok {
		scope = WorkloadScope{VaultClusterID: id}
	} else if id, ok := strings.CutPrefix(target, "consul:"); ok {
		scope = WorkloadScope{ConsulClusterID: id}
	}
	// Empty exports still retain their requested standalone target type.
	withJobs := len(a.Jobs) > 0 || scope.NomadClusterID != ""
	withKV := len(a.Secrets) > 0 || scope.VaultClusterID != ""
	i, err := s.resolveWorkloadScope(ctx, scope, withJobs, withKV, a.MountAccessor != "")
	if err != nil {
		return nil, nil, err
	}
	rep := &WorkloadPreview{Items: []WorkloadItem{}, Warnings: []string{}, Blocked: []string{}, History: map[string]int{}}
	t := &workloadTarget{integration: i}
	if len(a.ConsulSecrets) > 0 {
		if s.Consul == nil {
			return nil, nil, badRequest("未启用 Consul 服务，无法导入 Consul KV")
		}
		t.consul, err = s.Consul.AdminClient(ctx, i.TargetClusterID)
		if err != nil {
			return nil, nil, badRequest("无法连接目标 Consul")
		}
		for _, ckv := range a.ConsulSecrets {
			item := ckv.item()
			existing, getErr := t.consul.KVGet(ctx, ckv.Key)
			if getErr == nil && existing != nil {
				item.Conflict = true
				item.state = workloadFingerprint(existing)
			} else if getErr != nil && consul.StatusOf(getErr) != http.StatusNotFound {
				return nil, nil, badRequest("无法检查目标 Consul KV 路径 %s", ckv.Key)
			}
			rep.Items = append(rep.Items, item)
		}
	}
	if a.MountAccessor != "" {
		if err := s.Integrations.CheckMigrationTrust(ctx, target); err != nil {
			rep.Blocked = append(rep.Blocked, "目标 Vault JWT 信任检查未通过，请先检查联动状态和配置")
		}
	}
	if len(a.AuthMounts) > 0 {
		rep.Warnings = append(rep.Warnings, "会使用目标 Vault 已有的 JWT 认证配置，请确认目标挂载信任预期的签发方")
	}
	var mounts map[string]vault.Mount
	if a.MountAccessor != "" || len(a.AuthMounts) > 0 || len(a.Secrets) > 0 {
		t.vault, err = s.Vault.AdminClient(ctx, i.TargetClusterID)
		if err != nil {
			return nil, nil, badRequest("无法连接目标 Vault")
		}
		if a.MountAccessor != "" || len(a.AuthMounts) > 0 {
			authMounts, err := t.vault.ListAuth(ctx)
			if err != nil {
				return nil, nil, badRequest("无法读取目标 Vault JWT 挂载")
			}
			if a.MountAccessor != "" {
				t.accessor = authMounts[i.AuthPath+"/"].Accessor
				if t.accessor == "" {
					rep.Blocked = append(rep.Blocked, "目标 JWT 挂载没有可用的访问器")
				}
			}
			t.accessors = make(map[string]string, len(a.AuthMounts))
			for path, source := range a.AuthMounts {
				mount := authMounts[path+"/"]
				if mount.Type != source.Type || !workloadName.MatchString(mount.Accessor) {
					rep.Blocked = append(rep.Blocked, "目标 Vault 缺少匹配的 JWT 挂载 "+path)
					continue
				}
				t.accessors[path] = mount.Accessor
			}
		}
		if a.MountAccessor != "" || len(a.Secrets) > 0 {
			mounts, err = t.vault.ListMounts(ctx)
			if err != nil {
				return nil, nil, badRequest("无法读取目标 Vault KV 挂载")
			}
		}
	}
	missingMounts := map[string]bool{}
	for _, kv := range a.Secrets {
		item := kv.item()
		mount, path := kv.location()
		if existing, exists := mounts[mount+"/"]; exists {
			if existing.Type != "kv" || existing.Options["version"] != "2" {
				rep.Blocked = append(rep.Blocked, "目标 Vault 挂载 "+mount+" 已存在但不是 KV v2")
			} else {
				meta, err := t.vault.KVMetadata(ctx, mount, path)
				if err == nil {
					item.Conflict = true
					item.index, err = strconv.ParseUint(db.RowString(meta, "current_version"), 10, 64)
					if err != nil || item.index == 0 {
						return nil, nil, badRequest("无法确认目标 KV 版本")
					}
					item.state = workloadFingerprint(meta)
				} else if vault.StatusOf(err) != 404 {
					return nil, nil, badRequest("无法检查目标 KV 路径 %s", item.Name)
				}
			}
		} else if conflict := kvMountOverlap(mounts, mount); conflict != "" {
			rep.Blocked = append(rep.Blocked, "目标 Vault 挂载 "+mount+" 与现有挂载 "+conflict+" 路径冲突")
		} else {
			missingMounts[mount] = true
		}
		rep.Items = append(rep.Items, item)
	}
	t.createMounts = slices.Sorted(maps.Keys(missingMounts))
	for _, mount := range t.createMounts {
		rep.Warnings = append(rep.Warnings, "导入时将自动创建目标 Vault KV v2 挂载 "+mount)
	}
	for name := range a.Policies {
		item := workloadItem("policy", name)
		if protectedWorkloadPolicy(name) {
			item.Skip = true
			rep.Items = append(rep.Items, item)
			continue
		}
		policy, err := t.vault.GetPolicy(ctx, name)
		if err == nil {
			item.Conflict, item.state = true, workloadFingerprint(policy)
		} else if err != nil && vault.StatusOf(err) != 404 {
			return nil, nil, badRequest("无法检查目标 Vault Policy %s", name)
		}
		rep.Items = append(rep.Items, item)
	}
	for _, role := range a.Roles {
		mount := role.Mount
		if mount == "" && t.accessor != "" {
			mount = i.AuthPath
		} else if t.accessors[mount] == "" {
			continue
		}
		item := role.item()
		var data struct {
			Data map[string]any `json:"data"`
		}
		err := t.vault.Request(ctx, http.MethodGet, workloadRolePath(mount, role.Name), nil, &data)
		if err == nil && data.Data != nil {
			item.Conflict, item.state = true, workloadFingerprint(data.Data)
		} else if err != nil && vault.StatusOf(err) != 404 {
			return nil, nil, badRequest("无法检查目标 Vault Role %s", item.Name)
		}
		rep.Items = append(rep.Items, item)
	}
	if len(a.Jobs) > 0 {
		namespaces, err := s.Nomad.ListNamespaces(ctx, i.SourceClusterID)
		if err != nil {
			return nil, nil, badRequest("无法读取目标 Nomad 命名空间")
		}
		nsExists := map[string]bool{}
		for _, ns := range namespaces {
			nsExists[ns.Name] = true
		}
		nc, err := s.Nomad.API(ctx, i.SourceClusterID)
		if err != nil {
			return nil, nil, badRequest("无法连接目标 Nomad")
		}
		for _, job := range a.Jobs {
			item := workloadJobItem(job)
			item.Key = "job:" + item.Name
			if item.ParentID != "" {
				item.Skip = true
				rep.Items = append(rep.Items, item)
				continue
			}
			if !nsExists[job.Namespace] {
				rep.Blocked = append(rep.Blocked, "目标 Nomad 缺少命名空间 "+job.Namespace)
			} else {
				var current struct{ JobModifyIndex uint64 }
				err := nc.Request(ctx, http.MethodGet, "job/"+url.PathEscape(job.ID)+"?namespace="+url.QueryEscape(job.Namespace), nil, &current)
				if err == nil {
					if current.JobModifyIndex == 0 {
						return nil, nil, badRequest("无法确认目标 Job 版本")
					}
					item.Conflict, item.index = true, current.JobModifyIndex
				} else if nomad.StatusOf(err) != 404 {
					return nil, nil, badRequest("无法检查目标 Job %s", item.Name)
				}
			}
			rep.Items = append(rep.Items, item)
		}
	}
	for _, account := range a.Records.Accounts {
		item := workloadItem("account", account.Username)
		var count int
		err := s.DB.Reader.QueryRowContext(ctx, `SELECT COUNT(*) FROM admins WHERE lower(username) = lower(?)`, account.Username).Scan(&count)
		if err != nil {
			return nil, nil, err
		}
		item.Conflict, item.Skip = count != 0, count != 0
		rep.Items = append(rep.Items, item)
	}
	if h := a.Records.History; h != nil {
		rep.History["audit_logs"], rep.History["operation_tasks"], rep.History["cron_job_runs"] = len(h.Audit), len(h.Tasks), len(h.Cron)
	}
	sort.Slice(rep.Items, func(i, j int) bool { return rep.Items[i].Key < rep.Items[j].Key })
	sort.Strings(rep.Blocked)
	if len(rep.Blocked) > 0 {
		out := rep.Blocked[:0]
		for _, problem := range rep.Blocked {
			if len(out) == 0 || out[len(out)-1] != problem {
				out = append(out, problem)
			}
		}
		rep.Blocked = out
	}
	return rep, t, nil
}

// workloadState fingerprints all targets behind an import preview.
func workloadState(rep *WorkloadPreview, t *workloadTarget) string {
	state := []any{t.integration.SourceClusterID, t.integration.TargetClusterID, t.integration.AuthPath, t.accessor, t.accessors, t.createMounts}
	for _, item := range rep.Items {
		state = append(state, []any{item.Key, item.Conflict, item.Skip, item.state, item.index})
	}
	return workloadFingerprint(state)
}

// Preview binds approval to this session, archive and inspected target state.
func (s *Workloads) Preview(ctx context.Context, actor audit.Actor, session, target, sourceID, passphrase string, data []byte) (*WorkloadPreview, error) {
	a, err := workloadForRestore(data, passphrase, target, sourceID)
	if err != nil {
		return nil, err
	}
	rep, t, err := s.inspectWorkload(ctx, target, a)
	if err != nil || len(rep.Blocked) > 0 {
		return rep, err
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	rep.Token = hex.EncodeToString(secret)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for key, preview := range s.previews {
		if now.After(preview.expires) {
			delete(s.previews, key)
		}
	}
	if len(s.previews) >= 64 {
		return nil, conflict("too_many_workload_previews", "工作负载预检过多，请稍后重试")
	}
	if s.previews == nil {
		s.previews = map[string]workloadConfirmation{}
	}
	s.previews[rep.Token] = workloadConfirmation{admin: actor.ID, session: session, target: target, source: sourceID, bundle: workloadFingerprint(data), state: workloadState(rep, t), expires: now.Add(PreviewTTL)}
	return rep, nil
}

// WorkloadApplyResult reports confirmed writes, skips and the first failure if any.
type WorkloadApplyResult struct {
	Applied   []string `json:"applied"`
	Skipped   []string `json:"skipped"`
	Failed    string   `json:"failed,omitempty"`
	HistoryID string   `json:"history_id,omitempty"`
}

// WorkloadApplyOptions configures conflict resolution and job state during workload import.
type WorkloadApplyOptions struct {
	Overwrite []string
	StopJobs  bool
}

// Apply performs approved writes with KV CAS and Nomad modify-index protection,
// keeping imported Nomad jobs stopped by default.
func (s *Workloads) Apply(ctx context.Context, actor audit.Actor, session, target, sourceID, token, passphrase string, data []byte, overwrite []string) (*WorkloadApplyResult, error) {
	return s.ApplyWithOptions(ctx, actor, session, target, sourceID, token, passphrase, data, WorkloadApplyOptions{
		Overwrite: overwrite,
		StopJobs:  true,
	})
}

// ApplyWithOptions performs approved writes with configurable job stop behavior.
func (s *Workloads) ApplyWithOptions(ctx context.Context, actor audit.Actor, session, target, sourceID, token, passphrase string, data []byte, opts WorkloadApplyOptions) (*WorkloadApplyResult, error) {
	if !s.applyMu.TryLock() {
		return nil, conflict("workload_import_busy", "另一个工作负载导入正在执行")
	}
	defer s.applyMu.Unlock()
	s.mu.Lock()
	p, ok := s.previews[token]
	if ok && p.admin == actor.ID && p.session == session && p.target == target && p.source == sourceID {
		delete(s.previews, token)
	} else {
		ok = false
	}
	s.mu.Unlock()
	if !ok || time.Now().After(p.expires) || p.bundle != workloadFingerprint(data) {
		return nil, conflict("preview_invalid", "预检已失效，请重新预检")
	}
	a, err := workloadForRestore(data, passphrase, target, sourceID)
	if err != nil {
		return nil, err
	}
	rep, t, err := s.inspectWorkload(ctx, target, a)
	if err != nil {
		return nil, err
	}
	if len(rep.Blocked) > 0 || p.state != workloadState(rep, t) {
		return nil, conflict("preview_stale", "目标资源已变化，请重新预检")
	}
	all := map[string]WorkloadItem{}
	for _, item := range rep.Items {
		all[item.Key] = item
	}
	approved := map[string]bool{}
	for _, key := range opts.Overwrite {
		if item, ok := all[key]; !ok || !item.Conflict || item.Skip {
			return nil, badRequest("覆盖项与预检报告不一致")
		}
		approved[key] = true
	}
	selected := map[string]bool{}
	out := &WorkloadApplyResult{Applied: []string{}, Skipped: []string{}}
	for _, item := range rep.Items {
		if item.Skip || item.Conflict && !approved[item.Key] {
			out.Skipped = append(out.Skipped, item.Key)
			continue
		}
		selected[item.Key] = true
	}
	defer func() {
		_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "migration.workload_import", ResourceType: "integration", ResourceID: target,
			Summary: map[string]any{"applied": len(out.Applied), "skipped": len(out.Skipped), "failed": out.Failed, "stop_jobs": opts.StopJobs}})
	}()
	return s.writeWorkload(ctx, actor, a, t, all, selected, opts.StopJobs, out), nil
}

// writeWorkload restores dependencies before submitting Jobs and records partial progress.
func (s *Workloads) writeWorkload(ctx context.Context, actor audit.Actor, a *workloadArchive, t *workloadTarget,
	items map[string]WorkloadItem, selected map[string]bool, stopJobs bool, out *WorkloadApplyResult) *WorkloadApplyResult {
	write := func(key string, fn func() error) bool {
		if !selected[key] {
			return true
		}
		if err := fn(); err != nil {
			out.Failed = key
			return false
		}
		out.Applied = append(out.Applied, key)
		return true
	}
	policyNames := make([]string, 0, len(a.Policies))
	for name := range a.Policies {
		policyNames = append(policyNames, name)
	}
	sort.Strings(policyNames)
	for _, name := range policyNames {
		if !write("policy:"+name, func() error {
			item := items["policy:"+name]
			current, err := t.vault.GetPolicy(ctx, name)
			if item.Conflict && (err != nil || item.state != workloadFingerprint(current)) || !item.Conflict && vault.StatusOf(err) != 404 {
				return conflict("preview_stale", "目标 Vault Policy 已变化")
			}
			return t.vault.PutPolicy(ctx, name, restoreWorkloadPolicy(a, t, name))
		}) {
			return out
		}
	}
	pendingMounts := make(map[string]bool, len(t.createMounts))
	for _, mount := range t.createMounts {
		pendingMounts[mount] = true
	}
	for _, kv := range a.Secrets {
		key := kv.item().Key
		if !write(key, func() error {
			mount, path := kv.location()
			if pendingMounts[mount] {
				if err := t.vault.EnableKVMount(ctx, mount, "Created during NomadDeck workload import"); err != nil {
					return err
				}
				delete(pendingMounts, mount)
			}
			_, err := t.vault.KVWrite(ctx, mount, path, true, kv.Data, int(items[key].index))
			return err
		}) {
			return out
		}
	}
	integrationsByMount := map[string]*db.Integration{}
	rolesByIntegration := map[string]map[string]*db.IntegrationRole{}
	if len(a.Roles) > 0 && t.integration.TargetClusterID != "" {
		list, err := db.ListIntegrations(ctx, s.DB.Reader, t.integration.TargetClusterID)
		if err != nil {
			out.Failed = a.Roles[0].item().Key
			return out
		}
		for _, iv := range list {
			if iv.TargetClusterID == t.integration.TargetClusterID {
				integrationsByMount[iv.AuthPath] = iv
			}
		}
	}
	for _, role := range a.Roles {
		key := role.item().Key
		if !write(key, func() error {
			item := items[key]
			mount := role.Mount
			if mount == "" {
				mount = t.integration.AuthPath
			}
			endpoint := workloadRolePath(mount, role.Name)
			var current struct {
				Data map[string]any `json:"data"`
			}
			err := t.vault.Request(ctx, http.MethodGet, endpoint, nil, &current)
			if item.Conflict && (err != nil || item.state != workloadFingerprint(current.Data)) || !item.Conflict && vault.StatusOf(err) != 404 {
				return conflict("preview_stale", "目标 Vault Role 已变化")
			}
			if err := t.vault.Request(ctx, http.MethodPost, endpoint, role.Data, nil); err != nil {
				return err
			}
			return s.syncImportedRole(ctx, integrationsByMount[mount], rolesByIntegration, a, t, role)
		}) {
			return out
		}
	}
	for _, ckv := range a.ConsulSecrets {
		key := ckv.item().Key
		if !write(key, func() error {
			item := items[key]
			current, err := t.consul.KVGet(ctx, ckv.Key)
			if item.Conflict && (err != nil || item.state != workloadFingerprint(current)) || !item.Conflict && consul.StatusOf(err) != http.StatusNotFound {
				return conflict("preview_stale", "目标 Consul KV 已变化")
			}
			return t.consul.KVPut(ctx, ckv.Key, []byte(ckv.Value), ckv.Flags)
		}) {
			return out
		}
	}
	for _, job := range a.Jobs {
		key := "job:" + job.Namespace + "/" + job.ID
		if !write(key, func() error {
			return s.Jobs.RestoreMigrationJob(ctx, actor, t.integration.SourceClusterID, job, items[key].index, stopJobs)
		}) {
			return out
		}
	}
	id, err := s.applyWorkloadRecords(ctx, a.Records, selected)
	if err != nil {
		out.Failed = "records"
		return out
	}
	out.HistoryID = id
	for _, account := range a.Records.Accounts {
		key := "account:" + account.Username
		if selected[key] {
			out.Applied = append(out.Applied, key)
		}
	}
	return out
}

// workloadForRestore selects exactly one source cluster and enforces the target type.
func workloadForRestore(data []byte, passphrase, target, sourceID string) (*workloadArchive, error) {
	a, err := openWorkload(data, passphrase)
	if err != nil {
		return nil, err
	}
	if a.Version == workloadVersion && sourceID == "" {
		return a, nil
	}
	for _, group := range a.Sources {
		if group.ID != sourceID {
			continue
		}
		if !strings.HasPrefix(target, group.Type+":") {
			return nil, badRequest("请选择与源集群同类型的目标集群")
		}
		return &group.Workload, nil
	}
	return nil, badRequest("请选择迁移包内的源集群")
}

// protectedWorkloadPolicy identifies policies owned by Vault or the control plane.
func protectedWorkloadPolicy(name string) bool {
	return name == "root" || name == "default" || name == vault.AdminPolicyName
}

// restoreWorkloadPolicy rewrites source JWT accessors without cascading replacements.
func restoreWorkloadPolicy(a *workloadArchive, t *workloadTarget, name string) string {
	if a.MountAccessor != "" {
		return strings.ReplaceAll(a.Policies[name], "identity.entity.aliases."+a.MountAccessor+".", "identity.entity.aliases."+t.accessor+".")
	}
	var pairs []string
	for _, mount := range slices.Sorted(maps.Keys(a.AuthMounts)) {
		pairs = append(pairs, "identity.entity.aliases."+a.AuthMounts[mount].Accessor+".", "identity.entity.aliases."+t.accessors[mount]+".")
	}
	return strings.NewReplacer(pairs...).Replace(a.Policies[name])
}

// syncImportedRole registers or updates an imported Vault JWT role on the matching target integration.
func (s *Workloads) syncImportedRole(ctx context.Context, iv *db.Integration, cache map[string]map[string]*db.IntegrationRole, a *workloadArchive, t *workloadTarget, role workloadRole) error {
	if iv == nil {
		return nil
	}
	if roleType, _ := role.Data["role_type"].(string); roleType != "" && roleType != "jwt" {
		return nil
	}
	existingRoles, ok := cache[iv.ID]
	if !ok {
		list, err := db.ListRoles(ctx, s.DB.Reader, iv.ID)
		if err != nil {
			return err
		}
		existingRoles = make(map[string]*db.IntegrationRole, len(list))
		for _, r := range list {
			existingRoles[r.RoleName] = r
		}
		cache[iv.ID] = existingRoles
	}
	var policyName string
	for _, name := range workloadRolePolicies(role.Data) {
		if !protectedWorkloadPolicy(name) {
			policyName = name
			break
		}
	}
	if policyName == "" {
		policyName = "nomad-" + iv.Name + "-" + role.Name
	}
	var customHCL string
	if _, hasPolicy := a.Policies[policyName]; hasPolicy {
		customHCL = restoreWorkloadPolicy(a, t, policyName)
	}
	policyMode := "explicit"
	if strings.Contains(customHCL, "identity.entity.aliases.") {
		policyMode = "templated"
	}
	paths := []string{}
	if customHCL != "" {
		if parsed, _ := workloadPaths(nil, nil, map[string]string{policyName: customHCL}); len(parsed) > 0 {
			paths = parsed
		}
	}
	pathsJSON, err := json.Marshal(paths)
	if err != nil {
		return err
	}
	boundClaims := map[string]string{}
	if raw, ok := role.Data["bound_claims"].(map[string]any); ok {
		for k, v := range raw {
			if val, ok := v.(string); ok && val != "" {
				boundClaims[k] = val
			}
		}
	}
	claimsJSON, err := json.Marshal(boundClaims)
	if err != nil {
		return err
	}
	now := s.DB.Now()
	rec := &db.IntegrationRole{
		ID:              db.NewID(),
		IntegrationID:   iv.ID,
		RoleName:        role.Name,
		PolicyName:      policyName,
		PolicyMode:      policyMode,
		SecretPathsJSON: string(pathsJSON),
		CustomPolicyHCL: customHCL,
		BoundClaimsJSON: string(claimsJSON),
		TokenPeriod:     formatRoleTokenPeriod(role.Data["token_period"]),
		Status:          "applied",
		CreatedAt:       now,
	}
	if prev := existingRoles[role.Name]; prev != nil {
		rec.ID = prev.ID
		rec.CreatedAt = prev.CreatedAt
	}
	if err := db.UpsertRole(ctx, s.DB.Writer, rec, now); err != nil {
		return err
	}
	if err := db.SetRoleStatus(ctx, s.DB.Writer, rec.ID, "applied", now); err != nil {
		return err
	}
	existingRoles[role.Name] = rec
	return nil
}

// formatRoleTokenPeriod converts Vault's integer second token_period into a Go duration string.
func formatRoleTokenPeriod(value any) string {
	var secs int64
	switch v := value.(type) {
	case json.Number:
		secs, _ = v.Int64()
	case float64:
		secs = int64(v)
	case int64:
		secs = v
	case int:
		secs = int64(v)
	case string:
		if d, err := time.ParseDuration(v); err == nil && d >= time.Minute {
			return v
		}
	}
	if secs <= 0 {
		return "1h"
	}
	if secs%3600 == 0 {
		return fmt.Sprintf("%dh", secs/3600)
	}
	if secs%60 == 0 {
		return fmt.Sprintf("%dm", secs/60)
	}
	return fmt.Sprintf("%ds", secs)
}
