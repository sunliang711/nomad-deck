package nomad

import (
	"context"
	"encoding/json"
	"fmt"
	"nomad-deck/internal/docker"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/sshx"
)

const (
	// NomadProxyDropIn is the systemd environment drop-in for nomad.service
	// when client artifact proxy is enabled.
	NomadProxyDropIn = "/etc/systemd/system/nomad.service.d/nomad-deck-proxy.conf"
	// NomadProxyDropInDir is the parent directory of NomadProxyDropIn.
	NomadProxyDropInDir = "/etc/systemd/system/nomad.service.d"
	// ArtifactProxyFile is the Nomad client config fragment allowing
	// artifact downloads to read proxy environment variables.
	ArtifactProxyFile = "84-artifact-proxy.hcl"
	// DefaultArtifactTestURL is the target probed when testing artifact proxy.
	DefaultArtifactTestURL = "https://github.com"
)

func init() {
	db.EncryptedFields = append(db.EncryptedFields,
		db.EncryptedField{Name: "clusters.config_json.proxy.password_encrypted",
			Query: `SELECT id, json_extract(config_json, '$.proxy.password_encrypted') FROM clusters
				WHERE COALESCE(json_extract(config_json, '$.proxy.password_encrypted'), '') != ''`},
		db.EncryptedField{Name: "clusters.config_json.artifact_proxy.password_encrypted",
			Query: `SELECT id, json_extract(config_json, '$.artifact_proxy.password_encrypted') FROM clusters
				WHERE COALESCE(json_extract(config_json, '$.artifact_proxy.password_encrypted'), '') != ''`},
		db.EncryptedField{Name: "cluster_nodes.node_config_json.artifact_proxy.password_encrypted",
			Query: `SELECT id, json_extract(node_config_json, '$.artifact_proxy.password_encrypted') FROM cluster_nodes
				WHERE COALESCE(json_extract(node_config_json, '$.artifact_proxy.password_encrypted'), '') != ''`},
	)
}

func wrapProxyErr(err error) error {
	if msg, ok := netx.ProxyValidationMessage(err); ok {
		return badRequest("%s", msg)
	}
	return err
}

func normalizeProxyMode(p *docker.PullProxy) *docker.PullProxy {
	return netx.NormalizeProxyMode(p)
}

func validateProxySetting(p *docker.PullProxy, label string) error {
	return wrapProxyErr(netx.ValidateProxySetting(p, label))
}

func applyProxyPassword(p **docker.PullProxy, old *docker.PullProxy, pass *string, aad string, keys *crypto.Keyring) error {
	return netx.ApplyProxyPassword(p, old, pass, aad, keys)
}

func (s *Service) effectiveArtifactProxy(ctx context.Context, cl *nomadCluster, members []*db.ClusterNode, m *db.ClusterNode) (string, []string, error) {
	if !IsClient(m.Role) {
		return "", nil, nil
	}
	l, err := s.artifactSource(ctx, cl, m)
	if err != nil {
		return "", nil, err
	}
	proxyURL, extra, err := s.resolveLayer(ctx, l, "Artifact 拉取代理")
	if err != nil || proxyURL == "" {
		return proxyURL, nil, err
	}
	return proxyURL, s.artifactNoProxyList(ctx, cl, members, extra), nil
}

func (s *Service) artifactNoProxyList(ctx context.Context, cl *nomadCluster, members []*db.ClusterNode, extra []string) []string {
	// Include loopback and RFC1918 private CIDRs so Nomad's built-in HTTP
	// service health checks against local/host NIC IPs never detour through an
	// outbound artifact proxy (especially on cloud hosts whose NodeHost is a
	// public domain or EIP while allocations bind to a private VPC address).
	set := map[string]bool{
		"localhost":      true,
		"127.0.0.1":      true,
		"::1":            true,
		"10.0.0.0/8":     true,
		"172.16.0.0/12":  true,
		"192.168.0.0/16": true,
	}
	for _, m := range members {
		if m.AdvertiseAddr != "" {
			set[m.AdvertiseAddr] = true
		}
		if h := m.ClusterHost(); h != "" {
			set[h] = true
		}
		if m.NodeHost != "" {
			set[m.NodeHost] = true
		}
	}
	if s.DB != nil && cl != nil {
		if integs, err := db.ListIntegrations(ctx, s.DB.Reader, cl.ID); err == nil {
			for _, ig := range integs {
				if vMembers, err := db.ListClusterNodes(ctx, s.DB.Reader, ig.TargetClusterID); err == nil {
					for _, vm := range vMembers {
						if vm.AdvertiseAddr != "" {
							set[vm.AdvertiseAddr] = true
						}
						if h := vm.ClusterHost(); h != "" {
							set[h] = true
						}
						if vm.NodeHost != "" {
							set[vm.NodeHost] = true
						}
					}
				}
			}
		}
	}
	for _, e := range extra {
		if trimmed := strings.TrimSpace(e); trimmed != "" {
			set[trimmed] = true
		}
	}
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func (s *Service) readProxyDropIn(ctx context.Context, nc *cluster.NodeCtx) string {
	out, err := nc.Run(ctx, "cat "+sshx.Quote(NomadProxyDropIn)+" 2>/dev/null || true")
	if err != nil {
		return ""
	}
	return out
}

func (s *Service) writeProxyDropIn(ctx context.Context, nc *cluster.NodeCtx, body string) error {
	if strings.TrimSpace(body) == "" {
		_, err := nc.Run(ctx, "rm -f "+sshx.Quote(NomadProxyDropIn)+" && systemctl daemon-reload")
		return err
	}
	if _, err := nc.Run(ctx, "install -d -m 0755 "+sshx.Quote(NomadProxyDropInDir)); err != nil {
		return err
	}
	if err := sshx.PutFile(ctx, nc.SSH, NomadProxyDropIn, []byte(body), "0600", "root:root", "0755"); err != nil {
		return err
	}
	_, err := nc.Run(ctx, "systemctl daemon-reload")
	return err
}

func (s *Service) applyProxyDropIn(ctx context.Context, cl *nomadCluster, members []*db.ClusterNode, nc *cluster.NodeCtx, m *db.ClusterNode) error {
	proxyURL, noProxy, err := s.effectiveArtifactProxy(ctx, cl, members, m)
	if err != nil {
		return err
	}
	if proxyURL == "" {
		return s.writeProxyDropIn(ctx, nc, "")
	}
	nc.Step.Logf("写入 Nomad Artifact 代理 drop-in（%s）", NomadProxyDropIn)
	return s.writeProxyDropIn(ctx, nc, RenderProxyDropIn(proxyURL, noProxy))
}

func (s *Service) probeProxyFromHost(ctx context.Context, nodeID, targetURL, proxyURL, errStatusFmt string) (*docker.ProxyTestResult, error) {
	res := &docker.ProxyTestResult{Registry: targetURL, Via: netx.RedactProxyURL(proxyURL)}
	n, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	var probe struct {
		Tools map[string]bool `json:"tools"`
	}
	_ = json.Unmarshal([]byte(n.ProbeJSON), &probe)
	var cmd string
	switch {
	case probe.Tools["curl"]:
		cmd = "curl -sS -o /dev/null -w '%{http_code}' --max-time 20 " + sshx.Quote(targetURL)
	case probe.Tools["wget"]:
		cmd = `sh -c 'out=$(wget -S -O /dev/null --timeout=20 --tries=1 "$1" 2>&1); rc=$?; code=$(printf "%s\n" "$out" | awk "/^  HTTP\\//{c=\$2} END{print c}"); if [ -n "$code" ]; then printf "%s" "$code"; exit 0; fi; printf "%s\n" "$out" >&2; exit $rc' _ ` + sshx.Quote(targetURL)
	default:
		return nil, conflict("no_http_client", "主机上没有 curl 或 wget，无法从节点测试代理")
	}
	script := "export NO_PROXY= no_proxy=; " + cmd
	var opts sshx.RunOptions
	if proxyURL != "" {
		script = `IFS= read -r _nd_p; export HTTPS_PROXY="$_nd_p" HTTP_PROXY="$_nd_p" https_proxy="$_nd_p" http_proxy="$_nd_p" NO_PROXY= no_proxy=; ` + cmd
		opts.Stdin = strings.NewReader(proxyURL + "\n")
	}
	start := time.Now()
	r, err := c.Run(ctx, script, opts)
	res.DurationMS = time.Since(start).Milliseconds()
	out := ""
	if r != nil {
		out = strings.TrimSpace(string(r.Stdout))
	}
	res.StatusCode, _ = strconv.Atoi(out)
	switch {
	case res.StatusCode == 407:
		res.Error = "代理要求认证或认证失败（HTTP 407）"
	case res.StatusCode >= 200 && res.StatusCode < 500:
		res.OK = true
	case err != nil:
		msg := err.Error()
		if r != nil && len(r.Stderr) > 0 {
			msg = strings.TrimSpace(string(r.Stderr))
		}
		res.Error = audit.RedactString(docker.ReURLCreds.ReplaceAllString(msg, "${1}***@"))
	default:
		res.Error = fmt.Sprintf(errStatusFmt, res.StatusCode)
	}
	return res, nil
}

// ArtifactProxyTestInput tests an unsaved cluster or node artifact proxy config.
type ArtifactProxyTestInput struct {
	ArtifactProxy         *docker.PullProxy `json:"artifact_proxy"`
	ArtifactProxyPassword *string           `json:"artifact_proxy_password"`
	TargetURL             string            `json:"target_url,omitempty"`
}

// TestArtifactProxy probes an outbound HTTPS target from a cluster member
// using the supplied (unsaved) artifact proxy configuration.
func (s *Service) TestArtifactProxy(ctx context.Context, actor audit.Actor, clusterID, nodeID string, in ArtifactProxyTestInput) (*docker.ProxyTestResult, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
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
	if !IsClient(m.Role) {
		return nil, badRequest("纯 Server 节点不运行 Artifact 下载")
	}
	p := normalizeProxyMode(in.ArtifactProxy)
	if err := validateProxySetting(p, "Artifact 拉取代理"); err != nil {
		return nil, err
	}
	aad := db.NodeArtifactProxyAAD(m.ID)
	if err := applyProxyPassword(&p, memberConfig(m).ArtifactProxy, in.ArtifactProxyPassword, aad, s.Keys); err != nil {
		return nil, err
	}
	chain, err := s.artifactSourceWith(ctx, cl, m, proxyLayer{source: ProxySourceSelf, p: p, aad: aad})
	if err != nil {
		return nil, err
	}
	proxyURL, _, err := s.resolveLayer(ctx, chain, "Artifact 拉取代理")
	if err != nil {
		return nil, err
	}
	target, err := testTargetURL(in.TargetURL, DefaultArtifactTestURL)
	if err != nil {
		return nil, err
	}
	res, err := s.probeProxyFromHost(ctx, nodeID, target, proxyURL, "目标站点返回 HTTP %d")
	if err != nil {
		return nil, err
	}
	res.Source = chain.source
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.artifact_proxy_test", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name,
		Summary: map[string]any{"node": m.NodeName, "ok": res.OK, "status": res.StatusCode, "mode": docker.ProxyMode(p)},
	})
	return res, nil
}

func (s *Service) prepareArtifactProxyInput(ctx context.Context, raw *docker.PullProxy, old *docker.PullProxy, pass *string, aad string) (*docker.PullProxy, error) {
	return s.prepareScopedProxy(ctx, raw, old, pass, aad, "Artifact 拉取代理")
}

// ArtifactProxySyncPreview summarizes installed Nomad clusters that follow the
// centralized system artifact proxy setting and would be restarted on sync.
type ArtifactProxySyncPreview struct {
	Count                 int      `json:"count"`
	Clusters              []string `json:"clusters"`
	RequiresSingleConfirm bool     `json:"requires_single_confirm"`
}

func (s *Service) artifactSyncTargets(ctx context.Context) ([]*nomadCluster, [][]*db.ClusterNode, bool, error) {
	clusters, err := db.ListClusters(ctx, s.DB.Reader, "nomad")
	if err != nil {
		return nil, nil, false, err
	}
	var outCl []*nomadCluster
	var outMembers [][]*db.ClusterNode
	requiresSingle := false
	for _, c := range clusters {
		if c.InitState != db.InitInitialized || c.MaintenanceMode {
			continue
		}
		cl, err := s.loadCluster(ctx, s.DB.Reader, c.ID)
		if err != nil {
			return nil, nil, false, err
		}
		members, err := db.ListClusterNodes(ctx, s.DB.Reader, c.ID)
		if err != nil {
			return nil, nil, false, err
		}
		var targets []*db.ClusterNode
		for _, m := range members {
			if m.InstallState != "installed" || !IsClient(m.Role) {
				continue
			}
			src, err := s.artifactSource(ctx, cl, m)
			if err != nil {
				return nil, nil, false, err
			}
			if src.normalized() == nil || src.p.Mode != "system" {
				continue
			}
			targets = append(targets, m)
			if cl.Mode == "single" && IsServer(m.Role) {
				requiresSingle = true
			}
		}
		if len(targets) > 0 {
			outCl = append(outCl, cl)
			outMembers = append(outMembers, targets)
		}
	}
	return outCl, outMembers, requiresSingle, nil
}

// PreviewArtifactProxySync reports which Nomad clusters follow the system
// artifact proxy and whether single-node confirmation is needed.
func (s *Service) PreviewArtifactProxySync(ctx context.Context) (*ArtifactProxySyncPreview, error) {
	cls, _, reqSingle, err := s.artifactSyncTargets(ctx)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(cls))
	for _, cl := range cls {
		names = append(names, cl.Name)
	}
	return &ArtifactProxySyncPreview{
		Count:                 len(cls),
		Clusters:              names,
		RequiresSingleConfirm: reqSingle,
	}, nil
}

// SyncNomadArtifactSystemProxy rolls out the centralized system artifact proxy
// setting to all initialized Nomad clusters/clients that inherit or follow system proxy.
func (s *Service) SyncNomadArtifactSystemProxy(ctx context.Context, actor audit.Actor, confirmSingle bool) ([]string, error) {
	cls, targetGroups, reqSingle, err := s.artifactSyncTargets(ctx)
	if err != nil {
		return nil, err
	}
	if reqSingle && !confirmSingle {
		return nil, conflict("quorum_gate", "包含单机模式的 Nomad 集群，同步 Artifact 代理会重启唯一节点并短时中断调度与 API，请确认继续")
	}
	// Pre-validate every affected member's effective proxy before queuing tasks.
	for i, cl := range cls {
		if err := s.validateArtifactTargets(ctx, cl, targetGroups[i]); err != nil {
			return nil, err
		}
	}
	var taskIDs []string
	for i, cl := range cls {
		task, err := s.submitArtifactProxyRollout(ctx, actor, cl, targetGroups[i], confirmSingle)
		if err != nil {
			return nil, err
		}
		taskIDs = append(taskIDs, task.ID)
	}
	return taskIDs, nil
}

// validateArtifactTargets resolves the effective Artifact proxy of every
// target so configuration errors surface before any task is queued.
func (s *Service) validateArtifactTargets(ctx context.Context, cl *nomadCluster, targets []*db.ClusterNode) error {
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return err
	}
	for _, m := range targets {
		if _, _, err := s.effectiveArtifactProxy(ctx, cl, members, m); err != nil {
			return fmt.Errorf("集群 %s 节点 %s：%w", cl.Name, m.NodeName, err)
		}
	}
	return nil
}

// submitArtifactProxyRollout queues a rolling re-apply of the Nomad client
// configuration on targets so their Artifact proxy takes effect.
func (s *Service) submitArtifactProxyRollout(ctx context.Context, actor audit.Actor, cl *nomadCluster, targets []*db.ClusterNode, confirmSingle bool) (*db.OperationTask, error) {
	clusterID := cl.ID
	targetIDs := map[string]bool{}
	nodeIDs := make([]string, 0, len(targets))
	for _, m := range targets {
		targetIDs[m.NodeID] = true
		nodeIDs = append(nodeIDs, m.NodeID)
	}
	allMembers, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action:      "cluster.artifact_proxy_sync",
		TargetType:  "cluster",
		TargetID:    clusterID,
		Locks:       memberLocks(clusterID, allMembers),
		TriggeredBy: actor.Name,
		Params:      map[string]any{"confirm_single_node": confirmSingle, "node_ids": nodeIDs},
		Run: func(ctx context.Context, t *ops.Task) error {
			freshCl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
			if err != nil {
				return err
			}
			if err := s.requireOperable(freshCl); err != nil {
				return err
			}
			freshMembers, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
			if err != nil {
				return err
			}
			gi, err := s.genInput(ctx, freshCl, freshMembers)
			if err != nil {
				return err
			}
			freshTargets := make([]*db.ClusterNode, 0, len(freshMembers))
			for _, m := range freshMembers {
				if targetIDs[m.NodeID] && m.InstallState == "installed" && IsClient(m.Role) {
					freshTargets = append(freshTargets, m)
				}
			}
			for _, m := range s.rollingOrder(ctx, freshCl, freshTargets) {
				if err := func() (err error) {
					nc, err := s.remote().Open(ctx, t, m.NodeID, "同步 Artifact 下载代理")
					if err != nil {
						return err
					}
					defer func() { nc.Done(ctx, err) }()
					if err := s.gateFor(ctx, freshCl, m, confirmSingle, nc.Step.Logf); err != nil {
						return err
					}
					return s.applyAndVerify(ctx, freshCl, nc, gi, m)
				}(); err != nil {
					return fmt.Errorf("滚动执行在 %s 处停止：%w", m.NodeName, err)
				}
			}
			return nil
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.artifact_proxy_sync", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node_ids": nodeIDs},
	})
	return task, nil
}
