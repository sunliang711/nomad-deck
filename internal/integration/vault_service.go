package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/vault"
)

// vaultKind is the Nomad -> Vault integration: a JWT auth mount with one
// role and policy per workload role, and a 60-vault.hcl fragment on the
// Nomad side.
type vaultKind struct{ *Service }

func (s vaultKind) targetAddr(l *loaded, members []*db.ClusterNode) (string, string) {
	if l.cfg.VaultAddr != "" {
		return l.cfg.VaultAddr, ""
	}
	base, ha := endpoint(l.dst, members, func(*db.ClusterNode) bool { return true })
	if !ha && len(members) > 1 {
		return base, "Vault 集群未配置统一入口（public_api_url），vault.address 回退为单台节点地址，存在单点故障"
	}
	return base, ""
}

func (s vaultKind) drift(ctx context.Context, l *loaded, jwksURL, vaultAddr string) []string {
	var reasons []string
	wantNomadSHA := NomadSHA256(s.vaultSide(l, vaultAddr), l.dst.CACertPEM)
	if !l.NomadSideEnabled {
		reasons = append(reasons, "Nomad 侧联动配置尚未下发，请重新应用联动")
	} else if l.NomadConfigSHA256 != wantNomadSHA {
		reasons = append(reasons, "Vault 集群 CA 证书或接入地址已变更，Nomad 节点所持 vault-ca.crt / 60-vault.hcl 仍是旧配置")
	}
	if l.cfg.JWKSMode != "static" {
		if l.src.TLSEnabled && l.cfg.AppliedJWKSCASHA256 != "" && caSHA256(l.src.CACertPEM) != l.cfg.AppliedJWKSCASHA256 {
			reasons = append(reasons, "Nomad 集群 CA 证书已变更，Vault JWT Auth 中的 jwks_ca_pem 仍是旧证书")
		}
		if l.cfg.AppliedJWKSURL != "" && jwksURL != l.cfg.AppliedJWKSURL {
			reasons = append(reasons, "Nomad 集群 JWKS 访问地址已变更，Vault JWT Auth 配置需同步更新")
		}
	}
	return reasons
}

func (s vaultKind) nomadFiles(ctx context.Context, l *loaded, m *db.ClusterNode, gen int, out map[string]string) error {
	_, vaultAddr, _, err := s.addresses(ctx, l)
	if err != nil {
		return err
	}
	caPath := nomad.GenerationDir(gen) + "/tls/vault-ca.crt"
	out["60-vault.hcl"] = RenderNomadVault(s.vaultSide(l, vaultAddr), m.Role, caPath)
	if l.dst.TLSEnabled {
		out["tls/vault-ca.crt"] = l.dst.CACertPEM
	}
	return nil
}

func (s vaultKind) nomadSHA(ctx context.Context, l *loaded) (string, error) {
	_, vaultAddr, _, err := s.addresses(ctx, l)
	if err != nil {
		return "", err
	}
	return NomadSHA256(s.vaultSide(l, vaultAddr), l.dst.CACertPEM), nil
}

func (s vaultKind) pushNomadCA(ctx context.Context, l *loaded, log func(string, ...any)) error {
	if err := s.writeAuth(ctx, l, log); err != nil {
		return fmt.Errorf("更新联动 %s 的 jwks_ca_pem 失败：%w", l.Name, err)
	}
	log("联动 %s：已将 Nomad CA 信任链写入 Vault jwks_ca_pem", l.Name)
	return nil
}

func (s vaultKind) plan(ctx context.Context, l *loaded) (*Plan, error) {
	p := &Plan{Errors: []string{}, Warnings: []string{}, AuthPath: l.AuthPath, Policies: map[string]string{},
		Roles: map[string]map[string]any{}}
	fail := func(format string, args ...any) { p.Errors = append(p.Errors, fmt.Sprintf(format, args...)) }
	jwksURL, vaultAddr, warns, err := s.addresses(ctx, l)
	if err != nil {
		return nil, err
	}
	p.JWKSURL, p.VaultAddress, p.Warnings = jwksURL, vaultAddr, append(p.Warnings, warns...)
	if l.src.InitState != db.InitInitialized {
		fail("Nomad 集群 %s 尚未完成部署", l.src.Name)
	}
	st := nomadSettings(l.src)
	if st.VerifyHTTPSClient && l.cfg.JWKSMode == "url" {
		fail("Nomad 集群开启了 verify_https_client，Vault 拉取 jwks_url 不支持客户端证书：请关闭 verify_https_client（或在 JWKS 路径前置受限只读代理并改用其地址），或切换为 static 公钥模式")
	}
	// Vault readiness and ownership.
	vstatus, health, err := s.Vault.SyncStatus(ctx, l.dst.ID)
	if err != nil {
		return nil, err
	}
	switch {
	case l.dst.InitState != db.InitInitialized:
		fail("Vault 集群 %s 尚未初始化", l.dst.Name)
	case health != "healthy":
		fail("Vault 集群状态为 %s，需全部节点已解封", health)
	}
	for _, n := range vstatus {
		if n.Reachable && n.Sealed {
			fail("Vault 节点 %s 处于密封状态", n.Name)
		}
	}
	accessor := "<mount_accessor>"
	if vc, err := s.Vault.AdminClient(ctx, l.dst.ID); err != nil {
		fail("Vault 运维 Token 不可用：%v", err)
	} else {
		if _, err := vc.LookupSelf(ctx); err != nil {
			fail("Vault 运维 Token 无效：%v", err)
		}
		mounts, err := vc.ListAuth(ctx)
		if err != nil {
			fail("读取 Vault Auth 挂载失败：%v", err)
		} else if mnt, ok := mounts[l.AuthPath+"/"]; ok {
			if mnt.Type != "jwt" || !strings.Contains(mnt.Description, ownerTag(l.ID)) {
				fail("Vault 上的 %s 已被其他用途占用（类型 %s，描述 %q），不能覆盖", l.AuthPath, mnt.Type, mnt.Description)
			}
			accessor, p.MountAccessor = mnt.Accessor, mnt.Accessor
		}
	}
	// JWKS reachability (from the control plane).
	if l.src.InitState == db.InitInitialized {
		if _, err := s.fetchJWKS(ctx, l, jwksURL); err != nil {
			fail("无法访问 Nomad JWKS 端点 %s：%v", jwksURL, err)
		}
	}
	p.AuthConfig = s.authConfigPreview(l, jwksURL)
	for _, r := range l.roles {
		sp := specOf(r)
		p.Policies[sp.Policy] = RenderPolicy(sp, accessor)
		p.Roles[sp.Name] = RenderRole(sp, l.cfg.Audience)
	}
	if len(l.roles) == 0 {
		p.Warnings = append(p.Warnings, "尚未添加工作负载 Role，Apply 只会建立 Auth 挂载与 Nomad 侧配置")
	}
	vs := s.vaultSide(l, vaultAddr)
	p.NomadServerHCL = RenderNomadVault(vs, nomad.RoleServer, "<generation>/tls/vault-ca.crt")
	p.NomadClientHCL = RenderNomadVault(vs, nomad.RoleClient, "<generation>/tls/vault-ca.crt")
	p.NomadConfigSHA256 = NomadSHA256(vs, l.dst.CACertPEM)
	p.Scope = "vault_only"
	if p.NomadConfigSHA256 != l.NomadConfigSHA256 || !l.NomadSideEnabled {
		p.Scope = "vault_and_nomad"
	}
	return p, nil
}

func (s vaultKind) apply(ctx context.Context, t *ops.Task, l *loaded, in ApplyInput) error {
	step, err := t.Step("Vault 侧：JWT Auth 挂载与配置", "")
	if err != nil {
		return err
	}
	var accessor string
	err = func() error {
		vc, err := s.Vault.AdminClient(ctx, l.dst.ID)
		if err != nil {
			return err
		}
		mounts, err := vc.ListAuth(ctx)
		if err != nil {
			return err
		}
		mnt, ok := mounts[l.AuthPath+"/"]
		if !ok {
			if err := vc.EnableAuth(ctx, l.AuthPath, "jwt", ownerTag(l.ID)); err != nil {
				return fmt.Errorf("启用 JWT Auth 挂载失败：%w", err)
			}
			step.Logf("已启用 JWT Auth 挂载 %s", l.AuthPath)
			if mounts, err = vc.ListAuth(ctx); err != nil {
				return err
			}
			mnt = mounts[l.AuthPath+"/"]
		} else if mnt.Type != "jwt" || !strings.Contains(mnt.Description, ownerTag(l.ID)) {
			return conflict("auth_path_taken", "Vault 上的 %s 已被其他用途占用", l.AuthPath)
		}
		accessor = mnt.Accessor
		if err := s.writeAuth(ctx, l, step.Logf); err != nil {
			return fmt.Errorf("写入 JWT Auth 配置失败：%w", err)
		}
		step.Logf("JWT Auth 配置已写入（%s）", l.cfg.JWKSMode)
		return nil
	}()
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	if len(l.roles) > 0 {
		step, err = t.Step("Vault 侧：工作负载 Role 与 Policy", "")
		if err != nil {
			return err
		}
		err = func() error {
			vc, err := s.Vault.AdminClient(ctx, l.dst.ID)
			if err != nil {
				return err
			}
			for _, r := range l.roles {
				sp := specOf(r)
				if err := vc.PutPolicy(ctx, sp.Policy, RenderPolicy(sp, accessor)); err != nil {
					_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "failed", s.DB.Now())
					return fmt.Errorf("写入 Policy %s 失败：%w", sp.Policy, err)
				}
				if err := vc.Request(ctx, http.MethodPost, "auth/"+l.AuthPath+"/role/"+sp.Name, RenderRole(sp, l.cfg.Audience), nil); err != nil {
					_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "failed", s.DB.Now())
					return fmt.Errorf("写入 Role %s 失败：%w", sp.Name, err)
				}
				_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "applied", s.DB.Now())
				step.Logf("Role %s（%s，bound_claims %v）与 Policy %s 已写入", sp.Name, sp.Mode, sp.BoundClaims, sp.Policy)
			}
			return nil
		}()
		step.Finish(err, nil)
		if err != nil {
			return err
		}
	}
	_, vaultAddr, _, err := s.addresses(ctx, l)
	if err != nil {
		return err
	}
	sha := NomadSHA256(s.vaultSide(l, vaultAddr), l.dst.CACertPEM)
	if sha != l.NomadConfigSHA256 || !l.NomadSideEnabled {
		l.NomadSideEnabled = true
		l.Status = "failed" // until the rollout completes
		if err := db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now()); err != nil {
			return err
		}
		if err := s.Nomad.Rollout(ctx, t, l.src.ID, "下发 Vault 联动配置", in.ConfirmSingle); err != nil {
			return err
		}
		l.NomadConfigSHA256 = sha
	} else {
		step, _ := t.Step("Nomad 侧配置未变化，不重启任何 Nomad 节点", "")
		if step != nil {
			step.Finish(nil, nil)
		}
	}
	l.Status, l.LastAppliedAt = "applied", s.DB.Now()
	return db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
}

// teardown rolls the Nomad side out first, then removes the policies and
// the owned JWT mount (its roles go with it) from Vault.
func (s vaultKind) teardown(ctx context.Context, t *ops.Task, l *loaded, in ApplyInput) error {
	if l.NomadSideEnabled {
		l.NomadSideEnabled = false
		if err := db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now()); err != nil {
			return err
		}
		if err := s.Nomad.Rollout(ctx, t, l.src.ID, "移除 Vault 联动配置", in.ConfirmSingle); err != nil {
			l.NomadSideEnabled = true
			_ = db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
			return err
		}
	}
	step, err := t.Step("Vault 侧：移除 Role、Policy 与 JWT Auth 挂载", "")
	if err != nil {
		return err
	}
	err = func() error {
		vc, err := s.Vault.AdminClient(ctx, l.dst.ID)
		if err != nil {
			return err
		}
		for _, r := range l.roles {
			if err := vc.DeletePolicy(ctx, r.PolicyName); err != nil && vault.StatusOf(err) != 404 {
				return err
			}
		}
		mounts, err := vc.ListAuth(ctx)
		if err != nil {
			return err
		}
		if mnt, ok := mounts[l.AuthPath+"/"]; ok && strings.Contains(mnt.Description, ownerTag(l.ID)) {
			if err := vc.DisableAuth(ctx, l.AuthPath); err != nil {
				return err
			}
			step.Logf("已禁用 JWT Auth 挂载 %s（其下 Role 一并删除）", l.AuthPath)
		}
		return nil
	}()
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	return db.DeleteIntegration(ctx, s.DB.Writer, l.ID)
}

// deleteRole removes the role and its policy from Vault.
func (s vaultKind) deleteRole(ctx context.Context, l *loaded, r *db.IntegrationRole) error {
	vc, err := s.Vault.AdminClient(ctx, l.TargetClusterID)
	if err != nil {
		return err
	}
	if err := vc.Request(ctx, http.MethodDelete, "auth/"+l.AuthPath+"/role/"+r.RoleName, nil, nil); err != nil && vault.StatusOf(err) != 404 {
		return fmt.Errorf("删除 Vault Role 失败：%w", err)
	}
	if err := vc.DeletePolicy(ctx, r.PolicyName); err != nil && vault.StatusOf(err) != 404 {
		return fmt.Errorf("删除 Vault Policy 失败：%w", err)
	}
	return nil
}

// validateVaultRolePaths accepts explicit KV paths or templated KV mounts.
func validateVaultRolePaths(in *RoleInput) error {
	switch in.PolicyMode {
	case "explicit":
		if len(in.SecretPaths) == 0 && strings.TrimSpace(in.CustomPolicyHCL) == "" {
			return badRequest("explicit 模式至少需要一个密钥路径（格式 <KV 挂载>/<路径>）")
		}
		for _, p := range in.SecretPaths {
			if !reKVPath.MatchString(strings.Trim(p, "/")) || strings.Contains(p, "..") {
				return badRequest("密钥路径 %q 不合法（格式 <KV 挂载>/<路径>）", p)
			}
		}
	case "templated":
		for _, m := range in.SecretPaths {
			if !reKVMount.MatchString(strings.Trim(m, "/")) {
				return badRequest("templated 模式的 KV 挂载 %q 不合法", m)
			}
		}
	default:
		return badRequest("policy_mode 需为 explicit 或 templated")
	}
	return nil
}

func (s vaultKind) jobExample(sp RoleSpec, opt JobExampleOptions) string {
	return JobExampleWithOptions(sp, opt)
}

func (s *Service) vaultSide(l *loaded, vaultAddr string) VaultSide {
	return VaultSide{Address: vaultAddr, AuthPath: l.AuthPath, Audience: l.cfg.Audience, TTL: l.cfg.IdentityTTL, HasCA: l.dst.TLSEnabled}
}

// onVaultCA rolls the new Vault CA bundle out to the Nomad clusters that
// trust it, and waits for the rollout so Vault only moves its certificates
// once every Nomad node trusts the new CA.
func (s *Service) onVaultCA(ctx context.Context, clusterID string, log func(string, ...any)) error {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, i := range is {
		if i.TargetClusterID != clusterID || !i.NomadSideEnabled {
			continue
		}
		locks, err := s.Nomad.RolloutLocks(ctx, i.SourceClusterID)
		if err != nil {
			return err
		}
		src := i.SourceClusterID
		task, err := s.Ops.Submit(ctx, ops.Spec{Action: "integration.vault_ca_rollout", TargetType: "cluster", TargetID: src,
			Locks: locks, TriggeredBy: "system:vault-ca-rotation", Params: map[string]any{"integration": i.Name},
			Run: func(ctx context.Context, t *ops.Task) error {
				// Nomad must trust the new Vault CA before Vault moves to it;
				// a single-server cluster restarts briefly for that.
				return s.Nomad.Rollout(ctx, t, src, "下发新的 Vault CA", true)
			}})
		if err != nil {
			return err
		}
		log("联动 %s：已提交 Nomad 侧 vault-ca.crt 滚动下发任务 %s（单 Server 集群会短暂中断），等待完成", i.Name, task.ID)
		if err := s.waitTask(ctx, task.ID); err != nil {
			if ctx.Err() != nil {
				s.Ops.Cancel(task.ID)
			}
			return fmt.Errorf("联动 %s 的 Nomad 侧 Vault CA 下发失败：%w", i.Name, err)
		}
		if err := s.markNomadSHA(ctx, i.ID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) authConfigPreview(l *loaded, jwksURL string) map[string]any {
	cfg := map[string]any{"jwt_supported_algs": []string{"RS256", "EdDSA"}}
	if l.cfg.DefaultRole != "" {
		cfg["default_role"] = l.cfg.DefaultRole
	}
	if l.cfg.JWKSMode == "static" {
		cfg["jwt_validation_pubkeys"] = fmt.Sprintf("<%d 个从 Nomad JWKS 同步的公钥>", len(l.cfg.StaticKeys))
	} else {
		cfg["jwks_url"] = jwksURL
		if l.src.TLSEnabled {
			cfg["jwks_ca_pem"] = "<Nomad 集群 CA 信任链>"
		}
	}
	return cfg
}

// writeAuth writes the JWT auth configuration (jwks_url with the
// Nomad CA, or static public keys merged with the previously published
// ones so tokens signed by a retiring key stay valid until they expire).
func (s vaultKind) writeAuth(ctx context.Context, l *loaded, log func(string, ...any)) error {
	vc, err := s.Vault.AdminClient(ctx, l.dst.ID)
	if err != nil {
		return err
	}
	jwksURL, _, _, err := s.addresses(ctx, l)
	if err != nil {
		return err
	}
	cfg := map[string]any{"jwt_supported_algs": []string{"RS256", "EdDSA"}, "default_role": l.cfg.DefaultRole}
	if l.cfg.JWKSMode == "static" {
		pems, err := s.resolveStaticPubKeys(ctx, l, jwksURL)
		if err != nil {
			return err
		}
		cfg["jwt_validation_pubkeys"] = pems
		log("已同步 %d 个 Nomad 签名公钥（含保留中的退休公钥）", len(pems))
	} else {
		cfg["jwks_url"] = jwksURL
		if l.src.TLSEnabled {
			cfg["jwks_ca_pem"] = l.src.CACertPEM
		}
	}
	if err := vc.Request(ctx, http.MethodPost, "auth/"+l.AuthPath+"/config", cfg, nil); err != nil {
		return err
	}
	wantCA := ""
	if l.src.TLSEnabled && l.cfg.JWKSMode != "static" {
		wantCA = caSHA256(l.src.CACertPEM)
	}
	if l.cfg.AppliedJWKSURL != jwksURL || l.cfg.AppliedJWKSCASHA256 != wantCA {
		l.cfg.AppliedJWKSURL = jwksURL
		l.cfg.AppliedJWKSCASHA256 = wantCA
		b, _ := json.Marshal(l.cfg)
		l.ConfigJSON = string(b)
		return db.UpdateIntegrationConfig(ctx, s.DB.Writer, l.Integration, s.DB.Now())
	}
	return nil
}
