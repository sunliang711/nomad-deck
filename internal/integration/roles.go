package integration

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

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
