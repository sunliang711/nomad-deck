package nomad

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/docker"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/release"
	"nomad-deck/internal/sshx"
)

// Docker Engine is a host-level component. A host is in one of three
// modes: managed (installed and configured by NomadDeck from the official
// repository), external (installed by someone else; only its image pull
// proxy may be managed) or absent.

func init() {
	db.EncryptedFields = append(db.EncryptedFields,
		db.EncryptedField{Name: "nodes.docker_config_json.pull_proxy.password_encrypted",
			Query: `SELECT id, json_extract(docker_config_json, '$.pull_proxy.password_encrypted') FROM nodes
				WHERE COALESCE(json_extract(docker_config_json, '$.pull_proxy.password_encrypted'), '') != ''`},
		db.EncryptedField{Name: "clusters.config_json.docker_defaults.pull_proxy.password_encrypted",
			Query: `SELECT id, json_extract(config_json, '$.docker_defaults.pull_proxy.password_encrypted') FROM clusters
				WHERE COALESCE(json_extract(config_json, '$.docker_defaults.pull_proxy.password_encrypted'), '') != ''`},
	)
}

// dockerHost bundles a host with its Docker context.
type dockerHost struct {
	node      *db.Node
	clusterID string // Nomad cluster of the host ("" if none)
	cl        *Cluster
	member    *db.ClusterNode
	host      docker.Config // host overrides
	defaults  docker.Config // cluster defaults (never carry a pull proxy)
}

func (d *dockerHost) effective() docker.Config {
	eff := docker.Merge(d.defaults, d.host)
	if eff.LogMaxSize == "" {
		eff.LogMaxSize = "50m"
	}
	if eff.LogMaxFile == 0 {
		eff.LogMaxFile = 3
	}
	return eff
}

// DockerHostNode loads a node for Docker operations, with the same checks as
// the Docker management operations.
func (s *Service) DockerHostNode(ctx context.Context, nodeID string) (*db.Node, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	return d.node, nil
}

func (s *Service) loadDockerHost(ctx context.Context, nodeID string) (*dockerHost, error) {
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机不存在")
	}
	if err != nil {
		return nil, err
	}
	d := &dockerHost{node: n}
	_ = json.Unmarshal([]byte(n.DockerConfigJSON), &d.host)
	if d.clusterID, err = db.NomadClusterOfNode(ctx, s.DB.Reader, nodeID); err != nil {
		return nil, err
	}
	if d.clusterID != "" {
		if d.cl, err = s.loadCluster(ctx, s.DB.Reader, d.clusterID); err != nil {
			return nil, err
		}
		if len(d.cl.Settings.DockerDefaults) > 0 {
			_ = json.Unmarshal(d.cl.Settings.DockerDefaults, &d.defaults)
			d.defaults.PullProxy = nil
		}
		d.member, _ = db.GetClusterNode(ctx, s.DB.Reader, d.clusterID, nodeID)
	}
	return d, nil
}

func dockerTarget(n *db.Node) (release.DockerTarget, error) {
	var probe struct {
		Raw map[string]string `json:"raw"`
	}
	_ = json.Unmarshal([]byte(n.ProbeJSON), &probe)
	if len(probe.Raw) == 0 {
		return release.DockerTarget{}, conflict("node_not_probed", "主机尚未完成连通性测试，无法确定 Docker 仓库")
	}
	t, err := release.DockerTargetFromProbe(probe.Raw, n.Arch)
	if err != nil {
		return t, conflict("docker_unsupported", "%v", err)
	}
	if t.Format == "rpm" && n.PackageManager != "dnf" {
		return t, conflict("docker_unsupported", "托管 Docker 需要 dnf，主机的包管理器为 %s", n.PackageManager)
	}
	return t, nil
}

// pullProxyURL resolves the host's pull proxy (its own setting, the host
// default outbound proxy, then the cluster proxy) to a URL with credentials
// ("" for direct).
func (s *Service) pullProxyURL(ctx context.Context, d *dockerHost) (string, []string, error) {
	return s.resolveLayer(ctx, d.pullSource(), "Docker 镜像拉取代理")
}

// noProxyList is the no-proxy list: loopback, the Nomad cluster members
// and the configured entries.
func (s *Service) noProxyList(ctx context.Context, d *dockerHost, extra []string) []string {
	set := map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true}
	if d.clusterID != "" {
		ms, _ := db.ListClusterNodes(ctx, s.DB.Reader, d.clusterID)
		for _, m := range ms {
			set[m.AdvertiseAddr] = true
			set[m.ClusterHost()] = true
		}
	}
	for _, e := range extra {
		set[e] = true
	}
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// RenderProxyDropIn renders the systemd drop-in carrying the proxy
// environment variables (both uppercase and lowercase) for a service.
func RenderProxyDropIn(proxyURL string, noProxy []string) string {
	q := func(k, v string) string { return strconv.Quote(k + "=" + v) }
	np := strings.Join(noProxy, ",")
	return fmt.Sprintf("%s\n[Service]\nEnvironment=%s %s %s %s %s %s\n", ManagedMark,
		q("HTTP_PROXY", proxyURL), q("HTTPS_PROXY", proxyURL), q("NO_PROXY", np),
		q("http_proxy", proxyURL), q("https_proxy", proxyURL), q("no_proxy", np))
}

// ---- Scripts ----

// dockerWriteConfigScript validates a staged daemon.json, swaps it in
// atomically, restarts Docker and verifies it; on failure the previous
// file is restored and Docker restarted again.
func dockerWriteConfigScript(staged string, start bool) string {
	return fmt.Sprintf(`set -e
dockerd --validate --config-file %[1]s
[ -f %[2]s ] && cp -p %[2]s %[2]s.nd-prev || rm -f %[2]s.nd-prev
mv -f %[1]s %[2]s
printf '%%s\n' %[4]s > %[3]s
if ! { systemctl enable containerd docker >/dev/null 2>&1; systemctl restart docker && timeout 60 docker info >/dev/null 2>&1; }; then
  echo "新配置下 Docker 未能就绪，恢复原配置"
  if [ -f %[2]s.nd-prev ]; then mv -f %[2]s.nd-prev %[2]s; else rm -f %[2]s; fi
  systemctl restart docker || true
  exit 1
fi
rm -f %[2]s.nd-prev
docker version --format '{{.Server.Version}}'
`, staged, docker.DaemonJSONPath, docker.MarkerPath, sshx.Quote(ManagedMark+" (daemon.json)"))
}

// ---- Views ----

// DockerView is the Docker state of a host.
type DockerView struct {
	NodeID            string                `json:"node_id"`
	Mode              string                `json:"mode"`
	Status            string                `json:"status"`
	Version           string                `json:"version"`
	ClusterID         string                `json:"cluster_id,omitempty"`
	Repository        string                `json:"repository,omitempty"`
	Unsupported       string                `json:"unsupported_reason,omitempty"`
	HostConfig        docker.ConfigView     `json:"host_config"`
	Effective         docker.ConfigView     `json:"effective"`
	Defaults          *docker.ConfigView    `json:"cluster_defaults,omitempty"`
	HostOutboundProxy *netx.ScopedProxyView `json:"host_outbound_proxy,omitempty"`
	// PullProxyEffective is the pull proxy the host actually uses.
	PullProxyEffective EffectiveProxy `json:"pull_proxy_effective"`
	// PullProxyInherited is what the host uses without its own pull proxy.
	PullProxyInherited EffectiveProxy `json:"pull_proxy_inherited"`
	// ControlPlaneProxy is the control-plane proxy mode "system" references.
	ControlPlaneProxy ControlPlaneProxyView `json:"control_plane_proxy"`
	// ConfigState tells whether the effective configuration is applied:
	// synced, pending, unknown ("" without Docker).
	ConfigState string `json:"config_state,omitempty"`
}

// GetDocker returns a host's Docker mode, version and configuration.
func (s *Service) GetDocker(ctx context.Context, nodeID string) (*DockerView, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	v := &DockerView{NodeID: d.node.ID, Mode: d.node.DockerMode, Status: d.node.DockerStatus, Version: d.node.DockerVersion,
		ClusterID: d.clusterID, HostConfig: docker.ViewOf(d.host), Effective: docker.ViewOf(d.effective()),
		HostOutboundProxy:  netx.ViewOfScopedProxy(netx.ParseScopedProxyJSON(d.node.OutboundProxyJSON)),
		PullProxyEffective: s.effectiveOf(ctx, d.pullSource(), "Docker 镜像拉取代理"),
		PullProxyInherited: s.effectiveOf(ctx, pickProxy(hostLayer(d.node), clusterLayer(d.cl)), "Docker 镜像拉取代理"),
		ControlPlaneProxy:  s.controlPlaneProxyView(ctx),
		ConfigState:        s.dockerConfigState(ctx, d)}
	if d.clusterID != "" {
		dv := docker.ViewOf(d.defaults)
		v.Defaults = &dv
	}
	if t, err := dockerTarget(d.node); err == nil {
		v.Repository = t.String()
	} else {
		v.Unsupported = err.Error()
	}
	return v, nil
}

// ---- Tasks ----

// DockerInstallInput installs, adopts or upgrades Docker on a host.
type DockerInstallInput struct {
	Version  string `json:"version"`
	UseProxy *bool  `json:"use_proxy"`
	// Confirm accepts a major version change.
	Confirm bool `json:"confirm"`
	// Drain forces a drain even when an in-place upgrade is allowed.
	Drain bool `json:"drain"`
	// AllowInterruption accepts container interruption for upgrades that
	// cannot run in place on hosts that cannot be drained.
	AllowInterruption bool `json:"allow_interruption"`
}

func (s *Service) dockerLocks(d *dockerHost) []ops.LockReq {
	locks := []ops.LockReq{{Key: ops.HostLock(d.node.ID, "docker"), Mode: ops.Exclusive}}
	if d.clusterID != "" {
		locks = append(locks, ops.LockReq{Key: ops.ClusterLock(d.clusterID), Mode: ops.Shared})
	}
	return locks
}

func (s *Service) dockerRemote() *cluster.Remote {
	return &cluster.Remote{DB: s.DB, Hosts: s.Hosts, Product: "docker", OpLock: docker.OpLockPath}
}

// fetchDocker downloads and verifies the package set of a version for a host.
func (s *Service) fetchDocker(ctx context.Context, step *ops.Step, hc *cluster.HTTPClient, n *db.Node, version string) ([]*release.Artifact, error) {
	t, err := dockerTarget(n)
	if err != nil {
		return nil, err
	}
	if hc.UseProxy {
		step.Logf("未缓存的安装包经系统代理 %s 下载，已缓存的直接使用", hc.ProxyAddr)
	}
	step.Logf("Docker 仓库 %s，目标版本 %s", t, version)
	defer step.Interruptible()()
	return s.Releases.Docker(ctx).Fetch(ctx, hc.Client, t, version, step.Log())
}

// stageDocker relays verified packages to the host's staging directory
// (SHA-256 re-checked on the host) and returns the directory.
func (s *Service) stageDocker(ctx context.Context, t *ops.Task, nc *cluster.NodeCtx, arts []*release.Artifact, sub string) (string, error) {
	rate := int64(db.IntSetting(ctx, s.DB.Reader, "release.transfer_rate_limit", 0))
	dir := fmt.Sprintf("/opt/nomad-deck/.staging/%s/docker-%s", t.RemoteOpID, sub)
	for _, a := range arts {
		nc.Step.Logf("分发 %s（%d 字节）", a.PayloadName, a.PayloadSize)
		// Package file names carry "~" and ":"; stage them as <package>.<ext>.
		dest := dir + "/" + a.Product + docker.FilepathExt(a.PayloadName)
		if err := s.Hosts.InstallArtifact(ctx, nc.SSH, t.RemoteOpID, a, dest, "0644", rate); err != nil {
			return "", err
		}
	}
	return dir, nil
}

// packageManagerProxy resolves the proxy host package managers use: the
// host's package manager setting, the host default outbound proxy, then the
// cluster proxy.
func (s *Service) packageManagerProxy(ctx context.Context, d *dockerHost) (docker.PkgProxy, error) {
	if d == nil || d.node == nil {
		return docker.PkgProxy{}, nil
	}
	proxyURL, noProxy, err := s.resolveLayer(ctx, pkgSource(d.node, d.cl), "主机包管理器代理")
	if err != nil || proxyURL == "" {
		return docker.PkgProxy{}, err
	}
	return docker.PkgProxy{URL: proxyURL, NoProxy: noProxy}, nil
}

// installDockerPackages runs the dependency precheck and installs the
// staged packages.
func (s *Service) installDockerPackages(ctx context.Context, nc *cluster.NodeCtx, d *dockerHost, format, dir string, downgrade bool) error {
	pp, err := s.packageManagerProxy(ctx, d)
	if err != nil {
		return err
	}
	if pp.URL != "" {
		nc.Step.Logf("包管理器依赖检查与安装将经代理 %s 执行", netx.RedactProxyURL(pp.URL))
	}
	if format == "rpm" {
		kr, err := s.Releases.Docker(ctx).ArmoredRPMKey()
		if err != nil {
			return err
		}
		if err := sshx.PutFile(ctx, nc.SSH, docker.KeyFile, []byte(kr), "0644", "root:root", "0755"); err != nil {
			return err
		}
	}
	if !downgrade {
		nc.Step.Logf("依赖预检")
		if err := nc.Remote(ctx, "docker-precheck", docker.PrecheckScript(format, dir, pp)); err != nil {
			return err
		}
	}
	if err := nc.Remote(ctx, "docker-install", docker.InstallScript(format, dir, pp, downgrade)); err != nil {
		return err
	}
	_, _ = nc.Run(ctx, "rm -rf -- "+sshx.Quote(dir))
	return nil
}

// writeDaemonConfig renders, validates and activates daemon.json (managed
// mode) or the proxy drop-in (external mode), restarting Docker.
func (s *Service) writeDaemonConfig(ctx context.Context, nc *cluster.NodeCtx, d *dockerHost, mode string, firstInstall bool) (string, error) {
	eff := d.effective()
	proxyURL, extra, err := s.pullProxyURL(ctx, d)
	if err != nil {
		return "", err
	}
	noProxy := s.noProxyList(ctx, d, extra)
	if mode == "external" {
		if proxyURL == "" {
			_, err := nc.Run(ctx, "rm -f "+docker.ProxyDropInPath+" && systemctl daemon-reload && systemctl restart docker && docker info >/dev/null")
			return "", err
		}
		if err := sshx.PutFile(ctx, nc.SSH, docker.ProxyDropInPath, []byte(RenderProxyDropIn(proxyURL, noProxy)), "0600", "root:root", "0755"); err != nil {
			return "", err
		}
		out, err := nc.Run(ctx, "systemctl daemon-reload && systemctl restart docker && timeout 60 docker info >/dev/null && docker version --format '{{.Server.Version}}'")
		nc.Step.Logf("镜像拉取代理已写入 docker.service drop-in")
		if err == nil {
			s.recordDockerApplied(ctx, d, mode)
		}
		return strings.TrimSpace(out), err
	}
	body, err := docker.RenderDaemonJSON(eff, proxyURL, noProxy, firstInstall)
	if err != nil {
		return "", err
	}
	if !firstInstall {
		// data-root may only be set at first install: keep whatever is active.
		if cur, err := nc.Run(ctx, "cat "+docker.DaemonJSONPath+" 2>/dev/null || true"); err == nil {
			var m map[string]any
			if json.Unmarshal([]byte(cur), &m) == nil {
				if dr, ok := m["data-root"].(string); ok && dr != "" {
					var nm map[string]any
					_ = json.Unmarshal(body, &nm)
					nm["data-root"] = dr
					body, _ = json.MarshalIndent(nm, "", "  ")
					body = append(body, '\n')
				}
			}
		}
	}
	mode0 := "0644"
	if proxyURL != "" && strings.Contains(proxyURL, "@") {
		mode0 = "0600"
	}
	staged := docker.DaemonJSONPath + ".nd-new"
	if err := sshx.PutFile(ctx, nc.SSH, staged, body, mode0, "root:root", "0755"); err != nil {
		return "", err
	}
	out, err := nc.Run(ctx, dockerWriteConfigScript(staged, firstInstall))
	if err != nil {
		return "", fmt.Errorf("daemon.json 校验或生效失败：%w", err)
	}
	s.recordDockerApplied(ctx, d, mode)
	nc.Step.Logf("托管的 daemon.json 已校验并生效（live-restore、日志轮转%s%s）",
		map[bool]string{true: "、镜像拉取代理", false: ""}[proxyURL != ""],
		map[bool]string{true: "、自定义扩展配置", false: ""}[len(eff.ExtraDaemonJSON) > 0])
	return strings.TrimSpace(out), nil
}

// waitDockerDriver waits until the Nomad client on the host reports a
// healthy Docker driver (no-op for hosts that are not Nomad clients).
func (s *Service) waitDockerDriver(ctx context.Context, d *dockerHost, log func(string, ...any)) error {
	if d.member == nil || !IsClient(d.member.Role) || d.cl == nil || d.cl.InitState != db.InitInitialized {
		return nil
	}
	id := memberConfig(d.member).ClientNodeID
	if id == "" {
		return nil
	}
	deadline := time.Now().Add(3 * time.Minute)
	var last error
	for time.Now().Before(deadline) {
		api, _, err := s.apiClient(ctx, d.cl, "")
		if err == nil {
			var n *NodeDetail
			if n, err = api.Node(ctx, id); err == nil {
				if dr, ok := n.Drivers["docker"]; ok && dr.Detected && dr.Healthy {
					log("Nomad Docker 驱动健康")
					return nil
				}
				err = errors.New("Docker 驱动尚未健康")
			}
		}
		last = err
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
	return fmt.Errorf("Nomad Docker 驱动未恢复健康：%v", last)
}

func (s *Service) recordDocker(ctx context.Context, d *dockerHost, mode, version string) error {
	b, _ := json.Marshal(d.host)
	d.node.DockerMode, d.node.DockerStatus, d.node.DockerVersion = mode, "running", version
	return db.UpdateNodeDocker(ctx, s.DB.Writer, d.node.ID, mode, "running", version, string(b), s.DB.Now())
}

// installDockerOn performs a fresh managed install on an open host session.
func (s *Service) installDockerOn(ctx context.Context, t *ops.Task, nc *cluster.NodeCtx, d *dockerHost, arts []*release.Artifact, version string) error {
	target, err := dockerTarget(d.node)
	if err != nil {
		return err
	}
	dir, err := s.stageDocker(ctx, t, nc, arts, version)
	if err != nil {
		return err
	}
	if err := s.installDockerPackages(ctx, nc, d, target.Format, dir, false); err != nil {
		return err
	}
	got, err := s.writeDaemonConfig(ctx, nc, d, "managed", true)
	if err != nil {
		return err
	}
	if got != version {
		return fmt.Errorf("docker 报告的版本 %q 与期望的 %s 不一致", got, version)
	}
	if err := s.recordDocker(ctx, d, "managed", version); err != nil {
		return err
	}
	return s.waitDockerDriver(ctx, d, nc.Step.Logf)
}

// InstallDocker installs Docker on a host (absent mode), or converts an
// external installation to managed (adopt=true; refused while containers run).
func (s *Service) InstallDocker(ctx context.Context, actor audit.Actor, nodeID string, in DockerInstallInput, adopt bool) (*db.OperationTask, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	switch {
	case adopt && d.node.DockerMode != "external":
		return nil, conflict("not_external", "只有 external 模式的主机可以转为托管（当前 %s）", d.node.DockerMode)
	case !adopt && d.node.DockerMode != "absent":
		return nil, conflict("docker_present", "主机已安装 Docker（%s 模式）", d.node.DockerMode)
	}
	in.Version = docker.InstallVersion(in.Version, d.effective().Version)
	if in.Version != "latest" {
		if err := docker.ValidVersion(in.Version); err != nil {
			return nil, err
		}
	}
	if _, err := dockerTarget(d.node); err != nil {
		return nil, err
	}
	if issues := cluster.HostIssues(d.node); cluster.Blocking(issues) != nil {
		return nil, cluster.Blocking(issues)
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForDockerInstall, in.UseProxy)
	if err != nil {
		return nil, err
	}
	if _, err := s.packageManagerProxy(ctx, d); err != nil {
		return nil, err
	}
	action := "docker.install"
	if adopt {
		action = "docker.adopt"
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: action, TargetType: "node", TargetID: nodeID, Locks: s.dockerLocks(d),
		TriggeredBy: actor.Name, Params: map[string]any{"version": in.Version, "use_proxy": hc.UseProxy},
		Run: func(ctx context.Context, t *ops.Task) error {
			version := in.Version
			step, err := t.Step("下载并校验 Docker "+version, "")
			if err != nil {
				return err
			}
			// 留空时从已验签的官方仓库索引选择最新版，实际安装与记录使用解析后的版本。
			if version, err = s.resolveDockerVersion(ctx, step, hc, d.node, version); err != nil {
				step.Finish(err, nil)
				return err
			}
			arts, err := s.fetchDocker(ctx, step, hc, d.node, version)
			step.Finish(err, nil)
			if err != nil {
				return err
			}
			nc, err := s.dockerRemote().Open(ctx, t, nodeID, "安装 Docker 到")
			if err != nil {
				return err
			}
			defer func() { nc.Done(ctx, err) }()
			if adopt {
				if err = nc.Remote(ctx, "docker-uninstall-external", docker.UninstallExternalScript); err != nil {
					return err
				}
			}
			err = s.installDockerOn(ctx, t, nc, d, arts, version)
			return err
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: action, ResourceType: "node", ResourceID: nodeID,
		ResourceName: d.node.Name, OperationTaskID: task.ID, Summary: map[string]any{"version": in.Version, "use_proxy": hc.UseProxy}})
	return task, nil
}

// classifyDockerUpgrade decides whether an upgrade may run in place: the
// target must be the next patch of the current minor and containerd.io
// must only move within its minor (Docker only guarantees live-restore
// across such patch upgrades). Everything else needs a drain.
func classifyDockerUpgrade(cur, target, curContainerd, targetContainerd string) docker.UpgradeKind {
	cm, cn, cp, err1 := docker.SplitVersion(cur)
	tm, tn, tp, err2 := docker.SplitVersion(target)
	if err1 != nil || err2 != nil {
		return docker.UpgradeKind{Reason: "无法解析版本号"}
	}
	if cm != tm || cn != tn {
		return docker.UpgradeKind{Reason: "跨小版本或主版本升级，Docker 不保证 live-restore 接管运行中的容器"}
	}
	if tp != cp+1 {
		return docker.UpgradeKind{Reason: fmt.Sprintf("跳过了补丁版本（%s → %s）", cur, target)}
	}
	if curContainerd != "" && targetContainerd != "" {
		am, an, ap, e1 := docker.SplitVersion(curContainerd)
		bm, bn, bp, e2 := docker.SplitVersion(targetContainerd)
		if e1 != nil || e2 != nil || am != bm || an != bn || bp < ap {
			return docker.UpgradeKind{Reason: fmt.Sprintf("containerd.io 不是补丁升级（%s → %s）", curContainerd, targetContainerd)}
		}
	}
	return docker.UpgradeKind{InPlace: true, Reason: "下一个补丁版本，live-restore 可保持容器运行"}
}

// UpgradeDocker upgrades a managed Docker installation on one host.
func (s *Service) UpgradeDocker(ctx context.Context, actor audit.Actor, nodeID string, in DockerInstallInput) (*db.OperationTask, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if err := s.checkDockerUpgrade(d, in); err != nil {
		return nil, err
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForDockerInstall, in.UseProxy)
	if err != nil {
		return nil, err
	}
	if _, err := s.packageManagerProxy(ctx, d); err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "docker.upgrade", TargetType: "node", TargetID: nodeID, Locks: s.dockerLocks(d),
		TriggeredBy: actor.Name, Params: map[string]any{"from": d.node.DockerVersion, "to": in.Version, "use_proxy": hc.UseProxy,
			"drain": in.Drain, "allow_interruption": in.AllowInterruption},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.upgradeDockerHost(ctx, t, nodeID, in, hc)
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.upgrade", ResourceType: "node", ResourceID: nodeID,
		ResourceName: d.node.Name, OperationTaskID: task.ID, Summary: map[string]any{"from": d.node.DockerVersion, "to": in.Version}})
	return task, nil
}

func (s *Service) checkDockerUpgrade(d *dockerHost, in DockerInstallInput) error {
	if d.node.DockerMode != "managed" {
		return conflict("not_managed", "%s 的 Docker 不是托管模式（%s），不能由 NomadDeck 升级", d.node.Name, d.node.DockerMode)
	}
	if err := docker.ValidVersion(in.Version); err != nil {
		return err
	}
	if release.CompareVersions(in.Version, d.node.DockerVersion) <= 0 {
		return badRequest("%s 的 Docker 版本只允许前进（当前 %s）", d.node.Name, d.node.DockerVersion)
	}
	cm, _, _, _ := docker.SplitVersion(d.node.DockerVersion)
	tm, _, _, _ := docker.SplitVersion(in.Version)
	if cm != tm && !in.Confirm {
		return conflict("confirmation_required", "Docker 跨主版本升级（%s → %s）需显式确认", d.node.DockerVersion, in.Version)
	}
	return nil
}

func (s *Service) runningContainers(ctx context.Context, nc *cluster.NodeCtx) ([]string, error) {
	out, err := nc.Run(ctx, "docker ps -q --no-trunc")
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, f := range strings.Fields(out) {
		if docker.ReID.MatchString(f) {
			ids = append(ids, f)
		}
	}
	return ids, nil
}

func (s *Service) containerdVersion(ctx context.Context, nc *cluster.NodeCtx) string {
	out, _ := nc.Run(ctx, "containerd --version 2>/dev/null || true")
	return docker.ReVersionIn.FindString(out)
}

// clientAllocs lists the running allocation IDs of a Nomad client.
func (s *Service) clientAllocs(ctx context.Context, d *dockerHost) ([]string, error) {
	if d.member == nil || d.cl == nil || !IsClient(d.member.Role) {
		return nil, nil
	}
	id := memberConfig(d.member).ClientNodeID
	api, _, err := s.apiClient(ctx, d.cl, "")
	if err != nil || id == "" {
		return nil, err
	}
	var allocs []struct {
		ID           string `json:"ID"`
		ClientStatus string `json:"ClientStatus"`
	}
	if err := api.Request(ctx, "GET", "node/"+url.PathEscape(id)+"/allocations", nil, &allocs); err != nil {
		return nil, err
	}
	var out []string
	for _, a := range allocs {
		if a.ClientStatus == "running" {
			out = append(out, a.ID)
		}
	}
	return out, nil
}

// waitAllocsHealthy waits until every given allocation (or, after a drain,
// its replacement) is running.
func (s *Service) waitAllocsHealthy(ctx context.Context, d *dockerHost, ids []string, followReplacement bool, log func(string, ...any)) error {
	if len(ids) == 0 {
		return nil
	}
	deadline := time.Now().Add(5 * time.Minute)
	for {
		api, _, err := s.apiClient(ctx, d.cl, "")
		pending := 0
		if err == nil {
			for _, id := range ids {
				cur := id
				for hop := 0; hop < 5; hop++ {
					var a struct {
						ClientStatus   string `json:"ClientStatus"`
						NextAllocation string `json:"NextAllocation"`
					}
					if err := api.Request(ctx, "GET", "allocation/"+url.PathEscape(cur), nil, &a); err != nil {
						pending++
						break
					}
					if followReplacement && a.NextAllocation != "" {
						cur = a.NextAllocation
						continue
					}
					if a.ClientStatus != "running" {
						pending++
					}
					break
				}
			}
		} else {
			pending = len(ids)
		}
		if pending == 0 {
			log("%d 个 Allocation 均已恢复运行", len(ids))
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("%d 个 Allocation 未恢复运行", pending)
		}
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
}

// upgradeDockerHost verifies daemon recovery and reports rollback failures accurately.
func (s *Service) upgradeDockerHost(ctx context.Context, t *ops.Task, nodeID string, in DockerInstallInput, hc *cluster.HTTPClient) error {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return err
	}
	cur := d.node.DockerVersion
	step, err := t.Step("下载并校验 Docker "+in.Version+"（"+d.node.Name+"）", nodeID)
	if err != nil {
		return err
	}
	arts, err := s.fetchDocker(ctx, step, hc, d.node, in.Version)
	var prev []*release.Artifact
	if err == nil {
		// The current version's packages back an in-place rollback.
		if prev, err = s.fetchDocker(ctx, step, hc, d.node, cur); err != nil {
			step.Logf("当前版本 %s 的安装包不可用（%v），本次升级不提供回退", cur, err)
			prev, err = nil, nil
		}
	}
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	target, err := dockerTarget(d.node)
	if err != nil {
		return err
	}
	nc, err := s.dockerRemote().Open(ctx, t, nodeID, "升级 Docker")
	if err != nil {
		return err
	}
	defer func() { nc.Done(ctx, err) }()
	// A previous failed upgrade may have exhausted systemd's start limit.
	if _, err = nc.Run(ctx, docker.EnsureRunningScript("")); err != nil {
		return err
	}
	if err = s.waitDockerDriver(ctx, d, nc.Step.Logf); err != nil {
		return err
	}
	kind := classifyDockerUpgrade(cur, in.Version, s.containerdVersion(ctx, nc), docker.ContainerdOf(arts))
	canDrain := d.member != nil && IsClient(d.member.Role) && d.cl != nil && d.cl.InitState == db.InitInitialized
	drain := !kind.InPlace || in.Drain
	nc.Step.Logf("Docker upgrade strategy: drain=%t, in_place_compatible=%t", drain, kind.InPlace)
	if drain && !canDrain && !in.AllowInterruption && !kind.InPlace {
		err = conflict("interruption_required", "%s 不能原地升级（%s），且不是可疏散的 Nomad Client，需显式确认接受容器中断", d.node.Name, kind.Reason)
		return err
	}
	var containers, allocs []string
	if drain && canDrain {
		if allocs, err = s.clientAllocs(ctx, d); err != nil {
			return err
		}
		if err = s.drainClient(ctx, d.cl, d.member, nc.Step.Logf); err != nil {
			return err
		}
	} else if kind.InPlace {
		if containers, err = s.runningContainers(ctx, nc); err != nil {
			return err
		}
		if allocs, err = s.clientAllocs(ctx, d); err != nil {
			return err
		}
		nc.Step.Logf("记录升级前运行中的容器 %d 个", len(containers))
	}
	dir, err := s.stageDocker(ctx, t, nc, arts, in.Version)
	if err != nil {
		return err
	}
	if err = s.installDockerPackages(ctx, nc, d, target.Format, dir, false); err != nil {
		return err
	}
	verify := func() error {
		out, err := nc.Run(ctx, docker.EnsureRunningScript(in.Version))
		if err != nil {
			return err
		}
		if got := strings.TrimSpace(out); got != in.Version {
			return fmt.Errorf("docker 报告的版本 %q 与期望的 %s 不一致", got, in.Version)
		}
		if kind.InPlace && !drain {
			deadline := time.Now().Add(30 * time.Second)
			for _, id := range containers {
				for {
					state, err := nc.Run(ctx, "docker inspect -f '{{.State.Running}}' "+id)
					if err == nil && strings.TrimSpace(state) == "true" {
						break
					}
					if time.Now().After(deadline) {
						return fmt.Errorf("容器 %s 升级后未恢复运行", id[:12])
					}
					if err := sleep(ctx, s.poll()); err != nil {
						return err
					}
				}
			}
			nc.Step.Logf("升级前的 %d 个容器均仍在运行且可被管理", len(containers))
			if err := s.waitAllocsHealthy(ctx, d, allocs, false, nc.Step.Logf); err != nil {
				return err
			}
		} else {
			image := docker.DefaultTestImage
			_ = db.GetSettingJSON(ctx, s.DB.Reader, "docker.test_image", &image)
			if image == "" {
				image = docker.DefaultTestImage
			}
			if _, err := nc.Run(ctx, "timeout 300 docker run --rm "+sshx.Quote(image)+" true"); err != nil {
				return fmt.Errorf("测试容器 %s 拉取或启动失败：%w", image, err)
			}
			nc.Step.Logf("测试容器 %s 拉取并启动成功", image)
		}
		return s.waitDockerDriver(ctx, d, nc.Step.Logf)
	}
	if verr := verify(); verr != nil {
		if kind.InPlace && !drain && prev != nil {
			nc.Step.Logf("验证失败（%v），按缓存的 %s 安装包回退", verr, cur)
			pdir, perr := s.stageDocker(ctx, t, nc, prev, cur)
			if perr == nil {
				perr = s.installDockerPackages(ctx, nc, d, target.Format, pdir, true)
			}
			if perr == nil {
				var out string
				out, perr = nc.Run(ctx, docker.EnsureRunningScript(cur))
				if perr == nil && strings.TrimSpace(out) != cur {
					perr = fmt.Errorf("Docker 回退版本 %q 与期望的 %s 不一致", strings.TrimSpace(out), cur)
				}
			}
			if perr != nil {
				err = fmt.Errorf("%s 的 Docker 升级验证失败且回退失败：%w", d.node.Name, errors.Join(verr, perr))
				return err
			}
			err = fmt.Errorf("%s 的 Docker 升级验证失败，已回退到 %s：%w", d.node.Name, cur, verr)
			return err
		}
		err = fmt.Errorf("熔断：%s 的 Docker 升级验证失败，节点保持不可调度，请人工处理：%w", d.node.Name, verr)
		return err
	}
	if err = s.recordDocker(ctx, d, "managed", in.Version); err != nil {
		return err
	}
	if drain && canDrain {
		if err = s.undrain(ctx, d.cl, d.member); err != nil {
			return err
		}
		nc.Step.Logf("已恢复调度")
		err = s.waitAllocsHealthy(ctx, d, allocs, true, nc.Step.Logf)
	}
	return err
}

// applyPassword stores a new custom proxy password, or keeps the old one.
func (s *Service) applyPassword(cfg *docker.Config, old *docker.PullProxy, pass *string, aad string) error {
	return applyProxyPassword(&cfg.PullProxy, old, pass, aad, s.Keys)
}

// UpdateDockerConfig stores a host's overrides and applies them: managed
// hosts get a validated daemon.json (restored if Docker does not come back),
// external hosts only the pull proxy drop-in.
func (s *Service) UpdateDockerConfig(ctx context.Context, actor audit.Actor, nodeID string, in docker.ConfigInput) (*db.OperationTask, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if err := in.ValidateFor(true); err != nil {
		return nil, err
	}
	if in.DataRoot != "" && in.DataRoot != d.host.DataRoot && d.node.DockerMode != "absent" {
		return nil, badRequest("data-root 只能在首次安装时设置")
	}
	if d.node.DockerMode == "external" && (len(in.RegistryMirrors) > 0 || in.LogMaxSize != "" || in.LogMaxFile != 0 || len(in.ExtraDaemonJSON) > 0) {
		return nil, badRequest("external 模式只托管镜像拉取代理，其余守护进程配置不由 NomadDeck 管理")
	}
	cfg := in.Config
	if err := s.applyPassword(&cfg, d.host.PullProxy, in.PullProxyPassword, docker.NodeProxyAAD(nodeID)); err != nil {
		return nil, err
	}
	d.host = cfg
	b, _ := json.Marshal(cfg)
	if d.node.DockerMode == "absent" {
		if err := db.UpdateNodeDocker(ctx, s.DB.Writer, nodeID, d.node.DockerMode, d.node.DockerStatus, d.node.DockerVersion, string(b), s.DB.Now()); err != nil {
			return nil, err
		}
		_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.config", ResourceType: "node", ResourceID: nodeID,
			ResourceName: d.node.Name, Summary: map[string]any{"applied": false}})
		return nil, nil
	}
	if _, _, err := s.pullProxyURL(ctx, d); err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "docker.config", TargetType: "node", TargetID: nodeID, Locks: s.dockerLocks(d),
		TriggeredBy: actor.Name,
		Run: func(ctx context.Context, t *ops.Task) error {
			freshHost, err := db.GetNode(ctx, s.DB.Reader, nodeID)
			if err != nil {
				return err
			}
			d.node = freshHost
			nc, err := s.dockerRemote().Open(ctx, t, nodeID, "更新 Docker 守护进程配置")
			if err != nil {
				return err
			}
			defer func() { nc.Done(ctx, err) }()
			if _, err = s.writeDaemonConfig(ctx, nc, d, d.node.DockerMode, false); err != nil {
				return err
			}
			err = db.UpdateNodeDocker(ctx, s.DB.Writer, nodeID, d.node.DockerMode, "running", d.node.DockerVersion, string(b), s.DB.Now())
			if err == nil {
				err = s.waitDockerDriver(ctx, d, nc.Step.Logf)
			}
			return err
		}})
	if err != nil {
		return nil, err
	}
	summary := map[string]any{"pull_proxy": docker.ProxyMode(cfg.PullProxy)}
	if keys := docker.ExtraDaemonKeys(cfg.ExtraDaemonJSON); len(keys) > 0 {
		summary["extra_daemon_json_keys"] = keys
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.config", ResourceType: "node", ResourceID: nodeID,
		ResourceName: d.node.Name, OperationTaskID: task.ID, Summary: summary})
	return task, nil
}

// PutDockerDefaults stores the cluster default Docker configuration.
func (s *Service) PutDockerDefaults(ctx context.Context, actor audit.Actor, clusterID string, in docker.ConfigInput) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if err := in.Validate(); err != nil {
		return err
	}
	if p := normalizeProxyMode(in.PullProxy); p != nil {
		return badRequest("集群 Docker 默认模板不再包含镜像拉取代理，请改用「集群代理」或在主机上单独设置")
	}
	cfg := in.Config
	cfg.PullProxy = nil
	b, _ := json.Marshal(cfg)
	cl.Settings.DockerDefaults = b
	if err := s.saveSettings(ctx, cl); err != nil {
		return err
	}
	summary := map[string]any{"version": cfg.Version, "auto_install": cfg.AutoInstall}
	if keys := docker.ExtraDaemonKeys(cfg.ExtraDaemonJSON); len(keys) > 0 {
		summary["extra_daemon_json_keys"] = keys
	}
	return s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.defaults", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name, Summary: summary})
}

// ---- Proxy test ----

// TestPullProxy checks, from the host itself, that the given (unsaved)
// pull proxy reaches the registry API (Docker Hub, or the first mirror).
func (s *Service) TestPullProxy(ctx context.Context, actor audit.Actor, nodeID string, in docker.ConfigInput) (*docker.ProxyTestResult, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if err := in.ValidateFor(true); err != nil {
		return nil, err
	}
	cfg := in.Config
	if err := s.applyPassword(&cfg, d.host.PullProxy, in.PullProxyPassword, docker.NodeProxyAAD(nodeID)); err != nil {
		return nil, err
	}
	d.host = cfg
	eff := d.effective()
	proxyURL, _, err := s.pullProxyURL(ctx, d)
	if err != nil {
		return nil, err
	}
	registry := "https://registry-1.docker.io/v2/"
	if len(eff.RegistryMirrors) > 0 {
		registry = strings.TrimRight(eff.RegistryMirrors[0], "/") + "/v2/"
	}
	res, err := s.probeProxyFromHost(ctx, nodeID, registry, proxyURL, "镜像仓库返回 HTTP %d")
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.proxy_test", ResourceType: "node", ResourceID: nodeID,
		ResourceName: d.node.Name, Summary: map[string]any{"ok": res.OK, "status": res.StatusCode, "mode": docker.ProxyMode(cfg.PullProxy)}})
	return res, nil
}

// ---- Cluster rolling upgrade ----

// PlanDockerUpgrade previews a rolling Docker upgrade of a Nomad cluster's
// clients. The in-place decision also depends on the containerd.io
// version resolved at run time, which can only demote a host to a drain.
func (s *Service) PlanDockerUpgrade(ctx context.Context, clusterID, version string) (*docker.UpgradePlan, error) {
	if _, err := s.loadCluster(ctx, s.DB.Reader, clusterID); err != nil {
		return nil, err
	}
	if err := docker.ValidVersion(version); err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	p := &docker.UpgradePlan{Target: version, Items: []docker.PlanItem{}}
	for _, m := range clients(members) {
		n, err := db.GetNode(ctx, s.DB.Reader, m.NodeID)
		if err != nil {
			return nil, err
		}
		it := docker.PlanItem{NodeID: n.ID, Node: n.Name, Mode: n.DockerMode, Current: n.DockerVersion, Action: "skip"}
		switch {
		case n.DockerMode != "managed":
			it.Reason = "非托管模式，不由 NomadDeck 升级"
		case release.CompareVersions(version, n.DockerVersion) <= 0:
			it.Reason = "已是该版本或更新"
		default:
			k := classifyDockerUpgrade(n.DockerVersion, version, "", "")
			it.Action, it.Reason = "upgrade", k.Reason
			it.Kind = map[bool]string{true: "in_place", false: "drain"}[k.InPlace]
		}
		p.Items = append(p.Items, it)
	}
	return p, nil
}

// UpgradeClusterDocker upgrades Docker on the cluster's managed clients one
// host at a time, stopping at the first failure.
func (s *Service) UpgradeClusterDocker(ctx context.Context, actor audit.Actor, clusterID string, in DockerInstallInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	plan, err := s.PlanDockerUpgrade(ctx, clusterID, in.Version)
	if err != nil {
		return nil, err
	}
	locks := []ops.LockReq{{Key: ops.ClusterLock(clusterID), Mode: ops.Shared}}
	var targets []string
	for _, it := range plan.Items {
		if it.Action != "upgrade" {
			continue
		}
		d, err := s.loadDockerHost(ctx, it.NodeID)
		if err != nil {
			return nil, err
		}
		if err := s.checkDockerUpgrade(d, in); err != nil {
			return nil, err
		}
		if _, err := s.packageManagerProxy(ctx, d); err != nil {
			return nil, err
		}
		targets = append(targets, it.NodeID)
		locks = append(locks, ops.LockReq{Key: ops.HostLock(it.NodeID, "docker"), Mode: ops.Exclusive})
	}
	if len(targets) == 0 {
		return nil, conflict("nothing_to_upgrade", "没有需要升级的托管 Docker 主机")
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForDockerInstall, in.UseProxy)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "docker.cluster_upgrade", TargetType: "cluster", TargetID: clusterID, Locks: locks,
		TriggeredBy: actor.Name, Params: map[string]any{"to": in.Version, "nodes": len(targets), "use_proxy": hc.UseProxy},
		Run: func(ctx context.Context, t *ops.Task) error {
			for _, id := range targets {
				if err := s.upgradeDockerHost(ctx, t, id, in, hc); err != nil {
					return fmt.Errorf("Docker 滚动升级熔断，后续主机未升级：%w", err)
				}
				_ = t.Checkpoint(map[string]any{"done": id, "to": in.Version})
			}
			return nil
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.cluster_upgrade", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name, OperationTaskID: task.ID, Summary: map[string]any{"to": in.Version, "nodes": len(targets)}})
	return task, nil
}

// SyncDockerSystemProxy re-applies the Docker configuration of managed and
// external hosts whose pull proxy references the control-plane proxy and
// whose applied configuration is out of date, after the control-plane proxy
// changed.
func (s *Service) SyncDockerSystemProxy(ctx context.Context, actor audit.Actor) ([]string, error) {
	nodes, err := db.ListNodes(ctx, s.DB.Reader)
	if err != nil {
		return nil, err
	}
	var taskIDs []string
	for _, n := range nodes {
		if n.DockerMode != "managed" && n.DockerMode != "external" {
			continue
		}
		d, err := s.loadDockerHost(ctx, n.ID)
		if err != nil {
			return nil, err
		}
		if src := d.pullSource(); src.p == nil || src.p.Mode != "system" {
			continue
		}
		if s.dockerConfigState(ctx, d) == docker.ConfigSynced {
			continue
		}
		task, err := s.UpdateDockerConfig(ctx, actor, n.ID, docker.ConfigInput{Config: d.host})
		if err != nil {
			return nil, err
		}
		if task != nil {
			taskIDs = append(taskIDs, task.ID)
		}
	}
	return taskIDs, nil
}

// ---- Runtime inspection & prune ----

func (s *Service) expectedDockerConfigText(ctx context.Context, d *dockerHost, mode string) (configPath, text string) {
	if mode == "absent" {
		return "", ""
	}
	eff := d.effective()
	proxyURL, extra, err := s.pullProxyURL(ctx, d)
	if err != nil {
		proxyURL = ""
		extra = nil
	}
	noProxy := s.noProxyList(ctx, d, extra)
	if mode == "external" {
		if proxyURL == "" {
			return docker.ProxyDropInPath, ""
		}
		return docker.ProxyDropInPath, docker.RedactConfigCredentials(RenderProxyDropIn(proxyURL, noProxy))
	}
	body, err := docker.RenderDaemonJSON(eff, proxyURL, noProxy, d.host.DataRoot != "" || d.defaults.DataRoot != "")
	if err != nil {
		return docker.DaemonJSONPath, ""
	}
	return docker.DaemonJSONPath, docker.RedactConfigCredentials(string(body))
}

func parseDockerPortMappings(raw string) []docker.PortMapping {
	var bindings map[string][]struct {
		HostIP   string `json:"HostIp"`
		HostPort string `json:"HostPort"`
	}
	if json.Unmarshal([]byte(raw), &bindings) != nil {
		return nil
	}
	ports := make([]string, 0, len(bindings))
	for port := range bindings {
		ports = append(ports, port)
	}
	sort.Strings(ports)

	var mappings []docker.PortMapping
	for _, port := range ports {
		for _, binding := range bindings[port] {
			// A dynamic binding or port range has no concrete endpoint until Docker assigns it.
			hostPort, err := strconv.ParseUint(binding.HostPort, 10, 16)
			if err != nil || hostPort == 0 {
				continue
			}
			mappings = append(mappings, docker.PortMapping{
				HostIP:        binding.HostIP,
				HostPort:      binding.HostPort,
				ContainerPort: port,
			})
		}
	}
	return mappings
}

func parseDockerInspectOutput(raw string) docker.InspectParsed {
	df := []docker.DFRow{}
	images := []docker.ImageItem{}
	containers := []docker.ContainerItem{}
	containerDetails := map[string]struct {
		imageID         string
		runtimePorts    string
		configuredPorts string
		mounts          string
	}{}
	volOrder := []string{}
	volMap := map[string]*docker.VolumeItem{}
	hasDFVolumeSize := false
	var actualLines []string

	ensureVol := func(name string) *docker.VolumeItem {
		if v, ok := volMap[name]; ok {
			return v
		}
		v := &docker.VolumeItem{Name: name}
		volMap[name] = v
		volOrder = append(volOrder, name)
		return v
	}

	section := ""
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		switch trimmed {
		case "__ND_DF__":
			section = "df"
			continue
		case "__ND_IMAGES__":
			section = "images"
			continue
		case "__ND_CONTAINERS__":
			section = "containers"
			continue
		case "__ND_CONTAINER_IMAGES__":
			section = "container_images"
			continue
		case "__ND_VOLUMES__":
			section = "volumes"
			continue
		case "__ND_DF_VOLUMES__":
			section = "df_volumes"
			continue
		case "__ND_ACTUAL__":
			section = "actual"
			continue
		}
		switch section {
		case "df":
			if trimmed == "" {
				continue
			}
			var m struct {
				Type        string `json:"Type"`
				TotalCount  string `json:"TotalCount"`
				Active      string `json:"Active"`
				Size        string `json:"Size"`
				Reclaimable string `json:"Reclaimable"`
			}
			if json.Unmarshal([]byte(trimmed), &m) == nil && m.Type != "" {
				df = append(df, docker.DFRow{
					Type:        m.Type,
					TotalCount:  m.TotalCount,
					Active:      m.Active,
					Size:        m.Size,
					Reclaimable: m.Reclaimable,
				})
			}
		case "images":
			if trimmed == "" {
				continue
			}
			var m struct {
				ID           string `json:"ID"`
				Repository   string `json:"Repository"`
				Tag          string `json:"Tag"`
				Size         string `json:"Size"`
				CreatedSince string `json:"CreatedSince"`
			}
			if json.Unmarshal([]byte(trimmed), &m) == nil && m.ID != "" {
				images = append(images, docker.ImageItem{
					ID:         m.ID,
					Repository: m.Repository,
					Tag:        m.Tag,
					Size:       m.Size,
					SizeBytes:  docker.ParseSizeBytes(m.Size),
					Created:    m.CreatedSince,
				})
			}
		case "containers":
			if trimmed == "" {
				continue
			}
			parts := strings.Split(line, "\t")
			if len(parts) < 5 {
				continue
			}
			allocID := ""
			jobID := ""
			if len(parts) > 5 {
				allocID = strings.TrimSpace(parts[5])
			}
			if len(parts) > 6 {
				jobID = strings.TrimSpace(parts[6])
			}
			containers = append(containers, docker.ContainerItem{
				ID:             strings.TrimSpace(parts[0]),
				Name:           strings.TrimSpace(parts[1]),
				Image:          strings.TrimSpace(parts[2]),
				State:          strings.TrimSpace(parts[3]),
				Status:         strings.TrimSpace(parts[4]),
				NomadAllocID:   allocID,
				NomadJobID:     jobID,
				IsNomadManaged: allocID != "" || jobID != "",
			})
		case "container_images":
			if trimmed == "" {
				continue
			}
			parts := strings.Split(line, "\t")
			if len(parts) < 2 {
				continue
			}
			cid := strings.TrimSpace(parts[0])
			if cid != "" {
				details := containerDetails[cid]
				details.imageID = strings.TrimSpace(parts[1])
				if len(parts) > 2 {
					details.runtimePorts = parts[2]
				}
				if len(parts) > 3 {
					details.configuredPorts = parts[3]
				}
				if len(parts) > 4 {
					details.mounts = parts[4]
				}
				containerDetails[cid] = details
			}
		case "volumes":
			if trimmed == "" {
				continue
			}
			var m struct {
				Name       string `json:"Name"`
				Driver     string `json:"Driver"`
				Mountpoint string `json:"Mountpoint"`
				Scope      string `json:"Scope"`
			}
			if json.Unmarshal([]byte(trimmed), &m) == nil && m.Name != "" {
				v := ensureVol(m.Name)
				v.Driver = m.Driver
				v.Mountpoint = m.Mountpoint
				v.Scope = m.Scope
			}
		case "df_volumes":
			if trimmed == "" {
				continue
			}
			parts := strings.Split(line, "\t")
			if len(parts) < 3 {
				continue
			}
			name := strings.TrimSpace(parts[0])
			if name == "" {
				continue
			}
			links, linksErr := strconv.Atoi(strings.TrimSpace(parts[1]))
			sizeStr := strings.TrimSpace(parts[2])
			v := ensureVol(name)
			v.Links = links
			v.LinksKnown = linksErr == nil && links >= 0
			v.Size = sizeStr
			v.SizeBytes = docker.ParseSizeBytes(sizeStr)
			if sizeStr != "" {
				hasDFVolumeSize = true
			}
		case "actual":
			actualLines = append(actualLines, line)
		}
	}

	// Link containers to images so the UI can distinguish active vs cleanable images.
	for j := range containers {
		c := &containers[j]
		details := containerDetails[c.ID]
		c.ID = docker.ShortContainerID(c.ID)
		isRunning := strings.EqualFold(c.State, "running") || strings.EqualFold(c.State, "restarting") || strings.EqualFold(c.State, "paused")
		cName := c.Name
		if cName == "" {
			cName = c.ID
		}
		// 同一容器可多次挂载同一个卷，关联名单仅记录一次，且包含停止容器。
		var mounts []struct {
			Type string `json:"Type"`
			Name string `json:"Name"`
		}
		if json.Unmarshal([]byte(details.mounts), &mounts) == nil {
			seenVolumes := map[string]bool{}
			for _, mount := range mounts {
				if mount.Type != "volume" || mount.Name == "" || seenVolumes[mount.Name] {
					continue
				}
				seenVolumes[mount.Name] = true
				v := ensureVol(mount.Name)
				v.Containers = append(v.Containers, cName)
			}
		}
		c.PortMappings = parseDockerPortMappings(details.runtimePorts)
		if !isRunning && len(c.PortMappings) == 0 {
			// Stopped containers can lose their runtime mappings but retain fixed bindings.
			c.PortMappings = parseDockerPortMappings(details.configuredPorts)
		}
		cImgID := details.imageID
		for i := range images {
			matched := false
			if cImgID != "" {
				matched = docker.ImageHexMatch(cImgID, images[i].ID)
			} else {
				matched = docker.ContainerRefMatchesImage(c.Image, images[i])
			}
			if !matched {
				continue
			}
			images[i].InUse = true
			if isRunning {
				images[i].RunningContainers = append(images[i].RunningContainers, cName)
			} else {
				images[i].StoppedContainers = append(images[i].StoppedContainers, cName)
			}
		}
	}

	// Deduplicate total image size by image ID so multi-tagged images are not double-counted.
	seenImgIDs := map[string]bool{}
	var totalImagesBytes int64
	for idx, img := range images {
		key := strings.TrimPrefix(strings.TrimSpace(img.ID), "sha256:")
		if key == "" {
			key = fmt.Sprintf("idx:%d", idx)
		}
		if seenImgIDs[key] {
			continue
		}
		seenImgIDs[key] = true
		totalImagesBytes += img.SizeBytes
	}

	volumes := make([]docker.VolumeItem, 0, len(volOrder))
	var totalVolumesBytes int64
	for _, name := range volOrder {
		v := *volMap[name]
		sort.Strings(v.Containers)
		if v.Size == "" {
			v.Size = "-"
		}
		totalVolumesBytes += v.SizeBytes
		volumes = append(volumes, v)
	}
	sort.Slice(volumes, func(i, j int) bool {
		if volumes[i].SizeBytes != volumes[j].SizeBytes {
			return volumes[i].SizeBytes > volumes[j].SizeBytes
		}
		return volumes[i].Name < volumes[j].Name
	})

	totalVolumesSize := docker.FormatBytes(totalVolumesBytes)
	if len(volumes) > 0 && !hasDFVolumeSize {
		for _, row := range df {
			if strings.EqualFold(row.Type, "Local Volumes") && row.Size != "" {
				totalVolumesSize = row.Size
				break
			}
		}
	}

	actual := docker.RedactConfigCredentials(strings.TrimSpace(strings.Join(actualLines, "\n")))
	if actual != "" {
		actual += "\n"
	}
	return docker.InspectParsed{
		DiskUsage:         df,
		Images:            images,
		TotalImagesSize:   docker.FormatBytes(totalImagesBytes),
		TotalImagesBytes:  totalImagesBytes,
		Volumes:           volumes,
		TotalVolumesSize:  totalVolumesSize,
		TotalVolumesBytes: totalVolumesBytes,
		Containers:        containers,
		ActualConfig:      actual,
	}
}

// InspectDocker collects live disk usage, images, volumes, containers, and daemon config
// from a host over a single read-only SSH probe.
func (s *Service) InspectDocker(ctx context.Context, nodeID string) (*docker.InspectView, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	cfgPath, expected := s.expectedDockerConfigText(ctx, d, d.node.DockerMode)
	out := &docker.InspectView{
		NodeID:           d.node.ID,
		Mode:             d.node.DockerMode,
		Status:           d.node.DockerStatus,
		Version:          d.node.DockerVersion,
		DiskUsage:        []docker.DFRow{},
		Images:           []docker.ImageItem{},
		TotalImagesSize:  "0 B",
		Volumes:          []docker.VolumeItem{},
		TotalVolumesSize: "0 B",
		Containers:       []docker.ContainerItem{},
		ExpectedConfig:   expected,
		ConfigPath:       cfgPath,
	}
	if d.node.DockerMode == "absent" {
		return out, nil
	}
	_, c, err := s.Remote().Connect(ctx, nodeID)
	if err != nil {
		out.InspectError = err.Error()
		return out, nil
	}
	r, err := c.Run(ctx, docker.InspectScript(cfgPath), sshx.RunOptions{Sudo: true})
	if err != nil {
		out.InspectError = err.Error()
		if r == nil || len(r.Stdout) == 0 {
			return out, nil
		}
	} else if r != nil {
		if msg := docker.DedupInspectStderr(string(r.Stderr)); msg != "" {
			out.InspectError = msg
		}
	}
	if r != nil {
		parsed := parseDockerInspectOutput(string(r.Stdout))
		out.DiskUsage = parsed.DiskUsage
		out.Images = parsed.Images
		out.TotalImagesSize = parsed.TotalImagesSize
		out.TotalImagesBytes = parsed.TotalImagesBytes
		out.Volumes = parsed.Volumes
		out.TotalVolumesSize = parsed.TotalVolumesSize
		out.TotalVolumesBytes = parsed.TotalVolumesBytes
		out.Containers = parsed.Containers
		out.ActualConfig = parsed.ActualConfig
	}
	return out, nil
}

func validateDockerImageTargets(refs []string) ([]string, error) {
	seen := make(map[string]bool, len(refs))
	out := make([]string, 0, len(refs))
	for _, raw := range refs {
		ref := strings.TrimSpace(raw)
		if ref == "" {
			continue
		}
		if strings.HasPrefix(ref, "-") || !docker.ReImageTarget.MatchString(ref) {
			return nil, badRequest("存在非法的镜像引用：%s", ref)
		}
		if seen[ref] {
			continue
		}
		seen[ref] = true
		out = append(out, ref)
	}
	if len(refs) > 0 && len(out) == 0 {
		return nil, badRequest("指定的镜像列表不能为空")
	}
	return out, nil
}

func validateDockerResourceTargets(refs []string, pattern *regexp.Regexp) ([]string, error) {
	seen := make(map[string]bool, len(refs))
	var out []string
	for _, raw := range refs {
		ref := strings.TrimSpace(raw)
		if !pattern.MatchString(ref) {
			return nil, badRequest("存在非法的容器 ID 或数据卷名称")
		}
		if !seen[ref] {
			seen[ref] = true
			out = append(out, ref)
		}
	}
	return out, nil
}

// PruneDocker 执行明确选择的 Docker 资源清理，卷删除的密码验证由入口层完成。
func (s *Service) PruneDocker(ctx context.Context, actor audit.Actor, nodeID string, in docker.PruneInput) (*db.OperationTask, error) {
	images, err := validateDockerImageTargets(in.Images)
	if err != nil {
		return nil, err
	}
	in.Images = images
	in.Containers, err = validateDockerResourceTargets(in.Containers, docker.ReContainerID)
	if err != nil {
		return nil, err
	}
	in.Volumes, err = validateDockerResourceTargets(in.Volumes, docker.ReVolumeName)
	if err != nil {
		return nil, err
	}
	if !in.DanglingImages && !in.UnusedImages && !in.BuildCache && !in.StoppedContainers && len(in.Images)+len(in.Containers)+len(in.Volumes) == 0 {
		return nil, badRequest("请至少选择一项需要清理的资源")
	}
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if d.node.DockerMode == "absent" {
		return nil, conflict("docker_absent", "主机尚未安装 Docker Engine")
	}
	script := docker.PruneScript(in)
	params := map[string]any{
		"dangling_images":    in.DanglingImages,
		"unused_images":      in.UnusedImages,
		"build_cache":        in.BuildCache,
		"stopped_containers": in.StoppedContainers,
		"images_count":       len(in.Images),
	}
	if len(in.Images) > 0 {
		params["images"] = in.Images
	}
	params["containers"] = in.Containers
	params["volumes"] = in.Volumes
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action:      "docker.prune",
		TargetType:  "node",
		TargetID:    nodeID,
		Locks:       s.dockerLocks(d),
		TriggeredBy: actor.Name,
		Params:      params,
		Run: func(ctx context.Context, t *ops.Task) error {
			nc, err := s.dockerRemote().Open(ctx, t, nodeID, "清理 Docker 冗余资源")
			if err != nil {
				return err
			}
			defer func() { nc.Done(ctx, err) }()
			out, runErr := nc.Run(ctx, script)
			if strings.TrimSpace(out) != "" {
				for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
					nc.Step.Logf("%s", line)
				}
			}
			err = errors.Join(runErr, t.Checkpoint(map[string]any{"cleanup_results": docker.ParseCleanupResults(out)}))
			return err
		},
	})
	if err != nil {
		return nil, err
	}
	summary := map[string]any{
		"dangling_images":    in.DanglingImages,
		"unused_images":      in.UnusedImages,
		"build_cache":        in.BuildCache,
		"stopped_containers": in.StoppedContainers,
		"images_count":       len(in.Images),
	}
	if len(in.Images) > 0 {
		summary["images"] = in.Images
	}
	summary["containers"] = in.Containers
	summary["volumes"] = in.Volumes
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "docker.prune", ResourceType: "node", ResourceID: nodeID,
		ResourceName: d.node.Name, OperationTaskID: task.ID,
		Summary: summary,
	})
	return task, nil
}
