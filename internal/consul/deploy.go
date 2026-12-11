package consul

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/pki"
	"nomad-deck/internal/release"
	"nomad-deck/internal/sshx"
)

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

func roleDNS(role, dc string) []string {
	if IsServer(role) {
		return []string{"server." + dc + ".consul"}
	}
	return []string{"client." + dc + ".consul"}
}

func validVersion(v string) error {
	if err := sshx.ValidVersion(v); err != nil || strings.ContainsAny(v, "+-") {
		return badRequest("版本号 %q 无效（只支持 Community 正式版或 latest）", v)
	}
	if release.CompareVersions(v, release.MinVersions["consul"]) < 0 {
		return badRequest("Consul 版本需不低于 %s", release.MinVersions["consul"])
	}
	return nil
}

func (s *Service) resolveVersion(ctx context.Context, hc *cluster.HTTPClient, raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" || strings.EqualFold(v, "latest") {
		if hc == nil {
			var err error
			hc, err = cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForConsul, nil)
			if err != nil {
				return "", err
			}
		}
		latest, err := s.Releases.HashiCorp(ctx).LatestVersion(ctx, hc.Client, "consul")
		if err != nil {
			return "", fmt.Errorf("获取 Consul 最新版本失败：%w", err)
		}
		return latest, nil
	}
	if err := validVersion(v); err != nil {
		return "", err
	}
	return v, nil
}

// ---- Preflight ----

func (s *Service) preflight(ctx context.Context, cl *Cluster, members []*db.ClusterNode) ([]cluster.PreflightIssue, error) {
	var out []cluster.PreflightIssue
	for _, m := range members {
		n, err := db.GetNode(ctx, s.DB.Reader, m.NodeID)
		if err != nil {
			return nil, err
		}
		issues := cluster.HostIssues(n)
		out = append(out, issues...)
		if len(issues) > 0 && issues[0].Message == "主机尚未完成连通性测试与环境探测" {
			continue
		}
		if cl != nil && cl.Settings.DNSForward() && s.Hosts != nil {
			if c, err := s.Hosts.Connect(ctx, n); err == nil {
				if res, rerr := c.Run(ctx, DNSProbeScript, sshx.RunOptions{}); rerr == nil {
					kv := parseKV(string(res.Stdout))
					switch {
					case kv["resolved"] == "active":
						if ver, convErr := strconv.Atoi(kv["systemd_ver"]); convErr == nil && ver > 0 && ver < 246 {
							out = append(out, cluster.PreflightIssue{
								NodeID: n.ID, Node: n.Name, Severity: "warn",
								Message: fmt.Sprintf("systemd 版本为 %d（低于 246 不支持 DNS=127.0.0.1:8600 端口语法），将跳过接管 systemd-resolved", ver),
							})
						}
					case kv["dnsmasq"] != "active":
						out = append(out, cluster.PreflightIssue{
							NodeID: n.ID, Node: n.Name, Severity: "warn",
							Message: "未检测到运行中的 systemd-resolved 或 dnsmasq，部署时将跳过宿主机 .consul DNS 转发（Consul 仅监听 127.0.0.1:8600）",
						})
					}
				}
			}
		}
	}
	return out, nil
}

func parseKV(raw string) map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			out[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return out
}

// Preflight returns deployment preflight checks without changing anything.
func (s *Service) Preflight(ctx context.Context, clusterID string, _ bool) ([]cluster.PreflightIssue, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	return s.preflight(ctx, cl, members)
}

// ---- Generations ----

type genInput struct {
	cl         *Cluster
	members    []*db.ClusterNode
	ca         *pki.CA
	caBundle   string
	gossip     string
	dnsToken   string
	nodeTokens map[string]string
	reuseLeaf  bool
}

func (s *Service) caSigner(cl *Cluster) (*pki.CA, error) {
	key, err := s.Keys.DecryptString(cl.CAKeyEncrypted, db.ClusterCAKeyAAD(cl.ID))
	if err != nil {
		return nil, err
	}
	return pki.ParseCA(cl.CACertPEM, key)
}

func (s *Service) gossipKey(cl *Cluster) (string, error) {
	if cl.GossipKeyEncrypted == "" {
		return "", nil
	}
	return s.Keys.DecryptString(cl.GossipKeyEncrypted, db.ClusterGossipKeyAAD(cl.ID))
}

func (s *Service) genInput(ctx context.Context, cl *Cluster, members []*db.ClusterNode) (*genInput, error) {
	dnsTok, nodeToks := s.memberTokensMap(ctx, cl.ID)
	gi := &genInput{
		cl: cl, members: members, caBundle: cl.CACertPEM,
		dnsToken: dnsTok, nodeTokens: nodeToks,
	}
	var err error
	if cl.TLSEnabled {
		if gi.ca, err = s.caSigner(cl); err != nil {
			return nil, err
		}
	}
	if gi.gossip, err = s.gossipKey(cl); err != nil {
		return nil, err
	}
	return gi, nil
}

func (s *Service) nodeConfig(gi *genInput, m *db.ClusterNode, gen int) NodeConfig {
	cl := gi.cl
	mc := memberConfig(m)
	var addrs []string
	for _, sv := range servers(gi.members) {
		addrs = append(addrs, sv.ClusterHost())
	}
	return NodeConfig{
		Datacenter:       cl.Datacenter,
		NodeName:         mc.NodeName,
		Role:             m.Role,
		Advertise:        m.AdvertiseAddr,
		ClusterAdvertise: m.ClusterHost(),
		HTTPPort:         cl.Settings.HTTPPort,
		HTTPSPort:        cl.Settings.HTTPSPort,
		GRPCPort:         cl.Settings.GRPCPort,
		GRPCTLSPort:      cl.Settings.GRPCTLSPort,
		ServerPort:       cl.Settings.ServerPort,
		SerfLANPort:      cl.Settings.SerfLANPort,
		DNSPort:          cl.Settings.DNSPort,
		Generation:       gen,
		Servers:          addrs,
		BootstrapN:       len(addrs),
		GossipKey:        gi.gossip,
		TLS:              cl.TLSEnabled,
		VerifyHTTPS:      cl.Settings.VerifyHTTPSClient,
		EnableConnect:    cl.Settings.ConnectEnabled(),
		UI:               cl.Settings.UI,
		Telemetry:        !cl.Settings.DisableTelemetry,
		AgentToken:       gi.nodeTokens[m.NodeID],
		DNSToken:         gi.dnsToken,
		ClusterCustomHCL: cl.Settings.CustomHCL,
		NodeCustomHCL:    mc.CustomHCL,
	}
}

func (s *Service) buildGeneration(gi *genInput, m *db.ClusterNode, n *db.Node, gen int, current *pki.Material) ([]GenerationFile, *pki.Material, error) {
	nc := s.nodeConfig(gi, m, gen)
	files, err := RenderFiles(nc)
	if err != nil {
		return nil, nil, err
	}
	var leaf *pki.Material
	if gi.cl.TLSEnabled {
		now := time.Now()
		mc := memberConfig(m)
		names := cluster.NodeHosts(n, m.AdvertiseAddr, gi.cl.PublicAPIURL,
			append(append(roleDNS(m.Role, gi.cl.Datacenter), m.ClusterHost()), mc.ExtraSANs...))
		cn := roleDNS(m.Role, gi.cl.Datacenter)[0]
		if current != nil {
			leaf = current
		} else if leaf, err = gi.ca.Issue(pki.Request{CommonName: cn, Hosts: names}, now); err != nil {
			return nil, nil, err
		}
		if err := pki.Verify(leaf.CertPEM, leaf.KeyPEM, gi.caBundle, names, now, 24*time.Hour); err != nil {
			return nil, nil, fmt.Errorf("issued certificate failed verification: %w", err)
		}
		files = append(files,
			GenerationFile{Name: "tls/ca.pem", Content: []byte(gi.caBundle), Mode: "0640"},
			GenerationFile{Name: "tls/agent.pem", Content: []byte(leaf.CertPEM), Mode: "0640"},
			GenerationFile{Name: "tls/agent-key.pem", Content: []byte(leaf.KeyPEM), Mode: "0600"},
		)
	}
	for i := range files {
		files[i].SHA256 = sum(files[i].Content)
	}
	return files, leaf, nil
}

func (s *Service) pushGeneration(ctx context.Context, nc *cluster.NodeCtx, gen int, files []GenerationFile) error {
	dir := GenerationDir(gen)
	if _, err := nc.Run(ctx, "rm -rf -- "+sshx.Quote(dir)); err != nil {
		return err
	}
	owner := "root:" + RunUser
	for _, f := range files {
		if err := sshx.PutFile(ctx, nc.SSH, dir+"/"+f.Name, f.Content, f.Mode, owner, "0750"); err != nil {
			return fmt.Errorf("upload %s: %w", f.Name, err)
		}
	}
	out, err := nc.Run(ctx, SwitchGenerationScript(gen, files))
	if err != nil {
		return fmt.Errorf("verify and switch generation %d: %w", gen, err)
	}
	nc.Step.Logf("配置代际 %d 通过 SHA256 复核与 consul validate 并已生效（%s）", gen, strings.TrimSpace(out))
	return nil
}

func (s *Service) applyGeneration(ctx context.Context, nc *cluster.NodeCtx, gi *genInput, m *db.ClusterNode) error {
	mc := memberConfig(m)
	gen := mc.ConfigGeneration + 1
	var current *pki.Material
	if gi.reuseLeaf && gi.cl.TLSEnabled && mc.ConfigGeneration > 0 {
		dir := GenerationDir(mc.ConfigGeneration)
		cert, err := nc.Run(ctx, "cat "+sshx.Quote(dir+"/tls/agent.pem"))
		if err != nil {
			return fmt.Errorf("read current certificate: %w", err)
		}
		key, err := nc.Run(ctx, "cat "+sshx.Quote(dir+"/tls/agent-key.pem"))
		if err != nil {
			return fmt.Errorf("read current key: %w", err)
		}
		exp, err := pki.NotAfter(cert)
		if err != nil {
			return err
		}
		current = &pki.Material{CertPEM: cert, KeyPEM: key, NotAfter: exp}
	}
	files, leaf, err := s.buildGeneration(gi, m, nc.Node, gen, current)
	if err != nil {
		return err
	}
	if err := s.pushGeneration(ctx, nc, gen, files); err != nil {
		return err
	}
	mc.ConfigGeneration = gen
	setMemberConfig(m, mc)
	if leaf != nil {
		m.CertExpiresAt = leaf.NotAfter
	}
	return db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, s.DB.Now())
}

// ---- Host DNS & Artifacts ----

func (s *Service) applyDNSForwarding(ctx context.Context, nc *cluster.NodeCtx, cl *Cluster) error {
	if !cl.Settings.DNSForward() {
		out, err := nc.Run(ctx, DNSRemoveScript())
		if err == nil && strings.TrimSpace(out) != "" {
			nc.Step.Logf("DNS 转发清理：%s", strings.TrimSpace(out))
		}
		return err
	}
	out, err := nc.Run(ctx, DNSForwardScript(cl.Settings.DNSPort))
	if err != nil {
		return fmt.Errorf("configure host .consul DNS forwarding: %w", err)
	}
	res := strings.TrimSpace(out)
	switch {
	case strings.HasPrefix(res, "configured:"):
		nc.Step.Logf("已配置宿主机 .consul DNS 转发（%s -> 127.0.0.1:%d）", strings.TrimPrefix(res, "configured:"), cl.Settings.DNSPort)
	case strings.HasPrefix(res, "systemd_too_old:"):
		nc.Step.Logf("警告：systemd 版本为 %s（低于 246），跳过 systemd-resolved 转发配置", strings.TrimPrefix(res, "systemd_too_old:"))
	default:
		nc.Step.Logf("未检测到运行中的 systemd-resolved 或 dnsmasq，跳过宿主机 DNS 接管（Consul 监听 127.0.0.1:%d）", cl.Settings.DNSPort)
	}
	return nil
}

func (s *Service) installBinary(ctx context.Context, t *ops.Task, nc *cluster.NodeCtx, art *release.Artifact) error {
	rate := int64(db.IntSetting(ctx, s.DB.Reader, "release.transfer_rate_limit", 0))
	nc.Step.Logf("分发 Consul %s 二进制（%d 字节，gzip 压缩传输）", art.Version, art.PayloadSize)
	if err := s.Hosts.InstallArtifact(ctx, nc.SSH, t.RemoteOpID, art, VersionBinary(art.Version), "0755", rate); err != nil {
		return err
	}
	out, err := nc.Run(ctx, ActivateBinaryScript(art.Version))
	if err != nil {
		return fmt.Errorf("activate binary: %w", err)
	}
	if strings.Contains(out, "+ent") {
		return conflict("enterprise_rejected", "检测到 Consul Enterprise 版本，NomadDeck 只支持 Community 版")
	}
	nc.Step.Logf("已切换到 %s", strings.TrimSpace(out))
	return nil
}

func (s *Service) fetchArtifacts(ctx context.Context, t *ops.Task, hc *cluster.HTTPClient, version string, members []*db.ClusterNode) (map[string]*release.Artifact, error) {
	step, err := t.Step("下载并校验 Consul "+version, "")
	if err != nil {
		return nil, err
	}
	defer t.Interruptible()()
	if hc.UseProxy {
		step.Logf("下载网络：未缓存的安装包经系统代理 %s 下载，已缓存的直接使用", hc.ProxyAddr)
	} else {
		step.Logf("下载网络：未缓存的安装包直连下载，已缓存的直接使用")
	}
	out := map[string]*release.Artifact{}
	err = func() error {
		for _, m := range members {
			n, err := db.GetNode(ctx, s.DB.Reader, m.NodeID)
			if err != nil {
				return err
			}
			if out[n.Arch] == nil {
				art, err := s.Releases.HashiCorp(ctx).Fetch(ctx, hc.Client, "consul", version, "linux", n.Arch, step.Log())
				if err != nil {
					return err
				}
				out[n.Arch] = art
			}
		}
		return nil
	}()
	step.Finish(err, nil)
	return out, err
}

func (s *Service) service(ctx context.Context, nc *cluster.NodeCtx, action string) error {
	script, err := ServiceScript(action)
	if err != nil {
		return err
	}
	nc.Step.Logf("systemctl %s consul.service", action)
	return nc.Remote(ctx, "svc-"+action, script)
}

func (s *Service) waitAgent(ctx context.Context, cl *Cluster, m *db.ClusterNode, tok string) error {
	c, err := s.client(cl, m, tok)
	if err != nil {
		return err
	}
	deadline := time.Now().Add(90 * time.Second)
	var last error
	for time.Now().Before(deadline) {
		_, err := c.Leader(ctx)
		if err == nil || StatusOf(err) == http.StatusForbidden {
			return nil
		}
		if _, serr := c.AgentSelf(ctx); serr == nil {
			return nil
		} else {
			last = serr
		}
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
	return fmt.Errorf("等待 %s 的 Consul API 超时：%v", m.APIAddr, last)
}

func (s *Service) waitLeader(ctx context.Context, cl *Cluster, members []*db.ClusterNode, log func(string, ...any)) error {
	deadline := time.Now().Add(s.joinTimeout())
	var last error
	for time.Now().Before(deadline) {
		for _, m := range servers(members) {
			c, err := s.client(cl, m, "")
			if err != nil {
				last = err
				continue
			}
			leader, err := c.Leader(ctx)
			if err == nil && leader != "" {
				log("Consul Leader 已选出：%s", leader)
				return nil
			}
			if StatusOf(err) == http.StatusForbidden {
				log("Consul Server %s 已就绪（ACL 拦截未认证查询）", m.NodeName)
				return nil
			}
			if err != nil {
				last = err
			}
		}
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
	return fmt.Errorf("等待 Consul Leader 选举超时：%v", last)
}

func (s *Service) resolveClusterHosts(ctx context.Context, t *ops.Task, members []*db.ClusterNode) error {
	return cluster.ResolveClusterHostsStep(ctx, t, s.Hosts, s.DB.Reader, members, func(m *db.ClusterNode, host string) error {
		m.InternalAddr = host
		return db.UpdateClusterNodeAddrs(ctx, s.DB.Writer, m, s.DB.Now())
	})
}

func (s *Service) resolveJoinHost(ctx context.Context, t *ops.Task, members []*db.ClusterNode, m *db.ClusterNode) error {
	return cluster.ResolveJoinHostStep(ctx, t, s.Hosts, s.DB.Reader, servers(members), m, func(host string) error {
		m.InternalAddr = host
		return db.UpdateClusterNodeAddrs(ctx, s.DB.Writer, m, s.DB.Now())
	})
}

// ---- Deploy ----

// Deploy installs Consul on every member, starts servers, bootstraps ACLs,
// provisions DNS & per-node agent tokens, starts clients and persists tokens.
func (s *Service) Deploy(ctx context.Context, actor audit.Actor, clusterID string, in cluster.DeployInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if cl.InitState != db.InitUninitialized {
		return nil, conflict("cluster_initialized", "集群已部署（%s），不能重新部署；新增节点请使用扩容（Join）", cl.InitState)
	}
	if cl.MaintenanceMode {
		return nil, conflict("maintenance", "集群处于维护模式（%s）", cl.MaintenanceReason)
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForConsul, in.UseProxy)
	if err != nil {
		return nil, err
	}
	rawVer := strings.TrimSpace(in.Version)
	if rawVer == "" || strings.EqualFold(rawVer, "latest") {
		in.Version = "latest"
	} else {
		if err := validVersion(rawVer); err != nil {
			return nil, err
		}
		in.Version = rawVer
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if len(servers(members)) == 0 {
		return nil, badRequest("集群没有 Server 节点")
	}
	issues, err := s.preflight(ctx, cl, members)
	if err != nil {
		return nil, err
	}
	if err := cluster.Blocking(issues); err != nil {
		return nil, err
	}
	if in.UseProxy != nil {
		v := hc.UseProxy
		cl.Settings.UseProxy = &v
		_ = s.saveSettings(ctx, cl)
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.deploy", TargetType: "cluster", TargetID: cl.ID,
		Locks: memberLocks(cl.ID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"version": in.Version, "use_proxy": hc.UseProxy, "proxy": hc.ProxyAddr},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runDeploy(ctx, t, cl.ID, in.Version, hc)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.deploy", ResourceType: "cluster", ResourceID: cl.ID,
		ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"version": in.Version, "use_proxy": hc.UseProxy, "nodes": len(members)},
	})
	return task, nil
}

func (s *Service) runDeploy(ctx context.Context, t *ops.Task, clusterID, version string, hc *cluster.HTTPClient) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if strings.EqualFold(strings.TrimSpace(version), "latest") || strings.TrimSpace(version) == "" {
		st, err := t.Step("解析目标版本", "")
		if err != nil {
			return err
		}
		resolved, rerr := s.resolveVersion(ctx, hc, "latest")
		if rerr != nil {
			st.Finish(rerr, nil)
			return rerr
		}
		version = resolved
		st.Logf("已解析 Consul 目标版本：%s", version)
		st.Finish(nil, nil)
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if err := s.resolveClusterHosts(ctx, t, members); err != nil {
		return err
	}
	_ = t.Checkpoint(map[string]any{"phase": "install", "version": version})
	arts, err := s.fetchArtifacts(ctx, t, hc, version, members)
	if err != nil {
		return err
	}
	gi, err := s.genInput(ctx, cl, members)
	if err != nil {
		return err
	}
	var wg sync.WaitGroup
	errs := make([]error, len(members))
	for i, m := range members {
		wg.Add(1)
		go func(i int, m *db.ClusterNode) {
			defer wg.Done()
			errs[i] = s.installNode(ctx, t, gi, m, arts)
		}(i, m)
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		return err
	}
	cl.Settings.Version = version
	if err := s.saveSettings(ctx, cl); err != nil {
		return err
	}
	if err := s.startAll(ctx, t, cl, servers(members), "启动 Consul Server", ""); err != nil {
		return err
	}
	step, err := t.Step("等待 Leader 选举", "")
	if err != nil {
		return err
	}
	err = s.waitLeader(ctx, cl, members, step.Logf)
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	_ = t.Checkpoint(map[string]any{"phase": "bootstrap", "version": version})
	if err := s.bootstrapStep(ctx, t, cl.ID); err != nil {
		return err
	}
	return s.finishDeploy(ctx, t, cl.ID)
}

func (s *Service) installNode(ctx context.Context, t *ops.Task, gi *genInput, m *db.ClusterNode, arts map[string]*release.Artifact) (err error) {
	nc, err := s.Remote().Open(ctx, t, m.NodeID, "安装 Consul 到")
	if err != nil {
		return err
	}
	defer func() { nc.Done(ctx, err) }()
	art := arts[nc.Node.Arch]
	if art == nil {
		return fmt.Errorf("no artifact for %s", nc.Node.Arch)
	}
	nc.Step.Logf("准备主机目录与 systemd 单元（角色 %s，运行用户 %s）", m.Role, RunUser)
	if err := nc.Remote(ctx, "prepare", PrepareScript()); err != nil {
		return err
	}
	if err := s.installBinary(ctx, t, nc, art); err != nil {
		return err
	}
	if err := s.applyDNSForwarding(ctx, nc, gi.cl); err != nil {
		return err
	}
	if err := s.applyGeneration(ctx, nc, gi, m); err != nil {
		return err
	}
	m.InstallState, m.InstalledVersion = "installed", art.Version
	m.KeptVersionsJSON = cluster.AddKept(m.KeptVersionsJSON, art.Version)
	return db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, s.DB.Now())
}

func (s *Service) startAll(ctx context.Context, t *ops.Task, cl *Cluster, ms []*db.ClusterNode, title, tok string) error {
	var wg sync.WaitGroup
	errs := make([]error, len(ms))
	for i, m := range ms {
		wg.Add(1)
		go func(i int, m *db.ClusterNode) {
			defer wg.Done()
			errs[i] = func() (err error) {
				nc, err := s.Remote().Open(ctx, t, m.NodeID, title)
				if err != nil {
					return err
				}
				defer func() { nc.Done(ctx, err) }()
				if err := s.service(ctx, nc, "start"); err != nil {
					return err
				}
				return s.waitAgent(ctx, cl, m, tok)
			}()
		}(i, m)
	}
	wg.Wait()
	return errors.Join(errs...)
}

func (s *Service) finishDeploy(ctx context.Context, t *ops.Task, clusterID string) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	mgmtTok, err := s.managementToken(cl)
	if err != nil {
		return err
	}
	api, _, err := s.apiClient(ctx, cl, "")
	if err != nil {
		return err
	}

	step, err := t.Step("签发 DNS 与节点 Agent ACL Token", "")
	if err != nil {
		return err
	}
	dnsTok, err := s.ensureDNSToken(ctx, cl, api)
	if err != nil {
		step.Finish(err, nil)
		return err
	}
	nodeToks := map[string]string{}
	for _, m := range members {
		nt, err := s.ensureMemberToken(ctx, cl, api, m)
		if err != nil {
			step.Finish(err, nil)
			return err
		}
		nodeToks[m.NodeID] = nt
	}
	for _, m := range servers(members) {
		if err := s.pushAgentTokens(ctx, cl, m, mgmtTok, nodeToks[m.NodeID], dnsTok); err != nil {
			step.Finish(err, nil)
			return err
		}
	}
	step.Logf("已签发并注入 DNS Token 与 %d 个节点 Agent Token", len(members))
	step.Finish(nil, nil)

	if cs := clients(members); len(cs) > 0 {
		if err := s.startAll(ctx, t, cl, cs, "启动 Consul Client", mgmtTok); err != nil {
			return err
		}
		cstep, err := t.Step("为 Client 节点注入 ACL Token", "")
		if err != nil {
			return err
		}
		for _, m := range cs {
			if err := s.pushAgentTokens(ctx, cl, m, mgmtTok, nodeToks[m.NodeID], dnsTok); err != nil {
				cstep.Finish(err, nil)
				return err
			}
		}
		cstep.Finish(nil, nil)
	}

	// Persist 35-tokens.hcl into a new config generation and reload agents so
	// tokens survive restarts even if local data/acl-tokens.json is reset.
	gi, err := s.genInput(ctx, cl, members)
	if err != nil {
		return err
	}
	gi.reuseLeaf = true
	for _, m := range members {
		nc, err := s.Remote().Open(ctx, t, m.NodeID, "持久化节点 Token 配置")
		if err != nil {
			return err
		}
		err = func() error {
			if err := s.applyGeneration(ctx, nc, gi, m); err != nil {
				return err
			}
			return s.service(ctx, nc, "reload")
		}()
		nc.Done(ctx, err)
		if err != nil {
			return err
		}
	}

	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

// ---- Join & Remove ----

// NodeJoin adds and deploys a new Server or Client node to a running cluster.
func (s *Service) NodeJoin(ctx context.Context, actor audit.Actor, clusterID, nodeID string, in cluster.JoinInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	if cl.Mode == "single" {
		return nil, conflict("single_mode", "单机模式集群不支持扩容")
	}
	if !validRole(in.Role) {
		return nil, badRequest("Consul 节点角色需为 server 或 client")
	}
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机不存在")
	}
	if err != nil {
		return nil, err
	}
	adv := strings.TrimSpace(in.AdvertiseAddr)
	if adv == "" {
		adv = n.Host
	}
	if !validAddr(adv) {
		return nil, badRequest("管理地址不合法")
	}
	internal := strings.TrimSpace(in.ClusterAddr)
	if internal != "" && !validAddr(internal) {
		return nil, badRequest("集群通信地址不合法")
	}
	issues, err := s.preflight(ctx, cl, []*db.ClusterNode{{NodeID: n.ID}})
	if err != nil {
		return nil, err
	}
	if err := cluster.Blocking(issues); err != nil {
		return nil, err
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForConsul, in.UseProxy)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	version := cl.Settings.Version
	if version == "" {
		return nil, conflict("no_version", "集群尚未记录当前版本")
	}
	now := s.DB.Now()
	m := &db.ClusterNode{
		ID:            db.NewID(),
		ClusterID:     cl.ID,
		ClusterType:   "consul",
		NodeID:        n.ID,
		Role:          in.Role,
		AdvertiseAddr: adv,
		APIAddr:       APIAddr(adv, cl.Settings.ActiveAPIPort(cl.TLSEnabled), cl.TLSEnabled),
		InternalAddr:  internal,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	setMemberConfig(m, MemberConfig{NodeName: nodeName(n.Name)})
	if err := db.InsertClusterNode(ctx, s.DB.Writer, m); err != nil {
		if errors.Is(err, db.ErrUnique) {
			return nil, conflict("node_in_cluster", "主机已属于一个 Consul 集群")
		}
		return nil, err
	}
	allMembers := append(members, m)
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.node_join", TargetType: "cluster", TargetID: clusterID,
		Locks:       append(memberLocks(clusterID, allMembers), ops.LockReq{Key: ops.HostLock(nodeID, "consul"), Mode: ops.Exclusive}),
		TriggeredBy: actor.Name, Params: map[string]any{"node_id": nodeID, "role": in.Role},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runJoin(ctx, t, cl.ID, nodeID, version, hc)
		},
	})
	if err != nil {
		_ = db.DeleteClusterNode(ctx, s.DB.Writer, m.ID)
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.node_join", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": n.Name, "role": in.Role},
	})
	return task, nil
}

func (s *Service) runJoin(ctx context.Context, t *ops.Task, clusterID, nodeID, version string, hc *cluster.HTTPClient) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return err
	}
	if err := s.resolveJoinHost(ctx, t, members, m); err != nil {
		return err
	}
	api, _, err := s.apiClient(ctx, cl, m.ID)
	if err != nil {
		return err
	}
	if _, err := s.ensureDNSToken(ctx, cl, api); err != nil {
		return err
	}
	if _, err := s.ensureMemberToken(ctx, cl, api, m); err != nil {
		return err
	}
	arts, err := s.fetchArtifacts(ctx, t, hc, version, []*db.ClusterNode{m})
	if err != nil {
		return err
	}
	gi, err := s.genInput(ctx, cl, members)
	if err != nil {
		return err
	}
	if err := s.installNode(ctx, t, gi, m, arts); err != nil {
		return err
	}
	mgmtTok, err := s.managementToken(cl)
	if err != nil {
		return err
	}
	nc, err := s.Remote().Open(ctx, t, m.NodeID, "启动新节点并等待入群")
	if err != nil {
		return err
	}
	err = func() error {
		if err := s.service(ctx, nc, "start"); err != nil {
			return err
		}
		if err := s.waitAgent(ctx, cl, m, mgmtTok); err != nil {
			return err
		}
		if err := s.pushAgentTokens(ctx, cl, m, mgmtTok, gi.nodeTokens[m.NodeID], gi.dnsToken); err != nil {
			return err
		}
		if IsServer(m.Role) {
			return s.waitHealthyMember(ctx, cl, m, nc.Step.Logf)
		}
		return s.waitClientAlive(ctx, cl, m, nc.Step.Logf)
	}()
	nc.Done(ctx, err)
	if err != nil {
		return err
	}
	// If a Server joined, update existing members' retry_join & bootstrap_expect.
	if IsServer(m.Role) {
		gi.reuseLeaf = true
		for _, other := range members {
			if other.ID == m.ID || other.InstallState != "installed" {
				continue
			}
			onc, err := s.Remote().Open(ctx, t, other.NodeID, "更新成员 retry_join 配置")
			if err != nil {
				return err
			}
			uerr := func() error {
				if err := s.applyGeneration(ctx, onc, gi, other); err != nil {
					return err
				}
				return s.service(ctx, onc, "reload")
			}()
			onc.Done(ctx, uerr)
			if uerr != nil {
				return uerr
			}
		}
	}
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

// NodeRemove gracefully leaves and removes one member behind the quorum gate.
func (s *Service) NodeRemove(ctx context.Context, actor audit.Actor, clusterID, nodeID string, force bool) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return nil, err
	}
	if IsServer(m.Role) && len(servers(members)) <= 1 {
		return nil, conflict("last_server", "不能移除最后一个 Server 节点，请使用卸载集群")
	}
	if IsServer(m.Role) && !force {
		if err := s.gateFor(ctx, cl, m, false, func(string, ...any) {}); err != nil {
			return nil, err
		}
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.node_remove", TargetType: "cluster", TargetID: clusterID,
		Locks:       memberLocks(clusterID, members),
		TriggeredBy: actor.Name, Params: map[string]any{"node_id": nodeID, "force": force},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runRemove(ctx, t, cl.ID, nodeID, force)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.node_remove", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": m.NodeName, "force": force},
	})
	return task, nil
}

func (s *Service) runRemove(ctx context.Context, t *ops.Task, clusterID, nodeID string, force bool) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return err
	}
	step, err := t.Step("优雅退出 Consul 集群 "+m.NodeName, m.NodeID)
	if err != nil {
		return err
	}
	if IsServer(m.Role) && !force {
		if err := s.gateFor(ctx, cl, m, false, step.Logf); err != nil {
			step.Finish(err, nil)
			return err
		}
	}
	tok, _ := s.managementToken(cl)
	left := false
	if c, err := s.client(cl, m, tok); err == nil {
		if err := c.AgentLeave(ctx); err == nil {
			left = true
			step.Logf("节点 %s 已执行 agent/leave", m.NodeName)
		}
	}
	if !left && IsServer(m.Role) {
		if api, _, err := s.apiClient(ctx, cl, m.ID); err == nil {
			rpcAddr := fmt.Sprintf("%s:%d", m.ClusterHost(), cl.Settings.ServerPort)
			if err := api.RaftRemovePeer(ctx, rpcAddr); err != nil && !force {
				step.Finish(err, nil)
				return err
			}
			step.Logf("已从 Raft 移除 Peer %s", rpcAddr)
		}
	}
	step.Finish(nil, nil)

	nc, sshErr := s.Remote().Open(ctx, t, m.NodeID, "清理主机 Consul 目录与 DNS 配置")
	if sshErr == nil {
		uerr := nc.Remote(ctx, "uninstall", UninstallScript())
		nc.Done(ctx, uerr)
		if uerr != nil && !force {
			return uerr
		}
	} else if !force {
		return sshErr
	}

	s.revokeMemberToken(ctx, cl, m)
	if err := db.DeleteClusterNode(ctx, s.DB.Writer, m.ID); err != nil {
		return err
	}
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

// ---- Uninstall, Reconcile & Maintenance ----

// PlanUninstall previews what an uninstall removes.
func (s *Service) PlanUninstall(ctx context.Context, clusterID string) (*cluster.UninstallPlan, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if s.InUse != nil {
		if msg := s.InUse(ctx, clusterID); msg != "" {
			return nil, conflict("cluster_in_use", "%s", msg)
		}
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	snaps, err := db.ListSnapshots(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	plan := &cluster.UninstallPlan{Nodes: []string{}, Snapshots: len(snaps), Warnings: []string{}}
	for _, m := range members {
		plan.Nodes = append(plan.Nodes, m.NodeName)
		if _, _, err := s.Remote().Connect(ctx, m.NodeID); err != nil {
			plan.UnreachableNodes = append(plan.UnreachableNodes, m.NodeName)
		}
	}
	if len(plan.UnreachableNodes) > 0 {
		plan.Warnings = append(plan.Warnings, fmt.Sprintf("以下节点当前不可达（若需强行移除记录请勾选 force）：%s", strings.Join(plan.UnreachableNodes, "、")))
	}
	if len(snaps) > 0 {
		plan.Warnings = append(plan.Warnings, fmt.Sprintf("将同步删除控制面保存的 %d 份 Raft 快照", len(snaps)))
	}
	_ = cl
	return plan, nil
}

// Uninstall removes Consul binaries, configs, DNS drop-ins, snapshots and cluster records.
func (s *Service) Uninstall(ctx context.Context, actor audit.Actor, clusterID, confirmName string, force bool) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if confirmName != cl.Name {
		return nil, badRequest("输入的集群名称 %q 与 %q 不一致", confirmName, cl.Name)
	}
	if s.InUse != nil {
		if msg := s.InUse(ctx, clusterID); msg != "" {
			return nil, conflict("cluster_in_use", "%s", msg)
		}
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.uninstall", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"force": force},
		Run: func(ctx context.Context, t *ops.Task) error {
			for _, m := range members {
				nc, err := s.Remote().Open(ctx, t, m.NodeID, "卸载 Consul 节点")
				if err != nil {
					if force {
						continue
					}
					return err
				}
				uerr := nc.Remote(ctx, "uninstall", UninstallScript())
				nc.Done(ctx, uerr)
				if uerr != nil && !force {
					return uerr
				}
			}
			snaps, _ := db.ListSnapshots(ctx, s.DB.Reader, clusterID)
			if err := db.DeleteCluster(ctx, s.DB.Writer, clusterID); err != nil {
				return err
			}
			for _, sn := range snaps {
				_ = os.Remove(sn.FilePath)
			}
			return nil
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.uninstall", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"force": force},
	})
	return task, nil
}

// Reconcile checks interrupted tasks and restores cluster operability.
func (s *Service) Reconcile(ctx context.Context, actor audit.Actor, clusterID string) (*cluster.ReconcileReport, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	rep, _, err := s.Remote().ReconcileTasks(ctx, "cluster", clusterID)
	if err != nil {
		return nil, err
	}
	if cl.InitState == db.InitInDoubt && cl.AdminTokenEncrypted != "" {
		if tok, terr := s.managementToken(cl); terr == nil {
			for _, m := range servers(members) {
				if c, err := s.client(cl, m, tok); err == nil {
					if _, err := c.ACLTokenSelf(ctx); err == nil {
						_ = db.SetClusterInitState(ctx, s.DB.Writer, cl.ID, db.InitInitialized, s.DB.Now())
						break
					}
				}
			}
		}
	}
	if rep.Resolved && cl.MaintenanceMode {
		_ = db.SetClusterMaintenance(ctx, s.DB.Writer, cl.ID, false, "", s.DB.Now())
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.reconcile", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, Summary: map[string]any{"resolved": rep.Resolved},
	})
	return rep, nil
}

// SetMaintenance toggles maintenance mode on a Consul cluster.
func (s *Service) SetMaintenance(ctx context.Context, actor audit.Actor, clusterID string, on bool) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	reason := ""
	if on {
		reason = "manual"
	}
	if err := db.SetClusterMaintenance(ctx, s.DB.Writer, cl.ID, on, reason, s.DB.Now()); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.maintenance", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, Summary: map[string]any{"enabled": on},
	})
}

var _ = sql.ErrNoRows
