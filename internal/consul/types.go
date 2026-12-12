package consul

import (
	"encoding/json"
	"time"

	"nomad-deck/internal/db"
)

// Remote layout of a Consul node.
const (
	Base            = "/opt/nomad-deck/consul"
	BinDir          = Base + "/bin"
	VersionsDir     = BinDir + "/versions"
	BinLink         = BinDir + "/consul"
	SystemLink      = "/usr/local/bin/consul"
	EtcDir          = Base + "/etc"
	ReleasesDir     = EtcDir + "/releases"
	ConfigLink      = EtcDir + "/consul.d"
	DataDir         = Base + "/data"
	OpLockFile      = Base + "/.op.lock"
	UnitFile        = "/etc/systemd/system/consul.service"
	ResolvedDropIn  = "/etc/systemd/resolved.conf.d/90-nomad-deck-consul.conf"
	DnsmasqDropIn   = "/etc/dnsmasq.d/90-nomad-deck-consul.conf"
	ManagedMark     = "# Managed by NomadDeck"
	KeepGenerations = 5
	RunUser         = "consul"
)

// Roles of a Consul member.
const (
	RoleServer = "server"
	RoleClient = "client"
)

// IsServer reports whether role runs as a Consul server.
func IsServer(role string) bool { return role == RoleServer }

// IsClient reports whether role runs as a Consul client.
func IsClient(role string) bool { return role == RoleClient }

// UISettings configures the native Consul web UI.
type UISettings struct {
	Disabled bool `json:"disabled"`
}

// Settings stored in clusters.config_json for Consul clusters.
type Settings struct {
	HTTPPort          int        `json:"http_port"`
	HTTPSPort         int        `json:"https_port"`
	GRPCPort          int        `json:"grpc_port"`
	GRPCTLSPort       int        `json:"grpc_tls_port"`
	ServerPort        int        `json:"server_port"`
	SerfLANPort       int        `json:"serf_lan_port"`
	DNSPort           int        `json:"dns_port"`
	AllowInsecureHTTP bool       `json:"allow_insecure_http"`
	VerifyHTTPSClient bool       `json:"verify_https_client"`
	EnableConnect     *bool      `json:"enable_connect,omitempty"`
	DNSForwardEnabled *bool      `json:"dns_forward_enabled,omitempty"`
	DisableTelemetry  bool       `json:"disable_telemetry"`
	UI                UISettings `json:"ui"`
	Version           string     `json:"version,omitempty"`
	UseProxy          *bool      `json:"use_proxy,omitempty"`
	CustomHCL         string     `json:"custom_hcl,omitempty"`
}

func boolDefault(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}

// ConnectEnabled reports whether Consul Connect (service mesh) is enabled.
func (s Settings) ConnectEnabled() bool { return boolDefault(s.EnableConnect, true) }

// DNSForward reports whether host .consul DNS forwarding is enabled.
func (s Settings) DNSForward() bool { return boolDefault(s.DNSForwardEnabled, true) }

// ParseSettings unmarshals Consul cluster settings JSON and applies defaults.
func ParseSettings(raw string) Settings {
	var st Settings
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &st)
	}
	st.defaults()
	return st
}

func (s *Settings) defaults() {
	if s.HTTPPort == 0 {
		s.HTTPPort = 8500
	}
	if s.HTTPSPort == 0 {
		s.HTTPSPort = 8501
	}
	if s.GRPCPort == 0 {
		s.GRPCPort = 8502
	}
	if s.GRPCTLSPort == 0 {
		s.GRPCTLSPort = 8503
	}
	if s.ServerPort == 0 {
		s.ServerPort = 8300
	}
	if s.SerfLANPort == 0 {
		s.SerfLANPort = 8301
	}
	if s.DNSPort == 0 {
		s.DNSPort = 8600
	}
	if s.EnableConnect == nil {
		v := true
		s.EnableConnect = &v
	}
	if s.DNSForwardEnabled == nil {
		v := true
		s.DNSForwardEnabled = &v
	}
}

// ActiveAPIPort returns HTTPSPort when TLS is enabled, or HTTPPort otherwise.
func (s Settings) ActiveAPIPort(tls bool) int {
	if tls {
		return s.HTTPSPort
	}
	return s.HTTPPort
}

// ActiveGRPCPort returns GRPCTLSPort when TLS is enabled, or GRPCPort otherwise.
func (s Settings) ActiveGRPCPort(tls bool) int {
	if tls {
		return s.GRPCTLSPort
	}
	return s.GRPCPort
}

// MemberConfig is stored in cluster_nodes.node_config_json.
type MemberConfig struct {
	NodeName         string   `json:"node_name"`
	ConfigGeneration int      `json:"config_generation"`
	ExtraSANs        []string `json:"extra_sans,omitempty"`
	CustomHCL        string   `json:"custom_hcl,omitempty"`
}

// Cluster bundles a cluster row with its parsed settings.
type Cluster struct {
	*db.Cluster
	Settings Settings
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

// CreateInput creates a Consul cluster.
type CreateInput struct {
	Name              string        `json:"name"`
	Mode              string        `json:"mode"`
	Datacenter        string        `json:"datacenter"`
	PublicAPIURL      string        `json:"public_api_url"`
	AllowInsecureHTTP bool          `json:"allow_insecure_http"`
	VerifyHTTPSClient bool          `json:"verify_https_client"`
	HTTPPort          int           `json:"http_port"`
	HTTPSPort         int           `json:"https_port"`
	GRPCPort          int           `json:"grpc_port"`
	GRPCTLSPort       int           `json:"grpc_tls_port"`
	ServerPort        int           `json:"server_port"`
	SerfLANPort       int           `json:"serf_lan_port"`
	DNSPort           int           `json:"dns_port"`
	EnableConnect     *bool         `json:"enable_connect"`
	DNSForwardEnabled *bool         `json:"dns_forward_enabled"`
	DisableTelemetry  bool          `json:"disable_telemetry"`
	UIDisabled        bool          `json:"ui_disabled"`
	Nodes             []MemberInput `json:"nodes"`
}

// MemberInput describes a member added at cluster creation.
type MemberInput struct {
	NodeID        string `json:"node_id"`
	AdvertiseAddr string `json:"advertise_addr"`
	ClusterAddr   string `json:"cluster_addr,omitempty"`
	Role          string `json:"role"`
}

// SettingsInput updates cluster-wide Consul settings.
type SettingsInput struct {
	PublicAPIURL      *string     `json:"public_api_url"`
	VerifyHTTPSClient *bool       `json:"verify_https_client"`
	EnableConnect     *bool       `json:"enable_connect"`
	DNSForwardEnabled *bool       `json:"dns_forward_enabled"`
	DisableTelemetry  *bool       `json:"disable_telemetry"`
	UI                *UISettings `json:"ui"`
	CustomHCL         *string     `json:"custom_hcl"`
	ConfirmSingle     bool        `json:"confirm_single_node"`
}

// NodeConfigInput updates per-node Consul configuration.
type NodeConfigInput struct {
	ExtraSANs     []string `json:"extra_sans"`
	CustomHCL     *string  `json:"custom_hcl"`
	ConfirmSingle bool     `json:"confirm_single_node"`
}

// MemberStatus summarizes one Consul member in StatusReport.
type MemberStatus struct {
	NodeID           string `json:"node_id"`
	Name             string `json:"name"`
	NodeName         string `json:"node_name"`
	Role             string `json:"role"`
	APIAddr          string `json:"api_addr"`
	ClusterHost      string `json:"cluster_host"`
	ServiceStatus    string `json:"service_status"`
	RaftRole         string `json:"raft_role"`
	IsVoter          bool   `json:"is_voter"`
	SerfStatus       string `json:"serf_status,omitempty"`
	InstalledVersion string `json:"installed_version"`
}

// StatusReport is the live status of a Consul cluster.
type StatusReport struct {
	HealthStatus  string   `json:"health_status"`
	HealthReasons []string `json:"health_reasons,omitempty"`
	Leader        string   `json:"leader"`
	Voters        int      `json:"voters"`
	HealthyVoters int      `json:"healthy_voters"`
	// FailureTolerance is Autopilot's count of servers that may fail
	// without losing quorum; nil when Autopilot could not be read.
	FailureTolerance *int           `json:"failure_tolerance,omitempty"`
	ConnectCA        string         `json:"connect_ca_provider,omitempty"`
	Members          []MemberStatus `json:"members"`
	Error            string         `json:"error,omitempty"`
}

// HealthReasonList implements cluster.HealthExplainer.
func (r *StatusReport) HealthReasonList() []string {
	if r == nil {
		return nil
	}
	return r.HealthReasons
}

// SnapshotView is a stored Consul Raft snapshot without local paths.
type SnapshotView struct {
	ID                   string    `json:"id"`
	ProductVersion       string    `json:"product_version"`
	CredentialGeneration string    `json:"credential_generation"`
	SizeBytes            int64     `json:"size_bytes"`
	SHA256               string    `json:"sha256"`
	TriggerType          string    `json:"trigger_type"`
	TriggeredBy          string    `json:"triggered_by"`
	CreatedAt            time.Time `json:"created_at"`
}
