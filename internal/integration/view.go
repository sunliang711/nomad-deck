package integration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"

	"nomad-deck/internal/db"
)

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
