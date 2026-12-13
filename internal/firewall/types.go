package firewall

import (
	"net/netip"
	"time"
)

const (
	NFTFamily       = "inet"
	NFTTable        = "nomad_deck_firewall"
	NFTInputChain   = "input_gate"
	NFTForwardChain = "forward_gate"
	NFTPriority     = -100

	IPTInputChain   = "NOMAD_DECK_FW"
	IPTForwardChain = "NOMAD_DECK_FW_FWD"

	IPSetInV4      = "ndfw_in_v4"
	IPSetInV6      = "ndfw_in_v6"
	IPSetInV4Port  = "ndfw_in_v4p"
	IPSetInV6Port  = "ndfw_in_v6p"
	IPSetFwdV4     = "ndfw_fwd_v4"
	IPSetFwdV6     = "ndfw_fwd_v6"
	IPSetFwdV4Port = "ndfw_fwd_v4p"
	IPSetFwdV6Port = "ndfw_fwd_v6p"
	IPSetFwdPrivV4 = "ndfw_fwd_priv_v4"
	IPSetFwdPrivV6 = "ndfw_fwd_priv_v6"

	ChainInput   = "input"
	ChainForward = "forward"

	BackendAuto     = "auto"
	BackendNFT      = "nft"
	BackendIPTables = "iptables"

	FamilyBoth   = "both"
	FamilyV4Only = "v4only"
	FamilyV6Only = "v6only"

	IPv6ModeOn  = "on"
	IPv6ModeOff = "off"

	StatusDisabled = "disabled"
	StatusActive   = "active"
	StatusDegraded = "degraded"
	StatusBlocked  = "blocked_custom_firewall"
	StatusError    = "error"

	// MaxIPTablesPortRangeSpan caps per-range port expansion for ipset hash:net,port.
	MaxIPTablesPortRangeSpan = 1024

	// MaxSlotsPerChain caps per-chain daily time slots to keep netfilter sets/chains bounded.
	MaxSlotsPerChain = 24

	// MaxSlotLabelRunes caps a time slot label length in characters.
	MaxSlotLabelRunes = 80
)

// TimeSlot defines one daily recurring time window on a chain's 24-hour clock.
// Start is "HH:MM" (00:00..23:59), End is "HH:MM" (00:01..24:00). If Start > End,
// the slot wraps past midnight (e.g. 22:00-06:00).
type TimeSlot struct {
	ID    string `json:"id"`
	Start string `json:"start"`
	End   string `json:"end"`
	Label string `json:"label,omitempty"`
}

// StoredSchedule is persisted in node_firewalls.schedule_json.
type StoredSchedule struct {
	Timezone     string     `json:"timezone,omitempty"`
	InputSlots   []TimeSlot `json:"input_slots,omitempty"`
	ForwardSlots []TimeSlot `json:"forward_slots,omitempty"`
}

// UTCTimeWindow is an inclusive second-of-day UTC window [StartSec, EndSec] in [0, 86399].
type UTCTimeWindow struct {
	StartSec int
	EndSec   int
	StartStr string // "HH:MM:SS"
	EndStr   string // "HH:MM:SS"
}

// ResolvedSlot holds one compiled time slot with its UTC kernel intervals and allowlist rules.
type ResolvedSlot struct {
	Slot       TimeSlot
	UTCWindows []UTCTimeWindow
	Chain      ResolvedChain
}

// Rule is a single allowlist rule on either INPUT or FORWARD.
type Rule struct {
	ID       string `json:"id"`
	Chain    string `json:"chain"`               // input | forward
	SlotID   string `json:"slot_id,omitempty"`   // "" = permanent (24h); non-empty = TimeSlot.ID
	Src      string `json:"src"`                 // domain | IPv4 | IPv6 | CIDR | "" (public port)
	Proto    string `json:"proto,omitempty"`     // "" | tcp | udp
	Dport    string `json:"dport,omitempty"`     // "" | "22" | "22,443" | "8000-8100"
	Family   string `json:"family,omitempty"`    // both | v4only | v6only
	V6Prefix int    `json:"v6_prefix,omitempty"` // 0 (unset) or 1..128 (domain only)
	Comment  string `json:"comment,omitempty"`
	Enabled  bool   `json:"enabled"`
}

// BoolPtr returns a pointer to v for optional boolean config fields.
func BoolPtr(v bool) *bool { return &v }

// Config is the user-editable firewall policy for a single host.
type Config struct {
	InputEnabled                  bool       `json:"input_enabled"`
	ForwardEnabled                bool       `json:"forward_enabled"`
	ForwardAllowContainerOutbound *bool      `json:"forward_allow_container_outbound,omitempty"`
	ForwardAllowSameBridge        *bool      `json:"forward_allow_same_bridge,omitempty"`
	Backend                       string     `json:"backend"`   // auto | nft | iptables
	IPv6Mode                      string     `json:"ipv6_mode"` // on | off
	ICMPv6AcceptRA                bool       `json:"icmpv6_accept_ra"`
	ICMPv6AcceptMLD               bool       `json:"icmpv6_accept_mld"`
	ICMPv6AcceptEcho              bool       `json:"icmpv6_accept_echo"`
	ICMPv6AcceptRedir             bool       `json:"icmpv6_accept_redirect"`
	Timezone                      string     `json:"timezone,omitempty"`
	InputSlots                    []TimeSlot `json:"input_slots,omitempty"`
	ForwardSlots                  []TimeSlot `json:"forward_slots,omitempty"`
	Rules                         []Rule     `json:"rules"`
}

// HasTimeSlots reports whether either INPUT or FORWARD defines daily time slots.
func (c Config) HasTimeSlots() bool {
	return len(c.InputSlots) > 0 || len(c.ForwardSlots) > 0
}

// Enabled reports whether at least one chain is enabled.
func (c Config) Enabled() bool {
	return c.InputEnabled || c.ForwardEnabled
}

// AllowContainerOutbound reports whether confirmed container bridges may
// initiate public outbound connections through the FORWARD gate.
func (c Config) AllowContainerOutbound() bool {
	return c.ForwardAllowContainerOutbound != nil && *c.ForwardAllowContainerOutbound
}

// AllowSameBridge reports whether containers on the same confirmed container bridge
// may communicate with each other through the FORWARD gate.
func (c Config) AllowSameBridge() bool {
	return c.ForwardAllowSameBridge != nil && *c.ForwardAllowSameBridge
}

// DefaultConfig returns the default disabled firewall policy for newly configured hosts.
func DefaultConfig() Config {
	return Config{
		ForwardAllowContainerOutbound: BoolPtr(true),
		ForwardAllowSameBridge:        BoolPtr(true),
		Backend:                       BackendAuto,
		IPv6Mode:                      IPv6ModeOn,
		ICMPv6AcceptRA:                true,
		ICMPv6AcceptMLD:               true,
		ICMPv6AcceptEcho:              false,
		ICMPv6AcceptRedir:             false,
		Rules:                         []Rule{},
	}
}

// ResolvedDomainEntry stores the last known good DNS resolution for a domain.
type ResolvedDomainEntry struct {
	V4        []string `json:"v4"`
	V6        []string `json:"v6"`
	UpdatedAt string   `json:"updated_at"`
}

// ResolveCache maps normalized domain name -> last successful resolution.
type ResolveCache map[string]ResolvedDomainEntry

// PortRange is an inclusive TCP/UDP destination port interval.
type PortRange struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// ResolvedPortRule is a resolved source prefix paired with protocol and merged port range.
type ResolvedPortRule struct {
	Prefix netip.Prefix
	Proto  string
	Range  PortRange
}

// ResolvedChain holds the normalized, deduplicated, pruned rule elements for one chain.
type ResolvedChain struct {
	AllowV4     []netip.Prefix
	AllowV6     []netip.Prefix
	PortRulesV4 []ResolvedPortRule
	PortRulesV6 []ResolvedPortRule
	PublicTCP   []PortRange
	PublicUDP   []PortRange
}

// IsEmpty reports whether the chain allows no traffic at all.
func (c ResolvedChain) IsEmpty() bool {
	return len(c.AllowV4) == 0 && len(c.AllowV6) == 0 &&
		len(c.PortRulesV4) == 0 && len(c.PortRulesV6) == 0 &&
		len(c.PublicTCP) == 0 && len(c.PublicUDP) == 0
}

// DomainResolutionInfo reports the live DNS outcome for one domain during a resolution pass.
type DomainResolutionInfo struct {
	Domain    string   `json:"domain"`
	V4        []string `json:"v4"`
	V6        []string `json:"v6"`
	UsedCache bool     `json:"used_cache"`
	Error     string   `json:"error,omitempty"`
	UpdatedAt string   `json:"updated_at,omitempty"`
}

// ShadowWarning warns when a full-port rule shadows a port-scoped rule for the same source.
type ShadowWarning struct {
	Chain   string `json:"chain"`
	Src     string `json:"src"`
	Message string `json:"message"`
}

// ContainerBridge represents a confirmed container bridge interface and its subnets.
type ContainerBridge struct {
	Interface string   `json:"interface"`
	SubnetsV4 []string `json:"subnets_v4,omitempty"`
	SubnetsV6 []string `json:"subnets_v6,omitempty"`
}

// ContainerOutboundTarget pairs a validated container bridge interface with its IPv4/IPv6 subnets.
type ContainerOutboundTarget struct {
	Interface string
	SubnetsV4 []netip.Prefix
	SubnetsV6 []netip.Prefix
}

// ContainerOutboundPlan holds confirmed container bridge targets and default-route egress interfaces.
type ContainerOutboundPlan struct {
	Targets      []ContainerOutboundTarget
	EgressIfaces []string
}

// Active reports whether confirmed container bridges and egress interfaces are available to allowlist.
func (p ContainerOutboundPlan) Active() bool {
	return len(p.Targets) > 0 && len(p.EgressIfaces) > 0
}

// HasTargets reports whether at least one confirmed container bridge target is available.
func (p ContainerOutboundPlan) HasTargets() bool {
	return len(p.Targets) > 0
}

// ResolvedPlan is the complete compiled firewall state ready to render or compare.
type ResolvedPlan struct {
	Config            Config
	EffectiveTimezone string
	Input             ResolvedChain
	InputSlots        []ResolvedSlot
	Forward           ResolvedChain
	ForwardSlots      []ResolvedSlot
	ContainerOutbound ContainerOutboundPlan
	Domains           map[string]DomainResolutionInfo
	Degraded          bool
	Warnings          []ShadowWarning
	Fingerprint       string
}

// CustomFirewallConflict describes a detected non-Docker, non-NomadDeck firewall artifact.
type CustomFirewallConflict struct {
	Kind    string `json:"kind"`    // service | iptables | ip6tables | nftables
	Source  string `json:"source"`  // e.g. "ufw", "iptables filter/INPUT", "nft inet/filter"
	Summary string `json:"summary"` // human-readable detail
}

// InspectResult holds live SSH inspection results for a host's firewall environment.
type InspectResult struct {
	SupportedBackends  []string                 `json:"supported_backends"` // ["nft", "iptables"]
	Recommended        string                   `json:"recommended_backend"`
	HasNFT             bool                     `json:"has_nft"`
	HasNFTTime         *bool                    `json:"has_nft_time,omitempty"`
	HasIPTables        bool                     `json:"has_iptables"`
	HasIPTablesTime    *bool                    `json:"has_iptables_time,omitempty"`
	HasIP6Tables       bool                     `json:"has_ip6tables"`
	HasIPSet           bool                     `json:"has_ipset"`
	DockerPresent      bool                     `json:"docker_present"`
	DockerOnly         bool                     `json:"docker_only"`
	CustomDetected     bool                     `json:"custom_detected"`
	Conflicts          []CustomFirewallConflict `json:"conflicts"`
	RuntimeBackend     string                   `json:"runtime_backend"` // "" | nft | iptables
	RuntimeInput       bool                     `json:"runtime_input"`
	RuntimeForward     bool                     `json:"runtime_forward"`
	RuntimeFingerprint string                   `json:"runtime_fingerprint"`
	SSHClientIP        string                   `json:"ssh_client_ip"`
	SSHServerPort      int                      `json:"ssh_server_port"`
	ContainerBridges   []ContainerBridge        `json:"container_bridges,omitempty"`
	EgressIfaces       []string                 `json:"egress_ifaces,omitempty"`
	InspectedAt        time.Time                `json:"inspected_at"`
}

// ChainSnapshot stores human-readable applied elements for UI display and delta logging.
type ChainSnapshot struct {
	AllowV4     []string `json:"allow_v4"`
	AllowV6     []string `json:"allow_v6"`
	PortRulesV4 []string `json:"port_rules_v4"`
	PortRulesV6 []string `json:"port_rules_v6"`
	PublicTCP   []string `json:"public_tcp"`
	PublicUDP   []string `json:"public_udp"`
}

// SlotSnapshot stores human-readable applied elements for one scheduled time slot.
type SlotSnapshot struct {
	ID    string        `json:"id"`
	Start string        `json:"start"`
	End   string        `json:"end"`
	Label string        `json:"label,omitempty"`
	Chain ChainSnapshot `json:"chain"`
}

// AppliedSnapshot records the last successfully applied resolved state.
type AppliedSnapshot struct {
	Backend           string                          `json:"backend"`
	EffectiveTimezone string                          `json:"effective_timezone,omitempty"`
	Fingerprint       string                          `json:"fingerprint"`
	Input             ChainSnapshot                   `json:"input"`
	InputSlots        []SlotSnapshot                  `json:"input_slots,omitempty"`
	Forward           ChainSnapshot                   `json:"forward"`
	ForwardSlots      []SlotSnapshot                  `json:"forward_slots,omitempty"`
	Domains           map[string]DomainResolutionInfo `json:"domains"`
}

// SaveRequest is the API payload for saving/applying host firewall settings.
type SaveRequest struct {
	Config       Config `json:"config"`
	ConfirmEmpty bool   `json:"confirm_empty,omitempty"`
}

// PreviewResult is returned by dry-run preview without modifying the remote host.
type PreviewResult struct {
	Backend           string                          `json:"backend"`
	EffectiveTimezone string                          `json:"effective_timezone,omitempty"`
	Fingerprint       string                          `json:"fingerprint"`
	Ruleset           string                          `json:"ruleset"`
	Domains           map[string]DomainResolutionInfo `json:"domains"`
	Degraded          bool                            `json:"degraded"`
	Warnings          []ShadowWarning                 `json:"warnings"`
	LockoutRisk       string                          `json:"lockout_risk,omitempty"`
	ScheduleWarnings  []string                        `json:"schedule_warnings,omitempty"`
}

// ChainScheduleState describes the live active slot (or default-block gap) on a chain.
type ChainScheduleState struct {
	HasSlots     bool   `json:"has_slots"`
	ActiveSlotID string `json:"active_slot_id,omitempty"` // empty when in default-block gap or no slots
	ActiveLabel  string `json:"active_label,omitempty"`
	DefaultBlock bool   `json:"default_block"`
	NextSwitchAt string `json:"next_switch_at,omitempty"`
}

// FirewallView is the full JSON payload returned to the Host Firewall UI tab.
type FirewallView struct {
	NodeID             string                   `json:"node_id"`
	IsControlPlaneHost bool                     `json:"is_control_plane_host"`
	SSHPort            int                      `json:"ssh_port"`
	ControlPlanePort   int                      `json:"control_plane_port,omitempty"`
	ClientIP           string                   `json:"client_ip,omitempty"`
	LastSSHClientIP    string                   `json:"last_ssh_client_ip,omitempty"`
	EffectiveTimezone  string                   `json:"effective_timezone,omitempty"`
	Config             Config                   `json:"config"`
	ActiveBackend      string                   `json:"active_backend"`
	Status             string                   `json:"status"`
	LastError          string                   `json:"last_error"`
	Conflicts          []CustomFirewallConflict `json:"conflicts"`
	ResolveCache       ResolveCache             `json:"resolve_cache"`
	AppliedSnapshot    *AppliedSnapshot         `json:"applied_snapshot,omitempty"`
	Warnings           []ShadowWarning          `json:"warnings"`
	ScheduleWarnings   []string                 `json:"schedule_warnings,omitempty"`
	InputSchedule      *ChainScheduleState      `json:"input_schedule,omitempty"`
	ForwardSchedule    *ChainScheduleState      `json:"forward_schedule,omitempty"`
	LastSyncAt         string                   `json:"last_sync_at,omitempty"`
	LastAppliedAt      string                   `json:"last_applied_at,omitempty"`
	UpdatedAt          string                   `json:"updated_at,omitempty"`
	Inspect            *InspectResult           `json:"inspect,omitempty"`
}

// SyncResult describes the outcome of syncing one host's firewall.
type SyncResult struct {
	NodeID    string
	NodeName  string
	Changed   bool
	Recovered bool
	Degraded  bool
	Blocked   bool
	Summary   string
	AddedV4   []string
	RemovedV4 []string
	AddedV6   []string
	RemovedV6 []string
	View      *FirewallView
}
