package integration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"regexp"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/consul"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/vault"
)

// TypeNomadVault is the Nomad -> Vault workload identity integration.
const TypeNomadVault = "nomad_vault_jwt"

// Service manages integrations.
type Service struct {
	DB     *db.DB
	Keys   *crypto.Keyring
	Audit  *audit.Recorder
	Ops    *ops.Engine
	Nomad  *nomad.Service
	Vault  *vault.Service
	Consul *consul.Service
	Log    *slog.Logger
	// PollEvery and ProbeTimeout tune the Doctor login probe (tests).
	PollEvery    time.Duration
	ProbeTimeout time.Duration
}

var (
	badRequest  = cluster.BadRequest
	conflict    = cluster.Conflict
	errNotFound = &auth.Error{Status: 404, Code: "not_found", Message: "联动配置不存在"}
	reName      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
	reAuthPath  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$`)
	reRoleName  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$`)
	reClaimKey  = regexp.MustCompile(`^nomad_(namespace|job_id|task|allocation_id|group)$`)
	reKVPath    = regexp.MustCompile(`^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.*+-]+)+$`)
	reKVMount   = regexp.MustCompile(`^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$`)
)

// Wire installs the integration hooks on the product services.
func (s *Service) Wire() {
	s.Nomad.ExtraFiles = s.extraFiles
	s.Nomad.InUse = s.inUse
	s.Nomad.OnCAChange = s.onNomadCA
	if s.Vault != nil {
		s.Vault.InUse = s.inUse
		s.Vault.OnCAChange = s.onVaultCA
	}
	if s.Consul != nil {
		s.Consul.InUse = s.inUse
		s.Consul.OnCAChange = s.onConsulCA
	}
}

func (s *Service) inUse(ctx context.Context, clusterID string) string {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, clusterID)
	if err != nil || len(is) == 0 {
		return ""
	}
	return fmt.Sprintf("集群仍被联动配置 %s 引用，请先删除该联动", is[0].Name)
}

// ---- Loading ----

type loaded struct {
	*db.Integration
	cfg   Config
	src   *db.Cluster
	dst   *db.Cluster
	roles []*db.IntegrationRole
}

func (s *Service) load(ctx context.Context, id string) (*loaded, error) {
	i, err := db.GetIntegration(ctx, s.DB.Reader, id)
	if errors.Is(err, db.ErrNotFound) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	l := &loaded{Integration: i}
	_ = json.Unmarshal([]byte(i.ConfigJSON), &l.cfg)
	l.cfg.defaultsForType(i.Type)
	if l.src, err = db.GetCluster(ctx, s.DB.Reader, i.SourceClusterID); err != nil {
		return nil, err
	}
	if l.dst, err = db.GetCluster(ctx, s.DB.Reader, i.TargetClusterID); err != nil {
		return nil, err
	}
	if l.roles, err = db.ListRoles(ctx, s.DB.Reader, id); err != nil {
		return nil, err
	}
	return l, nil
}

func specOf(r *db.IntegrationRole) RoleSpec {
	sp := RoleSpec{Name: r.RoleName, Policy: r.PolicyName, Mode: r.PolicyMode, CustomHCL: r.CustomPolicyHCL, TokenPeriod: r.TokenPeriod}
	_ = json.Unmarshal([]byte(r.SecretPathsJSON), &sp.SecretPaths)
	_ = json.Unmarshal([]byte(r.BoundClaimsJSON), &sp.BoundClaims)
	return sp
}

// ---- Views ----

// View is an integration with its roles.
type View struct {
	ID                string          `json:"id"`
	Name              string          `json:"name"`
	Type              string          `json:"integration_type"`
	SourceClusterID   string          `json:"source_cluster_id"`
	SourceCluster     string          `json:"source_cluster"`
	TargetClusterID   string          `json:"target_cluster_id"`
	TargetCluster     string          `json:"target_cluster"`
	AuthPath          string          `json:"auth_path"`
	Config            Config          `json:"config"`
	Status            string          `json:"status"`
	NomadSideEnabled  bool            `json:"nomad_side_enabled"`
	NomadConfigSHA256 string          `json:"nomad_config_sha256"`
	ConfigDrifted     bool            `json:"config_drifted"`
	DriftReasons      []string        `json:"drift_reasons,omitempty"`
	ConsulTokensReady bool            `json:"consul_tokens_ready,omitempty"`
	LastAppliedAt     *time.Time      `json:"last_applied_at"`
	LastDoctor        json.RawMessage `json:"last_doctor"`
	Roles             []RoleView      `json:"roles"`
}

// RoleView is a workload role.
type RoleView struct {
	ID            string            `json:"id"`
	RoleName      string            `json:"role_name"`
	PolicyName    string            `json:"policy_name"`
	PolicyMode    string            `json:"policy_mode"`
	SecretPaths   []string          `json:"secret_paths"`
	CustomPolicy  string            `json:"custom_policy_hcl"`
	BoundClaims   map[string]string `json:"bound_claims"`
	TokenPeriod   string            `json:"token_period"`
	Status        string            `json:"status"`
	LastAppliedAt *time.Time        `json:"last_applied_at"`
}

func tp(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func (l *loaded) view() View {
	v := View{ID: l.ID, Name: l.Name, Type: l.Type, SourceClusterID: l.src.ID, SourceCluster: l.src.Name, TargetClusterID: l.dst.ID,
		TargetCluster: l.dst.Name, AuthPath: l.AuthPath, Config: l.cfg, Status: l.Status, NomadSideEnabled: l.NomadSideEnabled,
		NomadConfigSHA256: l.NomadConfigSHA256,
		ConsulTokensReady: l.cfg.ConsulServerTokenEncrypted != "" && l.cfg.ConsulClientTokenEncrypted != "",
		LastAppliedAt:     tp(l.LastAppliedAt), LastDoctor: json.RawMessage(l.LastDoctorJSON),
		Roles: []RoleView{}}
	v.Config.ConsulServerTokenEncrypted = ""
	v.Config.ConsulClientTokenEncrypted = ""
	for i := range v.Config.StaticKeys {
		v.Config.StaticKeys[i].PEM = ""
	}
	for _, r := range l.roles {
		sp := specOf(r)
		if sp.SecretPaths == nil {
			sp.SecretPaths = []string{}
		}
		v.Roles = append(v.Roles, RoleView{ID: r.ID, RoleName: r.RoleName, PolicyName: r.PolicyName, PolicyMode: r.PolicyMode,
			SecretPaths: sp.SecretPaths, CustomPolicy: r.CustomPolicyHCL, BoundClaims: sp.BoundClaims, TokenPeriod: r.TokenPeriod,
			Status: r.Status, LastAppliedAt: tp(r.LastAppliedAt)})
	}
	return v
}

func caSHA256(pem string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(pem)))
	return hex.EncodeToString(sum[:])
}

func (s *Service) computeDrift(ctx context.Context, l *loaded) []string {
	if l.Status != "applied" {
		return nil
	}
	jwksURL, targetAddr, _, err := s.addresses(ctx, l)
	if err != nil {
		return nil
	}
	return s.kind(l.Type).drift(ctx, l, jwksURL, targetAddr)
}

func (s *Service) viewOf(ctx context.Context, l *loaded) View {
	v := l.view()
	reasons := s.computeDrift(ctx, l)
	if len(reasons) > 0 {
		v.ConfigDrifted = true
		v.DriftReasons = reasons
	}
	return v
}

// List lists integrations.
func (s *Service) List(ctx context.Context) ([]View, error) {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, "")
	if err != nil {
		return nil, err
	}
	out := []View{}
	for _, i := range is {
		l, err := s.load(ctx, i.ID)
		if err != nil {
			return nil, err
		}
		out = append(out, s.viewOf(ctx, l))
	}
	return out, nil
}

// Get returns one integration.
func (s *Service) Get(ctx context.Context, id string) (*View, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	v := s.viewOf(ctx, l)
	return &v, nil
}

// ---- Create / update / roles ----

// Input creates or edits an integration.
type Input struct {
	Type              string   `json:"integration_type"`
	Name              string   `json:"name"`
	SourceClusterID   string   `json:"source_cluster_id"`
	TargetClusterID   string   `json:"target_cluster_id"`
	AuthPath          string   `json:"auth_path"`
	Audience          []string `json:"aud"`
	JWKSMode          string   `json:"jwks_mode"`
	JWKSURL           string   `json:"jwks_url"`
	VaultAddr         string   `json:"vault_address"`
	ConsulAddr        string   `json:"consul_address"`
	ServiceAuthMethod string   `json:"service_auth_method"`
	TaskAuthMethod    string   `json:"task_auth_method"`
	ConnectMode       string   `json:"connect_mode"`
	DefaultRole       string   `json:"default_role"`
	IdentityTTL       string   `json:"identity_ttl"`
}

func (in *Input) applyForType(cfg *Config, typ string) error {
	if in.Audience != nil {
		cfg.Audience = in.Audience
	}
	if in.JWKSMode != "" {
		cfg.JWKSMode = in.JWKSMode
	}
	cfg.JWKSURL, cfg.VaultAddr, cfg.DefaultRole = in.JWKSURL, in.VaultAddr, in.DefaultRole
	cfg.ConsulAddr, cfg.ServiceAuthMethod, cfg.TaskAuthMethod = in.ConsulAddr, in.ServiceAuthMethod, in.TaskAuthMethod
	if in.ConnectMode != "" {
		cfg.ConnectMode = in.ConnectMode
	}
	if in.IdentityTTL != "" {
		cfg.IdentityTTL = in.IdentityTTL
	}
	cfg.defaultsForType(typ)
	if cfg.JWKSMode != "url" && cfg.JWKSMode != "static" {
		return badRequest("jwks_mode 需为 url 或 static")
	}
	if cfg.ConnectMode != "" && cfg.ConnectMode != "prefer_colocated" && cfg.ConnectMode != "remote_only" {
		return badRequest("connect_mode 需为 prefer_colocated 或 remote_only")
	}
	for _, m := range []string{cfg.ServiceAuthMethod, cfg.TaskAuthMethod} {
		if m != "" && !reRoleName.MatchString(m) {
			return badRequest("Consul Auth Method 名称 %q 不合法", m)
		}
	}
	for _, a := range cfg.Audience {
		if a == "" || len(a) > 256 || strings.ContainsAny(a, "\"\n") {
			return badRequest("aud 不合法")
		}
	}
	if d, err := time.ParseDuration(cfg.IdentityTTL); err != nil || d < time.Minute {
		return badRequest("identity_ttl 格式不正确")
	}
	for _, u := range []string{cfg.JWKSURL, cfg.VaultAddr, cfg.ConsulAddr} {
		if u == "" {
			continue
		}
		pu, err := url.Parse(u)
		if err != nil || (pu.Scheme != "https" && pu.Scheme != "http") || pu.Host == "" {
			return badRequest("地址 %q 需为 http(s) URL", u)
		}
	}
	if cfg.DefaultRole != "" && !reRoleName.MatchString(cfg.DefaultRole) {
		return badRequest("default_role 不合法")
	}
	return nil
}

// Create registers a draft integration.
func (s *Service) Create(ctx context.Context, actor audit.Actor, in Input) (*View, error) {
	if !reName.MatchString(in.Name) {
		return nil, badRequest("联动名称需为 1～63 位字母、数字、点、下划线或连字符")
	}
	src, err := db.GetCluster(ctx, s.DB.Reader, in.SourceClusterID)
	if err != nil || src.Type != "nomad" {
		return nil, badRequest("源集群需为 Nomad 集群")
	}
	dst, err := db.GetCluster(ctx, s.DB.Reader, in.TargetClusterID)
	if err != nil || (dst.Type != "vault" && dst.Type != "consul") {
		return nil, badRequest("目标集群需为 Vault 或 Consul 集群")
	}
	typ := in.Type
	if typ == "" {
		typ = typeForTarget(dst.Type)
	}
	if m, ok := kinds[typ]; !ok || m.targetType != dst.Type {
		return nil, badRequest("联动类型与目标集群类型不匹配")
	}
	if in.AuthPath == "" {
		in.AuthPath = defaultAuthPathFor(typ, src.Name)
	}
	if !reAuthPath.MatchString(in.AuthPath) {
		return nil, badRequest("auth_path 只能包含字母、数字、下划线与连字符")
	}
	var cfg Config
	if err := in.applyForType(&cfg, typ); err != nil {
		return nil, err
	}
	if err := s.checkCreateConflict(ctx, typ, in.Name, src, dst, in.AuthPath); err != nil {
		return nil, err
	}
	b, _ := json.Marshal(cfg)
	now := s.DB.Now()
	i := &db.Integration{ID: db.NewID(), Name: in.Name, Type: typ, SourceClusterID: src.ID, TargetClusterID: dst.ID,
		AuthPath: in.AuthPath, ConfigJSON: string(b), CreatedAt: now, UpdatedAt: now}
	if err := db.InsertIntegration(ctx, s.DB.Writer, i); err != nil {
		if errors.Is(err, db.ErrUnique) {
			if cerr := s.checkCreateConflict(ctx, typ, in.Name, src, dst, in.AuthPath); cerr != nil {
				return nil, cerr
			}
			return nil, conflict("integration_conflict", "名称已存在、目标集群上的 Auth 路径已被占用，或该 Nomad 集群已绑定同类型集群")
		}
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.create", ResourceType: "integration", ResourceID: i.ID,
		ResourceName: i.Name, Summary: map[string]any{"type": typ, "source": src.Name, "target": dst.Name, "auth_path": i.AuthPath}})
	return s.Get(ctx, i.ID)
}

func authSlug(name string) string {
	s := strings.ToLower(regexp.MustCompile(`[^A-Za-z0-9_-]+`).ReplaceAllString(name, "-"))
	s = strings.Trim(s, "-_")
	if s == "" {
		s = "cluster"
	}
	return s
}

func (s *Service) checkCreateConflict(ctx context.Context, typ, name string, src, dst *db.Cluster, authPath string) error {
	existing, err := db.ListIntegrations(ctx, s.DB.Reader, "")
	if err != nil {
		return nil
	}
	for _, e := range existing {
		if e.SourceClusterID == src.ID && e.Type == typ {
			targetName := e.TargetClusterID
			if tc, err := db.GetCluster(ctx, s.DB.Reader, e.TargetClusterID); err == nil {
				targetName = tc.Name
			}
			label := metaOf(typ).label
			return conflict("integration_source_bound", "Nomad 集群「%s」已绑定联动「%s」（目标 %s：%s），每个 Nomad 集群只能绑定一个 %s 集群", src.Name, e.Name, label, targetName, label)
		}
		if e.Name == name {
			return conflict("integration_name_taken", "联动名称「%s」已存在，请换一个名称", name)
		}
		if e.TargetClusterID == dst.ID && e.AuthPath == authPath {
			return conflict("integration_auth_path_taken", "目标集群「%s」上的 Auth 路径「%s」已被联动「%s」占用，请在高级参数中改用其他路径", dst.Name, authPath, e.Name)
		}
	}
	return nil
}

// Update edits a draft or applied integration (a new Apply rolls it out).
func (s *Service) Update(ctx context.Context, actor audit.Actor, id string, in Input) (*View, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if in.SourceClusterID != "" && in.SourceClusterID != l.SourceClusterID || in.TargetClusterID != "" && in.TargetClusterID != l.TargetClusterID ||
		in.AuthPath != "" && in.AuthPath != l.AuthPath {
		return nil, badRequest("源集群、目标集群与 Auth 路径创建后不能修改，请新建联动")
	}
	if in.Name != "" {
		if !reName.MatchString(in.Name) {
			return nil, badRequest("联动名称不合法")
		}
		l.Name = in.Name
	}
	keys := l.cfg.StaticKeys
	srvAcc, srvEnc := l.cfg.ConsulServerTokenAccessor, l.cfg.ConsulServerTokenEncrypted
	cliAcc, cliEnc := l.cfg.ConsulClientTokenAccessor, l.cfg.ConsulClientTokenEncrypted
	if err := in.applyForType(&l.cfg, l.Type); err != nil {
		return nil, err
	}
	l.cfg.StaticKeys = keys
	l.cfg.ConsulServerTokenAccessor, l.cfg.ConsulServerTokenEncrypted = srvAcc, srvEnc
	l.cfg.ConsulClientTokenAccessor, l.cfg.ConsulClientTokenEncrypted = cliAcc, cliEnc
	b, _ := json.Marshal(l.cfg)
	l.ConfigJSON = string(b)
	if err := db.UpdateIntegrationConfig(ctx, s.DB.Writer, l.Integration, s.DB.Now()); err != nil {
		if errors.Is(err, db.ErrUnique) {
			return nil, conflict("name_taken", "联动名称已存在")
		}
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.update", ResourceType: "integration", ResourceID: id,
		ResourceName: l.Name})
	return s.Get(ctx, id)
}

// RoleInput creates or edits a workload role.
type RoleInput struct {
	RoleName        string            `json:"role_name"`
	PolicyName      string            `json:"policy_name"`
	PolicyMode      string            `json:"policy_mode"`
	SecretPaths     []string          `json:"secret_paths"`
	CustomPolicyHCL string            `json:"custom_policy_hcl"`
	BoundClaims     map[string]string `json:"bound_claims"`
	TokenPeriod     string            `json:"token_period"`
}

func (in *RoleInput) validate(integrationName string) error {
	return in.validateForType(TypeNomadVault, integrationName)
}

func (in *RoleInput) validateForType(typ, integrationName string) error {
	if !reRoleName.MatchString(in.RoleName) {
		return badRequest("Role 名称只能包含字母、数字、下划线与连字符")
	}
	if in.PolicyName == "" {
		in.PolicyName = "nomad-" + integrationName + "-" + in.RoleName
	}
	if !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`).MatchString(in.PolicyName) {
		return badRequest("Policy 名称不合法")
	}
	if in.PolicyMode == "" {
		in.PolicyMode = "explicit"
	}
	if err := metaOf(typ).validateRolePaths(in); err != nil {
		return err
	}
	if in.BoundClaims["nomad_namespace"] == "" {
		return badRequest("bound_claims 必须包含 nomad_namespace")
	}
	for k, v := range in.BoundClaims {
		if !reClaimKey.MatchString(k) || v == "" || len(v) > 256 {
			return badRequest("bound_claims 的 %q 不合法", k)
		}
	}
	if in.TokenPeriod == "" {
		in.TokenPeriod = "1h"
	}
	if d, err := time.ParseDuration(in.TokenPeriod); err != nil || d < time.Minute {
		return badRequest("token_period 格式不正确")
	}
	return nil
}

// PutRole creates (empty roleID) or edits a role; the change reaches the target
// cluster with the next Apply and never restarts Nomad.
func (s *Service) PutRole(ctx context.Context, actor audit.Actor, id, roleID string, in RoleInput) (*View, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := in.validateForType(l.Type, l.Name); err != nil {
		return nil, err
	}
	now := s.DB.Now()
	r := &db.IntegrationRole{ID: roleID, IntegrationID: id, Status: "draft", CreatedAt: now}
	if roleID == "" {
		r.ID = db.NewID()
	} else {
		old, err := db.GetRole(ctx, s.DB.Reader, roleID)
		if err != nil || old.IntegrationID != id {
			return nil, &auth.Error{Status: 404, Code: "not_found", Message: "Role 不存在"}
		}
		if old.RoleName != in.RoleName {
			return nil, badRequest("Role 名称创建后不能修改")
		}
	}
	paths, _ := json.Marshal(in.SecretPaths)
	claims, _ := json.Marshal(in.BoundClaims)
	r.RoleName, r.PolicyName, r.PolicyMode, r.SecretPathsJSON = in.RoleName, in.PolicyName, in.PolicyMode, string(paths)
	r.CustomPolicyHCL, r.BoundClaimsJSON, r.TokenPeriod = in.CustomPolicyHCL, string(claims), in.TokenPeriod
	if err := db.UpsertRole(ctx, s.DB.Writer, r, now); err != nil {
		if errors.Is(err, db.ErrUnique) {
			return nil, conflict("role_exists", "Role %s 已存在", in.RoleName)
		}
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.role_put", ResourceType: "integration", ResourceID: id,
		ResourceName: l.Name, Summary: map[string]any{"role": in.RoleName, "mode": in.PolicyMode, "bound_claims": in.BoundClaims}})
	return s.Get(ctx, id)
}

// DeleteRole removes a role; an applied role is removed from Vault first.
func (s *Service) DeleteRole(ctx context.Context, actor audit.Actor, id, roleID string) error {
	l, err := s.load(ctx, id)
	if err != nil {
		return err
	}
	release, err := s.Ops.Locks.Acquire(ctx, []ops.LockReq{{Key: ops.ClusterLock(l.TargetClusterID), Mode: ops.Exclusive}})
	if err != nil {
		return err
	}
	defer release()
	r, err := db.GetRole(ctx, s.DB.Reader, roleID)
	if err != nil || r.IntegrationID != id {
		return &auth.Error{Status: 404, Code: "not_found", Message: "Role 不存在"}
	}
	if r.Status != "draft" {
		if err := s.kind(l.Type).deleteRole(ctx, l, r); err != nil {
			return err
		}
	}
	if err := db.DeleteRole(ctx, s.DB.Writer, roleID); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.role_delete", ResourceType: "integration", ResourceID: id,
		ResourceName: l.Name, Summary: map[string]any{"role": r.RoleName}})
}

// ---- Endpoints ----

func endpoint(c *db.Cluster, members []*db.ClusterNode, pick func(*db.ClusterNode) bool) (string, bool) {
	if c.PublicAPIURL != "" {
		return c.PublicAPIURL, true
	}
	for _, m := range members {
		if m.InstallState == "installed" && pick(m) {
			return m.APIAddr, len(members) <= 1
		}
	}
	return "", false
}

// addresses computes the JWKS URL and the target address (overrides
// first), reporting single points of failure. vaultAddr is the Consul
// address for a Consul integration.
func (s *Service) addresses(ctx context.Context, l *loaded) (jwksURL, vaultAddr string, warnings []string, err error) {
	sm, err := db.ListClusterNodes(ctx, s.DB.Reader, l.src.ID)
	if err != nil {
		return "", "", nil, err
	}
	vm, err := db.ListClusterNodes(ctx, s.DB.Reader, l.dst.ID)
	if err != nil {
		return "", "", nil, err
	}
	jwksURL = l.cfg.JWKSURL
	if jwksURL == "" {
		base, ha := endpoint(l.src, sm, func(m *db.ClusterNode) bool { return nomad.IsServer(m.Role) })
		if base != "" {
			jwksURL = strings.TrimRight(base, "/") + "/.well-known/jwks.json"
		}
		if !ha && len(sm) > 1 {
			warnings = append(warnings, "Nomad 集群未配置统一入口（public_api_url），jwks_url 回退为单台 Server 地址，存在单点故障")
		}
	}
	vaultAddr, warning := s.kind(l.Type).targetAddr(l, vm)
	if warning != "" {
		warnings = append(warnings, warning)
	}
	if jwksURL == "" || vaultAddr == "" {
		return "", "", warnings, conflict("not_deployed", "源或目标集群尚未部署，无法确定访问地址")
	}
	return jwksURL, vaultAddr, warnings, nil
}

func nomadSettings(c *db.Cluster) nomad.Settings {
	var st nomad.Settings
	_ = json.Unmarshal([]byte(c.ConfigJSON), &st)
	return st
}

// ---- Hooks ----

// extraFiles returns the Nomad-side fragments across all active integrations
// (e.g. Vault 60-vault.hcl and Consul 65-consul.hcl) for one member.
func (s *Service) extraFiles(ctx context.Context, c *db.Cluster, m *db.ClusterNode, gen int) (map[string]string, error) {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, c.ID)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, i := range is {
		if i.SourceClusterID != c.ID || !i.NomadSideEnabled {
			continue
		}
		l, err := s.load(ctx, i.ID)
		if err != nil {
			return nil, err
		}
		if err := s.kind(i.Type).nomadFiles(ctx, l, m, gen, out); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// onNomadCA pushes the source cluster's CA bundle to the jwks_ca_pem / JWKSCACert
// of every applied integration it feeds.
func (s *Service) onNomadCA(ctx context.Context, clusterID string, log func(string, ...any)) error {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, i := range is {
		if i.SourceClusterID != clusterID || i.Status == "draft" {
			continue
		}
		l, err := s.load(ctx, i.ID)
		if err != nil {
			return err
		}
		if err := s.kind(i.Type).pushNomadCA(ctx, l, log); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) waitTask(ctx context.Context, id string) error {
	for {
		t, err := db.GetTask(ctx, s.DB.Reader, id)
		if err != nil {
			return err
		}
		switch t.Status {
		case db.TaskPending, db.TaskRunning:
		case db.TaskSuccess:
			return nil
		default:
			return fmt.Errorf("任务 %s 结束状态 %s：%s", id, t.Status, t.ErrorMessage)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

func (s *Service) markNomadSHA(ctx context.Context, id string) error {
	l, err := s.load(ctx, id)
	if err != nil {
		return err
	}
	sha, err := s.kind(l.Type).nomadSHA(ctx, l)
	if err != nil {
		return err
	}
	l.NomadConfigSHA256 = sha
	return db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
}

// ---- Plan ----

// Plan is the preview of an Apply.
type Plan struct {
	Scope               string                    `json:"scope"` // vault_only | vault_and_nomad | consul_only | consul_and_nomad
	Errors              []string                  `json:"errors"`
	Warnings            []string                  `json:"warnings"`
	AuthPath            string                    `json:"auth_path"`
	JWKSURL             string                    `json:"jwks_url"`
	VaultAddress        string                    `json:"vault_address"`
	ConsulAddress       string                    `json:"consul_address,omitempty"`
	ServiceAuthMethod   string                    `json:"service_auth_method,omitempty"`
	TaskAuthMethod      string                    `json:"task_auth_method,omitempty"`
	ColocatedNomadNodes int                       `json:"colocated_nomad_nodes,omitempty"`
	RemoteNomadNodes    int                       `json:"remote_nomad_nodes,omitempty"`
	AuthConfig          map[string]any            `json:"auth_config"`
	Policies            map[string]string         `json:"policies"`
	Roles               map[string]map[string]any `json:"roles"`
	NomadServerHCL      string                    `json:"nomad_server_hcl"`
	NomadClientHCL      string                    `json:"nomad_client_hcl"`
	NomadConfigSHA256   string                    `json:"nomad_config_sha256"`
	MountAccessor       string                    `json:"mount_accessor,omitempty"`
}

// ownerTag marks the JWT auth mount/method as owned by an integration.
func ownerTag(id string) string { return "Managed by NomadDeck integration " + id }

// plan computes the preview and the checks; it does not change anything.
func (s *Service) plan(ctx context.Context, l *loaded) (*Plan, error) {
	return s.kind(l.Type).plan(ctx, l)
}

// PlanFor previews an Apply.
func (s *Service) PlanFor(ctx context.Context, id string) (*Plan, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.plan(ctx, l)
}

// SyncStaticKeys refreshes the published public keys of a static-mode
// integration (scheduled for key rotation overlap).
func (s *Service) SyncStaticKeys(ctx context.Context, id string, log func(string, ...any)) error {
	l, err := s.load(ctx, id)
	if err != nil {
		return err
	}
	if l.cfg.JWKSMode != "static" || l.Status == "draft" {
		return nil
	}
	return s.kind(l.Type).writeAuth(ctx, l, log)
}

// ---- Apply ----

func (s *Service) locks(ctx context.Context, l *loaded) ([]ops.LockReq, error) {
	locks, err := s.Nomad.RolloutLocks(ctx, l.src.ID)
	if err != nil {
		return nil, err
	}
	return append(locks, ops.LockReq{Key: ops.ClusterLock(l.dst.ID), Mode: ops.Exclusive}), nil
}

// ApplyInput starts an Apply.
type ApplyInput struct {
	ConfirmSingle bool `json:"confirm_single_node"`
}

// Apply pushes the integration: the Vault JWT mount, its configuration,
// every role and policy, and (only when the Nomad-side content changed)
// the Vault CA and 60-vault.hcl as a new config generation rolled out with
// restarts through the quorum gate. Both clusters are locked.
func (s *Service) Apply(ctx context.Context, actor audit.Actor, id string, in ApplyInput) (*db.OperationTask, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	p, err := s.plan(ctx, l)
	if err != nil {
		return nil, err
	}
	if len(p.Errors) > 0 {
		return nil, conflict("plan_failed", "预检未通过：\n%s", strings.Join(p.Errors, "\n"))
	}
	locks, err := s.locks(ctx, l)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "integration.apply", TargetType: "integration", TargetID: id, Locks: locks,
		TriggeredBy: actor.Name, Params: map[string]any{"scope": p.Scope, "roles": len(l.roles)},
		Run: func(ctx context.Context, t *ops.Task) error {
			err := s.runApply(ctx, t, id, in)
			if err != nil {
				if l, e := s.load(ctx, id); e == nil {
					l.Status = "failed"
					_ = db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
				}
			}
			return err
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.apply", ResourceType: "integration", ResourceID: id,
		ResourceName: l.Name, OperationTaskID: task.ID, Summary: map[string]any{"scope": p.Scope}})
	return task, nil
}

func (s *Service) runApply(ctx context.Context, t *ops.Task, id string, in ApplyInput) error {
	l, err := s.load(ctx, id)
	if err != nil {
		return err
	}
	return s.kind(l.Type).apply(ctx, t, l, in)
}

// ---- Delete ----

// Delete tears an integration down: the Nomad side is removed with a
// rolling rollout, then the roles, policies and the owned JWT mount are
// removed from Vault, and the record deleted.
func (s *Service) Delete(ctx context.Context, actor audit.Actor, id string, in ApplyInput) (*db.OperationTask, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if l.Status == "draft" && !l.NomadSideEnabled {
		if err := db.DeleteIntegration(ctx, s.DB.Writer, id); err != nil {
			return nil, err
		}
		_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.delete", ResourceType: "integration", ResourceID: id,
			ResourceName: l.Name})
		return nil, nil
	}
	locks, err := s.locks(ctx, l)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "integration.delete", TargetType: "integration", TargetID: id, Locks: locks,
		TriggeredBy: actor.Name,
		Run: func(ctx context.Context, t *ops.Task) error {
			l, err := s.load(ctx, id)
			if err != nil {
				return err
			}
			return s.kind(l.Type).teardown(ctx, t, l, in)
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "integration.delete", ResourceType: "integration", ResourceID: id,
		ResourceName: l.Name, OperationTaskID: task.ID})
	return task, nil
}

// JobExample renders a test job for a role.
func (s *Service) JobExample(ctx context.Context, id, roleID, secretPath string) (string, error) {
	return s.JobExampleWithOptions(ctx, id, roleID, JobExampleOptions{SecretPath: secretPath})
}

// JobExampleWithOptions renders an example job for a role with delivery options.
func (s *Service) JobExampleWithOptions(ctx context.Context, id, roleID string, opt JobExampleOptions) (string, error) {
	l, err := s.load(ctx, id)
	if err != nil {
		return "", err
	}
	switch opt.TemplateKind {
	case "", "probe", "docker_env", "docker_file":
	case "connect":
		if !metaOf(l.Type).supportsConnect {
			return "", badRequest("仅 Consul 联动支持 connect 模板")
		}
	default:
		return "", badRequest("template_kind 需为 probe、docker_env、docker_file 或 connect")
	}
	k := s.kind(l.Type)
	if (roleID == "_connect" || roleID == "") && opt.TemplateKind == "connect" {
		return k.jobExample(RoleSpec{BoundClaims: map[string]string{"nomad_namespace": "default"}}, opt), nil
	}
	for _, r := range l.roles {
		if r.ID == roleID || r.RoleName == roleID {
			sp := specOf(r)
			if opt.SecretPath == "" && sp.Mode == "explicit" && len(sp.SecretPaths) > 0 && !strings.Contains(sp.SecretPaths[0], "*") {
				opt.SecretPath = sp.SecretPaths[0]
			}
			return k.jobExample(sp, opt), nil
		}
	}
	return "", &auth.Error{Status: 404, Code: "not_found", Message: "Role 不存在"}
}
