package nomad

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/docker"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/pki"
	"nomad-deck/internal/release"
)

// Service orchestrates Nomad clusters.
type Service struct {
	DB       *db.DB
	Keys     *crypto.Keyring
	Audit    *audit.Recorder
	Hosts    *hosts.Service
	Ops      *ops.Engine
	Releases *release.Provider
	Proxy    *netx.Manager
	DataDir  string
	Log      *slog.Logger
	// Timeouts (overridable in tests).
	APITimeout  time.Duration
	PollEvery   time.Duration
	JoinTimeout time.Duration
	// DrainDeadline bounds a client drain (0 = 1 hour).
	DrainDeadline time.Duration
	// ExtraFiles returns integration fragments of a member's config
	// generation (e.g. 60-vault.hcl and tls/vault-ca.crt).
	ExtraFiles func(ctx context.Context, c *db.Cluster, m *db.ClusterNode, gen int) (map[string]string, error)
	// InUse reports why a cluster cannot be uninstalled ("" when it can),
	// e.g. an applied integration that still references it.
	InUse func(ctx context.Context, clusterID string) string
	// OnCAChange is called after the cluster CA bundle changed, so
	// integrations can push the new trust bundle to their peers.
	OnCAChange func(ctx context.Context, clusterID string, log func(string, ...any)) error

	trCache transportCache
}

// Settings stored in clusters.config_json for Nomad clusters.
type Settings struct {
	HTTPPort          int               `json:"http_port"`
	RPCPort           int               `json:"rpc_port"`
	SerfPort          int               `json:"serf_port"`
	AllowInsecureHTTP bool              `json:"allow_insecure_http"`
	VerifyHTTPSClient bool              `json:"verify_https_client"`
	DisableTelemetry  bool              `json:"disable_telemetry"`
	Telemetry         TelemetrySettings `json:"telemetry,omitempty"`
	UI                UISettings        `json:"ui"`
	JobGCThreshold    string            `json:"job_gc_threshold,omitempty"`
	// ExecEnabled allows interactive terminals and job actions (default on).
	ExecEnabled *bool  `json:"exec_enabled,omitempty"`
	CNIVersion  string `json:"cni_version,omitempty"`
	Version     string `json:"version,omitempty"`
	UseProxy    *bool  `json:"use_proxy,omitempty"`
	// Proxy is the cluster proxy every member host inherits (after its own
	// settings and its host default outbound proxy) for package managers,
	// Docker image pulls and Nomad task artifacts. Nil means direct.
	Proxy *docker.PullProxy `json:"proxy,omitempty"`
	// ArtifactProxy is the legacy cluster Artifact proxy, folded into Proxy
	// by MigrateProxyScopes.
	ArtifactProxy *docker.PullProxy `json:"artifact_proxy,omitempty"`
	// DockerDefaults are the cluster default Docker Engine settings.
	DockerDefaults json.RawMessage `json:"docker_defaults,omitempty"`
	// Consul is reserved for a future Consul integration (65-consul.hcl).
	Consul json.RawMessage `json:"consul,omitempty"`
	// CustomHCL holds optional cluster-wide custom Nomad HCL (90-cluster-custom.hcl).
	CustomHCL string `json:"custom_hcl,omitempty"`
	// ClientNetworkInterface and ClientPreferredAddressFamily set cluster-wide defaults
	// for Client nodes (overridable per node). PreferredAddressFamily defaults to "ipv4".
	ClientNetworkInterface       string `json:"client_network_interface,omitempty"`
	ClientPreferredAddressFamily string `json:"client_preferred_address_family,omitempty"`
	// ClientDefaults are the client settings every client member inherits
	// unless it overrides a group (MemberConfig.Overrides). Meta keys, Host
	// Volumes and Host Networks of a member are merged over these.
	ClientDefaults *ClientSettings `json:"client_defaults,omitempty"`
}

func (s *Settings) defaults() {
	if s.HTTPPort == 0 {
		s.HTTPPort = 4646
	}
	if s.RPCPort == 0 {
		s.RPCPort = 4647
	}
	if s.SerfPort == 0 {
		s.SerfPort = 4648
	}
	if s.ClientPreferredAddressFamily == "" {
		s.ClientPreferredAddressFamily = "ipv4"
	}
}

// ClientSettings are the client-side options of a member (ignored on pure
// servers).
type ClientSettings struct {
	NodePool               string            `json:"node_pool,omitempty"`
	Meta                   map[string]string `json:"meta,omitempty"`
	HostVolumes            []HostVolume      `json:"host_volumes,omitempty"`
	HostNetworks           []HostNetwork     `json:"host_networks,omitempty"`
	NetworkInterface       string            `json:"network_interface,omitempty"`
	PreferredAddressFamily string            `json:"preferred_address_family,omitempty"`
	Docker                 DockerDriver      `json:"docker"`
	RawExec                bool              `json:"raw_exec"`
	Denylist               []string          `json:"driver_denylist,omitempty"`
	CNI                    bool              `json:"cni"`
	ArtifactProxy          *docker.PullProxy `json:"artifact_proxy,omitempty"`
	// CPUTotalCompute overrides the fingerprinted CPU capacity (MHz) on
	// hosts where Nomad cannot detect the CPU frequency.
	CPUTotalCompute     int    `json:"cpu_total_compute,omitempty"`
	ConnectSidecarImage string `json:"connect_sidecar_image,omitempty"`
	ConnectGatewayImage string `json:"connect_gateway_image,omitempty"`
}

// MemberConfig is stored in cluster_nodes.node_config_json.
type MemberConfig struct {
	NodeName         string   `json:"node_name"`
	ConfigGeneration int      `json:"config_generation"`
	ExtraSANs        []string `json:"extra_sans,omitempty"`
	// ClientNodeID is the Nomad node ID of the client once registered.
	ClientNodeID string `json:"client_node_id,omitempty"`
	// CustomHCL holds optional node-scoped custom Nomad HCL (95-node-custom.hcl).
	CustomHCL string `json:"custom_hcl,omitempty"`
	// Overrides lists the client setting groups this member sets itself;
	// every other group takes the cluster default.
	Overrides []string `json:"overrides,omitempty"`
	ClientSettings
}

var errNotFound = &auth.Error{Status: 404, Code: "not_found", Message: "集群不存在"}

var (
	badRequest = cluster.BadRequest
	conflict   = cluster.Conflict
)

var (
	reClusterName   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
	reRegion        = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$`)
	reMetaKey       = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
	reDriver        = regexp.MustCompile(`^[a-z0-9_-]{1,64}$`)
	reHostPath      = regexp.MustCompile(`^/[A-Za-z0-9._/@+-]*$`)
	reNodeName      = regexp.MustCompile(`[^A-Za-z0-9_.-]`)
	reInterfaceName = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`)
	reDockerLabel   = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
)

func (s *Service) apiTimeout() time.Duration {
	if s.APITimeout > 0 {
		return s.APITimeout
	}
	return 20 * time.Second
}

func (s *Service) poll() time.Duration {
	if s.PollEvery > 0 {
		return s.PollEvery
	}
	return 2 * time.Second
}

func (s *Service) joinTimeout() time.Duration {
	if s.JoinTimeout > 0 {
		return s.JoinTimeout
	}
	return 3 * time.Minute
}

func (s *Service) drainDeadline() time.Duration {
	if s.DrainDeadline > 0 {
		return s.DrainDeadline
	}
	return time.Hour
}

func (s *Service) Remote() *cluster.Remote {
	return &cluster.Remote{DB: s.DB, Hosts: s.Hosts, Product: "nomad", OpLock: OpLockFile}
}

// Cluster bundles a cluster with its parsed settings.
type Cluster struct {
	*db.Cluster
	Settings Settings
}

func (s *Service) loadCluster(ctx context.Context, q db.Querier, id string) (*Cluster, error) {
	c, err := db.GetCluster(ctx, q, id)
	if errors.Is(err, db.ErrNotFound) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	if c.Type != "nomad" {
		return nil, badRequest("集群 %s 不是 Nomad 集群", c.Name)
	}
	cl := &Cluster{Cluster: c}
	_ = json.Unmarshal([]byte(c.ConfigJSON), &cl.Settings)
	cl.Settings.defaults()
	return cl, nil
}

func (s *Service) saveSettings(ctx context.Context, cl *Cluster) error {
	b, err := json.Marshal(cl.Settings)
	if err != nil {
		return err
	}
	cl.ConfigJSON = string(b)
	return db.UpdateClusterSettings(ctx, s.DB.Writer, cl.Cluster, s.DB.Now())
}

func memberConfig(m *db.ClusterNode) MemberConfig {
	var mc MemberConfig
	_ = json.Unmarshal([]byte(m.NodeConfigJSON), &mc)
	return mc
}

func setMemberConfig(m *db.ClusterNode, mc MemberConfig) {
	b, _ := json.Marshal(mc)
	m.NodeConfigJSON = string(b)
}

// ---- Create ----

// CreateInput creates a Nomad cluster.
type CreateInput struct {
	Name                         string                `json:"name"`
	Mode                         string                `json:"mode"`
	Region                       string                `json:"region"`
	Datacenter                   string                `json:"datacenter"`
	PublicAPIURL                 string                `json:"public_api_url"`
	AllowInsecureHTTP            bool                  `json:"allow_insecure_http"`
	VerifyHTTPSClient            bool                  `json:"verify_https_client"`
	DisableTelemetry             bool                  `json:"disable_telemetry"`
	Telemetry                    *TelemetrySettings    `json:"telemetry"`
	JobGCThreshold               string                `json:"job_gc_threshold"`
	HTTPPort                     int                   `json:"http_port"`
	RPCPort                      int                   `json:"rpc_port"`
	SerfPort                     int                   `json:"serf_port"`
	CNIVersion                   string                `json:"cni_version"`
	CustomHCL                    string                `json:"custom_hcl"`
	ClientNetworkInterface       string                `json:"client_network_interface"`
	ClientPreferredAddressFamily string                `json:"client_preferred_address_family"`
	ClientDefaults               ClientSettings        `json:"client_defaults"`
	Nodes                        []cluster.MemberInput `json:"nodes"`
}

func validPort(p int) bool { return p == 0 || (p > 0 && p < 65536) }

func validAddr(a string) bool {
	if ip := net.ParseIP(strings.Trim(a, "[]")); ip != nil {
		return true
	}
	return regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$`).MatchString(a)
}

// ValidateHostVolumes checks HostVolume names and host paths against NomadDeck rules.
func ValidateHostVolumes(vols []HostVolume) error {
	seen := map[string]bool{}
	for _, v := range vols {
		if !ReVolumeName.MatchString(v.Name) || seen[v.Name] {
			return badRequest("Host Volume 名称 %q 不合法或重复", v.Name)
		}
		seen[v.Name] = true
		if !reHostPath.MatchString(v.Path) || strings.Contains(v.Path, "..") || v.Path == "/" {
			return badRequest("Host Volume %s 的路径不合法", v.Name)
		}
		for _, p := range []string{"/etc", "/usr", "/bin", "/sbin", "/lib", "/boot", "/proc", "/sys", "/dev", "/run", "/var/lib/docker"} {
			if v.Path == p || strings.HasPrefix(v.Path, p+"/") {
				return badRequest("Host Volume %s 不能使用系统目录 %s", v.Name, p)
			}
		}
		if strings.HasPrefix(v.Path+"/", "/opt/nomad-deck/") && !strings.HasPrefix(v.Path, VolumesDir+"/") {
			return badRequest("Host Volume %s 在 NomadDeck 目录下只能使用 %s/ 子目录", v.Name, VolumesDir)
		}
	}
	return nil
}

func validReservedPorts(raw string) error {
	for _, part := range strings.Split(raw, ",") {
		p := strings.TrimSpace(part)
		if p == "" {
			return badRequest("reserved_ports 格式不正确（存在空项）")
		}
		if a, b, ok := strings.Cut(p, "-"); ok {
			start, err1 := strconv.Atoi(strings.TrimSpace(a))
			end, err2 := strconv.Atoi(strings.TrimSpace(b))
			if err1 != nil || err2 != nil || start < 1 || start > 65535 || end < start || end > 65535 {
				return badRequest("reserved_ports 端口范围 %q 不合法", p)
			}
			continue
		}
		port, err := strconv.Atoi(p)
		if err != nil || port < 1 || port > 65535 {
			return badRequest("reserved_ports 端口 %q 不合法", p)
		}
	}
	return nil
}

func validateHostNetworks(nets []HostNetwork) error {
	seen := map[string]bool{}
	for i := range nets {
		nets[i].Name = strings.TrimSpace(nets[i].Name)
		nets[i].CIDR = strings.TrimSpace(nets[i].CIDR)
		nets[i].Interface = strings.TrimSpace(nets[i].Interface)
		nets[i].ReservedPorts = strings.TrimSpace(nets[i].ReservedPorts)
		n := nets[i]
		if !ReVolumeName.MatchString(n.Name) || seen[n.Name] {
			return badRequest("Host Network 名称 %q 不合法或重复", n.Name)
		}
		seen[n.Name] = true
		if n.CIDR == "" && n.Interface == "" {
			return badRequest("Host Network %s 需至少指定 cidr 或 interface", n.Name)
		}
		if n.CIDR != "" {
			if _, _, err := net.ParseCIDR(n.CIDR); err != nil {
				return badRequest("Host Network %s 的 CIDR %q 不合法", n.Name, n.CIDR)
			}
		}
		if n.Interface != "" && !reInterfaceName.MatchString(n.Interface) {
			return badRequest("Host Network %s 的网卡名 %q 不合法", n.Name, n.Interface)
		}
		if n.ReservedPorts != "" {
			if err := validReservedPorts(n.ReservedPorts); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateTelemetry(t *TelemetrySettings) error {
	if t == nil {
		return nil
	}
	t.CollectionInterval = strings.TrimSpace(t.CollectionInterval)
	if t.CollectionInterval != "" {
		d, err := time.ParseDuration(t.CollectionInterval)
		if err != nil || d <= 0 {
			return badRequest("telemetry.collection_interval 格式不正确（需为正时长，例如 1s、10s）")
		}
	}
	return nil
}

func normalizeClientNetwork(iface, family string, allowEmptyFamily bool) (string, string, error) {
	iface = strings.TrimSpace(iface)
	family = strings.TrimSpace(family)
	if iface != "" && !reInterfaceName.MatchString(iface) {
		return "", "", badRequest("Client 默认网卡名 %q 不合法", iface)
	}
	switch family {
	case "":
		if !allowEmptyFamily {
			family = "ipv4"
		}
	case "auto", "ipv4", "ipv6":
	default:
		return "", "", badRequest("Client 优先地址族需为 ipv4、ipv6、auto 或留空")
	}
	return iface, family, nil
}

// validateClient checks client settings.
func validateClient(c *ClientSettings) error {
	var err error
	if c.NetworkInterface, c.PreferredAddressFamily, err = normalizeClientNetwork(c.NetworkInterface, c.PreferredAddressFamily, true); err != nil {
		return err
	}
	if c.NodePool != "" && !reRegion.MatchString(c.NodePool) {
		return badRequest("Node Pool 名称不合法")
	}
	for k, v := range c.Meta {
		if !reMetaKey.MatchString(k) || len(v) > 1024 || strings.ContainsAny(v, "\n\r") {
			return badRequest("Client Meta %q 不合法", k)
		}
	}
	if err := ValidateHostVolumes(c.HostVolumes); err != nil {
		return err
	}
	if err := validateHostNetworks(c.HostNetworks); err != nil {
		return err
	}
	for _, d := range c.Denylist {
		if !reDriver.MatchString(d) {
			return badRequest("驱动名称 %q 不合法", d)
		}
	}
	if c.CPUTotalCompute < 0 || c.CPUTotalCompute > 10_000_000 {
		return badRequest("cpu_total_compute 不合法")
	}
	c.ConnectSidecarImage = strings.TrimSpace(c.ConnectSidecarImage)
	c.ConnectGatewayImage = strings.TrimSpace(c.ConnectGatewayImage)
	for _, img := range []string{c.ConnectSidecarImage, c.ConnectGatewayImage} {
		if img != "" && (len(img) > 512 || strings.ContainsAny(img, " \t\n\r\"")) {
			return badRequest("Envoy 镜像 %q 不合法", img)
		}
	}
	if c.Docker.ImageGCDelay != "" {
		if d, err := time.ParseDuration(c.Docker.ImageGCDelay); err != nil || d < 0 {
			return badRequest("镜像回收延迟格式不正确")
		}
	}
	if dc := c.Docker.DanglingContainers; dc != nil {
		dc.Period = strings.TrimSpace(dc.Period)
		dc.CreationGrace = strings.TrimSpace(dc.CreationGrace)
		if dc.Period != "" {
			if d, err := time.ParseDuration(dc.Period); err != nil || d <= 0 {
				return badRequest("悬空容器回收周期格式不正确（需为正时长，例如 10m）")
			}
		}
		if dc.CreationGrace != "" {
			if d, err := time.ParseDuration(dc.CreationGrace); err != nil || d < 0 {
				return badRequest("悬空容器创建宽限期格式不正确")
			}
		}
	}
	if len(c.Docker.ExtraLabels) > 0 {
		seen := map[string]bool{}
		cleaned := make([]string, 0, len(c.Docker.ExtraLabels))
		for _, raw := range c.Docker.ExtraLabels {
			lbl := strings.TrimSpace(raw)
			if !reDockerLabel.MatchString(lbl) || seen[lbl] {
				return badRequest("Docker extra_labels 项 %q 不合法或重复", raw)
			}
			seen[lbl] = true
			cleaned = append(cleaned, lbl)
		}
		c.Docker.ExtraLabels = cleaned
	}
	if c.Docker.AuthConfig != "" && !reHostPath.MatchString(c.Docker.AuthConfig) {
		return badRequest("私有仓库认证文件路径不合法")
	}
	c.ArtifactProxy = normalizeProxyMode(c.ArtifactProxy)
	if err := validateProxySetting(c.ArtifactProxy, "Artifact 拉取代理"); err != nil {
		return err
	}
	if c.ArtifactProxy != nil {
		c.ArtifactProxy.PasswordEncrypted = ""
	}
	return nil
}

func validURL(s string) error {
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return badRequest("public_api_url 需为 http(s) 地址")
	}
	return nil
}

func validRole(r string) bool { return r == RoleServer || r == RoleClient || r == RoleServerClient }

// GenerateGossipKey returns a random 32-byte gossip encryption key.
func GenerateGossipKey() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(b), nil
}

// CreateCluster registers a Nomad cluster, its members, CA, control plane
// client certificate and gossip key.
func (s *Service) CreateCluster(ctx context.Context, actor audit.Actor, in CreateInput) (*db.Cluster, error) {
	if !reClusterName.MatchString(in.Name) {
		return nil, badRequest("集群名称需为 1～63 位字母、数字、点、下划线或连字符")
	}
	if in.Region == "" {
		in.Region = "global"
	}
	if in.Datacenter == "" {
		in.Datacenter = "dc1"
	}
	if !reRegion.MatchString(in.Region) || !reRegion.MatchString(in.Datacenter) {
		return nil, badRequest("region 与 datacenter 只能包含字母、数字、下划线与连字符")
	}
	servers := 0
	for i := range in.Nodes {
		if in.Mode == "single" {
			in.Nodes[i].Role = RoleServerClient
		}
		if !validRole(in.Nodes[i].Role) {
			return nil, badRequest("节点角色需为 server、client 或 server_client")
		}
		if IsServer(in.Nodes[i].Role) {
			servers++
		}
	}
	switch in.Mode {
	case "single":
		if len(in.Nodes) != 1 {
			return nil, badRequest("单机模式需要且只能选择 1 台主机（Server+Client）")
		}
	case "cluster":
		if servers < 3 || servers%2 == 0 {
			return nil, badRequest("集群模式需要奇数台 Server（推荐 3 或 5 台），当前 %d 台", servers)
		}
	default:
		return nil, badRequest("mode 需为 single 或 cluster")
	}
	if !validPort(in.HTTPPort) || !validPort(in.RPCPort) || !validPort(in.SerfPort) {
		return nil, badRequest("端口不合法")
	}
	if in.PublicAPIURL != "" {
		if err := validURL(in.PublicAPIURL); err != nil {
			return nil, err
		}
	}
	if in.AllowInsecureHTTP && in.VerifyHTTPSClient {
		return nil, badRequest("未启用 TLS 时不能开启 verify_https_client")
	}
	if in.CNIVersion != "" {
		if !contains(s.Releases.CNI(ctx).Versions(), in.CNIVersion) {
			return nil, badRequest("CNI 版本 %s 没有登记的 SHA256", in.CNIVersion)
		}
	}
	if err := validateClient(&in.ClientDefaults); err != nil {
		return nil, err
	}
	var err error
	if in.ClientNetworkInterface, in.ClientPreferredAddressFamily, err = normalizeClientNetwork(in.ClientNetworkInterface, in.ClientPreferredAddressFamily, false); err != nil {
		return nil, err
	}
	in.JobGCThreshold = strings.TrimSpace(in.JobGCThreshold)
	if in.JobGCThreshold != "" {
		if d, err := time.ParseDuration(in.JobGCThreshold); err != nil || d < 0 {
			return nil, badRequest("job_gc_threshold 格式不正确")
		}
	}
	if err := validateTelemetry(in.Telemetry); err != nil {
		return nil, err
	}
	in.CustomHCL = strings.TrimSpace(in.CustomHCL)
	if err := ValidateClusterCustomHCL(in.CustomHCL); err != nil {
		return nil, err
	}
	if in.ClientDefaults.CNI && in.CNIVersion == "" {
		return nil, badRequest("启用 CNI 时需选择 CNI 版本")
	}
	st := Settings{HTTPPort: in.HTTPPort, RPCPort: in.RPCPort, SerfPort: in.SerfPort, AllowInsecureHTTP: in.AllowInsecureHTTP,
		VerifyHTTPSClient: in.VerifyHTTPSClient, DisableTelemetry: in.DisableTelemetry, JobGCThreshold: in.JobGCThreshold,
		CNIVersion: in.CNIVersion, CustomHCL: in.CustomHCL,
		ClientNetworkInterface: in.ClientNetworkInterface, ClientPreferredAddressFamily: in.ClientPreferredAddressFamily}
	defaults := stripClientDefaults(in.ClientDefaults)
	st.ClientDefaults = &defaults
	if in.Telemetry != nil {
		st.Telemetry = *in.Telemetry
		if in.Telemetry.PrometheusMetrics != nil && in.Telemetry.PublishAllocationMetrics != nil && in.Telemetry.PublishNodeMetrics != nil {
			st.DisableTelemetry = !(*in.Telemetry.PrometheusMetrics || *in.Telemetry.PublishAllocationMetrics || *in.Telemetry.PublishNodeMetrics)
		}
	}
	st.defaults()
	cfg, _ := json.Marshal(st)
	tlsCfg, _ := json.Marshal(map[string]any{"http": !in.AllowInsecureHTTP, "rpc": !in.AllowInsecureHTTP,
		"verify_server_hostname": !in.AllowInsecureHTTP, "verify_https_client": in.VerifyHTTPSClient,
		"allow_insecure_http": in.AllowInsecureHTTP})
	now := s.DB.Now()
	c := &db.Cluster{ID: db.NewID(), Name: in.Name, Type: "nomad", Mode: in.Mode, Region: in.Region, Datacenter: in.Datacenter,
		TLSEnabled: !in.AllowInsecureHTTP, TLSConfigJSON: string(tlsCfg), PublicAPIURL: strings.TrimRight(in.PublicAPIURL, "/"),
		ConfigJSON: string(cfg), InitState: db.InitUninitialized, HealthStatus: "unknown", CreatedAt: now, UpdatedAt: now}
	if c.TLSEnabled {
		caM, err := pki.NewCA("NomadDeck Nomad CA "+in.Name, pki.CATTL, now)
		if err != nil {
			return nil, err
		}
		if c.CAKeyEncrypted, err = s.Keys.EncryptString(caM.KeyPEM, db.ClusterCAKeyAAD(c.ID)); err != nil {
			return nil, err
		}
		c.CACertPEM, c.CAExpiresAt = caM.CertPEM, caM.NotAfter
		ca, err := pki.ParseCA(caM.CertPEM, caM.KeyPEM)
		if err != nil {
			return nil, err
		}
		cli, err := ca.Issue(pki.Request{CommonName: "cli." + in.Region + ".nomad", Hosts: []string{"cli." + in.Region + ".nomad", "localhost"}}, now)
		if err != nil {
			return nil, err
		}
		if c.ClientKeyEncrypted, err = s.Keys.EncryptString(cli.KeyPEM, db.ClusterClientKeyAAD(c.ID)); err != nil {
			return nil, err
		}
		c.ClientCertPEM, c.ClientCertExpiresAt = cli.CertPEM, cli.NotAfter
	}
	key, err := GenerateGossipKey()
	if err != nil {
		return nil, err
	}
	if c.GossipKeyEncrypted, err = s.Keys.EncryptString(key, db.ClusterGossipKeyAAD(c.ID)); err != nil {
		return nil, err
	}
	err = s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if err := db.InsertCluster(ctx, tx, c); err != nil {
			if errors.Is(err, db.ErrUnique) {
				return conflict("name_taken", "集群名称已存在")
			}
			return err
		}
		seen := map[string]bool{}
		for _, mi := range in.Nodes {
			if seen[mi.NodeID] {
				return badRequest("主机重复")
			}
			seen[mi.NodeID] = true
			if _, err := s.insertMember(ctx, tx, c, st, mi, now); err != nil {
				return err
			}
		}
		return s.Audit.Record(ctx, tx, audit.Event{Actor: actor, Action: "cluster.create", ResourceType: "cluster",
			ResourceID: c.ID, ResourceName: c.Name, Summary: map[string]any{"type": "nomad", "mode": in.Mode,
				"nodes": len(in.Nodes), "servers": servers, "tls": c.TLSEnabled, "region": in.Region,
				"verify_https_client": in.VerifyHTTPSClient}})
	})
	if err != nil {
		return nil, err
	}
	return db.GetCluster(ctx, s.DB.Reader, c.ID)
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

func nodeName(hostName string) string { return reNodeName.ReplaceAllString(hostName, "-") }

// insertMember adds a host to a cluster. A new member owns no client
// settings: it inherits the cluster client defaults.
func (s *Service) insertMember(ctx context.Context, tx *sql.Tx, c *db.Cluster, st Settings, mi cluster.MemberInput,
	now time.Time) (*db.ClusterNode, error) {
	n, err := db.GetNode(ctx, tx, mi.NodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机 %s 不存在", mi.NodeID)
	}
	if err != nil {
		return nil, err
	}
	if !validRole(mi.Role) {
		return nil, badRequest("主机 %s 的角色需为 server、client 或 server_client", n.Name)
	}
	adv := strings.TrimSpace(mi.AdvertiseAddr)
	if adv == "" {
		adv = n.Host
	}
	if !validAddr(adv) {
		return nil, badRequest("主机 %s 的管理地址不合法", n.Name)
	}
	internal := strings.TrimSpace(mi.ClusterAddr)
	if internal != "" && !validAddr(internal) {
		return nil, badRequest("主机 %s 的集群通信地址不合法", n.Name)
	}
	m := &db.ClusterNode{ID: db.NewID(), ClusterID: c.ID, ClusterType: "nomad", NodeID: n.ID, Role: mi.Role,
		AdvertiseAddr: adv, APIAddr: APIAddr(adv, st.HTTPPort, c.TLSEnabled), InternalAddr: internal, CreatedAt: now, UpdatedAt: now}
	mc := MemberConfig{NodeName: nodeName(n.Name)}
	setMemberConfig(m, mc)
	if err := db.InsertClusterNode(ctx, tx, m); err != nil {
		if errors.Is(err, db.ErrUnique) {
			return nil, conflict("node_in_cluster", "主机 %s 已属于另一个 Nomad 集群", n.Name)
		}
		return nil, err
	}
	return m, nil
}

// AddMembers adds hosts to a cluster that has not been deployed yet.
func (s *Service) AddMembers(ctx context.Context, actor audit.Actor, clusterID string, in []cluster.MemberInput) error {
	return s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		cl, err := s.loadCluster(ctx, tx, clusterID)
		if err != nil {
			return err
		}
		if cl.InitState != db.InitUninitialized {
			return conflict("cluster_initialized", "集群已部署，请使用扩容（Join）新增节点")
		}
		now := s.DB.Now()
		for _, mi := range in {
			if cl.Mode == "single" {
				return conflict("single_mode", "单机模式集群只能有一台主机")
			}
			if _, err := s.insertMember(ctx, tx, cl.Cluster, cl.Settings, mi, now); err != nil {
				return err
			}
		}
		return s.Audit.Record(ctx, tx, audit.Event{Actor: actor, Action: "cluster.add_nodes", ResourceType: "cluster",
			ResourceID: cl.ID, ResourceName: cl.Name, Summary: map[string]any{"nodes": len(in)}})
	})
}

// ---- Clients and credentials ----

func (s *Service) clientCert(cl *Cluster) *ClientCert {
	if !cl.Settings.VerifyHTTPSClient || cl.ClientKeyEncrypted == "" {
		return nil
	}
	key, err := s.Keys.DecryptString(cl.ClientKeyEncrypted, db.ClusterClientKeyAAD(cl.ID))
	if err != nil {
		return nil
	}
	return &ClientCert{CertPEM: cl.ClientCertPEM, KeyPEM: key}
}

func (s *Service) client(cl *Cluster, m *db.ClusterNode, token string) (*Client, error) {
	cert := s.clientCert(cl)
	tr, err := s.trCache.get(m.APIAddr, cl.CACertPEM, cert)
	if err != nil {
		return nil, err
	}
	return newClientWithTransport(m.APIAddr, token, tr, s.apiTimeout()), nil
}

// managementToken decrypts the control plane's management token.
func (s *Service) managementToken(cl *Cluster) (string, error) {
	if cl.AdminTokenEncrypted == "" {
		return "", conflict("no_admin_token", "集群尚无托管的 Management Token")
	}
	return s.Keys.DecryptString(cl.AdminTokenEncrypted, db.ClusterAdminTokenAAD(cl.ID))
}

// RevealManagementToken decrypts and returns the cluster's Nomad ACL management token for audited admin access.
func (s *Service) RevealManagementToken(ctx context.Context, actor audit.Actor, clusterID string) (string, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return "", err
	}
	tok, err := s.managementToken(cl)
	if err != nil {
		return "", err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "nomad.management_token_reveal", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name,
	})
	return tok, nil
}

// servers returns the server members, in creation order.
func servers(ms []*db.ClusterNode) []*db.ClusterNode {
	var out []*db.ClusterNode
	for _, m := range ms {
		if IsServer(m.Role) {
			out = append(out, m)
		}
	}
	return out
}

func clients(ms []*db.ClusterNode) []*db.ClusterNode {
	var out []*db.ClusterNode
	for _, m := range ms {
		if IsClient(m.Role) {
			out = append(out, m)
		}
	}
	return out
}

// apiClient returns a management client on the first reachable installed
// server (Nomad forwards cluster-wide requests to the leader).
func (s *Service) apiClient(ctx context.Context, cl *Cluster, except string) (*Client, *db.ClusterNode, error) {
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return nil, nil, err
	}
	tok, err := s.managementToken(cl)
	if err != nil {
		return nil, nil, err
	}
	var last error
	for _, m := range servers(members) {
		if m.InstallState != "installed" || m.ID == except {
			continue
		}
		c, err := s.client(cl, m, tok)
		if err != nil {
			last = err
			continue
		}
		if leader, err := c.Leader(ctx); err == nil && leader != "" {
			return c, m, nil
		} else if err != nil {
			last = err
		}
	}
	if last == nil {
		last = errors.New("没有可用的 Server")
	}
	return nil, nil, conflict("no_server", "没有找到可访问且已选出 Leader 的 Nomad Server：%v", last)
}

// ---- Status ----

// NodeStatus is the live state of one member.
type NodeStatus struct {
	NodeID           string     `json:"node_id"`
	Name             string     `json:"name"`
	Role             string     `json:"role"`
	APIAddr          string     `json:"api_addr"`
	AdvertiseAddr    string     `json:"advertise_addr"`
	ClusterHost      string     `json:"cluster_host"`
	Reachable        bool       `json:"reachable"`
	Version          string     `json:"version"`
	InstalledVersion string     `json:"installed_version"`
	VersionMismatch  bool       `json:"version_mismatch"`
	RaftRole         string     `json:"raft_role"`
	Voter            bool       `json:"is_voter"`
	AutopilotHealthy bool       `json:"autopilot_healthy"`
	LastContact      string     `json:"last_contact,omitempty"`
	LastIndex        uint64     `json:"last_index,omitempty"`
	ClientStatus     string     `json:"client_status,omitempty"`
	ClientUpdatedAt  *time.Time `json:"client_status_updated_at,omitempty"`
	ClientEvent      *NodeEvent `json:"client_event,omitempty"`
	Eligibility      string     `json:"scheduling_eligibility,omitempty"`
	Draining         bool       `json:"draining"`
	NodePool         string     `json:"node_pool,omitempty"`
	DockerHealthy    *bool      `json:"docker_healthy,omitempty"`
	ConfigGeneration int        `json:"config_generation"`
	CertExpiresAt    *time.Time `json:"cert_expires_at"`
	ServiceStatus    string     `json:"service_status"`
	Error            string     `json:"error,omitempty"`
}

// StatusReport is the live status detail of a cluster.
type StatusReport struct {
	Health             string       `json:"health_status"`
	InitState          string       `json:"init_state"`
	Maintenance        bool         `json:"maintenance_mode"`
	MaintenanceReason  string       `json:"maintenance_reason"`
	Leader             string       `json:"leader"`
	Versions           []string     `json:"versions"`
	VersionsConsistent bool         `json:"versions_consistent"`
	Voters             int          `json:"voters"`
	HealthyVoters      int          `json:"healthy_voters"`
	FailureTolerance   *int         `json:"failure_tolerance"`
	ReadyClients       int          `json:"ready_clients"`
	Clients            int          `json:"clients"`
	RaftError          string       `json:"raft_error,omitempty"`
	HealthReasons      []string     `json:"health_reasons,omitempty"`
	Nodes              []NodeStatus `json:"nodes"`
}

func tp(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

// StatusDetail probes every member, stores node and cluster state and
// returns the live view.
// HealthReasonList explains a non-healthy status (cluster.HealthExplainer).
func (r *StatusReport) HealthReasonList() []string { return r.HealthReasons }

func (s *Service) StatusDetail(ctx context.Context, clusterID string) (*StatusReport, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return nil, err
	}
	rep := &StatusReport{InitState: cl.InitState, Maintenance: cl.MaintenanceMode, MaintenanceReason: cl.MaintenanceReason,
		Versions: []string{}, Nodes: []NodeStatus{}}
	tok, _ := s.managementToken(cl)
	var raft []RaftServer
	var ap *AutopilotHealth
	var nodes []NodeStub
	var clusterAPI *Client
	nodesKnown := false
	if cl.InitState == db.InitInitialized {
		if api, _, err := s.apiClient(ctx, cl, ""); err != nil {
			rep.RaftError = err.Error()
		} else {
			clusterAPI = api
			if raft, err = api.RaftConfiguration(ctx); err != nil {
				rep.RaftError = err.Error()
			}
			if ap, err = api.Autopilot(ctx); err == nil {
				ft := ap.FailureTolerance
				rep.FailureTolerance = &ft
			} else {
				rep.HealthReasons = append(rep.HealthReasons, "无法读取 Server 健康状态："+err.Error())
			}
			if nodes, err = api.Nodes(ctx); err != nil {
				nodes = nil
				rep.HealthReasons = append(rep.HealthReasons, "无法读取 Client 节点列表，Client 状态未知："+err.Error())
			} else {
				nodesKnown = true
			}
		}
	}
	if rep.RaftError != "" {
		rep.HealthReasons = append(rep.HealthReasons, "无法读取 Raft 仲裁状态："+rep.RaftError)
	}
	now := s.DB.Now()
	reachable, leaderSeen := 0, false
	seenVer := map[string]bool{}
	for _, m := range members {
		mc := memberConfig(m)
		ns := NodeStatus{NodeID: m.NodeID, Name: m.NodeName, Role: m.Role, APIAddr: m.APIAddr, AdvertiseAddr: m.AdvertiseAddr,
			ClusterHost: m.ClusterHost(), RaftRole: "none",
			InstalledVersion: m.InstalledVersion, ConfigGeneration: mc.ConfigGeneration, CertExpiresAt: tp(m.CertExpiresAt)}
		var nodeErrors []string
		c, err := s.client(cl, m, tok)
		if err == nil {
			var h *AgentHealth
			if h, err = c.Health(ctx); err == nil {
				ns.Reachable = true
				reachable++
				if tok != "" && cl.InitState == db.InitInitialized {
					if self, err := c.Self(ctx); err == nil {
						ns.Version = self.Version
					}
				}
				if h.Server != nil && !h.Server.OK {
					nodeErrors = append(nodeErrors, "Server 健康检查失败："+h.Server.Message)
				}
				if h.Client != nil && !h.Client.OK {
					nodeErrors = append(nodeErrors, "Client 健康检查失败："+h.Client.Message)
				}
			}
		}
		if err != nil {
			nodeErrors = append(nodeErrors, "Nomad HTTP API 无法连接或健康探测失败："+err.Error())
		}
		ns.ServiceStatus = "unknown"
		if ns.Reachable {
			ns.ServiceStatus = "active"
		}
		if IsServer(m.Role) {
			for _, sv := range raft {
				if sv.Node == mc.NodeName+"."+cl.Region || strings.HasPrefix(sv.Address, m.ClusterHost()+":") ||
					strings.HasPrefix(sv.Address, m.AdvertiseAddr+":") || sv.Node == mc.NodeName {
					ns.Voter = sv.Voter
					ns.RaftRole = "follower"
					if sv.Leader {
						ns.RaftRole = "leader"
						rep.Leader = m.NodeName
						leaderSeen = true
					}
					if ap != nil {
						for _, h := range ap.Servers {
							if h.ID == sv.ID {
								ns.AutopilotHealthy, ns.LastContact, ns.LastIndex = h.Healthy, h.LastContact, h.LastIndex
								if !h.Healthy {
									nodeErrors = append(nodeErrors, "Server 未通过 Autopilot 健康检查")
								}
								if h.Healthy && h.Voter {
									rep.HealthyVoters++
								}
							}
						}
					}
					if sv.Voter {
						rep.Voters++
					}
				}
			}
		}
		if IsClient(m.Role) {
			rep.Clients++
			ns.ClientStatus = "unknown"
			clientFound := false
			for _, n := range nodes {
				if n.Name == mc.NodeName {
					clientFound = true
					ns.ClientStatus, ns.Eligibility, ns.Draining, ns.NodePool = n.Status, n.SchedulingEligibility, n.Drain, n.NodePool
					if d, ok := n.Drivers["docker"]; ok {
						v := d.Detected && d.Healthy
						ns.DockerHealthy = &v
					}
					if n.Status == "ready" {
						rep.ReadyClients++
					} else {
						switch n.Status {
						case "down":
							nodeErrors = append(nodeErrors, "Client 已失联（down），无法接收新任务")
						case "disconnected":
							nodeErrors = append(nodeErrors, "Client 已断开连接（disconnected），等待重新连接 Server")
						case "initializing":
							nodeErrors = append(nodeErrors, "Client 正在初始化，尚未就绪")
						default:
							nodeErrors = append(nodeErrors, "Client 尚未就绪，当前状态："+n.Status)
						}
						// 仅异常 Client 读取详情，保留服务端记录的最近事件作为诊断依据。
						if detail, err := clusterAPI.Node(ctx, n.ID); err != nil {
							nodeErrors = append(nodeErrors, "无法读取 Client 节点事件："+err.Error())
						} else {
							if detail.StatusUpdatedAt > 0 {
								updatedAt := time.Unix(detail.StatusUpdatedAt, 0)
								ns.ClientUpdatedAt = &updatedAt
							}
							for _, event := range detail.Events {
								if event.Message != "" && (ns.ClientEvent == nil || !event.Timestamp.Before(ns.ClientEvent.Timestamp)) {
									event := event
									ns.ClientEvent = &event
								}
							}
							if ns.ClientEvent != nil {
								nodeErrors = append(nodeErrors, "最近节点事件："+ns.ClientEvent.Message)
							}
						}
					}
					if mc.ClientNodeID != n.ID {
						mc.ClientNodeID = n.ID
						setMemberConfig(m, mc)
						_ = db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, now)
					}
					break
				}
			}
			if !clientFound && nodesKnown {
				ns.ClientStatus = "not_registered"
				nodeErrors = append(nodeErrors, "Server 节点列表中未找到此 Client，尚未注册或已被移除")
			}
		}
		ns.Error = strings.Join(nodeErrors, "；")
		if ns.Error != "" {
			rep.HealthReasons = append(rep.HealthReasons, ns.Name+"："+ns.Error)
		}
		ns.VersionMismatch = ns.Version != "" && m.InstalledVersion != "" && ns.Version != m.InstalledVersion
		if ns.Version != "" && !seenVer[ns.Version] {
			seenVer[ns.Version] = true
			rep.Versions = append(rep.Versions, ns.Version)
		}
		m.ServiceStatus, m.RaftRole, m.IsVoter = ns.ServiceStatus, ns.RaftRole, ns.Voter
		_ = db.UpdateClusterNodeState(ctx, s.DB.Writer, m, now)
		rep.Nodes = append(rep.Nodes, ns)
	}
	sort.Strings(rep.Versions)
	rep.VersionsConsistent = len(rep.Versions) <= 1
	if len(members) == 0 {
		rep.HealthReasons = append(rep.HealthReasons, "集群尚未配置节点")
	} else if reachable == 0 {
		rep.HealthReasons = append(rep.HealthReasons, "所有节点的 Nomad HTTP API 均无法连接或健康探测失败")
	}
	if cl.InitState == db.InitInitialized {
		if !leaderSeen && rep.RaftError == "" {
			rep.HealthReasons = append(rep.HealthReasons, "未发现 Raft Leader，集群无法正常调度或写入")
		}
		if nodesKnown && rep.ReadyClients < rep.Clients {
			reason := fmt.Sprintf("就绪 Client %d/%d", rep.ReadyClients, rep.Clients)
			if rep.ReadyClients == 0 {
				reason += "，没有可用 Client，任务无法调度"
			}
			rep.HealthReasons = append(rep.HealthReasons, reason)
		}
	}
	switch {
	case len(members) == 0 || reachable == 0:
		rep.Health = "unreachable"
	case cl.InitState != db.InitInitialized:
		rep.Health = "uninitialized"
	case !leaderSeen || reachable < len(members) || rep.ReadyClients < rep.Clients || len(rep.HealthReasons) > 0:
		rep.Health = "degraded"
	default:
		rep.Health = "healthy"
	}
	_ = db.SetClusterHealth(ctx, s.DB.Writer, cl.ID, rep.Health, now)
	return rep, nil
}

// DeleteUndeployed removes a cluster record that was never deployed.
func (s *Service) DeleteUndeployed(ctx context.Context, actor audit.Actor, clusterID string) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if s.InUse != nil {
		if why := s.InUse(ctx, clusterID); why != "" {
			return conflict("cluster_in_use", "%s", why)
		}
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, m := range members {
		if m.InstallState != "pending" {
			return conflict("deployed", "集群已部署，请使用卸载")
		}
	}
	if err := db.DeleteCluster(ctx, s.DB.Writer, clusterID); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.delete", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name})
}

// ExecAllowed reports whether interactive terminals are enabled on a cluster.
func (s *Service) ExecAllowed(ctx context.Context, clusterID string) (bool, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return false, err
	}
	return cl.Settings.ExecEnabled == nil || *cl.Settings.ExecEnabled, nil
}
