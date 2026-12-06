package nomad

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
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

func normalizeProxyMode(p *PullProxy) *PullProxy {
	return netx.NormalizeProxyMode(p)
}

func validateProxySetting(p *PullProxy, label string) error {
	return wrapProxyErr(netx.ValidateProxySetting(p, label))
}

func applyProxyPassword(p **PullProxy, old *PullProxy, pass *string, aad string, keys *crypto.Keyring) error {
	return netx.ApplyProxyPassword(p, old, pass, aad, keys)
}

func resolveProxyURL(ctx context.Context, proxyMgr *netx.Manager, keys *crypto.Keyring, p *PullProxy, settingKey, aad, label string) (string, []string, error) {
	u, noProxy, err := netx.ResolveScopedProxyURL(ctx, proxyMgr, keys, p, settingKey, aad, label)
	if err != nil {
		return "", nil, wrapProxyErr(err)
	}
	return u, noProxy, nil
}

// hostOutboundProxy loads the host default outbound proxy of nodeID and the
// AAD of its password (nil when the host inherits).
func (s *Service) hostOutboundProxy(ctx context.Context, nodeID string) (*PullProxy, string, error) {
	if s.DB == nil || nodeID == "" {
		return nil, "", nil
	}
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, "", nil
	}
	if err != nil {
		return nil, "", fmt.Errorf("读取主机默认出站代理：%w", err)
	}
	p := netx.ParseScopedProxyJSON(n.OutboundProxyJSON)
	if p == nil {
		return nil, "", nil
	}
	return p, db.NodeOutboundProxyAAD(n.ID), nil
}

// effectiveArtifactProxySource picks the Artifact proxy that applies to a
// client and the AAD of its password. Host-level settings win over the
// cluster setting: the node's Artifact override, then the host default
// outbound proxy, then the cluster Artifact proxy; nil falls back to the
// system Artifact switch.
func (s *Service) effectiveArtifactProxySource(ctx context.Context, cl *nomadCluster, m *db.ClusterNode) (*PullProxy, string, error) {
	mc := memberConfig(m)
	if mc.ArtifactProxy != nil && mc.ArtifactProxy.Mode != "" {
		return mc.ArtifactProxy, db.NodeArtifactProxyAAD(m.ID), nil
	}
	return s.inheritedArtifactProxySource(ctx, cl, m)
}

// inheritedArtifactProxySource is the Artifact proxy a client inherits when
// it has no override of its own.
func (s *Service) inheritedArtifactProxySource(ctx context.Context, cl *nomadCluster, m *db.ClusterNode) (*PullProxy, string, error) {
	p, aad, err := s.hostOutboundProxy(ctx, m.NodeID)
	if err != nil || p != nil {
		return p, aad, err
	}
	if cl.Settings.ArtifactProxy != nil && cl.Settings.ArtifactProxy.Mode != "" {
		return cl.Settings.ArtifactProxy, db.ClusterArtifactProxyAAD(cl.ID), nil
	}
	return nil, "", nil
}

func (s *Service) effectiveArtifactProxy(ctx context.Context, cl *nomadCluster, members []*db.ClusterNode, m *db.ClusterNode) (string, []string, error) {
	if !IsClient(m.Role) {
		return "", nil, nil
	}
	p, aad, err := s.effectiveArtifactProxySource(ctx, cl, m)
	if err != nil {
		return "", nil, err
	}
	proxyURL, extra, err := resolveProxyURL(ctx, s.Proxy, s.Keys, p, netx.SettingUseForNomadArtifact, aad, "Artifact 拉取代理")
	if err != nil || proxyURL == "" {
		return proxyURL, nil, err
	}
	return proxyURL, s.artifactNoProxyList(ctx, cl, members, extra), nil
}

func (s *Service) artifactNoProxyList(ctx context.Context, cl *nomadCluster, members []*db.ClusterNode, extra []string) []string {
	set := map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true}
	for _, m := range members {
		if m.AdvertiseAddr != "" {
			set[m.AdvertiseAddr] = true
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

func (s *Service) probeProxyFromHost(ctx context.Context, nodeID, targetURL, proxyURL, errStatusFmt string) (*ProxyTestResult, error) {
	res := &ProxyTestResult{Registry: targetURL}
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
		res.Error = audit.RedactString(reURLCreds.ReplaceAllString(msg, "${1}***@"))
	default:
		res.Error = fmt.Sprintf(errStatusFmt, res.StatusCode)
	}
	return res, nil
}

// ArtifactProxyTestInput tests an unsaved cluster or node artifact proxy config.
type ArtifactProxyTestInput struct {
	ArtifactProxy         *PullProxy `json:"artifact_proxy"`
	ArtifactProxyPassword *string    `json:"artifact_proxy_password"`
	TargetURL             string     `json:"target_url,omitempty"`
}

// TestArtifactProxy probes an outbound HTTPS target from a cluster member
// using the supplied (unsaved) artifact proxy configuration.
func (s *Service) TestArtifactProxy(ctx context.Context, actor audit.Actor, clusterID, nodeID string, in ArtifactProxyTestInput) (*ProxyTestResult, error) {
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
	old := memberConfig(m).ArtifactProxy
	if p == nil {
		if p, aad, err = s.inheritedArtifactProxySource(ctx, cl, m); err != nil {
			return nil, err
		}
	} else {
		if err := applyProxyPassword(&p, old, in.ArtifactProxyPassword, aad, s.Keys); err != nil {
			return nil, err
		}
	}
	proxyURL, _, err := resolveProxyURL(ctx, s.Proxy, s.Keys, p, netx.SettingUseForNomadArtifact, aad, "Artifact 拉取代理")
	if err != nil {
		return nil, err
	}
	target := strings.TrimSpace(in.TargetURL)
	if target == "" {
		target = DefaultArtifactTestURL
	} else {
		u, err := url.Parse(target)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return nil, badRequest("测试目标 URL 需为 http(s) 地址")
		}
	}
	res, err := s.probeProxyFromHost(ctx, nodeID, target, proxyURL, "目标站点返回 HTTP %d")
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.artifact_proxy_test", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name,
		Summary: map[string]any{"node": m.NodeName, "ok": res.OK, "status": res.StatusCode, "mode": proxyMode(p)},
	})
	return res, nil
}

func (s *Service) prepareArtifactProxyInput(ctx context.Context, raw *PullProxy, old *PullProxy, pass *string, aad string) (*PullProxy, error) {
	p := normalizeProxyMode(raw)
	if err := validateProxySetting(p, "Artifact 拉取代理"); err != nil {
		return nil, err
	}
	if err := applyProxyPassword(&p, old, pass, aad, s.Keys); err != nil {
		return nil, err
	}
	if p != nil && p.Mode == "system" {
		if _, _, err := resolveProxyURL(ctx, s.Proxy, s.Keys, p, netx.SettingUseForNomadArtifact, aad, "Artifact 拉取代理"); err != nil {
			return nil, err
		}
	}
	return p, nil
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
			src, _, err := s.effectiveArtifactProxySource(ctx, cl, m)
			if err != nil {
				return nil, nil, false, err
			}
			if src != nil && (src.Mode == "none" || src.Mode == "custom") {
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
