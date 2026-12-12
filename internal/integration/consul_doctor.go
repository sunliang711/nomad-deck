package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

func (s consulKind) doctor(ctx context.Context, actor audit.Actor, l *loaded, in DoctorInput) (*cluster.DoctorReport, error) {
	rep := &cluster.DoctorReport{Cluster: l.Name, RanAt: time.Now().UTC(), Checks: []cluster.Check{}}
	add := func(stage, name, status, msg, hint string) {
		rep.Checks = append(rep.Checks, cluster.Check{Node: stage, Name: name, Status: status, Message: msg, Hint: hint})
	}

	addrs, err := s.resolveAddresses(ctx, l)
	if err != nil {
		return nil, err
	}
	jwksURL := addrs.JWKSURL
	if addrs.JWKSWarning != "" {
		add("1-nomad-jwks", "ha_endpoint", "WARN", addrs.JWKSWarning, "为 Nomad 集群配置 public_api_url")
	}

	// Stage 1: Nomad JWKS.
	if s.Nomad != nil {
		if doc, err := s.fetchJWKS(ctx, l, jwksURL); err != nil {
			add("1-nomad-jwks", "jwks", "FAIL", fmt.Sprintf("无法获取 %s：%v", jwksURL, err), "检查 Nomad Server 与证书")
		} else {
			keys, _ := JWKSToPEM(doc)
			add("1-nomad-jwks", "jwks", "OK", fmt.Sprintf("%s 可达，发布 %d 个签名公钥", jwksURL, len(keys)), "")
		}
	}
	if nomadSettings(l.src).VerifyHTTPSClient && l.cfg.JWKSMode == "url" {
		add("1-nomad-jwks", "mtls", "FAIL", "Nomad 开启了 verify_https_client，Consul 无法直接拉取 jwks_url", "关闭 verify_https_client 或改用 static 模式")
	}

	// Stage 2: Nomad side 65-consul.hcl + co-located Connect readiness,
	// starting with the remote Consul address non-co-located nodes use.
	if addrs.TargetWarning != "" {
		add("2-nomad-config", "ha_endpoint", "WARN", addrs.TargetWarning, "为 Consul 集群配置 public_api_url")
	}
	wantSHA, shaErr := s.nomadSHA(ctx, l)
	switch {
	case !l.NomadSideEnabled:
		add("2-nomad-config", "rendered", "FAIL", "Nomad 侧 Consul 联动配置尚未下发", "执行 Apply")
	case shaErr != nil:
		add("2-nomad-config", "rendered", "FAIL", fmt.Sprintf("计算 Nomad Consul 配置失败：%v", shaErr), "检查 Consul 集群接入地址与成员状态")
	case l.NomadConfigSHA256 != wantSHA:
		add("2-nomad-config", "rendered", "WARN", "Nomad 侧配置与当前拓扑或 CA 不一致", "执行 Apply 重新下发 65-consul.hcl 与 consul-ca.crt")
	default:
		add("2-nomad-config", "rendered", "OK", "65-consul.hcl 与 consul-ca.crt 已按当前拓扑和 CA 下发", "")
	}

	topo, _ := s.loadConsulTopology(ctx, l)
	cst := consul.ParseSettings(l.dst.ConfigJSON)
	ms, _ := db.ListClusterNodes(ctx, s.DB.Reader, l.src.ID)
	var colocatedClients, remoteClients int
	for _, m := range ms {
		if m.InstallState == "removing" {
			continue
		}
		if topo != nil {
			_, col := s.consulSideForMember(l, topo, m.NodeID, m.Role, -1, "", "")
			if nomad.IsClient(m.Role) {
				if col {
					colocatedClients++
				} else {
					remoteClients++
				}
			}
		}
	}
	if cst.ConnectEnabled() {
		switch {
		case colocatedClients == 0 && remoteClients > 0:
			add("2-nomad-config", "connect_topology", "WARN", fmt.Sprintf("全部 %d 台 Nomad Client 均无同机 Consul Agent（当前仅远端直连，不可运行 Connect Sidecar）", remoteClients), "如需 Consul Connect，请向 Nomad Client 主机加入 Consul Client 节点")
		case remoteClients > 0:
			add("2-nomad-config", "connect_topology", "OK", fmt.Sprintf("混合拓扑：%d 台同机节点支持 Connect Sidecar，%d 台远端直连节点支持服务注册/KV", colocatedClients, remoteClients), "")
		case colocatedClients > 0:
			add("2-nomad-config", "connect_topology", "OK", fmt.Sprintf("全部 %d 台 Nomad Client 均同机运行 Consul Client，Connect gRPC TLS 就绪", colocatedClients), "")
		}
	}

	// Stage 3: Consul Auth Methods, Agent Tokens & Connect CA.
	svcMethod, taskMethod := s.consulMethods(l)
	var cc *consul.Client
	if s.Consul != nil {
		if repConsul, err := s.Consul.StatusDetail(ctx, l.dst.ID); err != nil {
			add("3-consul-auth", "cluster", "FAIL", "读取 Consul 状态失败："+err.Error(), "")
		} else if repConsul.HealthStatus != "healthy" {
			add("3-consul-auth", "cluster", "FAIL", fmt.Sprintf("Consul 集群健康状态异常：%s", repConsul.HealthStatus), "先修复 Consul 集群法定人数与成员状态")
		} else {
			add("3-consul-auth", "cluster", "OK", "Consul 集群健康且 Leader 就绪", "")
		}

		c, err := s.Consul.AdminClient(ctx, l.dst.ID)
		if err != nil {
			add("3-consul-auth", "admin_token", "FAIL", "Consul Management Token 不可用："+err.Error(), "")
		} else {
			cc = c
			toks, err := cc.ListACLTokens(ctx)
			if err != nil {
				add("3-consul-auth", "agent_tokens", "FAIL", "读取 Consul ACL Token 列表失败："+err.Error(), "")
			} else {
				seenTok := map[string]bool{}
				for _, tok := range toks {
					seenTok[tok.AccessorID] = true
				}
				if l.cfg.ConsulServerTokenAccessor == "" || !seenTok[l.cfg.ConsulServerTokenAccessor] {
					add("3-consul-auth", "nomad_server_token", "FAIL", "Nomad Server 专用 Consul ACL Token 缺失", "执行 Apply 重新签发并下发")
				} else {
					add("3-consul-auth", "nomad_server_token", "OK", "Nomad Server Consul Token 有效 ("+l.cfg.ConsulServerTokenAccessor+")", "")
				}
				if l.cfg.ConsulClientTokenAccessor == "" || !seenTok[l.cfg.ConsulClientTokenAccessor] {
					add("3-consul-auth", "nomad_client_token", "FAIL", "Nomad Client 专用 Consul ACL Token 缺失", "执行 Apply 重新签发并下发")
				} else {
					add("3-consul-auth", "nomad_client_token", "OK", "Nomad Client Consul Token 有效 ("+l.cfg.ConsulClientTokenAccessor+")", "")
				}
			}

			for _, mName := range []string{svcMethod, taskMethod} {
				am, err := cc.GetAuthMethod(ctx, mName)
				if err != nil {
					add("3-consul-auth", "auth_method:"+mName, "FAIL", fmt.Sprintf("Consul JWT Auth Method %s 不存在：%v", mName, err), "执行 Apply 创建")
					continue
				}
				if am.Type != "jwt" || !strings.Contains(am.Description, ownerTag(l.ID)) {
					add("3-consul-auth", "auth_method:"+mName, "FAIL", fmt.Sprintf("Consul Auth Method %s 不属于当前联动（描述 %q）", mName, am.Description), "")
					continue
				}
				gotURL, _ := am.Config["JWKSURL"].(string)
				gotCA, _ := am.Config["JWKSCACert"].(string)
				if l.cfg.JWKSMode != "static" && (gotURL != jwksURL || (l.src.TLSEnabled && strings.TrimSpace(gotCA) != strings.TrimSpace(l.src.CACertPEM))) {
					add("3-consul-auth", "auth_method:"+mName, "WARN", "Auth Method 的 JWKS URL 或 Nomad CA 与当前配置不一致", "执行 Apply 同步最新 JWKS 配置")
				} else {
					add("3-consul-auth", "auth_method:"+mName, "OK", fmt.Sprintf("JWT Auth Method %s 已就绪", mName), "")
				}
			}

			if rules, err := cc.ListBindingRules(ctx, svcMethod); err != nil {
				add("3-consul-auth", "service_binding_rule", "FAIL", "查询 Service BindingRule 失败："+err.Error(), "")
			} else {
				found := false
				for _, br := range rules {
					if br.BindType == "service" && br.Selector == `"nomad_service" in value` {
						found = true
						break
					}
				}
				if !found {
					add("3-consul-auth", "service_binding_rule", "FAIL", "缺少 Nomad 服务自动身份 BindingRule", "执行 Apply 创建")
				} else {
					add("3-consul-auth", "service_binding_rule", "OK", "Nomad 服务 Workload Identity 自动绑定规则已就绪", "")
				}
			}

			if cst.ConnectEnabled() {
				if roots, err := cc.GetConnectCARoots(ctx); err != nil || roots == nil || len(roots.Roots) == 0 {
					add("3-consul-auth", "connect_ca", "FAIL", "Consul Connect CA 根证书不可用", "检查 Consul Server 日志与 Connect 配置")
				} else {
					add("3-consul-auth", "connect_ca", "OK", fmt.Sprintf("Consul Connect CA 就绪（%d 个根证书）", len(roots.Roots)), "")
				}
			}
		}
	}

	// Stage 4: Task Roles, Policies & BindingRules.
	if cc != nil {
		taskRules, _ := cc.ListBindingRules(ctx, taskMethod)
		ruleByRole := map[string]consul.BindingRule{}
		for _, br := range taskRules {
			if br.BindType == "role" && strings.Contains(br.Description, ownerTag(l.ID)) {
				ruleByRole[br.BindName] = br
			}
		}
		for _, r := range l.roles {
			sp := specOf(r)
			pol, err := cc.GetACLPolicyByName(ctx, sp.Policy)
			if err != nil {
				add("4-consul-role", sp.Name+"/policy", "FAIL", fmt.Sprintf("Policy %s 不存在：%v", sp.Policy, err), "执行 Apply")
				continue
			}
			if strings.TrimSpace(pol.Rules) != strings.TrimSpace(RenderConsulTaskPolicy(sp)) {
				add("4-consul-role", sp.Name+"/policy", "WARN", fmt.Sprintf("Consul Policy %s 规则内容与当前定义有差异", sp.Policy), "执行 Apply 覆盖更新")
			} else {
				add("4-consul-role", sp.Name+"/policy", "OK", fmt.Sprintf("Policy %s 匹配", sp.Policy), "")
			}

			if _, err := cc.GetACLRoleByName(ctx, sp.Name); err != nil {
				add("4-consul-role", sp.Name+"/role", "FAIL", fmt.Sprintf("Consul ACL Role %s 不存在：%v", sp.Name, err), "执行 Apply")
			} else if br, ok := ruleByRole[sp.Name]; !ok {
				add("4-consul-role", sp.Name+"/binding_rule", "FAIL", fmt.Sprintf("缺少 %s 对应的 Task BindingRule", sp.Name), "执行 Apply")
			} else if br.Selector != RenderConsulBindingSelector(sp.BoundClaims) {
				add("4-consul-role", sp.Name+"/binding_rule", "WARN", "BindingRule Selector 与当前 bound_claims 不一致", "执行 Apply 同步")
			} else {
				add("4-consul-role", sp.Name, "OK", fmt.Sprintf("ACL Role %s 与 BindingRule 就绪", sp.Name), "")
			}
		}
	}

	// Stage 5: Optional live Nomad Task Workload Identity + Consul KV template probe.
	if in.LoginRole != "" && s.Nomad != nil {
		s.loginProbeConsul(ctx, l, in, add)
	}

	ok, warn, fail := 0, 0, 0
	for _, c := range rep.Checks {
		switch c.Status {
		case "OK":
			ok++
		case "WARN":
			warn++
		default:
			fail++
		}
	}
	rep.Summary = fmt.Sprintf("%d OK / %d WARN / %d FAIL", ok, warn, fail)
	b, _ := json.Marshal(rep)
	_ = db.SetIntegrationDoctor(ctx, s.DB.Writer, l.ID, string(b), s.DB.Now())
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "integration.doctor", ResourceType: "integration", ResourceID: l.ID,
		ResourceName: l.Name, Summary: map[string]any{"summary": rep.Summary, "login_role": in.LoginRole},
	})
	return rep, nil
}

func (s *Service) loginProbeConsul(ctx context.Context, l *loaded, in DoctorInput, add func(stage, name, status, msg, hint string)) {
	var sp *RoleSpec
	for _, r := range l.roles {
		if r.RoleName == in.LoginRole {
			x := specOf(r)
			sp = &x
		}
	}
	if sp == nil {
		add("5-login", in.LoginRole, "FAIL", "Role 不存在", "")
		return
	}
	api, err := s.Nomad.API(ctx, l.src.ID)
	if err != nil {
		add("5-login", sp.Name, "FAIL", err.Error(), "")
		return
	}
	driver := in.Driver
	if driver == "" {
		driver = "docker"
	}
	if driver != "raw_exec" && driver != "docker" {
		add("5-login", sp.Name, "FAIL", "不支持的探测 Driver："+driver, "")
		return
	}
	ns := sp.BoundClaims["nomad_namespace"]
	q := "?namespace=" + url.QueryEscape(ns)
	jobID := fmt.Sprintf("nomad-deck-consul-probe-%d", time.Now().UnixNano())
	if j := sp.BoundClaims["nomad_job_id"]; j != "" {
		var existing json.RawMessage
		if err := api.Request(ctx, http.MethodGet, "job/"+url.PathEscape(j)+q, nil, &existing); err == nil {
			add("5-login", sp.Name, "FAIL", fmt.Sprintf("Role 绑定了已存在的生产 Job (%s)，禁止覆盖探测", j), "")
			return
		}
		jobID = j
	}
	aud := l.cfg.Audience
	if len(aud) == 0 {
		aud = []string{"consul.io"}
	}
	cmd := `test -s "$NOMAD_SECRETS_DIR/consul_default.jwt"`
	var templates []any
	if key := strings.TrimLeft(strings.TrimSpace(in.SecretPath), "/"); key != "" && !strings.Contains(key, "..") {
		templates = []any{map[string]any{
			"DestPath":     "local/probe-kv.txt",
			"EmbeddedTmpl": fmt.Sprintf(`{{ keyOrDefault %s "ok" }}`, strconv.Quote(key)),
		}}
		cmd = `test -s "$NOMAD_SECRETS_DIR/consul_default.jwt" && test -s local/probe-kv.txt`
	}
	cfg := map[string]any{"command": "/bin/sh", "args": []string{"-c", cmd}}
	if driver == "docker" {
		cfg = map[string]any{"image": "busybox:1.36", "command": "/bin/sh", "args": []string{"-c", cmd}}
	}
	task := map[string]any{
		"Name":   "probe",
		"Driver": driver,
		"Identities": []any{map[string]any{
			"Name": "consul_default",
			"Aud":  aud,
			"TTL":  "1h",
			"File": true,
		}},
		"Templates": templates,
		"Config":    cfg,
		"Resources": map[string]any{"CPU": 50, "MemoryMB": 32},
	}
	job := map[string]any{
		"EnforceIndex":   true,
		"JobModifyIndex": 0,
		"Job": map[string]any{
			"ID": jobID, "Name": jobID, "Namespace": ns, "Type": "batch", "Datacenters": []string{"*"},
			"TaskGroups": []any{map[string]any{
				"Name": "probe", "Count": 1, "Tasks": []any{task},
				"RestartPolicy":    map[string]any{"Attempts": 0, "Mode": "fail"},
				"ReschedulePolicy": map[string]any{"Attempts": 0, "Unlimited": false},
			}},
		},
	}
	if err := api.Request(ctx, http.MethodPut, "jobs"+q, job, nil); err != nil {
		add("5-login", sp.Name, "FAIL", "提交探测 Job 失败："+err.Error(), "")
		return
	}
	defer func() {
		_ = api.Request(context.Background(), http.MethodDelete, "job/"+url.PathEscape(jobID)+q+"&purge=true", nil, nil)
	}()

	deadline := time.Now().Add(s.probeTimeout())
	for time.Now().Before(deadline) {
		var allocs []struct {
			ID           string `json:"ID"`
			ClientStatus string `json:"ClientStatus"`
			TaskStates   map[string]struct {
				Events []struct {
					Type           string `json:"Type"`
					DisplayMessage string `json:"DisplayMessage"`
				} `json:"Events"`
			} `json:"TaskStates"`
		}
		_ = api.Request(ctx, http.MethodGet, "job/"+url.PathEscape(jobID)+"/allocations"+q, nil, &allocs)
		for _, a := range allocs {
			var last string
			for _, ts := range a.TaskStates {
				for _, e := range ts.Events {
					if e.DisplayMessage != "" {
						last = e.Type + "：" + e.DisplayMessage
					}
				}
			}
			switch a.ClientStatus {
			case "complete":
				add("5-login", sp.Name, "OK", fmt.Sprintf("Namespace %s 中的 Workload Identity 探测通过（Allocation %s）", ns, a.ID[:8]), "")
				return
			case "failed", "lost":
				add("5-login", sp.Name, "FAIL", fmt.Sprintf("探测失败：%s", last), "检查 Nomad Workload Identity 与 Consul BindingRule")
				return
			}
		}
		select {
		case <-ctx.Done():
			add("5-login", sp.Name, "FAIL", ctx.Err().Error(), "")
			return
		case <-time.After(s.poll()):
		}
	}
	add("5-login", sp.Name, "FAIL", "等待 Consul 联动探测 Job 超时", "")
}
