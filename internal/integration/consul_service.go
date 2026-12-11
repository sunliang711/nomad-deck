package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/ops"
)

func (s *Service) defaultConsulMethods(srcName, authPath string) (svcMethod, taskMethod string) {
	base := authPath
	if base == "" {
		base = "nomad-consul-" + authSlug(srcName)
	}
	svcMethod = base + "-service"
	taskMethod = base + "-task"
	if len(svcMethod) > 128 {
		svcMethod = strings.TrimRight(svcMethod[:128], "-_")
	}
	if len(taskMethod) > 128 {
		taskMethod = strings.TrimRight(taskMethod[:128], "-_")
	}
	return svcMethod, taskMethod
}

func (s *Service) consulMethods(l *loaded) (svcMethod, taskMethod string) {
	defSvc, defTask := s.defaultConsulMethods(l.src.Name, l.AuthPath)
	svcMethod = l.cfg.ServiceAuthMethod
	if svcMethod == "" {
		svcMethod = defSvc
	}
	taskMethod = l.cfg.TaskAuthMethod
	if taskMethod == "" {
		taskMethod = defTask
	}
	return svcMethod, taskMethod
}

func (s *Service) consulRemoteAddr(ctx context.Context, l *loaded) (string, error) {
	if l.cfg.ConsulAddr != "" {
		u, err := url.Parse(l.cfg.ConsulAddr)
		if err == nil && u.Host != "" {
			return u.Host, nil
		}
		return l.cfg.ConsulAddr, nil
	}
	if s.Consul != nil {
		addr, _, err := s.Consul.APIAddrForIntegration(ctx, l.dst.ID)
		if err == nil && addr != "" {
			return addr, nil
		}
	}
	if l.dst.PublicAPIURL != "" {
		if u, err := url.Parse(l.dst.PublicAPIURL); err == nil && u.Host != "" {
			return u.Host, nil
		}
	}
	ms, err := db.ListClusterNodes(ctx, s.DB.Reader, l.dst.ID)
	if err != nil {
		return "", err
	}
	cst := consul.ParseSettings(l.dst.ConfigJSON)
	for _, m := range ms {
		if m.Role == consul.RoleServer && m.InstallState != "removing" {
			if m.APIAddr != "" {
				if u, err := url.Parse(m.APIAddr); err == nil && u.Host != "" {
					return u.Host, nil
				}
			}
			if m.ClusterHost() != "" {
				return fmt.Sprintf("%s:%d", m.ClusterHost(), cst.ActiveAPIPort(l.dst.TLSEnabled)), nil
			}
		}
	}
	return "", conflict("no_consul_endpoint", "Consul 集群尚未有可用的 Server 接入地址")
}

type consulTopology struct {
	remoteAddr    string
	settings      consul.Settings
	colocatedHost map[string]bool // node_id -> has active Consul member
}

func (s *Service) loadConsulTopology(ctx context.Context, l *loaded) (*consulTopology, error) {
	addr, err := s.consulRemoteAddr(ctx, l)
	if err != nil {
		return nil, err
	}
	cm, err := db.ListClusterNodes(ctx, s.DB.Reader, l.dst.ID)
	if err != nil {
		return nil, err
	}
	colocated := make(map[string]bool, len(cm))
	for _, m := range cm {
		if m.InstallState == "installed" {
			colocated[m.NodeID] = true
		}
	}
	return &consulTopology{
		remoteAddr:    addr,
		settings:      consul.ParseSettings(l.dst.ConfigJSON),
		colocatedHost: colocated,
	}, nil
}

func (s *Service) consulSideForMember(l *loaded, topo *consulTopology, nodeID, role string, gen int, srvTok, cliTok string) (ConsulSide, bool) {
	colocated := l.cfg.ConsulConnectMode() != "remote_only" && topo.colocatedHost[nodeID]
	addr := topo.remoteAddr
	grpcAddr := ""
	if colocated {
		addr = fmt.Sprintf("127.0.0.1:%d", topo.settings.ActiveAPIPort(l.dst.TLSEnabled))
		if topo.settings.ConnectEnabled() {
			grpcAddr = fmt.Sprintf("127.0.0.1:%d", topo.settings.ActiveGRPCPort(l.dst.TLSEnabled))
		}
	}
	svcMethod, taskMethod := s.consulMethods(l)
	caPath := nomad.GenerationDir(gen) + "/tls/consul-ca.crt"
	if gen < 0 {
		caPath = "<generation>/tls/consul-ca.crt"
	}
	tok := cliTok
	if nomad.IsServer(role) {
		tok = srvTok
	}
	base := ConsulSide{
		Address:           addr,
		SSL:               l.dst.TLSEnabled,
		VerifySSL:         l.dst.TLSEnabled,
		CAPath:            caPath,
		ServiceAuthMethod: svcMethod,
		TaskAuthMethod:    taskMethod,
		Audience:          l.cfg.Audience,
		IdentityTTL:       l.cfg.IdentityTTL,
	}
	return ConsulSideForMember(base, role, l.dst.TLSEnabled, grpcAddr, tok), colocated
}

func (s *Service) decryptConsulTokens(l *loaded) (srvTok, cliTok string) {
	if s.Keys == nil {
		return "", ""
	}
	if l.cfg.ConsulServerTokenEncrypted != "" {
		srvTok, _ = s.Keys.DecryptString(l.cfg.ConsulServerTokenEncrypted, db.IntegrationConsulServerTokenAAD(l.ID))
	}
	if l.cfg.ConsulClientTokenEncrypted != "" {
		cliTok, _ = s.Keys.DecryptString(l.cfg.ConsulClientTokenEncrypted, db.IntegrationConsulClientTokenAAD(l.ID))
	}
	return srvTok, cliTok
}

func (s *Service) extraFilesForConsul(ctx context.Context, l *loaded, m *db.ClusterNode, gen int, out map[string]string) error {
	topo, err := s.loadConsulTopology(ctx, l)
	if err != nil {
		return err
	}
	srvTok, cliTok := s.decryptConsulTokens(l)
	cs, _ := s.consulSideForMember(l, topo, m.NodeID, m.Role, gen, srvTok, cliTok)
	out["65-consul.hcl"] = RenderNomadConsul(cs, m.Role)
	if l.dst.TLSEnabled && strings.TrimSpace(l.dst.CACertPEM) != "" {
		out["tls/consul-ca.crt"] = l.dst.CACertPEM
	}
	return nil
}

func (s *Service) nomadConsulClusterSHA(ctx context.Context, l *loaded) (string, error) {
	topo, err := s.loadConsulTopology(ctx, l)
	if err != nil {
		return "", err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, l.src.ID)
	if err != nil {
		return "", err
	}
	srvTok, cliTok := s.decryptConsulTokens(l)
	entries := make([]string, 0, len(members))
	for _, m := range members {
		if m.InstallState == "removing" {
			continue
		}
		cs, _ := s.consulSideForMember(l, topo, m.NodeID, m.Role, -1, srvTok, cliTok)
		entries = append(entries, m.NodeID+":"+RenderNomadConsul(cs, m.Role))
	}
	return NomadConsulSHA256(entries, l.dst.CACertPEM), nil
}

func (s *Service) onConsulCA(ctx context.Context, clusterID string, log func(string, ...any)) error {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, i := range is {
		if i.Type != TypeNomadConsul || i.TargetClusterID != clusterID || !i.NomadSideEnabled {
			continue
		}
		locks, err := s.Nomad.RolloutLocks(ctx, i.SourceClusterID)
		if err != nil {
			return err
		}
		src := i.SourceClusterID
		task, err := s.Ops.Submit(ctx, ops.Spec{
			Action: "integration.consul_ca_rollout", TargetType: "cluster", TargetID: src,
			Locks: locks, TriggeredBy: "system:consul-ca-rotation", Params: map[string]any{"integration": i.Name},
			Run: func(ctx context.Context, t *ops.Task) error {
				return s.Nomad.Rollout(ctx, t, src, "下发新的 Consul CA", true)
			},
		})
		if err != nil {
			return err
		}
		log("联动 %s：已提交 Nomad 侧 consul-ca.crt 滚动下发任务 %s，等待完成", i.Name, task.ID)
		if err := s.waitTask(ctx, task.ID); err != nil {
			if ctx.Err() != nil {
				s.Ops.Cancel(task.ID)
			}
			return fmt.Errorf("联动 %s 的 Nomad 侧 Consul CA 下发失败：%w", i.Name, err)
		}
		if err := s.markNomadSHA(ctx, i.ID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) checkConsulAuthOwnership(ctx context.Context, cc *consul.Client, integrationID, method string) error {
	m, err := cc.GetAuthMethod(ctx, method)
	if err != nil {
		if consul.StatusOf(err) == http.StatusNotFound {
			return nil
		}
		return err
	}
	if m.Type != "jwt" || !strings.Contains(m.Description, ownerTag(integrationID)) {
		return fmt.Errorf("Consul 上的 Auth Method %q 已被其他用途占用（类型 %s，描述 %q），不能覆盖", method, m.Type, m.Description)
	}
	return nil
}

func (s *Service) planConsul(ctx context.Context, l *loaded) (*Plan, error) {
	svcMethod, taskMethod := s.consulMethods(l)
	p := &Plan{
		Errors:            []string{},
		Warnings:          []string{},
		AuthPath:          l.AuthPath,
		ServiceAuthMethod: svcMethod,
		TaskAuthMethod:    taskMethod,
		Policies:          map[string]string{},
		Roles:             map[string]map[string]any{},
	}
	fail := func(format string, args ...any) { p.Errors = append(p.Errors, fmt.Sprintf(format, args...)) }

	jwksURL, _, warns, err := s.addresses(ctx, l)
	if err != nil {
		return nil, err
	}
	p.JWKSURL = jwksURL
	p.Warnings = append(p.Warnings, warns...)

	topo, err := s.loadConsulTopology(ctx, l)
	if err != nil {
		fail("%s", err.Error())
	} else {
		p.ConsulAddress = topo.remoteAddr
	}
	if l.src.InitState != db.InitInitialized {
		fail("Nomad 集群 %s 尚未完成部署", l.src.Name)
	}
	nst := nomadSettings(l.src)
	if nst.VerifyHTTPSClient && l.cfg.JWKSMode == "url" {
		fail("Nomad 集群开启了 verify_https_client，Consul 拉取 jwks_url 不支持客户端证书：请关闭 verify_https_client 或切换为 static 公钥模式")
	}

	cst := consul.ParseSettings(l.dst.ConfigJSON)
	if cst.VerifyHTTPSClient {
		fail("Consul 集群开启了 verify_https_client，当前不支持为 Nomad 自动签发 mTLS 客户端证书，请关闭 verify_https_client")
	}
	if l.dst.InitState != db.InitInitialized {
		fail("Consul 集群 %s 尚未完成初始化", l.dst.Name)
	} else if s.Consul != nil {
		rep, err := s.Consul.StatusDetail(ctx, l.dst.ID)
		if err != nil {
			return nil, err
		}
		if rep.HealthStatus != "healthy" {
			fail("Consul 集群当前健康状态为 %s（%s）", rep.HealthStatus, strings.Join(rep.HealthReasons, "；"))
		}
	}

	var cc *consul.Client
	if s.Consul != nil {
		c, err := s.Consul.AdminClient(ctx, l.dst.ID)
		if err != nil {
			fail("Consul Management Token 不可用：%v", err)
		} else {
			cc = c
			if _, err := cc.ACLTokenSelf(ctx); err != nil {
				fail("Consul Management Token 验证失败：%v", err)
			}
			for _, mName := range []string{svcMethod, taskMethod} {
				if err := s.checkConsulAuthOwnership(ctx, cc, l.ID, mName); err != nil {
					fail("%s", err.Error())
				}
			}
			if cst.ConnectEnabled() {
				if roots, err := cc.GetConnectCARoots(ctx); err != nil || roots == nil || len(roots.Roots) == 0 {
					fail("Consul Connect CA 尚未就绪：%v", err)
				}
			}
		}
	}

	if l.src.InitState == db.InitInitialized && s.Nomad != nil {
		if _, err := s.fetchJWKS(ctx, l, jwksURL); err != nil {
			fail("无法访问 Nomad JWKS 端点 %s：%v", jwksURL, err)
		}
	}
	_ = cc

	// Inspect Nomad-Consul co-location vs remote-only coverage (Option A).
	nomadMembers, err := db.ListClusterNodes(ctx, s.DB.Reader, l.src.ID)
	if err == nil && topo != nil {
		var colocatedClients, remoteClients int
		for _, m := range nomadMembers {
			if m.InstallState == "removing" {
				continue
			}
			_, col := s.consulSideForMember(l, topo, m.NodeID, m.Role, -1, "", "")
			if col {
				p.ColocatedNomadNodes++
				if nomad.IsClient(m.Role) {
					colocatedClients++
				}
			} else {
				p.RemoteNomadNodes++
				if nomad.IsClient(m.Role) {
					remoteClients++
				}
			}
		}
		if cst.ConnectEnabled() && colocatedClients == 0 && (colocatedClients+remoteClients) > 0 {
			p.Warnings = append(p.Warnings, "当前没有任何 Nomad Client 节点同机部署 Consul Agent，全部为远端直连（可正常服务注册与 KV/DNS 联动，但无法运行 Consul Connect Envoy Sidecar）")
		} else if cst.ConnectEnabled() && remoteClients > 0 {
			p.Warnings = append(p.Warnings, fmt.Sprintf("有 %d 台 Nomad Client 未同机部署 Consul（仅支持远端直连），需要 Consul Connect 的作业将自动受限于 %d 台同机节点", remoteClients, colocatedClients))
		}
	}

	var keys []string
	if l.cfg.JWKSMode == "static" {
		keys = []string{"<由 Apply 从 Nomad JWKS 拉取并写入>"}
	}
	p.AuthConfig = map[string]any{
		"service_auth_method": svcMethod,
		"task_auth_method":    taskMethod,
		"jwt_config":          RenderConsulAuthMethodConfig(jwksURL, l.src.CACertPEM, keys, l.cfg.JWKSMode, l.cfg.Audience),
		"service_binding_rule": map[string]any{
			"auth_method": svcMethod,
			"selector":    `"nomad_service" in value`,
			"bind_type":   "service",
			"bind_name":   "${value.nomad_service}",
		},
	}

	p.Policies[NomadServerConsulPolicyName(l.ID)] = RenderNomadServerConsulPolicy()
	p.Policies[NomadClientConsulPolicyName(l.ID)] = RenderNomadClientConsulPolicy()
	for _, r := range l.roles {
		sp := specOf(r)
		p.Policies[sp.Policy] = RenderConsulTaskPolicy(sp)
		p.Roles[sp.Name] = map[string]any{
			"role":        sp.Name,
			"policy":      sp.Policy,
			"auth_method": taskMethod,
			"selector":    RenderConsulBindingSelector(sp.BoundClaims),
			"bind_type":   "role",
		}
	}
	if len(l.roles) == 0 {
		p.Warnings = append(p.Warnings, "尚未添加工作负载 Role，Apply 将先配置 Nomad 基础 Token、JWT Auth Method 与服务自动绑定规则")
	}

	if topo != nil {
		srvBase := ConsulSide{
			Address:           topo.remoteAddr,
			SSL:               l.dst.TLSEnabled,
			VerifySSL:         l.dst.TLSEnabled,
			CAPath:            "<generation>/tls/consul-ca.crt",
			Token:             "<nomad-server-consul-token>",
			ServiceAuthMethod: svcMethod,
			TaskAuthMethod:    taskMethod,
			Audience:          l.cfg.Audience,
			IdentityTTL:       l.cfg.IdentityTTL,
			ServerAutoJoin:    true,
		}
		cliAddr := topo.remoteAddr
		cliGRPC := ""
		if p.ColocatedNomadNodes > 0 && l.cfg.ConsulConnectMode() != "remote_only" {
			cliAddr = fmt.Sprintf("127.0.0.1:%d", cst.ActiveAPIPort(l.dst.TLSEnabled))
			if cst.ConnectEnabled() {
				cliGRPC = fmt.Sprintf("127.0.0.1:%d", cst.ActiveGRPCPort(l.dst.TLSEnabled))
			}
		}
		cliBase := ConsulSide{
			Address:        cliAddr,
			GRPCAddress:    cliGRPC,
			GRPCTLS:        l.dst.TLSEnabled && cliGRPC != "",
			SSL:            l.dst.TLSEnabled,
			VerifySSL:      l.dst.TLSEnabled,
			CAPath:         "<generation>/tls/consul-ca.crt",
			Token:          "<nomad-client-consul-token>",
			ClientAutoJoin: true,
		}
		p.NomadServerHCL = RenderNomadConsul(srvBase, nomad.RoleServer)
		p.NomadClientHCL = RenderNomadConsul(cliBase, nomad.RoleClient)
	}

	sha, err := s.nomadConsulClusterSHA(ctx, l)
	if err == nil {
		p.NomadConfigSHA256 = sha
	}
	p.Scope = "consul_only"
	if p.NomadConfigSHA256 != l.NomadConfigSHA256 || !l.NomadSideEnabled {
		p.Scope = "consul_and_nomad"
	}
	return p, nil
}

func (s *Service) ensureConsulAgentTokens(ctx context.Context, cc *consul.Client, l *loaded, log func(string, ...any)) error {
	if _, err := cc.PutACLPolicy(ctx, consul.ACLPolicy{
		Name:        NomadServerConsulPolicyName(l.ID),
		Description: ownerTag(l.ID) + " (Nomad Server agent token)",
		Rules:       RenderNomadServerConsulPolicy(),
	}); err != nil {
		return fmt.Errorf("写入 Nomad Server Consul Policy 失败：%w", err)
	}
	if _, err := cc.PutACLPolicy(ctx, consul.ACLPolicy{
		Name:        NomadClientConsulPolicyName(l.ID),
		Description: ownerTag(l.ID) + " (Nomad Client agent token)",
		Rules:       RenderNomadClientConsulPolicy(),
	}); err != nil {
		return fmt.Errorf("写入 Nomad Client Consul Policy 失败：%w", err)
	}

	existing := map[string]bool{}
	if toks, err := cc.ListACLTokens(ctx); err == nil {
		for _, tok := range toks {
			existing[tok.AccessorID] = true
		}
	}
	changed := false
	if l.cfg.ConsulServerTokenAccessor == "" || !existing[l.cfg.ConsulServerTokenAccessor] || l.cfg.ConsulServerTokenEncrypted == "" {
		tok, err := cc.CreateACLToken(ctx, consul.ACLToken{
			Description: ownerTag(l.ID) + " Nomad Server Token",
			Policies:    []consul.ACLPolicyLink{{Name: NomadServerConsulPolicyName(l.ID)}},
		})
		if err != nil {
			return fmt.Errorf("创建 Nomad Server Consul Token 失败：%w", err)
		}
		enc, err := s.Keys.EncryptString(tok.SecretID, db.IntegrationConsulServerTokenAAD(l.ID))
		if err != nil {
			return err
		}
		l.cfg.ConsulServerTokenAccessor, l.cfg.ConsulServerTokenEncrypted = tok.AccessorID, enc
		changed = true
		log("已签发 Nomad Server Consul ACL Token (%s)", tok.AccessorID)
	}
	if l.cfg.ConsulClientTokenAccessor == "" || !existing[l.cfg.ConsulClientTokenAccessor] || l.cfg.ConsulClientTokenEncrypted == "" {
		tok, err := cc.CreateACLToken(ctx, consul.ACLToken{
			Description: ownerTag(l.ID) + " Nomad Client Token",
			Policies:    []consul.ACLPolicyLink{{Name: NomadClientConsulPolicyName(l.ID)}},
		})
		if err != nil {
			return fmt.Errorf("创建 Nomad Client Consul Token 失败：%w", err)
		}
		enc, err := s.Keys.EncryptString(tok.SecretID, db.IntegrationConsulClientTokenAAD(l.ID))
		if err != nil {
			return err
		}
		l.cfg.ConsulClientTokenAccessor, l.cfg.ConsulClientTokenEncrypted = tok.AccessorID, enc
		changed = true
		log("已签发 Nomad Client Consul ACL Token (%s)", tok.AccessorID)
	}
	if changed {
		b, _ := json.Marshal(l.cfg)
		l.ConfigJSON = string(b)
		return db.UpdateIntegrationConfig(ctx, s.DB.Writer, l.Integration, s.DB.Now())
	}
	return nil
}

func (s *Service) writeConsulAuthMethods(ctx context.Context, l *loaded, log func(string, ...any)) error {
	cc, err := s.Consul.AdminClient(ctx, l.dst.ID)
	if err != nil {
		return err
	}
	jwksURL, _, _, err := s.addresses(ctx, l)
	if err != nil {
		return err
	}
	var pubKeys []string
	if l.cfg.JWKSMode == "static" {
		pems, err := s.resolveStaticPubKeys(ctx, l, jwksURL)
		if err != nil {
			return err
		}
		pubKeys = pems
		log("已同步 %d 个 Nomad 签名公钥至 Consul JWT Auth Method", len(pems))
	}
	methodCfg := RenderConsulAuthMethodConfig(jwksURL, l.src.CACertPEM, pubKeys, l.cfg.JWKSMode, l.cfg.Audience)
	svcMethod, taskMethod := s.consulMethods(l)

	methods := []struct {
		name string
		role string
	}{
		{svcMethod, "service workload identity"},
		{taskMethod, "task workload identity"},
	}
	// If service_auth_method == task_auth_method, write once.
	seen := map[string]bool{}
	for _, m := range methods {
		if seen[m.name] {
			continue
		}
		seen[m.name] = true
		if err := s.checkConsulAuthOwnership(ctx, cc, l.ID, m.name); err != nil {
			return err
		}
		if _, err := cc.PutAuthMethod(ctx, consul.AuthMethod{
			Name:        m.name,
			Type:        "jwt",
			Description: ownerTag(l.ID) + " (" + m.role + ")",
			Config:      methodCfg,
		}); err != nil {
			return fmt.Errorf("写入 Consul Auth Method %s 失败：%w", m.name, err)
		}
	}

	// Ensure automatic Nomad service -> Consul service BindingRule exists on service_auth_method.
	rules, err := cc.ListBindingRules(ctx, svcMethod)
	if err != nil {
		return fmt.Errorf("查询 Consul BindingRule 失败：%w", err)
	}
	const svcSelector = `"nomad_service" in value`
	svcRuleID := ""
	for _, br := range rules {
		if br.BindType == "service" && br.Selector == svcSelector {
			svcRuleID = br.ID
			break
		}
	}
	if _, err := cc.PutBindingRule(ctx, consul.BindingRule{
		ID:          svcRuleID,
		Description: ownerTag(l.ID) + " Nomad services auto-binding",
		AuthMethod:  svcMethod,
		Selector:    svcSelector,
		BindType:    "service",
		BindName:    "${value.nomad_service}",
	}); err != nil {
		return fmt.Errorf("写入 Nomad Service BindingRule 失败：%w", err)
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

func (s *Service) runApplyConsul(ctx context.Context, t *ops.Task, l *loaded, in ApplyInput) error {
	step, err := t.Step("Consul 侧：Agent Token 与 JWT Auth Method", "")
	if err != nil {
		return err
	}
	err = func() error {
		cc, err := s.Consul.AdminClient(ctx, l.dst.ID)
		if err != nil {
			return err
		}
		if err := s.ensureConsulAgentTokens(ctx, cc, l, step.Logf); err != nil {
			return err
		}
		if err := s.writeConsulAuthMethods(ctx, l, step.Logf); err != nil {
			return err
		}
		svcMethod, taskMethod := s.consulMethods(l)
		step.Logf("Consul JWT Auth Method（%s / %s）及服务绑定规则已就绪", svcMethod, taskMethod)
		return nil
	}()
	step.Finish(err, nil)
	if err != nil {
		return err
	}

	if len(l.roles) > 0 {
		step, err = t.Step("Consul 侧：工作负载 Role、Policy 与 BindingRule", "")
		if err != nil {
			return err
		}
		err = func() error {
			cc, err := s.Consul.AdminClient(ctx, l.dst.ID)
			if err != nil {
				return err
			}
			_, taskMethod := s.consulMethods(l)
			existingRules, err := cc.ListBindingRules(ctx, taskMethod)
			if err != nil {
				return err
			}
			ruleByRole := map[string]string{}
			for _, br := range existingRules {
				if br.BindType == "role" && strings.Contains(br.Description, ownerTag(l.ID)) {
					ruleByRole[br.BindName] = br.ID
				}
			}
			for _, r := range l.roles {
				sp := specOf(r)
				if _, err := cc.PutACLPolicy(ctx, consul.ACLPolicy{
					Name:        sp.Policy,
					Description: ownerTag(l.ID),
					Rules:       RenderConsulTaskPolicy(sp),
				}); err != nil {
					_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "failed", s.DB.Now())
					return fmt.Errorf("写入 Consul Policy %s 失败：%w", sp.Policy, err)
				}
				if _, err := cc.PutACLRole(ctx, consul.ACLRole{
					Name:        sp.Name,
					Description: ownerTag(l.ID),
					Policies:    []consul.ACLPolicyLink{{Name: sp.Policy}},
				}); err != nil {
					_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "failed", s.DB.Now())
					return fmt.Errorf("写入 Consul Role %s 失败：%w", sp.Name, err)
				}
				sel := RenderConsulBindingSelector(sp.BoundClaims)
				if _, err := cc.PutBindingRule(ctx, consul.BindingRule{
					ID:          ruleByRole[sp.Name],
					Description: ownerTag(l.ID),
					AuthMethod:  taskMethod,
					Selector:    sel,
					BindType:    "role",
					BindName:    sp.Name,
				}); err != nil {
					_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "failed", s.DB.Now())
					return fmt.Errorf("写入 Consul BindingRule %s 失败：%w", sp.Name, err)
				}
				_ = db.SetRoleStatus(ctx, s.DB.Writer, r.ID, "applied", s.DB.Now())
				step.Logf("Role %s（Policy %s，Selector %s）已写入", sp.Name, sp.Policy, sel)
			}
			return nil
		}()
		step.Finish(err, nil)
		if err != nil {
			return err
		}
	}

	// Reload from DB to ensure tokens persisted before computing SHA & rendering 65-consul.hcl.
	if l, err = s.load(ctx, l.ID); err != nil {
		return err
	}
	sha, err := s.nomadConsulClusterSHA(ctx, l)
	if err != nil {
		return err
	}
	if sha != l.NomadConfigSHA256 || !l.NomadSideEnabled {
		l.NomadSideEnabled = true
		l.Status = "failed"
		if err := db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now()); err != nil {
			return err
		}
		if err := s.Nomad.Rollout(ctx, t, l.src.ID, "下发 Consul 联动配置", in.ConfirmSingle); err != nil {
			return err
		}
		l.NomadConfigSHA256 = sha
	} else {
		step, _ := t.Step("Nomad 侧 Consul 配置未变化，不重启任何 Nomad 节点", "")
		if step != nil {
			step.Finish(nil, nil)
		}
	}
	l.Status, l.LastAppliedAt = "applied", s.DB.Now()
	return db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
}

func (s *Service) runDeleteConsul(ctx context.Context, t *ops.Task, l *loaded, in ApplyInput) error {
	if l.NomadSideEnabled {
		l.NomadSideEnabled = false
		if err := db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now()); err != nil {
			return err
		}
		if err := s.Nomad.Rollout(ctx, t, l.src.ID, "移除 Consul 联动配置", in.ConfirmSingle); err != nil {
			l.NomadSideEnabled = true
			_ = db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
			return err
		}
	}
	step, err := t.Step("Consul 侧：清理 BindingRule、Role、Policy、Auth Method 与 Token", "")
	if err != nil {
		return err
	}
	err = func() error {
		cc, err := s.Consul.AdminClient(ctx, l.dst.ID)
		if err != nil {
			return err
		}
		svcMethod, taskMethod := s.consulMethods(l)
		seenMethods := map[string]bool{}
		for _, mName := range []string{svcMethod, taskMethod} {
			if seenMethods[mName] {
				continue
			}
			seenMethods[mName] = true
			if rules, err := cc.ListBindingRules(ctx, mName); err == nil {
				for _, br := range rules {
					if strings.Contains(br.Description, ownerTag(l.ID)) {
						_ = cc.DeleteBindingRule(ctx, br.ID)
					}
				}
			}
			if m, err := cc.GetAuthMethod(ctx, mName); err == nil && strings.Contains(m.Description, ownerTag(l.ID)) {
				if err := cc.DeleteAuthMethod(ctx, mName); err != nil {
					return err
				}
				step.Logf("已删除 Consul JWT Auth Method %s", mName)
			}
		}
		for _, r := range l.roles {
			_ = cc.DeleteACLRoleByName(ctx, r.RoleName)
			_ = cc.DeleteACLPolicyByName(ctx, r.PolicyName)
		}
		for _, acc := range []string{l.cfg.ConsulServerTokenAccessor, l.cfg.ConsulClientTokenAccessor} {
			if acc != "" {
				_ = cc.DeleteACLToken(ctx, acc)
			}
		}
		_ = cc.DeleteACLPolicyByName(ctx, NomadServerConsulPolicyName(l.ID))
		_ = cc.DeleteACLPolicyByName(ctx, NomadClientConsulPolicyName(l.ID))
		return nil
	}()
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	return db.DeleteIntegration(ctx, s.DB.Writer, l.ID)
}
