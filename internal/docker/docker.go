// Package docker holds the host-independent parts of Docker management:
// configuration types, validation and merging, daemon.json rendering, the
// shell scripts that install, inspect and clean up Docker on a node, and the
// parsers for their output. Orchestration across hosts and Nomad clients
// lives in the nomad package.
package docker

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/release"
	"nomad-deck/internal/sshx"
)

// Docker host layout.
const (
	DaemonJSONPath   = "/etc/docker/daemon.json"
	MarkerPath       = "/etc/docker/daemon.json.managed-by-nomad-deck"
	ProxyDropInPath  = "/etc/systemd/system/docker.service.d/nomad-deck-proxy.conf"
	OpLockPath       = "/opt/nomad-deck/docker/.op.lock"
	KeyFile          = "/opt/nomad-deck/docker/docker-rpm.asc"
	DefaultTestImage = "busybox:1.36"
)

// PullProxy is the proxy configuration shared by Docker, Nomad Artifacts, and
// host default outbound proxies.
type PullProxy = netx.ScopedProxy

// Config is a Docker Engine configuration: the cluster defaults
// (clusters.config_json.docker_defaults) or a host's overrides
// (nodes.docker_config_json). Zero fields inherit.
type Config struct {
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

func NodeProxyAAD(nodeID string) string { return db.NodePullProxyAAD(nodeID) }

var (
	reLogSize = regexp.MustCompile(`^[1-9][0-9]{0,5}[kmg]$`)
	ReID      = regexp.MustCompile(`^[0-9a-f]{12,64}$`)
)

func ValidVersion(v string) error {
	if err := sshx.ValidVersion(v); err != nil || strings.ContainsAny(v, "+-") {
		return badRequest("Docker 版本号 %q 无效", v)
	}
	return nil
}

// validate checks a cluster default configuration (custom proxy password
// excluded).
func (c *Config) Validate() error { return c.ValidateFor(false) }

// validateFor checks a configuration; host overrides may remove inherited
// daemon.json keys (null values) and inherited registry mirrors.
func (c *Config) ValidateFor(host bool) error {
	if strings.EqualFold(strings.TrimSpace(c.Version), "latest") {
		c.Version = ""
	}
	if !host && c.ClearRegistryMirrors {
		return badRequest("集群默认配置不支持清空镜像加速源")
	}
	if c.Version != "" {
		if err := ValidVersion(c.Version); err != nil {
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
func Merge(defaults, host Config) Config {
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

// RenderDaemonJSON renders the managed daemon.json.
func RenderDaemonJSON(c Config, proxyURL string, noProxy []string, includeDataRoot bool) ([]byte, error) {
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

func pkgNames() string { return strings.Join(release.DockerPackages, " ") }

// EnsureRunningScript recovers failed units and avoids restarting an already upgraded daemon.
func EnsureRunningScript(version string) string {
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

// packagePolicyScript suppresses package-triggered runtime restarts and restores the host policy on exit.
func packagePolicyScript(path string) string {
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

// PkgProxy is the proxy host package managers use (empty URL for direct).
type PkgProxy struct {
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
func dockerAptProxySetup(dir string, p PkgProxy) string {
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
func pkgProxyEnv(p PkgProxy) string {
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

// PrecheckScript refreshes package indexes and checks that installing the
// staged packages only needs dependencies available from the host's configured
// repositories.
func PrecheckScript(format, dir string, p PkgProxy) string {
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

// InstallScript installs (or upgrades/downgrades) the staged packages
// and pins their versions against routine system upgrades.
func InstallScript(format, dir string, p PkgProxy, downgrade bool) string {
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
`, sshx.Quote(dir), pkgNames(), packagePolicyScript("/usr/sbin/policy-rc.d"), proxySetup, aptArgs)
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
`, sshx.Quote(dir), pkgNames(), KeyFile, verb, strings.Join(release.DockerPackages, ","), envSetup)
}

const UninstallExternalScript = `set -e
running=$(docker ps -q 2>/dev/null | wc -l)
if [ "$running" -gt 0 ]; then echo "主机上有 $running 个运行中的容器，拒绝转为托管"; exit 1; fi
if command -v apt-get >/dev/null 2>&1; then
  for p in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
    if dpkg -s "$p" >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get remove -y "$p"; fi
  done
else
  dnf remove -y docker docker-client docker-client-latest docker-common docker-latest docker-latest-logrotate docker-logrotate docker-engine podman-docker moby-engine || true
fi
rm -f ` + ProxyDropInPath + `
systemctl daemon-reload
echo "原有 Docker 安装包已卸载（镜像与数据目录保留）"
`

var ReVersionIn = regexp.MustCompile(`([0-9]+\.[0-9]+\.[0-9]+)`)

// ConfigView is a configuration without the encrypted password.
type ConfigView struct {
	Config
	PasswordSet bool `json:"pull_proxy_password_set"`
}

func ViewOf(c Config) ConfigView {
	v := ConfigView{Config: c}
	if c.PullProxy != nil {
		p := *c.PullProxy
		v.PasswordSet = p.PasswordEncrypted != ""
		p.PasswordEncrypted = ""
		v.PullProxy = &p
	}
	return v
}

func FilepathExt(name string) string {
	if i := strings.LastIndex(name, "."); i >= 0 {
		return name[i:]
	}
	return ""
}

func InstallVersion(requested, configured string) string {
	for _, value := range []string{requested, configured} {
		if version := strings.TrimSpace(value); version != "" {
			return version
		}
	}
	return "latest"
}

// UpgradeKind classifies an upgrade.
type UpgradeKind struct {
	InPlace bool   `json:"in_place"`
	Reason  string `json:"reason"`
}

func SplitVersion(v string) (int, int, int, error) {
	m := ReVersionIn.FindString(v)
	if m == "" {
		return 0, 0, 0, fmt.Errorf("bad version %q", v)
	}
	p := strings.Split(m, ".")
	a, _ := strconv.Atoi(p[0])
	b, _ := strconv.Atoi(p[1])
	c, _ := strconv.Atoi(p[2])
	return a, b, c, nil
}

func ContainerdOf(arts []*release.Artifact) string {
	for _, a := range arts {
		if a.Product == "containerd.io" {
			return ReVersionIn.FindString(a.Version)
		}
	}
	return ""
}

// ConfigInput updates a host's Docker overrides.
type ConfigInput struct {
	Config
	// PullProxyPassword sets the custom proxy password (nil keeps it).
	PullProxyPassword *string `json:"pull_proxy_password"`
}

func ExtraDaemonKeys(m map[string]any) []string {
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

var ReURLCreds = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)[^/@\s]+@`)

func ProxyMode(p *PullProxy) string {
	if p == nil {
		return "inherit"
	}
	return p.Mode
}

// ProxyTestResult is the outcome of a pull proxy test from a host.
type ProxyTestResult struct {
	OK         bool   `json:"ok"`
	Registry   string `json:"registry"`
	StatusCode int    `json:"status_code"`
	DurationMS int64  `json:"duration_ms"`
	Error      string `json:"error,omitempty"`
	// Via is the proxy used, without credentials ("" for direct).
	Via string `json:"via,omitempty"`
	// Source is the layer the tested proxy comes from (see ProxySource*).
	Source string `json:"source,omitempty"`
}

// PlanItem is one host of a cluster Docker upgrade plan.
type PlanItem struct {
	NodeID  string `json:"node_id"`
	Node    string `json:"node"`
	Mode    string `json:"mode"`
	Current string `json:"current_version"`
	Action  string `json:"action"` // upgrade | skip
	Kind    string `json:"kind,omitempty"`
	Reason  string `json:"reason"`
}

// UpgradePlan previews a cluster-wide Docker upgrade.
type UpgradePlan struct {
	Target string     `json:"target_version"`
	Items  []PlanItem `json:"items"`
}

// DFRow represents one row from `docker system df --format '{{json .}}'`.
type DFRow struct {
	Type        string `json:"type"`
	TotalCount  string `json:"total_count"`
	Active      string `json:"active"`
	Size        string `json:"size"`
	Reclaimable string `json:"reclaimable"`
}

// ImageItem represents an image reported by `docker images`.
type ImageItem struct {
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

// VolumeItem represents a local Docker volume and its disk usage metadata.
type VolumeItem struct {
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

// PortMapping represents a published host endpoint for a container port.
type PortMapping struct {
	HostIP        string `json:"host_ip"`
	HostPort      string `json:"host_port"`
	ContainerPort string `json:"container_port"`
}

// ContainerItem represents a container on a host, tagged with Nomad metadata when present.
type ContainerItem struct {
	ID             string        `json:"id"`
	Name           string        `json:"name"`
	Image          string        `json:"image"`
	State          string        `json:"state"`
	Status         string        `json:"status"`
	NomadAllocID   string        `json:"nomad_alloc_id,omitempty"`
	NomadJobID     string        `json:"nomad_job_id,omitempty"`
	IsNomadManaged bool          `json:"is_nomad_managed"`
	PortMappings   []PortMapping `json:"port_mappings,omitempty"`
}

// InspectView is the live runtime inspection snapshot of a host's Docker Engine.
type InspectView struct {
	NodeID            string          `json:"node_id"`
	Mode              string          `json:"mode"`
	Status            string          `json:"status"`
	Version           string          `json:"version"`
	DiskUsage         []DFRow         `json:"disk_usage"`
	Images            []ImageItem     `json:"images"`
	TotalImagesSize   string          `json:"total_images_size"`
	TotalImagesBytes  int64           `json:"total_images_bytes"`
	Volumes           []VolumeItem    `json:"volumes"`
	TotalVolumesSize  string          `json:"total_volumes_size"`
	TotalVolumesBytes int64           `json:"total_volumes_bytes"`
	Containers        []ContainerItem `json:"containers"`
	ActualConfig      string          `json:"actual_config"`
	ExpectedConfig    string          `json:"expected_config"`
	ConfigPath        string          `json:"config_path"`
	InspectError      string          `json:"inspect_error,omitempty"`
}

// PruneInput selects safe, explicit cleanup scopes for a host.
type PruneInput struct {
	DanglingImages    bool     `json:"dangling_images"`
	UnusedImages      bool     `json:"unused_images"`
	BuildCache        bool     `json:"build_cache"`
	StoppedContainers bool     `json:"stopped_containers"`
	Images            []string `json:"images,omitempty"`
	Containers        []string `json:"containers,omitempty"`
	Volumes           []string `json:"volumes,omitempty"`
}

var (
	reDockerSize  = regexp.MustCompile(`(?i)^\s*([0-9]+(?:\.[0-9]+)?)\s*(b|kb|mb|gb|tb|pb|kib|mib|gib|tib|pib)?\s*$`)
	ReImageTarget = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]*$`)
	ReContainerID = regexp.MustCompile(`^[a-f0-9]{12,64}$`)
	ReVolumeName  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)
)

func ParseSizeBytes(s string) int64 {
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

func FormatBytes(n int64) string {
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

func RedactConfigCredentials(s string) string {
	if s == "" {
		return ""
	}
	return audit.RedactString(ReURLCreds.ReplaceAllString(s, "${1}***@"))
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

func InspectScript(configPath string) string {
	if configPath == "" {
		return dockerInspectScriptPrefix
	}
	q := sshx.Quote(configPath)
	return dockerInspectScriptPrefix + "if [ -e " + q + " ]; then cat " + q + "; fi\n"
}

func DedupInspectStderr(stderr string) string {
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

type InspectParsed struct {
	DiskUsage         []DFRow
	Images            []ImageItem
	TotalImagesSize   string
	TotalImagesBytes  int64
	Volumes           []VolumeItem
	TotalVolumesSize  string
	TotalVolumesBytes int64
	Containers        []ContainerItem
	ActualConfig      string
}

func ShortContainerID(id string) string {
	id = strings.TrimSpace(id)
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

func ImageHexMatch(a, b string) bool {
	ha := strings.TrimPrefix(strings.TrimSpace(a), "sha256:")
	hb := strings.TrimPrefix(strings.TrimSpace(b), "sha256:")
	if len(ha) < 6 || len(hb) < 6 {
		return false
	}
	return strings.HasPrefix(ha, hb) || strings.HasPrefix(hb, ha)
}

func ContainerRefMatchesImage(ref string, img ImageItem) bool {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return false
	}
	if ImageHexMatch(ref, img.ID) {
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

// CleanupResult 保存单项清理结果，供任务详情与页面展示。
type CleanupResult struct {
	Kind   string `json:"kind"`
	Status string `json:"status"`
	Target string `json:"target"`
	Reason string `json:"reason"`
}

func ParseCleanupResults(output string) []CleanupResult {
	var results []CleanupResult
	for _, line := range strings.Split(output, "\n") {
		parts := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
		if len(parts) == 5 && parts[0] == "ND_CLEANUP_RESULT" {
			results = append(results, CleanupResult{Kind: parts[1], Status: parts[2], Target: parts[3], Reason: parts[4]})
		}
	}
	return results
}

func PruneScript(in PruneInput) string {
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
