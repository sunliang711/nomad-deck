package nomad

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"nomad-deck/internal/docker"
	"strings"
	"sync"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
)

// Every download a managed host makes (package manager, Docker image pulls,
// Nomad task artifacts) resolves its proxy through the same chain: the
// consumer's own setting, the host default outbound proxy, the Nomad
// cluster proxy. The first layer that sets a mode wins; nothing set means a
// direct connection. Mode "system" references the control-plane proxy.

// Sources of an effective proxy.
const (
	ProxySourceSelf    = "self"    // the consumer's own setting
	ProxySourceHost    = "host"    // the host default outbound proxy
	ProxySourceCluster = "cluster" // the Nomad cluster proxy
	ProxySourceDefault = "default" // nothing set: direct
)

type proxyLayer struct {
	source string
	p      *docker.PullProxy
	aad    string
}

func (l proxyLayer) normalized() *docker.PullProxy { return netx.NormalizeProxyMode(l.p) }

// pickProxy returns the first layer that sets a mode.
func pickProxy(layers ...proxyLayer) proxyLayer {
	for _, l := range layers {
		if p := l.normalized(); p != nil {
			l.p = p
			return l
		}
	}
	return proxyLayer{source: ProxySourceDefault}
}

// resolveLayer turns a picked layer into a proxy URL with credentials (""
// for direct) and its extra no-proxy entries.
func (s *Service) resolveLayer(ctx context.Context, l proxyLayer, label string) (string, []string, error) {
	u, noProxy, err := netx.ResolveScopedProxyURL(ctx, s.Proxy, s.Keys, l.normalized(), "", l.aad, label)
	if err != nil {
		return "", nil, wrapProxyErr(err)
	}
	return u, noProxy, nil
}

func hostLayer(n *db.Node) proxyLayer {
	if n == nil {
		return proxyLayer{source: ProxySourceHost}
	}
	return proxyLayer{source: ProxySourceHost, p: netx.ParseScopedProxyJSON(n.OutboundProxyJSON), aad: db.NodeOutboundProxyAAD(n.ID)}
}

func clusterLayer(cl *nomadCluster) proxyLayer {
	if cl == nil {
		return proxyLayer{source: ProxySourceCluster}
	}
	return proxyLayer{source: ProxySourceCluster, p: cl.Settings.Proxy, aad: db.ClusterProxyAAD(cl.ID)}
}

func pkgLayer(n *db.Node) proxyLayer {
	return proxyLayer{source: ProxySourceSelf, p: netx.ParseScopedProxyJSON(n.PkgProxyJSON), aad: db.NodePkgProxyAAD(n.ID)}
}

func artifactLayer(m *db.ClusterNode) proxyLayer {
	return proxyLayer{source: ProxySourceSelf, p: memberConfig(m).ArtifactProxy, aad: db.NodeArtifactProxyAAD(m.ID)}
}

func (d *dockerHost) pullLayer() proxyLayer {
	return proxyLayer{source: ProxySourceSelf, p: d.host.PullProxy, aad: docker.NodeProxyAAD(d.node.ID)}
}

// pullSource is the Docker pull proxy of the host.
func (d *dockerHost) pullSource() proxyLayer {
	return pickProxy(d.pullLayer(), hostLayer(d.node), clusterLayer(d.cl))
}

// pkgSource is the package manager proxy of a host in cluster cl (nil if none).
func pkgSource(n *db.Node, cl *nomadCluster) proxyLayer {
	return pickProxy(pkgLayer(n), hostLayer(n), clusterLayer(cl))
}

// hostCluster loads the Nomad cluster a host belongs to and its membership
// (both nil when the host is in no Nomad cluster).
func (s *Service) hostCluster(ctx context.Context, q db.Querier, nodeID string) (*nomadCluster, *db.ClusterNode, error) {
	id, err := db.NomadClusterOfNode(ctx, q, nodeID)
	if err != nil || id == "" {
		return nil, nil, err
	}
	cl, err := s.loadCluster(ctx, q, id)
	if err != nil {
		return nil, nil, err
	}
	m, err := db.GetClusterNode(ctx, q, id, nodeID)
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		return nil, nil, err
	}
	return cl, m, nil
}

// artifactSourceWith picks the Artifact proxy of member m given its own layer.
func (s *Service) artifactSourceWith(ctx context.Context, cl *nomadCluster, m *db.ClusterNode, self proxyLayer) (proxyLayer, error) {
	if s.DB == nil {
		return pickProxy(self, clusterLayer(cl)), nil
	}
	n, err := db.GetNode(ctx, s.DB.Reader, m.NodeID)
	if errors.Is(err, db.ErrNotFound) {
		return pickProxy(self, clusterLayer(cl)), nil
	}
	if err != nil {
		return proxyLayer{}, fmt.Errorf("读取主机默认出站代理：%w", err)
	}
	return pickProxy(self, hostLayer(n), clusterLayer(cl)), nil
}

// artifactSource is the Artifact proxy of member m.
func (s *Service) artifactSource(ctx context.Context, cl *nomadCluster, m *db.ClusterNode) (proxyLayer, error) {
	return s.artifactSourceWith(ctx, cl, m, artifactLayer(m))
}

// ---- Effective view ----

// EffectiveProxy is what a consumer actually uses and where it comes from.
type EffectiveProxy struct {
	Source string `json:"source"`
	// Mode is system, custom or none (direct).
	Mode  string `json:"mode"`
	URL   string `json:"url,omitempty"` // without credentials
	Error string `json:"error,omitempty"`
}

func (s *Service) effectiveOf(ctx context.Context, l proxyLayer, label string) EffectiveProxy {
	e := EffectiveProxy{Source: l.source, Mode: "none"}
	if p := l.normalized(); p != nil {
		e.Mode = p.Mode
	}
	u, _, err := s.resolveLayer(ctx, l, label)
	if err != nil {
		e.Error = err.Error()
		return e
	}
	e.URL = netx.RedactProxyURL(u)
	return e
}

// ControlPlaneProxyView describes the control-plane proxy hosts may reference.
type ControlPlaneProxyView struct {
	Configured bool     `json:"configured"`
	Type       string   `json:"type,omitempty"`
	Address    string   `json:"address,omitempty"`
	NoProxy    []string `json:"no_proxy,omitempty"`
}

// HostProxyCluster is the Nomad cluster of a host and its proxy.
type HostProxyCluster struct {
	ID    string                `json:"id"`
	Name  string                `json:"name"`
	Proxy *netx.ScopedProxyView `json:"proxy,omitempty"`
}

// HostProxyEffective lists what each consumer of a host actually uses.
// HostDefault is also what a consumer without its own setting inherits;
// Cluster is what the host default inherits when unset.
type HostProxyEffective struct {
	Cluster     EffectiveProxy  `json:"cluster"`
	HostDefault EffectiveProxy  `json:"host_default"`
	PkgManager  EffectiveProxy  `json:"pkg_manager"`
	DockerPull  EffectiveProxy  `json:"docker_pull"`
	Artifact    *EffectiveProxy `json:"artifact,omitempty"` // nil unless a Nomad client
}

// HostProxyView is every proxy layer of a host with its effective values.
type HostProxyView struct {
	NodeID          string                `json:"node_id"`
	ControlPlane    ControlPlaneProxyView `json:"control_plane"`
	Cluster         *HostProxyCluster     `json:"cluster,omitempty"`
	OutboundProxy   *netx.ScopedProxyView `json:"outbound_proxy,omitempty"`
	PkgProxy        *netx.ScopedProxyView `json:"pkg_proxy,omitempty"`
	DockerPullProxy *netx.ScopedProxyView `json:"docker_pull_proxy,omitempty"`
	ArtifactProxy   *netx.ScopedProxyView `json:"artifact_proxy,omitempty"`
	DockerMode      string                `json:"docker_mode"`
	NomadClient     bool                  `json:"nomad_client"`
	Effective       HostProxyEffective    `json:"effective"`
}

func (s *Service) controlPlaneProxyView(ctx context.Context) ControlPlaneProxyView {
	if s.Proxy == nil {
		return ControlPlaneProxyView{}
	}
	cfg, _, err := s.Proxy.Load(ctx)
	if err != nil || cfg == nil || cfg.Host == "" {
		return ControlPlaneProxyView{}
	}
	return ControlPlaneProxyView{Configured: true, Type: cfg.Type, Address: cfg.Address(), NoProxy: cfg.NoProxy}
}

// HostProxy returns every proxy layer of a host and what each consumer uses.
func (s *Service) HostProxy(ctx context.Context, nodeID string) (*HostProxyView, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	n := d.node
	v := &HostProxyView{
		NodeID:          n.ID,
		ControlPlane:    s.controlPlaneProxyView(ctx),
		OutboundProxy:   netx.ViewOfScopedProxy(netx.ParseScopedProxyJSON(n.OutboundProxyJSON)),
		PkgProxy:        netx.ViewOfScopedProxy(netx.ParseScopedProxyJSON(n.PkgProxyJSON)),
		DockerPullProxy: netx.ViewOfScopedProxy(netx.NormalizeProxyMode(d.host.PullProxy)),
		DockerMode:      n.DockerMode,
	}
	if d.cl != nil {
		v.Cluster = &HostProxyCluster{ID: d.cl.ID, Name: d.cl.Name, Proxy: netx.ViewOfScopedProxy(netx.NormalizeProxyMode(d.cl.Settings.Proxy))}
	}
	v.Effective.Cluster = s.effectiveOf(ctx, pickProxy(clusterLayer(d.cl)), "集群代理")
	v.Effective.HostDefault = s.effectiveOf(ctx, pickProxy(hostLayer(n), clusterLayer(d.cl)), "主机默认出站代理")
	v.Effective.PkgManager = s.effectiveOf(ctx, pkgSource(n, d.cl), "主机包管理器代理")
	v.Effective.DockerPull = s.effectiveOf(ctx, d.pullSource(), "Docker 镜像拉取代理")
	if d.member != nil && IsClient(d.member.Role) {
		v.NomadClient = true
		v.ArtifactProxy = netx.ViewOfScopedProxy(netx.NormalizeProxyMode(memberConfig(d.member).ArtifactProxy))
		l, err := s.artifactSource(ctx, d.cl, d.member)
		if err != nil {
			return nil, err
		}
		e := s.effectiveOf(ctx, l, "Artifact 拉取代理")
		v.Effective.Artifact = &e
	}
	return v, nil
}

// ---- Saving host-level proxies ----

// HostProxyInput updates a host's default outbound proxy and package manager
// proxy. Omitted fields keep their value; null resets to inherit.
type HostProxyInput struct {
	OutboundProxy         netx.ProxyPatch `json:"outbound_proxy"`
	OutboundProxyPassword *string         `json:"outbound_proxy_password"`
	PkgProxy              netx.ProxyPatch `json:"pkg_proxy"`
	PkgProxyPassword      *string         `json:"pkg_proxy_password"`
}

// HostProxySaveResult says which host-level proxies changed.
type HostProxySaveResult struct {
	OutboundChanged bool `json:"outbound_changed"`
	PkgChanged      bool `json:"pkg_changed"`
}

// prepareScopedProxy validates a proxy setting, carries over or encrypts its
// password and checks that a referenced control-plane proxy is usable.
func (s *Service) prepareScopedProxy(ctx context.Context, raw, old *docker.PullProxy, pass *string, aad, label string) (*docker.PullProxy, error) {
	p := normalizeProxyMode(raw)
	if p != nil && p.Mode == "none" {
		p.NoProxy = nil
	}
	if err := validateProxySetting(p, label); err != nil {
		return nil, err
	}
	if err := applyProxyPassword(&p, old, pass, aad, s.Keys); err != nil {
		return nil, err
	}
	if p != nil && p.Mode == "system" {
		if _, _, err := s.resolveLayer(ctx, proxyLayer{p: p, aad: aad}, label); err != nil {
			return nil, err
		}
	}
	return p, nil
}

func scopedProxyJSON(p *docker.PullProxy) (string, error) {
	if p == nil {
		return "{}", nil
	}
	b, err := json.Marshal(p)
	return string(b), err
}

// proxySummary describes a proxy setting for audit logs without credentials.
func proxySummary(p *docker.PullProxy) string {
	p = netx.NormalizeProxyMode(p)
	switch {
	case p == nil:
		return "inherit"
	case p.Mode == "custom":
		return "custom " + netx.RedactProxyURL(p.URL)
	default:
		return p.Mode
	}
}

// SaveHostProxy stores a host's default outbound proxy and package manager
// proxy. Applying a changed outbound proxy to Docker and the Nomad client is
// a separate step (SyncHostOutboundProxy).
func (s *Service) SaveHostProxy(ctx context.Context, actor audit.Actor, nodeID string, in HostProxyInput) (*HostProxySaveResult, error) {
	res := &HostProxySaveResult{}
	err := s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		n, err := db.GetNode(ctx, tx, nodeID)
		if errors.Is(err, db.ErrNotFound) {
			return badRequest("主机不存在")
		}
		if err != nil {
			return err
		}
		outJSON, pkgJSON := orDefaultJSON(n.OutboundProxyJSON), orDefaultJSON(n.PkgProxyJSON)
		if in.OutboundProxy.Set {
			p, err := s.prepareScopedProxy(ctx, in.OutboundProxy.Value, netx.ParseScopedProxyJSON(n.OutboundProxyJSON),
				in.OutboundProxyPassword, db.NodeOutboundProxyAAD(n.ID), "主机默认出站代理")
			if err != nil {
				return err
			}
			if outJSON, err = scopedProxyJSON(p); err != nil {
				return err
			}
		}
		if in.PkgProxy.Set {
			p, err := s.prepareScopedProxy(ctx, in.PkgProxy.Value, netx.ParseScopedProxyJSON(n.PkgProxyJSON),
				in.PkgProxyPassword, db.NodePkgProxyAAD(n.ID), "主机包管理器代理")
			if err != nil {
				return err
			}
			if pkgJSON, err = scopedProxyJSON(p); err != nil {
				return err
			}
		}
		res.OutboundChanged = outJSON != orDefaultJSON(n.OutboundProxyJSON)
		res.PkgChanged = pkgJSON != orDefaultJSON(n.PkgProxyJSON)
		if !res.OutboundChanged && !res.PkgChanged {
			return nil
		}
		if err := db.UpdateNodeProxies(ctx, tx, n.ID, outJSON, pkgJSON, s.DB.Now()); err != nil {
			return err
		}
		return s.Audit.Record(ctx, tx, audit.Event{Actor: actor, Action: "node.proxy", ResourceType: "node", ResourceID: n.ID,
			ResourceName: n.Name, Summary: map[string]any{
				"outbound_proxy": proxySummary(netx.ParseScopedProxyJSON(outJSON)), "outbound_proxy_changed": res.OutboundChanged,
				"pkg_proxy": proxySummary(netx.ParseScopedProxyJSON(pkgJSON)), "pkg_proxy_changed": res.PkgChanged,
			}})
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}

func orDefaultJSON(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return "{}"
	}
	return raw
}

// ---- Proxy tests ----

// HostProxyTestInput tests an unsaved host-level proxy from the host itself.
type HostProxyTestInput struct {
	// Scope is outbound (host default) or pkg_manager.
	Scope     string            `json:"scope"`
	Proxy     *docker.PullProxy `json:"proxy"`
	Password  *string           `json:"password"`
	TargetURL string            `json:"target_url,omitempty"`
}

func testTargetURL(raw, def string) (string, error) {
	target := strings.TrimSpace(raw)
	if target == "" {
		return def, nil
	}
	u, err := url.Parse(target)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", badRequest("测试目标 URL 需为 http(s) 地址")
	}
	return target, nil
}

// defaultPkgTestURL is a package repository of the host's distribution.
func defaultPkgTestURL(n *db.Node) string {
	var probe struct {
		Raw map[string]string `json:"raw"`
	}
	_ = json.Unmarshal([]byte(n.ProbeJSON), &probe)
	switch strings.ToLower(strings.TrimSpace(probe.Raw["os_id"])) {
	case "ubuntu":
		return "http://archive.ubuntu.com/ubuntu/"
	case "rocky":
		return "https://dl.rockylinux.org/pub/rocky/"
	case "almalinux":
		return "https://repo.almalinux.org/almalinux/"
	case "centos", "rhel", "fedora", "ol", "anolis", "openeuler":
		return "https://mirrors.fedoraproject.org/"
	default:
		if n.PackageManager == "dnf" {
			return "https://mirrors.fedoraproject.org/"
		}
		return "http://deb.debian.org/debian/"
	}
}

// TestHostProxy checks, from the host itself, that an unsaved host default
// outbound proxy or package manager proxy reaches a target. Leaving the
// proxy unset tests what it would inherit.
func (s *Service) TestHostProxy(ctx context.Context, actor audit.Actor, nodeID string, in HostProxyTestInput) (*docker.ProxyTestResult, error) {
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机不存在")
	}
	if err != nil {
		return nil, err
	}
	cl, _, err := s.hostCluster(ctx, s.DB.Reader, nodeID)
	if err != nil {
		return nil, err
	}
	var (
		chain  proxyLayer
		label  string
		target string
	)
	switch in.Scope {
	case "outbound":
		label = "主机默认出站代理"
		p, err := s.unsavedProxy(in.Proxy, netx.ParseScopedProxyJSON(n.OutboundProxyJSON), in.Password, db.NodeOutboundProxyAAD(n.ID), label)
		if err != nil {
			return nil, err
		}
		chain = pickProxy(proxyLayer{source: ProxySourceHost, p: p, aad: db.NodeOutboundProxyAAD(n.ID)}, clusterLayer(cl))
		if target, err = testTargetURL(in.TargetURL, DefaultArtifactTestURL); err != nil {
			return nil, err
		}
	case "pkg_manager":
		label = "主机包管理器代理"
		p, err := s.unsavedProxy(in.Proxy, netx.ParseScopedProxyJSON(n.PkgProxyJSON), in.Password, db.NodePkgProxyAAD(n.ID), label)
		if err != nil {
			return nil, err
		}
		chain = pickProxy(proxyLayer{source: ProxySourceSelf, p: p, aad: db.NodePkgProxyAAD(n.ID)}, hostLayer(n), clusterLayer(cl))
		if target, err = testTargetURL(in.TargetURL, defaultPkgTestURL(n)); err != nil {
			return nil, err
		}
	default:
		return nil, badRequest("scope 需为 outbound 或 pkg_manager")
	}
	proxyURL, _, err := s.resolveLayer(ctx, chain, label)
	if err != nil {
		return nil, err
	}
	res, err := s.probeProxyFromHost(ctx, nodeID, target, proxyURL, "目标站点返回 HTTP %d")
	if err != nil {
		return nil, err
	}
	res.Source = chain.source
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "node.proxy_test", ResourceType: "node", ResourceID: n.ID,
		ResourceName: n.Name, Summary: map[string]any{"scope": in.Scope, "ok": res.OK, "status": res.StatusCode, "source": chain.source}})
	return res, nil
}

// unsavedProxy validates an unsaved proxy and fills its password from the
// input or the stored setting (without checking the control-plane proxy,
// which resolving reports).
func (s *Service) unsavedProxy(raw, old *docker.PullProxy, pass *string, aad, label string) (*docker.PullProxy, error) {
	p := normalizeProxyMode(raw)
	if err := validateProxySetting(p, label); err != nil {
		return nil, err
	}
	if err := applyProxyPassword(&p, old, pass, aad, s.Keys); err != nil {
		return nil, err
	}
	return p, nil
}

// ClusterProxyTestInput tests an unsaved Nomad cluster proxy.
type ClusterProxyTestInput struct {
	Proxy     *docker.PullProxy `json:"proxy"`
	Password  *string           `json:"password"`
	TargetURL string            `json:"target_url,omitempty"`
}

// ClusterProxyTestRow is the outcome of a cluster proxy test on one member.
type ClusterProxyTestRow struct {
	NodeID   string `json:"node_id"`
	NodeName string `json:"node_name"`
	// HostOverride is true when the host default outbound proxy is set, so
	// the host does not use the cluster proxy.
	HostOverride bool                    `json:"host_override"`
	Result       *docker.ProxyTestResult `json:"result,omitempty"`
	Error        string                  `json:"error,omitempty"`
}

// TestClusterProxy checks an unsaved cluster proxy from every member host.
func (s *Service) TestClusterProxy(ctx context.Context, actor audit.Actor, clusterID string, in ClusterProxyTestInput) ([]ClusterProxyTestRow, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	p, err := s.unsavedProxy(clusterProxyMode(in.Proxy), cl.Settings.Proxy, in.Password, db.ClusterProxyAAD(cl.ID), "集群代理")
	if err != nil {
		return nil, err
	}
	proxyURL, _, err := s.resolveLayer(ctx, proxyLayer{source: ProxySourceCluster, p: p, aad: db.ClusterProxyAAD(cl.ID)}, "集群代理")
	if err != nil {
		return nil, err
	}
	target, err := testTargetURL(in.TargetURL, DefaultArtifactTestURL)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	rows := make([]ClusterProxyTestRow, len(members))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for i, m := range members {
		rows[i] = ClusterProxyTestRow{NodeID: m.NodeID, NodeName: m.NodeName}
		if n, err := db.GetNode(ctx, s.DB.Reader, m.NodeID); err == nil {
			rows[i].HostOverride = netx.ParseScopedProxyJSON(n.OutboundProxyJSON) != nil
		}
		wg.Add(1)
		go func(i int, nodeID string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			res, err := s.probeProxyFromHost(ctx, nodeID, target, proxyURL, "目标站点返回 HTTP %d")
			if err != nil {
				rows[i].Error = err.Error()
				return
			}
			res.Source = ProxySourceCluster
			rows[i].Result = res
		}(i, m.NodeID)
	}
	wg.Wait()
	ok := 0
	for _, r := range rows {
		if r.Result != nil && r.Result.OK {
			ok++
		}
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.proxy_test", ResourceType: "cluster", ResourceID: cl.ID,
		ResourceName: cl.Name, Summary: map[string]any{"mode": proxySummary(p), "members": len(rows), "ok": ok}})
	return rows, nil
}

// clusterProxyMode maps "none" to unset: a cluster proxy is either
// referenced, custom, or absent (direct).
func clusterProxyMode(p *docker.PullProxy) *docker.PullProxy {
	p = normalizeProxyMode(p)
	if p != nil && p.Mode == "none" {
		return nil
	}
	return p
}

// prepareClusterProxy validates and stores the password of a cluster proxy.
func (s *Service) prepareClusterProxy(ctx context.Context, raw, old *docker.PullProxy, pass *string, clusterID string) (*docker.PullProxy, error) {
	return s.prepareScopedProxy(ctx, clusterProxyMode(raw), old, pass, db.ClusterProxyAAD(clusterID), "集群代理")
}

// ---- Control-plane proxy references ----

// SystemProxyReferences counts host-side proxy settings that reference the
// control-plane proxy (mode system): cluster proxies, host default and
// package manager proxies, Docker pull and Nomad Artifact settings.
func (s *Service) SystemProxyReferences(ctx context.Context) (int, error) {
	count := 0
	isSystem := func(p *docker.PullProxy) bool {
		p = netx.NormalizeProxyMode(p)
		return p != nil && p.Mode == "system"
	}
	cls, err := db.ListClusters(ctx, s.DB.Reader, "nomad")
	if err != nil {
		return 0, err
	}
	for _, c := range cls {
		cl, err := s.loadCluster(ctx, s.DB.Reader, c.ID)
		if err != nil {
			return 0, err
		}
		if isSystem(cl.Settings.Proxy) {
			count++
		}
		members, err := db.ListClusterNodes(ctx, s.DB.Reader, c.ID)
		if err != nil {
			return 0, err
		}
		for _, m := range members {
			if isSystem(memberConfig(m).ArtifactProxy) {
				count++
			}
		}
	}
	nodes, err := db.ListNodes(ctx, s.DB.Reader)
	if err != nil {
		return 0, err
	}
	for _, n := range nodes {
		var dc docker.Config
		_ = json.Unmarshal([]byte(n.DockerConfigJSON), &dc)
		for _, p := range []*docker.PullProxy{netx.ParseScopedProxyJSON(n.OutboundProxyJSON), netx.ParseScopedProxyJSON(n.PkgProxyJSON), dc.PullProxy} {
			if isSystem(p) {
				count++
			}
		}
	}
	return count, nil
}

// ---- Revealing stored passwords ----

func (s *Service) decryptProxyPassword(p *docker.PullProxy, aad string) (string, error) {
	p = netx.NormalizeProxyMode(p)
	if p == nil || p.Mode != "custom" || p.PasswordEncrypted == "" {
		return "", nil
	}
	return s.Keys.DecryptString(p.PasswordEncrypted, aad)
}

// RevealHostProxyPassword returns the stored password of a host-level proxy
// setting: scope outbound (host default), pkg_manager, docker_pull or
// artifact (the host's Nomad client).
func (s *Service) RevealHostProxyPassword(ctx context.Context, actor audit.Actor, nodeID, scope string) (string, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return "", err
	}
	n := d.node
	var (
		p   *docker.PullProxy
		aad string
	)
	switch scope {
	case "outbound":
		p, aad = netx.ParseScopedProxyJSON(n.OutboundProxyJSON), db.NodeOutboundProxyAAD(n.ID)
	case "pkg_manager":
		p, aad = netx.ParseScopedProxyJSON(n.PkgProxyJSON), db.NodePkgProxyAAD(n.ID)
	case "docker_pull":
		p, aad = d.host.PullProxy, docker.NodeProxyAAD(n.ID)
	case "artifact":
		if d.member == nil {
			return "", badRequest("主机不是 Nomad 集群成员")
		}
		p, aad = memberConfig(d.member).ArtifactProxy, db.NodeArtifactProxyAAD(d.member.ID)
	default:
		return "", badRequest("scope 需为 outbound、pkg_manager、docker_pull 或 artifact")
	}
	pass, err := s.decryptProxyPassword(p, aad)
	if err != nil {
		return "", err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "node.proxy_password_reveal", ResourceType: "node",
		ResourceID: n.ID, ResourceName: n.Name, Summary: map[string]any{"scope": scope}})
	return pass, nil
}

// RevealClusterProxyPassword returns the stored password of a cluster proxy.
func (s *Service) RevealClusterProxyPassword(ctx context.Context, actor audit.Actor, clusterID string) (string, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return "", err
	}
	pass, err := s.decryptProxyPassword(cl.Settings.Proxy, db.ClusterProxyAAD(cl.ID))
	if err != nil {
		return "", err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.proxy_password_reveal", ResourceType: "cluster",
		ResourceID: cl.ID, ResourceName: cl.Name})
	return pass, nil
}
