package nomad

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/release"
	"nomad-deck/internal/sshx"
)

// Docker Engine is a host-level component. A host is in one of three
// modes: managed (installed and configured by NomadDeck from the official
// repository), external (installed by someone else; only its image pull
// proxy may be managed) or absent.

// Docker host layout.
const (
	DockerDaemonJSON  = "/etc/docker/daemon.json"
	DockerMarker      = "/etc/docker/daemon.json.managed-by-nomad-deck"
	DockerProxyDropIn = "/etc/systemd/system/docker.service.d/nomad-deck-proxy.conf"
	DockerOpLock      = "/opt/nomad-deck/docker/.op.lock"
	DockerKeyFile     = "/opt/nomad-deck/docker/docker-rpm.asc"
	DefaultTestImage  = "busybox:1.36"
)

// PullProxy is the proxy configuration shared by Docker, Nomad Artifacts, and
// host default outbound proxies.
type PullProxy = netx.ScopedProxy

// DockerConfig is a Docker Engine configuration: the cluster defaults
// (clusters.config_json.docker_defaults) or a host's overrides
// (nodes.docker_config_json). Zero fields inherit.
type DockerConfig struct {
	Version         string   `json:"version,omitempty"`
	AutoInstall     bool     `json:"auto_install,omitempty"`
	RegistryMirrors []string `json:"registry_mirrors,omitempty"`
	// ClearRegistryMirrors (host only) removes the cluster registry mirrors.
	ClearRegistryMirrors bool           `json:"clear_registry_mirrors,omitempty"`
	DataRoot             string         `json:"data_root,omitempty"`
	LogMaxSize           string         `json:"log_max_size,omitempty"`
	LogMaxFile           int            `json:"log_max_file,omitempty"`
	PullProxy            *PullProxy     `json:"pull_proxy,omitempty"`
	ExtraDaemonJSON      map[string]any `json:"extra_daemon_json,omitempty"`
}

var reservedDaemonJSONKeys = map[string]bool{
	"live-restore":     true,
	"log-driver":       true,
	"log-opts":         true,
	"registry-mirrors": true,
	"data-root":        true,
	"proxies":          true,
}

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

func nodeProxyAAD(nodeID string) string       { return db.NodePullProxyAAD(nodeID) }
func clusterProxyAAD(clusterID string) string { return db.ClusterPullProxyAAD(clusterID) }

var (
	reLogSize  = regexp.MustCompile(`^[1-9][0-9]{0,5}[kmg]$`)
	reDockerID = regexp.MustCompile(`^[0-9a-f]{12,64}$`)
	reNoProxy  = regexp.MustCompile(`^[A-Za-z0-9.*:/\[\]-]{1,253}$`)
)

func validDockerVersion(v string) error {
	if err := sshx.ValidVersion(v); err != nil || strings.ContainsAny(v, "+-") {
		return badRequest("Docker 版本号 %q 无效", v)
	}
	return nil
}

// validate checks a cluster default configuration (custom proxy password
// excluded).
func (c *DockerConfig) validate() error { return c.validateFor(false) }

// validateFor checks a configuration; host overrides may remove inherited
// daemon.json keys (null values) and inherited registry mirrors.
func (c *DockerConfig) validateFor(host bool) error {
	if strings.EqualFold(strings.TrimSpace(c.Version), "latest") {
		c.Version = ""
	}
	if !host && c.ClearRegistryMirrors {
		return badRequest("集群默认配置不支持清空镜像加速源")
	}
	if c.Version != "" {
		if err := validDockerVersion(c.Version); err != nil {
			return err
		}
	}
	for _, m := range c.RegistryMirrors {
		u, err := url.Parse(m)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return badRequest("镜像加速地址 %q 不合法", m)
		}
	}
	if c.DataRoot != "" && (!reHostPath.MatchString(c.DataRoot) || strings.Contains(c.DataRoot, "..")) {
		return badRequest("data-root 路径不合法")
	}
	if c.LogMaxSize != "" && !reLogSize.MatchString(c.LogMaxSize) {
		return badRequest("日志 max-size 格式不正确（如 50m）")
	}
	if c.LogMaxFile < 0 || c.LogMaxFile > 100 {
		return badRequest("日志 max-file 需在 1～100 之间")
	}
	if err := validateProxySetting(c.PullProxy, "镜像拉取代理"); err != nil {
		return err
	}
	if len(c.ExtraDaemonJSON) > 0 {
		raw, err := json.Marshal(c.ExtraDaemonJSON)
		if err != nil {
			return badRequest("自定义 daemon.json 配置格式不合法")
		}
		if len(raw) > 64*1024 {
			return badRequest("自定义 daemon.json 配置过大（上限 64 KiB）")
		}
		keys := make([]string, 0, len(c.ExtraDaemonJSON))
		for k := range c.ExtraDaemonJSON {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if strings.TrimSpace(k) == "" || k != strings.TrimSpace(k) {
				return badRequest("自定义 daemon.json 存在空键名或首尾空白键名")
			}
			if reservedDaemonJSONKeys[k] {
				return badRequest("daemon.json 字段 %q 由表单或平台托管，请在对应表单项中配置", k)
			}
			if c.ExtraDaemonJSON[k] == nil && !host {
				return badRequest("daemon.json 字段 %q 的值不能为 null（只有单台主机可以用 null 移除继承的字段）", k)
			}
		}
	}
	return nil
}

// merge overlays a host's overrides on the cluster defaults.
func mergeDocker(defaults, host DockerConfig) DockerConfig {
	out := defaults
	if host.Version != "" {
		out.Version = host.Version
	}
	if host.ClearRegistryMirrors {
		out.RegistryMirrors = nil
	} else if len(host.RegistryMirrors) > 0 {
		out.RegistryMirrors = host.RegistryMirrors
	}
	if host.DataRoot != "" {
		out.DataRoot = host.DataRoot
	}
	if host.LogMaxSize != "" {
		out.LogMaxSize = host.LogMaxSize
	}
	if host.LogMaxFile != 0 {
		out.LogMaxFile = host.LogMaxFile
	}
	if host.PullProxy != nil {
		out.PullProxy = host.PullProxy
	}
	if len(defaults.ExtraDaemonJSON) > 0 || len(host.ExtraDaemonJSON) > 0 {
		merged := make(map[string]any, len(defaults.ExtraDaemonJSON)+len(host.ExtraDaemonJSON))
		for k, v := range defaults.ExtraDaemonJSON {
			merged[k] = v
		}
		for k, v := range host.ExtraDaemonJSON {
			if v == nil {
				delete(merged, k) // the host removes an inherited key
				continue
			}
			merged[k] = v
		}
		if len(merged) == 0 {
			merged = nil
		}
		out.ExtraDaemonJSON = merged
	}
	return out
}

// dockerHost bundles a host with its Docker context.
type dockerHost struct {
	node         *db.Node
	clusterID    string // Nomad cluster of the host ("" if none)
	cl           *nomadCluster
	member       *db.ClusterNode
	host         DockerConfig // host overrides
	defaults     DockerConfig
	hostOutbound *PullProxy // host-level default outbound proxy
}

func (d *dockerHost) effective() DockerConfig {
	eff := mergeDocker(d.defaults, d.host)
	if eff.LogMaxSize == "" {
		eff.LogMaxSize = "50m"
	}
	if eff.LogMaxFile == 0 {
		eff.LogMaxFile = 3
	}
	return eff
}

func (s *Service) loadDockerHost(ctx context.Context, nodeID string) (*dockerHost, error) {
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机不存在")
	}
	if err != nil {
		return nil, err
	}
	d := &dockerHost{node: n, hostOutbound: netx.ParseScopedProxyJSON(n.OutboundProxyJSON)}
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

// effectivePullProxySource picks the pull proxy that applies to the host and
// the AAD of its password. Host-level settings win over cluster-level ones:
// the host's Docker override, then the host default outbound proxy, then the
// cluster Docker defaults; nil falls back to the system pull-proxy switch.
func (d *dockerHost) effectivePullProxySource() (*PullProxy, string) {
	if d.host.PullProxy != nil && d.host.PullProxy.Mode != "" {
		return d.host.PullProxy, nodeProxyAAD(d.node.ID)
	}
	if d.hostOutbound != nil && d.hostOutbound.Mode != "" {
		return d.hostOutbound, db.NodeOutboundProxyAAD(d.node.ID)
	}
	if d.defaults.PullProxy != nil && d.defaults.PullProxy.Mode != "" {
		return d.defaults.PullProxy, clusterProxyAAD(d.clusterID)
	}
	return nil, ""
}

// pullProxyURL resolves the effective pull proxy to a URL with credentials
// ("" for none).
func (s *Service) pullProxyURL(ctx context.Context, d *dockerHost) (string, []string, error) {
	p, aad := d.effectivePullProxySource()
	return resolveProxyURL(ctx, s.Proxy, s.Keys, p, netx.SettingUseForDockerPull, aad, "Docker 镜像拉取代理")
}

// noProxyList is the no-proxy list: loopback, the Nomad cluster members
// and the configured entries.
func (s *Service) noProxyList(ctx context.Context, d *dockerHost, extra []string) []string {
	set := map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true}
	if d.clusterID != "" {
		ms, _ := db.ListClusterNodes(ctx, s.DB.Reader, d.clusterID)
		for _, m := range ms {
			set[m.AdvertiseAddr] = true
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

// RenderDaemonJSON renders the managed daemon.json.
func RenderDaemonJSON(c DockerConfig, proxyURL string, noProxy []string, includeDataRoot bool) ([]byte, error) {
	m := make(map[string]any, len(c.ExtraDaemonJSON)+6)
	for k, v := range c.ExtraDaemonJSON {
		if reservedDaemonJSONKeys[k] || v == nil {
			continue
		}
		m[k] = v
	}
	m["live-restore"] = true
	m["log-driver"] = "json-file"
	m["log-opts"] = map[string]string{"max-size": c.LogMaxSize, "max-file": strconv.Itoa(c.LogMaxFile)}
	if len(c.RegistryMirrors) > 0 {
		m["registry-mirrors"] = c.RegistryMirrors
	}
	if includeDataRoot && c.DataRoot != "" {
		m["data-root"] = c.DataRoot
	}
	if proxyURL != "" {
		m["proxies"] = map[string]string{"http-proxy": proxyURL, "https-proxy": proxyURL, "no-proxy": strings.Join(noProxy, ",")}
	}
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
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

func pkgNames() string { return strings.Join(release.DockerPackages, " ") }

// dockerEnsureRunningScript recovers failed units and avoids restarting an already upgraded daemon.
func dockerEnsureRunningScript(version string) string {
	return `set -e
systemctl reset-failed docker.service docker.socket
systemctl start docker
timeout 60 docker info >/dev/null
current_version=$(docker version --format '{{.Server.Version}}')
if [ -n ` + sshx.Quote(version) + ` ] && [ "$current_version" != ` + sshx.Quote(version) + ` ]; then
  systemctl restart docker
  timeout 60 docker info >/dev/null
fi
docker version --format '{{.Server.Version}}'
`
}

// dockerPackagePolicyScript suppresses package-triggered runtime restarts and restores the host policy on exit.
func dockerPackagePolicyScript(path string) string {
	return `policy_path=` + sshx.Quote(path) + `
policy_backup=$(mktemp "${policy_path}.nomad-deck.XXXXXX")
rm -f -- "$policy_backup"
restore_policy() {
  rm -f -- "$policy_path"
  if [ -n "$policy_backup" ]; then mv -- "$policy_backup" "$policy_path"; fi
}
if [ -e "$policy_path" ] || [ -L "$policy_path" ]; then
  mv -- "$policy_path" "$policy_backup"
else
  policy_backup=""
fi
trap restore_policy EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
cat > "$policy_path" <<POLICY
#!/bin/sh
case "\$1" in
  docker|docker.service|docker.socket|containerd|containerd.service) exit 101 ;;
esac
if [ -n "$policy_backup" ]; then exec "$policy_backup" "\$@"; fi
exit 0
POLICY
chmod 0755 "$policy_path"
`
}

// pkgProxy is the proxy host package managers use (empty URL for direct).
type pkgProxy struct {
	URL     string
	NoProxy []string
}

var reAptDirectHost = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]*$`)

// aptDirectHosts returns the no-proxy entries apt can bypass: apt matches
// exact host names only, so wildcards, domain suffixes, CIDRs and entries
// with ports are left to the proxy.
func aptDirectHosts(noProxy []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, h := range noProxy {
		h = strings.TrimSpace(h)
		if !reAptDirectHost.MatchString(h) || seen[h] {
			continue
		}
		seen[h] = true
		out = append(out, h)
	}
	return out
}

// dockerAptProxySetup generates shell lines that configure an isolated temporary
// apt proxy file cleaned up on exit when an HTTP/HTTPS proxy URL is provided.
func dockerAptProxySetup(dir string, p pkgProxy) string {
	if p.URL == "" {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Acquire::http::Proxy %s;\nAcquire::https::Proxy %s;\n", strconv.Quote(p.URL), strconv.Quote(p.URL))
	for _, h := range aptDirectHosts(p.NoProxy) {
		fmt.Fprintf(&b, "Acquire::http::Proxy::%s \"DIRECT\";\nAcquire::https::Proxy::%s \"DIRECT\";\n", h, h)
	}
	return fmt.Sprintf(`apt_proxy_conf=$(mktemp %s)
chmod 0600 "$apt_proxy_conf"
cat > "$apt_proxy_conf" <<'ND_APT_PROXY'
%sND_APT_PROXY
`, sshx.Quote(dir+"/.apt-proxy.XXXXXX"), b.String())
}

// pkgProxyEnv exports the proxy environment dnf (libcurl) honours.
func pkgProxyEnv(p pkgProxy) string {
	if p.URL == "" {
		return ""
	}
	quoted := sshx.Quote(p.URL)
	env := fmt.Sprintf("export http_proxy=%s https_proxy=%s HTTP_PROXY=%s HTTPS_PROXY=%s\n", quoted, quoted, quoted, quoted)
	if len(p.NoProxy) > 0 {
		np := sshx.Quote(strings.Join(p.NoProxy, ","))
		env += fmt.Sprintf("export no_proxy=%s NO_PROXY=%s\n", np, np)
	}
	return env
}

// dockerPrecheckScript refreshes package indexes and checks that installing the
// staged packages only needs dependencies available from the host's configured
// repositories.
func dockerPrecheckScript(format, dir string, p pkgProxy) string {
	if format == "deb" {
		aptArgs := ""
		proxySetup := ""
		if p.URL != "" {
			aptArgs = `-c "$apt_proxy_conf" `
			proxySetup = `apt_proxy_conf=""
cleanup_apt_proxy() {
  if [ -n "$apt_proxy_conf" ]; then rm -f -- "$apt_proxy_conf"; fi
}
trap cleanup_apt_proxy EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
` + dockerAptProxySetup(dir, p)
		}
		return fmt.Sprintf(`set -e
cd %[1]s
%[2]sDEBIAN_FRONTEND=noninteractive apt-get %[3]supdate -o APT::Update::Error-Mode=any || { echo "更新软件源索引失败：请检查主机软件源配置或网络/代理连接"; exit 1; }
sim_out=$(DEBIAN_FRONTEND=noninteractive apt-get %[3]sinstall --simulate -y --allow-change-held-packages ./*.deb 2>&1) || { printf '%%s\n' "$sim_out"; echo "依赖预检失败：上面列出的系统依赖无法从已配置的软件源获得"; exit 1; }
printf '%%s\n' "$sim_out" | grep -E '^Inst ' | awk '{print $2}' | tr '\n' ' '
`, sshx.Quote(dir), proxySetup, aptArgs)
	}
	envSetup := pkgProxyEnv(p)
	return fmt.Sprintf(`cd %s || exit 1
%sdnf makecache --refresh || { echo "更新软件源索引失败：请检查主机软件源配置或网络/代理连接"; exit 1; }
out=$(dnf install --assumeno ./*.rpm 2>&1)
echo "$out" | tail -n 40
if echo "$out" | grep -Eq 'nothing provides|Problem:|conflicting requests|^Error:'; then
  echo "依赖预检失败：上面列出的系统依赖无法从已配置的软件源获得"; exit 1
fi
`, sshx.Quote(dir), envSetup)
}

// dockerInstallScript installs (or upgrades/downgrades) the staged packages
// and pins their versions against routine system upgrades.
func dockerInstallScript(format, dir string, p pkgProxy, downgrade bool) string {
	if format == "deb" {
		aptArgs := ""
		proxySetup := ""
		if p.URL != "" {
			aptArgs = `-c "$apt_proxy_conf" `
			proxySetup = dockerAptProxySetup(dir, p) + `cleanup_install() {
  if [ -n "${apt_proxy_conf:-}" ]; then rm -f -- "$apt_proxy_conf"; fi
  restore_policy
}
trap cleanup_install EXIT
`
		}
		return fmt.Sprintf(`set -e
cd %[1]s
%[3]s%[4]sapt-mark unhold %[2]s >/dev/null 2>&1 || true
DEBIAN_FRONTEND=noninteractive apt-get %[5]sinstall -y --allow-downgrades -o Dpkg::Options::=--force-confold ./*.deb
apt-mark hold %[2]s >/dev/null
echo "已安装并锁定版本：$(dpkg-query -W -f='${Package}=${Version} ' %[2]s)"
`, sshx.Quote(dir), pkgNames(), dockerPackagePolicyScript("/usr/sbin/policy-rc.d"), proxySetup, aptArgs)
	}
	verb := "install"
	if downgrade {
		verb = "downgrade"
	}
	envSetup := pkgProxyEnv(p)
	return fmt.Sprintf(`set -e
cd %[1]s
%[6]srpm --import %[3]s
for f in ./*.rpm; do
  rpm -K "$f" | grep -q 'signatures OK' || { echo "RPM 签名校验失败：$f"; rpm -K "$f"; exit 1; }
done
echo "全部 RPM 安装包的 Docker GPG 签名校验通过"
if dnf versionlock list >/dev/null 2>&1; then dnf versionlock delete %[2]s >/dev/null 2>&1 || true; fi
dnf %[4]s -y --disableexcludes=main ./*.rpm
if dnf versionlock list >/dev/null 2>&1; then
  dnf versionlock add %[2]s >/dev/null
else
  grep -q '^excludepkgs=.*docker-ce' /etc/dnf/dnf.conf || sed -i '/^\[main\]/a excludepkgs=%[5]s' /etc/dnf/dnf.conf
fi
echo "已安装并锁定版本：$(rpm -q %[2]s | tr '\n' ' ')"
`, sshx.Quote(dir), pkgNames(), DockerKeyFile, verb, strings.Join(release.DockerPackages, ","), envSetup)
}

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
`, staged, DockerDaemonJSON, DockerMarker, sshx.Quote(ManagedMark+" (daemon.json)"))
}

const dockerUninstallExternalScript = `set -e
running=$(docker ps -q 2>/dev/null | wc -l)
if [ "$running" -gt 0 ]; then echo "主机上有 $running 个运行中的容器，拒绝转为托管"; exit 1; fi
if command -v apt-get >/dev/null 2>&1; then
  for p in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
    if dpkg -s "$p" >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get remove -y "$p"; fi
  done
else
  dnf remove -y docker docker-client docker-client-latest docker-common docker-latest docker-latest-logrotate docker-logrotate docker-engine podman-docker moby-engine || true
fi
rm -f ` + DockerProxyDropIn + `
systemctl daemon-reload
echo "原有 Docker 安装包已卸载（镜像与数据目录保留）"
`

var reVersionIn = regexp.MustCompile(`([0-9]+\.[0-9]+\.[0-9]+)`)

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
	HostConfig        DockerConfigView      `json:"host_config"`
	Effective         DockerConfigView      `json:"effective"`
	Defaults          *DockerConfigView     `json:"cluster_defaults,omitempty"`
	HostOutboundProxy *netx.ScopedProxyView `json:"host_outbound_proxy,omitempty"`
	// ConfigState tells whether the effective configuration is applied:
	// synced, pending, unknown ("" without Docker).
	ConfigState string `json:"config_state,omitempty"`
}

// DockerConfigView is a configuration without the encrypted password.
type DockerConfigView struct {
	DockerConfig
	PasswordSet bool `json:"pull_proxy_password_set"`
}

func viewOf(c DockerConfig) DockerConfigView {
	v := DockerConfigView{DockerConfig: c}
	if c.PullProxy != nil {
		p := *c.PullProxy
		v.PasswordSet = p.PasswordEncrypted != ""
		p.PasswordEncrypted = ""
		v.PullProxy = &p
	}
	return v
}

// GetDocker returns a host's Docker mode, version and configuration.
func (s *Service) GetDocker(ctx context.Context, nodeID string) (*DockerView, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	v := &DockerView{NodeID: d.node.ID, Mode: d.node.DockerMode, Status: d.node.DockerStatus, Version: d.node.DockerVersion,
		ClusterID: d.clusterID, HostConfig: viewOf(d.host), Effective: viewOf(d.effective()),
		HostOutboundProxy: netx.ViewOfScopedProxy(d.hostOutbound), ConfigState: s.dockerConfigState(ctx, d)}
	if d.clusterID != "" {
		dv := viewOf(d.defaults)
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
	return &cluster.Remote{DB: s.DB, Hosts: s.Hosts, Product: "docker", OpLock: DockerOpLock}
}

// fetchDocker downloads and verifies the package set of a version for a host.
func (s *Service) fetchDocker(ctx context.Context, step *ops.Step, hc *cluster.HTTPClient, n *db.Node, version string) ([]*release.Artifact, error) {
	t, err := dockerTarget(n)
	if err != nil {
		return nil, err
	}
	if hc.UseProxy {
		step.Logf("经系统代理 %s 下载", hc.ProxyAddr)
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
		dest := dir + "/" + a.Product + filepathExt(a.PayloadName)
		if err := s.Hosts.InstallArtifact(ctx, nc.SSH, t.RemoteOpID, a, dest, "0644", rate); err != nil {
			return "", err
		}
	}
	return dir, nil
}

func filepathExt(name string) string {
	if i := strings.LastIndex(name, "."); i >= 0 {
		return name[i:]
	}
	return ""
}

// packageManagerProxy resolves the proxy host package managers use: the host
// default outbound proxy, else the system proxy when its package-manager
// switch is on.
func (s *Service) packageManagerProxy(ctx context.Context, n *db.Node) (pkgProxy, error) {
	if n == nil {
		return pkgProxy{}, nil
	}
	hp := netx.ParseScopedProxyJSON(n.OutboundProxyJSON)
	proxyURL, noProxy, err := resolveProxyURL(ctx, s.Proxy, s.Keys, hp, netx.SettingUseForPkgManager, db.NodeOutboundProxyAAD(n.ID), "主机包管理器代理")
	if err != nil || proxyURL == "" {
		return pkgProxy{}, err
	}
	return pkgProxy{URL: proxyURL, NoProxy: noProxy}, nil
}

// installDockerPackages runs the dependency precheck and installs the
// staged packages.
func (s *Service) installDockerPackages(ctx context.Context, nc *cluster.NodeCtx, d *dockerHost, format, dir string, downgrade bool) error {
	pp, err := s.packageManagerProxy(ctx, d.node)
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
		if err := sshx.PutFile(ctx, nc.SSH, DockerKeyFile, []byte(kr), "0644", "root:root", "0755"); err != nil {
			return err
		}
	}
	if !downgrade {
		nc.Step.Logf("依赖预检")
		if err := nc.Remote(ctx, "docker-precheck", dockerPrecheckScript(format, dir, pp)); err != nil {
			return err
		}
	}
	if err := nc.Remote(ctx, "docker-install", dockerInstallScript(format, dir, pp, downgrade)); err != nil {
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
			_, err := nc.Run(ctx, "rm -f "+DockerProxyDropIn+" && systemctl daemon-reload && systemctl restart docker && docker info >/dev/null")
			return "", err
		}
		if err := sshx.PutFile(ctx, nc.SSH, DockerProxyDropIn, []byte(RenderProxyDropIn(proxyURL, noProxy)), "0600", "root:root", "0755"); err != nil {
			return "", err
		}
		out, err := nc.Run(ctx, "systemctl daemon-reload && systemctl restart docker && timeout 60 docker info >/dev/null && docker version --format '{{.Server.Version}}'")
		nc.Step.Logf("镜像拉取代理已写入 docker.service drop-in")
		if err == nil {
			s.recordDockerApplied(ctx, d, mode)
		}
		return strings.TrimSpace(out), err
	}
	body, err := RenderDaemonJSON(eff, proxyURL, noProxy, firstInstall)
	if err != nil {
		return "", err
	}
	if !firstInstall {
		// data-root may only be set at first install: keep whatever is active.
		if cur, err := nc.Run(ctx, "cat "+DockerDaemonJSON+" 2>/dev/null || true"); err == nil {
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
	staged := DockerDaemonJSON + ".nd-new"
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
	in.Version = dockerInstallVersion(in.Version, d.effective().Version)
	if in.Version != "latest" {
		if err := validDockerVersion(in.Version); err != nil {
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
	if _, err := s.packageManagerProxy(ctx, d.node); err != nil {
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
				if err = nc.Remote(ctx, "docker-uninstall-external", dockerUninstallExternalScript); err != nil {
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

func dockerInstallVersion(requested, configured string) string {
	for _, value := range []string{requested, configured} {
		if version := strings.TrimSpace(value); version != "" {
			return version
		}
	}
	return "latest"
}

// DockerUpgradeKind classifies an upgrade.
type DockerUpgradeKind struct {
	InPlace bool   `json:"in_place"`
	Reason  string `json:"reason"`
}

// classifyDockerUpgrade decides whether an upgrade may run in place: the
// target must be the next patch of the current minor and containerd.io
// must only move within its minor (Docker only guarantees live-restore
// across such patch upgrades). Everything else needs a drain.
func classifyDockerUpgrade(cur, target, curContainerd, targetContainerd string) DockerUpgradeKind {
	cm, cn, cp, err1 := splitVer(cur)
	tm, tn, tp, err2 := splitVer(target)
	if err1 != nil || err2 != nil {
		return DockerUpgradeKind{Reason: "无法解析版本号"}
	}
	if cm != tm || cn != tn {
		return DockerUpgradeKind{Reason: "跨小版本或主版本升级，Docker 不保证 live-restore 接管运行中的容器"}
	}
	if tp != cp+1 {
		return DockerUpgradeKind{Reason: fmt.Sprintf("跳过了补丁版本（%s → %s）", cur, target)}
	}
	if curContainerd != "" && targetContainerd != "" {
		am, an, ap, e1 := splitVer(curContainerd)
		bm, bn, bp, e2 := splitVer(targetContainerd)
		if e1 != nil || e2 != nil || am != bm || an != bn || bp < ap {
			return DockerUpgradeKind{Reason: fmt.Sprintf("containerd.io 不是补丁升级（%s → %s）", curContainerd, targetContainerd)}
		}
	}
	return DockerUpgradeKind{InPlace: true, Reason: "下一个补丁版本，live-restore 可保持容器运行"}
}

func splitVer(v string) (int, int, int, error) {
	m := reVersionIn.FindString(v)
	if m == "" {
		return 0, 0, 0, fmt.Errorf("bad version %q", v)
	}
	p := strings.Split(m, ".")
	a, _ := strconv.Atoi(p[0])
	b, _ := strconv.Atoi(p[1])
	c, _ := strconv.Atoi(p[2])
	return a, b, c, nil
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
	if _, err := s.packageManagerProxy(ctx, d.node); err != nil {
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
	if err := validDockerVersion(in.Version); err != nil {
		return err
	}
	if release.CompareVersions(in.Version, d.node.DockerVersion) <= 0 {
		return badRequest("%s 的 Docker 版本只允许前进（当前 %s）", d.node.Name, d.node.DockerVersion)
	}
	cm, _, _, _ := splitVer(d.node.DockerVersion)
	tm, _, _, _ := splitVer(in.Version)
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
		if reDockerID.MatchString(f) {
			ids = append(ids, f)
		}
	}
	return ids, nil
}

func (s *Service) containerdVersion(ctx context.Context, nc *cluster.NodeCtx) string {
	out, _ := nc.Run(ctx, "containerd --version 2>/dev/null || true")
	return reVersionIn.FindString(out)
}

func containerdOf(arts []*release.Artifact) string {
	for _, a := range arts {
		if a.Product == "containerd.io" {
			return reVersionIn.FindString(a.Version)
		}
	}
	return ""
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
	if _, err = nc.Run(ctx, dockerEnsureRunningScript("")); err != nil {
		return err
	}
	if err = s.waitDockerDriver(ctx, d, nc.Step.Logf); err != nil {
		return err
	}
	kind := classifyDockerUpgrade(cur, in.Version, s.containerdVersion(ctx, nc), containerdOf(arts))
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
		out, err := nc.Run(ctx, dockerEnsureRunningScript(in.Version))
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
			image := DefaultTestImage
			_ = db.GetSettingJSON(ctx, s.DB.Reader, "docker.test_image", &image)
			if image == "" {
				image = DefaultTestImage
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
				out, perr = nc.Run(ctx, dockerEnsureRunningScript(cur))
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

// DockerConfigInput updates a host's Docker overrides.
type DockerConfigInput struct {
	DockerConfig
	// PullProxyPassword sets the custom proxy password (nil keeps it).
	PullProxyPassword *string `json:"pull_proxy_password"`
}

// applyPassword stores a new custom proxy password, or keeps the old one.
func (s *Service) applyPassword(cfg *DockerConfig, old *PullProxy, pass *string, aad string) error {
	return applyProxyPassword(&cfg.PullProxy, old, pass, aad, s.Keys)
}

// UpdateDockerConfig stores a host's overrides and applies them: managed
// hosts get a validated daemon.json (restored if Docker does not come back),
// external hosts only the pull proxy drop-in.
func (s *Service) UpdateDockerConfig(ctx context.Context, actor audit.Actor, nodeID string, in DockerConfigInput) (*db.OperationTask, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if err := in.validateFor(true); err != nil {
		return nil, err
	}
	if in.DataRoot != "" && in.DataRoot != d.host.DataRoot && d.node.DockerMode != "absent" {
		return nil, badRequest("data-root 只能在首次安装时设置")
	}
	if d.node.DockerMode == "external" && (len(in.RegistryMirrors) > 0 || in.LogMaxSize != "" || in.LogMaxFile != 0 || len(in.ExtraDaemonJSON) > 0) {
		return nil, badRequest("external 模式只托管镜像拉取代理，其余守护进程配置不由 NomadDeck 管理")
	}
	cfg := in.DockerConfig
	if err := s.applyPassword(&cfg, d.host.PullProxy, in.PullProxyPassword, nodeProxyAAD(nodeID)); err != nil {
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
	summary := map[string]any{"pull_proxy": proxyMode(cfg.PullProxy)}
	if keys := extraDaemonKeys(cfg.ExtraDaemonJSON); len(keys) > 0 {
		summary["extra_daemon_json_keys"] = keys
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.config", ResourceType: "node", ResourceID: nodeID,
		ResourceName: d.node.Name, OperationTaskID: task.ID, Summary: summary})
	return task, nil
}

func extraDaemonKeys(m map[string]any) []string {
	if len(m) == 0 {
		return nil
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

var reURLCreds = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)[^/@\s]+@`)

func proxyMode(p *PullProxy) string {
	if p == nil {
		return "inherit"
	}
	return p.Mode
}

// PutDockerDefaults stores the cluster default Docker configuration.
func (s *Service) PutDockerDefaults(ctx context.Context, actor audit.Actor, clusterID string, in DockerConfigInput) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if err := in.validate(); err != nil {
		return err
	}
	var old DockerConfig
	_ = json.Unmarshal(cl.Settings.DockerDefaults, &old)
	cfg := in.DockerConfig
	if err := s.applyPassword(&cfg, old.PullProxy, in.PullProxyPassword, clusterProxyAAD(clusterID)); err != nil {
		return err
	}
	b, _ := json.Marshal(cfg)
	cl.Settings.DockerDefaults = b
	if err := s.saveSettings(ctx, cl); err != nil {
		return err
	}
	summary := map[string]any{"version": cfg.Version, "auto_install": cfg.AutoInstall, "pull_proxy": proxyMode(cfg.PullProxy)}
	if keys := extraDaemonKeys(cfg.ExtraDaemonJSON); len(keys) > 0 {
		summary["extra_daemon_json_keys"] = keys
	}
	return s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.defaults", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name, Summary: summary})
}

// ---- Proxy test ----

// ProxyTestResult is the outcome of a pull proxy test from a host.
type ProxyTestResult struct {
	OK         bool   `json:"ok"`
	Registry   string `json:"registry"`
	StatusCode int    `json:"status_code"`
	DurationMS int64  `json:"duration_ms"`
	Error      string `json:"error,omitempty"`
}

// TestPullProxy checks, from the host itself, that the given (unsaved)
// pull proxy reaches the registry API (Docker Hub, or the first mirror).
func (s *Service) TestPullProxy(ctx context.Context, actor audit.Actor, nodeID string, in DockerConfigInput) (*ProxyTestResult, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if err := in.validateFor(true); err != nil {
		return nil, err
	}
	cfg := in.DockerConfig
	if err := s.applyPassword(&cfg, d.host.PullProxy, in.PullProxyPassword, nodeProxyAAD(nodeID)); err != nil {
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
		ResourceName: d.node.Name, Summary: map[string]any{"ok": res.OK, "status": res.StatusCode, "mode": proxyMode(cfg.PullProxy)}})
	return res, nil
}

// ---- Cluster rolling upgrade ----

// DockerPlanItem is one host of a cluster Docker upgrade plan.
type DockerPlanItem struct {
	NodeID  string `json:"node_id"`
	Node    string `json:"node"`
	Mode    string `json:"mode"`
	Current string `json:"current_version"`
	Action  string `json:"action"` // upgrade | skip
	Kind    string `json:"kind,omitempty"`
	Reason  string `json:"reason"`
}

// DockerUpgradePlan previews a cluster-wide Docker upgrade.
type DockerUpgradePlan struct {
	Target string           `json:"target_version"`
	Items  []DockerPlanItem `json:"items"`
}

// PlanDockerUpgrade previews a rolling Docker upgrade of a Nomad cluster's
// clients. The in-place decision also depends on the containerd.io
// version resolved at run time, which can only demote a host to a drain.
func (s *Service) PlanDockerUpgrade(ctx context.Context, clusterID, version string) (*DockerUpgradePlan, error) {
	if _, err := s.loadCluster(ctx, s.DB.Reader, clusterID); err != nil {
		return nil, err
	}
	if err := validDockerVersion(version); err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	p := &DockerUpgradePlan{Target: version, Items: []DockerPlanItem{}}
	for _, m := range clients(members) {
		n, err := db.GetNode(ctx, s.DB.Reader, m.NodeID)
		if err != nil {
			return nil, err
		}
		it := DockerPlanItem{NodeID: n.ID, Node: n.Name, Mode: n.DockerMode, Current: n.DockerVersion, Action: "skip"}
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
		if _, err := s.packageManagerProxy(ctx, d.node); err != nil {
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

// SyncDockerSystemProxy reapplies the centralized Docker image pull proxy
// setting to all managed/external hosts that do not specify a custom or none pull proxy.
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
		if src, _ := d.effectivePullProxySource(); src != nil && (src.Mode == "custom" || src.Mode == "none") {
			continue
		}
		d.host.PullProxy = nil
		task, err := s.UpdateDockerConfig(ctx, actor, n.ID, DockerConfigInput{DockerConfig: d.host})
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

// DockerDFRow represents one row from `docker system df --format '{{json .}}'`.
type DockerDFRow struct {
	Type        string `json:"type"`
	TotalCount  string `json:"total_count"`
	Active      string `json:"active"`
	Size        string `json:"size"`
	Reclaimable string `json:"reclaimable"`
}

// DockerImageItem represents an image reported by `docker images`.
type DockerImageItem struct {
	ID                string   `json:"id"`
	Repository        string   `json:"repository"`
	Tag               string   `json:"tag"`
	Size              string   `json:"size"`
	SizeBytes         int64    `json:"size_bytes"`
	Created           string   `json:"created"`
	InUse             bool     `json:"in_use"`
	RunningContainers []string `json:"running_containers,omitempty"`
	StoppedContainers []string `json:"stopped_containers,omitempty"`
}

// DockerVolumeItem represents a local Docker volume and its disk usage metadata.
type DockerVolumeItem struct {
	Name       string   `json:"name"`
	Driver     string   `json:"driver"`
	Mountpoint string   `json:"mountpoint,omitempty"`
	Scope      string   `json:"scope,omitempty"`
	Links      int      `json:"links"`
	LinksKnown bool     `json:"links_known"`
	Size       string   `json:"size"`
	SizeBytes  int64    `json:"size_bytes"`
	Containers []string `json:"linked_containers,omitempty"`
}

// DockerPortMapping represents a published host endpoint for a container port.
type DockerPortMapping struct {
	HostIP        string `json:"host_ip"`
	HostPort      string `json:"host_port"`
	ContainerPort string `json:"container_port"`
}

// DockerContainerItem represents a container on a host, tagged with Nomad metadata when present.
type DockerContainerItem struct {
	ID             string              `json:"id"`
	Name           string              `json:"name"`
	Image          string              `json:"image"`
	State          string              `json:"state"`
	Status         string              `json:"status"`
	NomadAllocID   string              `json:"nomad_alloc_id,omitempty"`
	NomadJobID     string              `json:"nomad_job_id,omitempty"`
	IsNomadManaged bool                `json:"is_nomad_managed"`
	PortMappings   []DockerPortMapping `json:"port_mappings,omitempty"`
}

// DockerInspectView is the live runtime inspection snapshot of a host's Docker Engine.
type DockerInspectView struct {
	NodeID            string                `json:"node_id"`
	Mode              string                `json:"mode"`
	Status            string                `json:"status"`
	Version           string                `json:"version"`
	DiskUsage         []DockerDFRow         `json:"disk_usage"`
	Images            []DockerImageItem     `json:"images"`
	TotalImagesSize   string                `json:"total_images_size"`
	TotalImagesBytes  int64                 `json:"total_images_bytes"`
	Volumes           []DockerVolumeItem    `json:"volumes"`
	TotalVolumesSize  string                `json:"total_volumes_size"`
	TotalVolumesBytes int64                 `json:"total_volumes_bytes"`
	Containers        []DockerContainerItem `json:"containers"`
	ActualConfig      string                `json:"actual_config"`
	ExpectedConfig    string                `json:"expected_config"`
	ConfigPath        string                `json:"config_path"`
	InspectError      string                `json:"inspect_error,omitempty"`
}

// DockerPruneInput selects safe, explicit cleanup scopes for a host.
type DockerPruneInput struct {
	DanglingImages    bool     `json:"dangling_images"`
	UnusedImages      bool     `json:"unused_images"`
	BuildCache        bool     `json:"build_cache"`
	StoppedContainers bool     `json:"stopped_containers"`
	Images            []string `json:"images,omitempty"`
	Containers        []string `json:"containers,omitempty"`
	Volumes           []string `json:"volumes,omitempty"`
}

var (
	reDockerSize        = regexp.MustCompile(`(?i)^\s*([0-9]+(?:\.[0-9]+)?)\s*(b|kb|mb|gb|tb|pb|kib|mib|gib|tib|pib)?\s*$`)
	reDockerImageTarget = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]*$`)
	reDockerContainerID = regexp.MustCompile(`^[a-f0-9]{12,64}$`)
	reDockerVolumeName  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)
)

func parseDockerSizeBytes(s string) int64 {
	m := reDockerSize.FindStringSubmatch(strings.TrimSpace(s))
	if len(m) < 2 {
		return 0
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil || v <= 0 {
		return 0
	}
	var mult float64 = 1
	switch strings.ToLower(m[2]) {
	case "", "b":
		mult = 1
	case "kb":
		mult = 1e3
	case "mb":
		mult = 1e6
	case "gb":
		mult = 1e9
	case "tb":
		mult = 1e12
	case "pb":
		mult = 1e15
	case "kib":
		mult = 1024
	case "mib":
		mult = 1024 * 1024
	case "gib":
		mult = 1024 * 1024 * 1024
	case "tib":
		mult = 1024 * 1024 * 1024 * 1024
	case "pib":
		mult = 1024 * 1024 * 1024 * 1024 * 1024
	}
	return int64(math.Round(v * mult))
}

func formatDockerBytes(n int64) string {
	if n <= 0 {
		return "0 B"
	}
	units := []string{"B", "kB", "MB", "GB", "TB", "PB"}
	v := float64(n)
	idx := 0
	for v >= 1000 && idx < len(units)-1 {
		v /= 1000
		idx++
	}
	if idx == 0 {
		return fmt.Sprintf("%d B", n)
	}
	s := strconv.FormatFloat(v, 'f', 2, 64)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	return s + " " + units[idx]
}

func redactConfigCredentials(s string) string {
	if s == "" {
		return ""
	}
	return audit.RedactString(reURLCreds.ReplaceAllString(s, "${1}***@"))
}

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
			return DockerProxyDropIn, ""
		}
		return DockerProxyDropIn, redactConfigCredentials(RenderProxyDropIn(proxyURL, noProxy))
	}
	body, err := RenderDaemonJSON(eff, proxyURL, noProxy, d.host.DataRoot != "" || d.defaults.DataRoot != "")
	if err != nil {
		return DockerDaemonJSON, ""
	}
	return DockerDaemonJSON, redactConfigCredentials(string(body))
}

const dockerInspectScriptPrefix = `
echo "__ND_DF__"
docker system df --format '{{json .}}'
echo "__ND_IMAGES__"
docker images --format '{{json .}}'
echo "__ND_CONTAINERS__"
docker ps -a --no-trunc --format '{{.ID}}	{{.Names}}	{{.Image}}	{{.State}}	{{.Status}}	{{.Label "com.hashicorp.nomad.alloc_id"}}	{{.Label "com.hashicorp.nomad.job_id"}}'
echo "__ND_CONTAINER_IMAGES__"
cids=$(docker ps -aq)
if [ -n "$cids" ]; then
  docker inspect --type container --format '{{.Id}}	{{.Image}}	{{json .NetworkSettings.Ports}}	{{json .HostConfig.PortBindings}}	{{json .Mounts}}' $cids
fi
echo "__ND_VOLUMES__"
docker volume ls --format '{{json .}}'
echo "__ND_DF_VOLUMES__"
if ! docker system df -v --format '{{range .Volumes}}{{.Name}}{{"\t"}}{{.Links}}{{"\t"}}{{.Size}}{{println}}{{end}}' 2>/dev/null; then
  docker system df -v | awk '/^Local Volumes space usage:/{flag=1;next} /^Build Cache|^Images space usage:|^Containers space usage:/{flag=0} flag && NF==3 && $1 != "VOLUME"{print $1 "\t" $2 "\t" $3}'
fi
echo "__ND_ACTUAL__"
`

func dockerInspectScript(configPath string) string {
	if configPath == "" {
		return dockerInspectScriptPrefix
	}
	q := sshx.Quote(configPath)
	return dockerInspectScriptPrefix + "if [ -e " + q + " ]; then cat " + q + "; fi\n"
}

func dedupInspectStderr(stderr string) string {
	seen := make(map[string]bool)
	var lines []string
	for _, line := range strings.Split(strings.ReplaceAll(stderr, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		lines = append(lines, trimmed)
	}
	return strings.Join(lines, "\n")
}

type dockerInspectParsed struct {
	DiskUsage         []DockerDFRow
	Images            []DockerImageItem
	TotalImagesSize   string
	TotalImagesBytes  int64
	Volumes           []DockerVolumeItem
	TotalVolumesSize  string
	TotalVolumesBytes int64
	Containers        []DockerContainerItem
	ActualConfig      string
}

func shortContainerID(id string) string {
	id = strings.TrimSpace(id)
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

func imageHexMatch(a, b string) bool {
	ha := strings.TrimPrefix(strings.TrimSpace(a), "sha256:")
	hb := strings.TrimPrefix(strings.TrimSpace(b), "sha256:")
	if len(ha) < 6 || len(hb) < 6 {
		return false
	}
	return strings.HasPrefix(ha, hb) || strings.HasPrefix(hb, ha)
}

func containerRefMatchesImage(ref string, img DockerImageItem) bool {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return false
	}
	if imageHexMatch(ref, img.ID) {
		return true
	}
	if img.Repository == "" || img.Repository == "<none>" || img.Tag == "" || img.Tag == "<none>" {
		return false
	}
	if ref == img.Repository+":"+img.Tag {
		return true
	}
	return img.Tag == "latest" && ref == img.Repository
}

func parseDockerPortMappings(raw string) []DockerPortMapping {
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

	var mappings []DockerPortMapping
	for _, port := range ports {
		for _, binding := range bindings[port] {
			// A dynamic binding or port range has no concrete endpoint until Docker assigns it.
			hostPort, err := strconv.ParseUint(binding.HostPort, 10, 16)
			if err != nil || hostPort == 0 {
				continue
			}
			mappings = append(mappings, DockerPortMapping{
				HostIP:        binding.HostIP,
				HostPort:      binding.HostPort,
				ContainerPort: port,
			})
		}
	}
	return mappings
}

func parseDockerInspectOutput(raw string) dockerInspectParsed {
	df := []DockerDFRow{}
	images := []DockerImageItem{}
	containers := []DockerContainerItem{}
	containerDetails := map[string]struct {
		imageID         string
		runtimePorts    string
		configuredPorts string
		mounts          string
	}{}
	volOrder := []string{}
	volMap := map[string]*DockerVolumeItem{}
	hasDFVolumeSize := false
	var actualLines []string

	ensureVol := func(name string) *DockerVolumeItem {
		if v, ok := volMap[name]; ok {
			return v
		}
		v := &DockerVolumeItem{Name: name}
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
				df = append(df, DockerDFRow{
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
				images = append(images, DockerImageItem{
					ID:         m.ID,
					Repository: m.Repository,
					Tag:        m.Tag,
					Size:       m.Size,
					SizeBytes:  parseDockerSizeBytes(m.Size),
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
			containers = append(containers, DockerContainerItem{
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
			v.SizeBytes = parseDockerSizeBytes(sizeStr)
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
		c.ID = shortContainerID(c.ID)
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
				matched = imageHexMatch(cImgID, images[i].ID)
			} else {
				matched = containerRefMatchesImage(c.Image, images[i])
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

	volumes := make([]DockerVolumeItem, 0, len(volOrder))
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

	totalVolumesSize := formatDockerBytes(totalVolumesBytes)
	if len(volumes) > 0 && !hasDFVolumeSize {
		for _, row := range df {
			if strings.EqualFold(row.Type, "Local Volumes") && row.Size != "" {
				totalVolumesSize = row.Size
				break
			}
		}
	}

	actual := redactConfigCredentials(strings.TrimSpace(strings.Join(actualLines, "\n")))
	if actual != "" {
		actual += "\n"
	}
	return dockerInspectParsed{
		DiskUsage:         df,
		Images:            images,
		TotalImagesSize:   formatDockerBytes(totalImagesBytes),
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
func (s *Service) InspectDocker(ctx context.Context, nodeID string) (*DockerInspectView, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	cfgPath, expected := s.expectedDockerConfigText(ctx, d, d.node.DockerMode)
	out := &DockerInspectView{
		NodeID:           d.node.ID,
		Mode:             d.node.DockerMode,
		Status:           d.node.DockerStatus,
		Version:          d.node.DockerVersion,
		DiskUsage:        []DockerDFRow{},
		Images:           []DockerImageItem{},
		TotalImagesSize:  "0 B",
		Volumes:          []DockerVolumeItem{},
		TotalVolumesSize: "0 B",
		Containers:       []DockerContainerItem{},
		ExpectedConfig:   expected,
		ConfigPath:       cfgPath,
	}
	if d.node.DockerMode == "absent" {
		return out, nil
	}
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		out.InspectError = err.Error()
		return out, nil
	}
	r, err := c.Run(ctx, dockerInspectScript(cfgPath), sshx.RunOptions{Sudo: true})
	if err != nil {
		out.InspectError = err.Error()
		if r == nil || len(r.Stdout) == 0 {
			return out, nil
		}
	} else if r != nil {
		if msg := dedupInspectStderr(string(r.Stderr)); msg != "" {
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
		if strings.HasPrefix(ref, "-") || !reDockerImageTarget.MatchString(ref) {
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

// DockerCleanupResult 保存单项清理结果，供任务详情与页面展示。
type DockerCleanupResult struct {
	Kind   string `json:"kind"`
	Status string `json:"status"`
	Target string `json:"target"`
	Reason string `json:"reason"`
}

func parseDockerCleanupResults(output string) []DockerCleanupResult {
	var results []DockerCleanupResult
	for _, line := range strings.Split(output, "\n") {
		parts := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(parts) == 5 && parts[0] == "ND_CLEANUP_RESULT" {
			results = append(results, DockerCleanupResult{Kind: parts[1], Status: parts[2], Target: parts[3], Reason: parts[4]})
		}
	}
	return results
}

func buildDockerPruneScript(in DockerPruneInput) string {
	var cmds []string
	cmds = append(cmds, `echo "=== Disk usage before cleanup ==="`, `docker system df`, `_nd_failed=0`, `_nd_removed=0`, `_nd_skipped=0`, `
_nd_result() {
  printf 'ND_CLEANUP_RESULT\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4"
  case "$2" in
    removed) _nd_removed=$((_nd_removed + 1)) ;;
    skipped) _nd_skipped=$((_nd_skipped + 1)) ;;
    failed) _nd_failed=$((_nd_failed + 1)) ;;
  esac
}`)
	if in.StoppedContainers {
		cmds = append(cmds, `echo "=== 清理已停止容器 ==="`, `docker container prune -f`)
	}
	// 只删除明确选中的停止容器，不使用强制删除，也不附带删除数据卷。
	for _, id := range in.Containers {
		q := sshx.Quote(id)
		cmds = append(cmds, fmt.Sprintf(`
if _nd_state=$(docker container inspect --format '{{.State.Status}}' %[1]s); then
  case "$_nd_state" in
    exited|created|dead)
      if docker container rm %[1]s; then _nd_result container removed %[1]s deleted;
      else _nd_result container failed %[1]s remove_failed; fi ;;
    *) _nd_result container skipped %[1]s active_or_unknown_state ;;
  esac
else
  _nd_result container failed %[1]s inspection_failed
fi`, q))
	}
	if in.UnusedImages {
		cmds = append(cmds, `echo "=== 清理所有未被使用的镜像 ==="`, `docker image prune -a -f`)
	} else if in.DanglingImages {
		cmds = append(cmds, `echo "=== 清理悬空镜像 (dangling) ==="`, `docker image prune -f`)
	}
	if len(in.Images) > 0 {
		cmds = append(cmds, `echo "=== Cleanup selected images ==="`)
		for _, img := range in.Images {
			q := sshx.Quote(img)
			// 删除标签同样可能影响正在使用的镜像，先重新检查全部容器引用。
			cmds = append(cmds, fmt.Sprintf(`
if _nd_image_id=$(docker image inspect --format '{{.Id}}' %[1]s); then
  if _nd_refs=$(docker ps -aq --filter "ancestor=$_nd_image_id"); then
    if [ -n "$_nd_refs" ]; then _nd_result image skipped %[1]s referenced;
    elif docker image rm %[1]s; then _nd_result image removed %[1]s deleted;
    else _nd_result image failed %[1]s remove_failed; fi
  else _nd_result image failed %[1]s reference_check_failed; fi
else
  _nd_result image failed %[1]s inspection_failed
fi`, q))
		}
	}
	if in.BuildCache {
		cmds = append(cmds, `echo "=== Cleanup build cache ==="`, `if docker builder prune -f; then _nd_result build_cache removed unused_cache pruned; else _nd_result build_cache failed unused_cache prune_failed; fi`)
	}
	// 数据卷独立校验，检查失败或仍有任何容器引用时绝不尝试删除。
	for _, name := range in.Volumes {
		q := sshx.Quote(name)
		cmds = append(cmds, fmt.Sprintf(`
if _nd_driver=$(docker volume inspect --format '{{.Driver}}' %[1]s); then
  if [ "$_nd_driver" != local ]; then _nd_result volume skipped %[1]s unsupported_driver;
  elif _nd_refs=$(docker ps -aq --filter volume=%[1]s); then
    if [ -n "$_nd_refs" ]; then _nd_result volume skipped %[1]s referenced;
    elif docker volume rm %[1]s; then _nd_result volume removed %[1]s deleted;
    else _nd_result volume failed %[1]s remove_failed; fi
  else _nd_result volume failed %[1]s reference_check_failed; fi
else
  _nd_result volume failed %[1]s inspection_failed
fi`, q))
	}
	cmds = append(cmds, `echo "=== Disk usage after cleanup ==="`, `docker system df`, `printf 'Cleanup summary: removed=%s skipped=%s failed=%s\n' "$_nd_removed" "$_nd_skipped" "$_nd_failed"`, `test "$_nd_failed" -eq 0`)
	return "set -e\n" + strings.Join(cmds, "\n") + "\n"
}

// PruneDocker 执行明确选择的 Docker 资源清理，卷删除的密码验证由入口层完成。
func (s *Service) PruneDocker(ctx context.Context, actor audit.Actor, nodeID string, in DockerPruneInput) (*db.OperationTask, error) {
	images, err := validateDockerImageTargets(in.Images)
	if err != nil {
		return nil, err
	}
	in.Images = images
	in.Containers, err = validateDockerResourceTargets(in.Containers, reDockerContainerID)
	if err != nil {
		return nil, err
	}
	in.Volumes, err = validateDockerResourceTargets(in.Volumes, reDockerVolumeName)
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
	script := buildDockerPruneScript(in)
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
			err = errors.Join(runErr, t.Checkpoint(map[string]any{"cleanup_results": parseDockerCleanupResults(out)}))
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
