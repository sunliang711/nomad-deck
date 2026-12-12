package integration

import (
	"context"
	"fmt"
	"strings"

	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
)

// consulKind is the Nomad -> Consul integration: ACL, Connect and workload
// identity through two JWT auth methods, with a 65-consul.hcl fragment on
// the Nomad side.
type consulKind struct{ *Service }

func (s consulKind) targetAddr(l *loaded, members []*db.ClusterNode) (string, string) {
	if l.cfg.ConsulAddr != "" {
		return l.cfg.ConsulAddr, ""
	}
	base, ha := endpoint(l.dst, members, func(m *db.ClusterNode) bool { return consul.IsServer(m.Role) })
	if !ha && len(members) > 1 {
		return base, "Consul 集群未配置统一入口（public_api_url），远端直连地址回退为单台 Server 地址，存在单点故障"
	}
	return base, ""
}

func (s consulKind) drift(ctx context.Context, l *loaded, jwksURL, _ string) []string {
	var reasons []string
	wantSHA, shaErr := s.nomadSHA(ctx, l)
	if !l.NomadSideEnabled {
		reasons = append(reasons, "Nomad 侧 Consul 联动配置尚未下发，请重新应用联动")
	} else if shaErr == nil && l.NomadConfigSHA256 != wantSHA {
		reasons = append(reasons, "Consul 集群 CA、接入地址、Token 或节点同机拓扑已变更，Nomad 节点所持 consul-ca.crt / 65-consul.hcl 仍是旧配置")
	}
	if l.cfg.JWKSMode != "static" {
		if l.src.TLSEnabled && l.cfg.AppliedJWKSCASHA256 != "" && caSHA256(l.src.CACertPEM) != l.cfg.AppliedJWKSCASHA256 {
			reasons = append(reasons, "Nomad 集群 CA 证书已变更，Consul JWT Auth Method 中的 JWKSCACert 仍是旧证书")
		}
		if l.cfg.AppliedJWKSURL != "" && jwksURL != l.cfg.AppliedJWKSURL {
			reasons = append(reasons, "Nomad 集群 JWKS 访问地址已变更，Consul JWT Auth Method 配置需同步更新")
		}
	}
	return reasons
}

func (s consulKind) pushNomadCA(ctx context.Context, l *loaded, log func(string, ...any)) error {
	if err := s.writeAuth(ctx, l, log); err != nil {
		return fmt.Errorf("更新联动 %s 的 Consul JWT Auth 配置失败：%w", l.Name, err)
	}
	log("联动 %s：已将 Nomad CA 信任链写入 Consul JWT Auth Method", l.Name)
	return nil
}

// deleteRole removes the role's binding rule, ACL role and policy.
func (s consulKind) deleteRole(ctx context.Context, l *loaded, r *db.IntegrationRole) error {
	cc, err := s.Consul.AdminClient(ctx, l.TargetClusterID)
	if err != nil {
		return err
	}
	_, taskMethod := s.consulMethods(l)
	if rules, err := cc.ListBindingRules(ctx, taskMethod); err == nil {
		for _, br := range rules {
			if br.BindType == "role" && br.BindName == r.RoleName && strings.Contains(br.Description, ownerTag(l.ID)) {
				_ = cc.DeleteBindingRule(ctx, br.ID)
			}
		}
	}
	if err := cc.DeleteACLRoleByName(ctx, r.RoleName); err != nil && consul.StatusOf(err) != 404 {
		return fmt.Errorf("删除 Consul Role 失败：%w", err)
	}
	if err := cc.DeleteACLPolicyByName(ctx, r.PolicyName); err != nil && consul.StatusOf(err) != 404 {
		return fmt.Errorf("删除 Consul Policy 失败：%w", err)
	}
	return nil
}

func (s consulKind) jobExample(sp RoleSpec, opt JobExampleOptions) string {
	return ConsulJobExample(sp, opt)
}

// validateConsulRolePaths accepts KV prefixes, read-only (explicit) or
// read-write (templated).
func validateConsulRolePaths(in *RoleInput) error {
	if in.PolicyMode != "explicit" && in.PolicyMode != "templated" {
		return badRequest("policy_mode 需为 explicit（只读 KV）或 templated（读写 KV）")
	}
	if len(in.SecretPaths) == 0 && strings.TrimSpace(in.CustomPolicyHCL) == "" {
		return badRequest("Consul 工作负载 Role 至少需要配置一个 KV 前缀或自定义 HCL 规则")
	}
	for _, p := range in.SecretPaths {
		trimmed := strings.Trim(p, "/")
		if trimmed == "" || strings.Contains(p, "..") || strings.ContainsAny(trimmed, "\"\n") {
			return badRequest("Consul KV 前缀 %q 不合法", p)
		}
	}
	return nil
}
