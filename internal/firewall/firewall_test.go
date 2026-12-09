package firewall

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

type stubResolver struct {
	v4 map[string][]string
	v6 map[string][]string
	e4 map[string]error
	e6 map[string]error
}

func (r *stubResolver) LookupIP(_ context.Context, network, host string) ([]net.IP, error) {
	if network == "ip4" {
		if err := r.e4[host]; err != nil {
			return nil, err
		}
		var out []net.IP
		for _, s := range r.v4[host] {
			out = append(out, net.ParseIP(s))
		}
		if len(out) == 0 {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		}
		return out, nil
	}
	if err := r.e6[host]; err != nil {
		return nil, err
	}
	var out []net.IP
	for _, s := range r.v6[host] {
		out = append(out, net.ParseIP(s))
	}
	if len(out) == 0 {
		return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
	}
	return out, nil
}

func TestRuleValidation(t *testing.T) {
	valid := Config{
		InputEnabled: true,
		Backend:      BackendAuto,
		IPv6Mode:     IPv6ModeOn,
		Rules: []Rule{
			{Chain: ChainInput, Src: "Office.Example.COM.", Enabled: true},
			{Chain: ChainInput, Src: "203.0.113.10", Proto: "tcp", Dport: "443,22,8000-8002,8003", Enabled: true},
			{Chain: ChainInput, Src: "home.example.com", Proto: "tcp", Dport: "22", V6Prefix: 64, Enabled: true},
			{Chain: ChainInput, Src: "", Proto: "udp", Dport: "51820", Enabled: true},
			{Chain: ChainForward, Src: "172.17.0.0/16", Enabled: true},
			{Chain: ChainForward, Src: "", Proto: "tcp", Dport: "80", Enabled: true},
		},
	}
	got, err := ValidateAndNormalizeConfig(valid)
	if err != nil {
		t.Fatalf("expected valid config, got error: %v", err)
	}
	if got.Rules[0].Src != "office.example.com" {
		t.Fatalf("domain not normalized: %q", got.Rules[0].Src)
	}
	if got.Rules[1].Dport != "22,443,8000-8003" {
		t.Fatalf("port spec not canonicalized: %q", got.Rules[1].Dport)
	}

	invalidCases := []struct {
		name string
		rule Rule
	}{
		{"zero v4 cidr", Rule{Chain: ChainInput, Src: "0.0.0.0/0", Enabled: true}},
		{"zero v6 cidr", Rule{Chain: ChainInput, Src: "::/0", Enabled: true}},
		{"malformed v6 triple colon", Rule{Chain: ChainInput, Src: "2001:db8:::1", Enabled: true}},
		{"malformed v6 leading colon", Rule{Chain: ChainInput, Src: ":2001:db8::1", Enabled: true}},
		{"v4only on ipv6", Rule{Chain: ChainInput, Src: "2001:db8::1", Family: FamilyV4Only, Enabled: true}},
		{"v6only on ipv4", Rule{Chain: ChainInput, Src: "10.0.0.1", Family: FamilyV6Only, Enabled: true}},
		{"v6prefix on static ip", Rule{Chain: ChainInput, Src: "2001:db8::1", V6Prefix: 64, Enabled: true}},
		{"v6prefix with v4only", Rule{Chain: ChainInput, Src: "example.com", Family: FamilyV4Only, V6Prefix: 64, Enabled: true}},
		{"public port missing dport", Rule{Chain: ChainInput, Src: "", Proto: "tcp", Enabled: true}},
		{"public port with v4only", Rule{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "443", Family: FamilyV4Only, Enabled: true}},
		{"proto without dport", Rule{Chain: ChainInput, Src: "10.0.0.1", Proto: "tcp", Enabled: true}},
		{"dport without proto", Rule{Chain: ChainInput, Src: "10.0.0.1", Dport: "22", Enabled: true}},
		{"reversed port range", Rule{Chain: ChainInput, Src: "10.0.0.1", Proto: "tcp", Dport: "100-50", Enabled: true}},
		{"invalid chain", Rule{Chain: "output", Src: "10.0.0.1", Enabled: true}},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ValidateAndNormalizeRule(tc.rule, 1); err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			}
		})
	}
}

func TestPruneAndShadowWarnings(t *testing.T) {
	in := []netip.Prefix{
		netip.MustParsePrefix("192.168.1.10/32"),
		netip.MustParsePrefix("192.168.1.0/24"),
		netip.MustParsePrefix("192.168.1.128/25"),
		netip.MustParsePrefix("10.0.0.1/32"),
	}
	pruned := PruneCoveredPrefixes(in)
	if len(pruned) != 2 || pruned[0].String() != "10.0.0.1/32" || pruned[1].String() != "192.168.1.0/24" {
		t.Fatalf("unexpected pruned prefixes: %v", pruned)
	}

	rules := []Rule{
		{Chain: ChainInput, Src: "office.example.com", Family: FamilyV4Only, Enabled: true},
		{Chain: ChainInput, Src: "office.example.com", Proto: "tcp", Dport: "22", Family: FamilyBoth, Enabled: true},
		{Chain: ChainInput, Src: "other.example.com", Family: FamilyV4Only, Enabled: true},
		{Chain: ChainInput, Src: "other.example.com", Proto: "tcp", Dport: "22", Family: FamilyV6Only, Enabled: true},
	}
	warns := DetectShadowWarnings(rules)
	if len(warns) != 1 || !strings.Contains(warns[0].Message, "仅在 IPv6 上生效") {
		t.Fatalf("unexpected shadow warnings: %+v", warns)
	}
}

func TestResolveFallbackAndLockoutGuard(t *testing.T) {
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	prevCache := ResolveCache{
		"flaky.example.com": {V4: []string{"198.51.100.7"}, UpdatedAt: "2026-12-03T09:00:00Z"},
	}
	res := &stubResolver{
		v4: map[string][]string{
			"good.example.com": {"203.0.113.20"},
		},
		v6: map[string][]string{
			"good.example.com": {"2001:db8:abcd:1::1234", "2001:db8:abcd:1::5678"},
		},
		e4: map[string]error{
			"flaky.example.com": errors.New("dns timeout"),
		},
	}
	cfg := Config{
		InputEnabled:   true,
		ForwardEnabled: true,
		Backend:        BackendNFT,
		IPv6Mode:       IPv6ModeOn,
		ICMPv6AcceptRA: true,
		Rules: []Rule{
			{Chain: ChainInput, Src: "good.example.com", V6Prefix: 64, Enabled: true},
			{Chain: ChainInput, Src: "flaky.example.com", Proto: "tcp", Dport: "22", Enabled: true},
			{Chain: ChainForward, Src: "172.17.0.0/16", Enabled: true},
		},
	}
	plan, nextCache, err := ResolveConfig(context.Background(), cfg, prevCache, res, now)
	if err != nil {
		t.Fatalf("ResolveConfig failed: %v", err)
	}
	if !plan.Degraded {
		t.Fatalf("expected degraded=true when flaky domain fell back to cache")
	}
	if len(plan.Input.AllowV6) != 1 || plan.Input.AllowV6[0].String() != "2001:db8:abcd:1::/64" {
		t.Fatalf("expected collapsed /64 IPv6 prefix, got %v", plan.Input.AllowV6)
	}
	if len(nextCache["flaky.example.com"].V4) != 1 || nextCache["flaky.example.com"].V4[0] != "198.51.100.7" {
		t.Fatalf("expected flaky domain cache preserved, got %+v", nextCache["flaky.example.com"])
	}

	// Lockout guard checks
	if err := GuardSSHLockout(plan, "203.0.113.20", 22); err != nil {
		t.Fatalf("expected good domain IP allowed for ssh, got %v", err)
	}
	if err := GuardSSHLockout(plan, "198.51.100.7", 22); err != nil {
		t.Fatalf("expected cached domain IP allowed for tcp/22, got %v", err)
	}
	if err := GuardSSHLockout(plan, "198.51.100.7", 2222); err == nil {
		t.Fatalf("expected tcp/2222 rejected for port-22-only rule")
	}
	if err := GuardSSHLockout(plan, "192.0.2.99", 22); err == nil {
		t.Fatalf("expected unlisted control plane IP rejected")
	}
}

func TestCustomFirewallDetection(t *testing.T) {
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)

	t.Run("clean debian skeleton with nft", func(t *testing.T) {
		raw := `===ND_FW_META===
has_nft=1
has_iptables=1
has_iptables-restore=1
has_ip6tables=1
has_ip6tables-restore=1
has_ipset=0
has_docker=0
has_dockerd=0
mgr_ufw=Status: inactive
svc_firewalld=inactive
svc_fail2ban=inactive
===ND_FW_SSH===
ssh_connection=10.1.1.5 54321 10.1.1.29 22
===ND_FW_NFT_JSON===
{"nftables":[{"metainfo":{"version":"1.0.6"}},{"table":{"family":"inet","name":"filter"}},{"chain":{"family":"inet","table":"filter","name":"input","type":"filter","hook":"input","prio":0,"policy":"accept"}},{"chain":{"family":"inet","table":"filter","name":"forward","type":"filter","hook":"forward","prio":0,"policy":"accept"}},{"chain":{"family":"inet","table":"filter","name":"output","type":"filter","hook":"output","prio":0,"policy":"accept"}}]}
===ND_FW_NFT_TEXT===
===ND_FW_IPT4===
===ND_FW_IPT6===
===ND_FW_END===
`
		got := ParseInspectOutput(raw, now)
		if got.CustomDetected {
			t.Fatalf("expected clean host, got conflicts: %+v", got.Conflicts)
		}
		if got.SSHClientIP != "10.1.1.5" || got.SSHServerPort != 22 {
			t.Fatalf("unexpected ssh session: %s:%d", got.SSHClientIP, got.SSHServerPort)
		}
		if got.Recommended != BackendNFT {
			t.Fatalf("expected nft recommended, got %q", got.Recommended)
		}
	})

	t.Run("docker only rules excluded across filter nat raw and nft", func(t *testing.T) {
		raw := `===ND_FW_META===
has_nft=1
has_iptables=1
has_iptables-restore=1
has_ip6tables=1
has_ip6tables-restore=1
has_ipset=1
has_docker=1
has_dockerd=1
===ND_FW_SSH===
ssh_connection=10.1.1.5 50000 10.1.1.29 22
===ND_FW_NFT_JSON===
{"nftables":[
  {"table":{"family":"ip","name":"filter"}},
  {"chain":{"family":"ip","table":"filter","name":"INPUT","type":"filter","hook":"input","prio":0,"policy":"accept"}},
  {"chain":{"family":"ip","table":"filter","name":"FORWARD","type":"filter","hook":"forward","prio":0,"policy":"drop"}},
  {"chain":{"family":"ip","table":"filter","name":"OUTPUT","type":"filter","hook":"output","prio":0,"policy":"accept"}},
  {"chain":{"family":"ip","table":"filter","name":"DOCKER"}},
  {"chain":{"family":"ip","table":"filter","name":"DOCKER-USER"}},
  {"chain":{"family":"ip","table":"filter","name":"DOCKER-FORWARD"}},
  {"rule":{"family":"ip","table":"filter","chain":"FORWARD","expr":[{"counter":{}},{"jump":{"target":"DOCKER-USER"}}]}},
  {"rule":{"family":"ip","table":"filter","chain":"FORWARD","expr":[{"counter":{}},{"jump":{"target":"DOCKER-FORWARD"}}]}},
  {"rule":{"family":"ip","table":"filter","chain":"DOCKER-USER","expr":[{"counter":{}},{"return":null}]}}
]}
===ND_FW_IPT4===
*raw
:PREROUTING ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
-A PREROUTING -d 172.17.0.2/32 ! -i docker0 -j DROP
COMMIT
*nat
:PREROUTING ACCEPT [0:0]
:INPUT ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
:POSTROUTING ACCEPT [0:0]
:DOCKER - [0:0]
-A PREROUTING -m addrtype --dst-type LOCAL -j DOCKER
-A OUTPUT ! -d 127.0.0.0/8 -m addrtype --dst-type LOCAL -j DOCKER
-A POSTROUTING -s 172.17.0.0/16 ! -o docker0 -j MASQUERADE
-A POSTROUTING -s 172.17.0.2/32 -d 172.17.0.2/32 -p tcp -m tcp --dport 80 -j MASQUERADE
COMMIT
*filter
:INPUT ACCEPT [0:0]
:FORWARD DROP [0:0]
:OUTPUT ACCEPT [0:0]
:DOCKER - [0:0]
:DOCKER-FORWARD - [0:0]
:DOCKER-ISOLATION-STAGE-1 - [0:0]
:DOCKER-ISOLATION-STAGE-2 - [0:0]
:DOCKER-USER - [0:0]
-A FORWARD -j DOCKER-USER
-A FORWARD -j DOCKER-FORWARD
-A DOCKER-USER -j RETURN
COMMIT
===ND_FW_IPT6===
===ND_FW_END===
`
		got := ParseInspectOutput(raw, now)
		if got.CustomDetected {
			t.Fatalf("expected Docker-only rules excluded, got conflicts: %+v", got.Conflicts)
		}
		if !got.DockerOnly || !got.DockerPresent {
			t.Fatalf("expected DockerOnly=true, got %+v", got)
		}
	})

	t.Run("docker and nomad CNI rules are both excluded", func(t *testing.T) {
		raw := `===ND_FW_META===
has_nft=1
has_iptables=1
has_iptables-restore=1
has_docker=1
===ND_FW_SSH===
ssh_connection=10.1.1.5 50000 10.1.1.29 22
===ND_FW_NFT_JSON===
{"nftables":[
  {"table":{"family":"ip","name":"filter"}},
  {"chain":{"family":"ip","table":"filter","name":"INPUT","type":"filter","hook":"input","prio":0,"policy":"accept"}},
  {"chain":{"family":"ip","table":"filter","name":"FORWARD","type":"filter","hook":"forward","prio":0,"policy":"drop"}},
  {"chain":{"family":"ip","table":"filter","name":"OUTPUT","type":"filter","hook":"output","prio":0,"policy":"accept"}},
  {"chain":{"family":"ip","table":"filter","name":"DOCKER-USER"}},
  {"chain":{"family":"ip","table":"filter","name":"CNI-FORWARD"}},
  {"chain":{"family":"ip","table":"filter","name":"NOMAD-ADMIN"}},
  {"rule":{"family":"ip","table":"filter","chain":"FORWARD","expr":[{"counter":{}},{"jump":{"target":"DOCKER-USER"}}]}},
  {"rule":{"family":"ip","table":"filter","chain":"FORWARD","expr":[{"counter":{}},{"jump":{"target":"CNI-FORWARD"}}]}},
  {"rule":{"family":"ip","table":"filter","chain":"DOCKER-USER","expr":[{"counter":{}},{"return":null}]}},
  {"table":{"family":"ip","name":"nat"}},
  {"chain":{"family":"ip","table":"nat","name":"PREROUTING","type":"nat","hook":"prerouting","prio":-100,"policy":"accept"}},
  {"chain":{"family":"ip","table":"nat","name":"OUTPUT","type":"nat","hook":"output","prio":-100,"policy":"accept"}},
  {"chain":{"family":"ip","table":"nat","name":"POSTROUTING","type":"nat","hook":"postrouting","prio":100,"policy":"accept"}},
  {"chain":{"family":"ip","table":"nat","name":"CNI-HOSTPORT-DNAT"}},
  {"chain":{"family":"ip","table":"nat","name":"CNI-HOSTPORT-MASQ"}},
  {"chain":{"family":"ip","table":"nat","name":"CNI-HOSTPORT-SETMARK"}},
  {"chain":{"family":"ip","table":"nat","name":"CNI-b3bc6325da4f3f813f98b1da"}},
  {"rule":{"family":"ip","table":"nat","chain":"PREROUTING","expr":[{"counter":{}},{"jump":{"target":"CNI-HOSTPORT-DNAT"}}]}},
  {"rule":{"family":"ip","table":"nat","chain":"OUTPUT","expr":[{"counter":{}},{"jump":{"target":"CNI-HOSTPORT-DNAT"}}]}},
  {"rule":{"family":"ip","table":"nat","chain":"POSTROUTING","expr":[{"counter":{}},{"jump":{"target":"CNI-HOSTPORT-MASQ"}}]}},
  {"rule":{"family":"ip","table":"nat","chain":"POSTROUTING","expr":[{"counter":{}},{"jump":{"target":"CNI-b3bc6325da4f3f813f98b1da"}}]}}
]}
===ND_FW_IPT4===
*nat
:PREROUTING ACCEPT [0:0]
:INPUT ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
:POSTROUTING ACCEPT [0:0]
:DOCKER - [0:0]
:CNI-3b406d49a5e1b876968fe3ee - [0:0]
:CNI-6a2f084d32edd58ece2e7dac - [0:0]
:CNI-DN-3b406d49a5e1b876968fe - [0:0]
:CNI-DN-6a2f084d32edd58ece2e7 - [0:0]
:CNI-DN-b3bc6325da4f3f813f98b - [0:0]
:CNI-HOSTPORT-DNAT - [0:0]
:CNI-HOSTPORT-MASQ - [0:0]
:CNI-HOSTPORT-SETMARK - [0:0]
:CNI-b3bc6325da4f3f813f98b1da - [0:0]
-A PREROUTING -m addrtype --dst-type LOCAL -j DOCKER
-A PREROUTING -m addrtype --dst-type LOCAL -j CNI-HOSTPORT-DNAT
-A OUTPUT ! -d 127.0.0.0/8 -m addrtype --dst-type LOCAL -j DOCKER
-A OUTPUT -m addrtype --dst-type LOCAL -j CNI-HOSTPORT-DNAT
-A POSTROUTING -s 172.17.0.0/16 ! -o docker0 -j MASQUERADE
-A POSTROUTING -m comment --comment "CNI portfwd requiring masquerade" -j CNI-HOSTPORT-MASQ
-A POSTROUTING -s 172.26.64.6/32 -m comment --comment "name: \"nomad\" id: \"6e9731e7-b91b-a022-8841-2f61841c920b\"" -j CNI-b3bc6325da4f3f813f98b1da
-A POSTROUTING -s 172.26.64.12/32 -m comment --comment "name: \"nomad\" id: \"06495d78-30a3-c796-07dc-462144dfd98e\"" -j CNI-6a2f084d32edd58ece2e7dac
-A POSTROUTING -s 172.26.64.14/32 -m comment --comment "name: \"nomad\" id: \"582c72b4-92c7-6ef3-84a6-3dc2a109b418\"" -j CNI-3b406d49a5e1b876968fe3ee
-A CNI-3b406d49a5e1b876968fe3ee -d 172.26.64.0/20 -m comment --comment "name: \"nomad\" id: \"582c72b4-92c7-6ef3-84a6-3dc2a109b418\"" -j ACCEPT
-A CNI-DN-3b406d49a5e1b876968fe -s 172.26.64.0/20 -p tcp -m tcp --dport 8037 -j CNI-HOSTPORT-SETMARK
-A CNI-HOSTPORT-DNAT -p tcp -m comment --comment "dnat name: \"nomad\" id: \"6e9731e7-b91b-a022-8841-2f61841c920b\"" -m multiport --dports 5432 -j CNI-DN-b3bc6325da4f3f813f98b
-A CNI-HOSTPORT-MASQ -m mark --mark 0x2000/0x2000 -j MASQUERADE
-A CNI-HOSTPORT-SETMARK -m comment --comment "CNI portfwd masquerade mark" -j MARK --set-xmark 0x2000/0x2000
COMMIT
*filter
:INPUT ACCEPT [0:0]
:FORWARD DROP [0:0]
:OUTPUT ACCEPT [0:0]
:DOCKER - [0:0]
:DOCKER-USER - [0:0]
:CNI-FORWARD - [0:0]
:NOMAD-ADMIN - [0:0]
-A FORWARD -j DOCKER-USER
-A FORWARD -m comment --comment "CNI firewall plugin rules" -j CNI-FORWARD
-A DOCKER-USER -j RETURN
-A CNI-FORWARD -m comment --comment "CNI firewall plugin admin overrides" -j NOMAD-ADMIN
-A NOMAD-ADMIN -d 172.26.64.0/20 -o nomad -j ACCEPT
COMMIT
===ND_FW_IPT6===
===ND_FW_END===
`
		got := ParseInspectOutput(raw, now)
		if got.CustomDetected {
			t.Fatalf("expected Docker + Nomad CNI rules excluded, got conflicts: %+v", got.Conflicts)
		}
		if !got.DockerOnly {
			t.Fatalf("expected DockerOnly=true for Docker + Nomad CNI host, got %+v", got)
		}
	})

	t.Run("custom rule in DOCKER-USER is detected as conflict", func(t *testing.T) {
		raw := `===ND_FW_META===
has_nft=1
has_iptables=1
has_iptables-restore=1
has_docker=1
===ND_FW_SSH===
===ND_FW_NFT_JSON===
===ND_FW_IPT4===
*filter
:INPUT ACCEPT [0:0]
:FORWARD DROP [0:0]
:OUTPUT ACCEPT [0:0]
:DOCKER - [0:0]
:DOCKER-USER - [0:0]
-A FORWARD -j DOCKER-USER
-A DOCKER-USER -s 1.2.3.4/32 -j DROP
-A DOCKER-USER -j RETURN
COMMIT
===ND_FW_IPT6===
===ND_FW_END===
`
		got := ParseInspectOutput(raw, now)
		if !got.CustomDetected {
			t.Fatalf("expected custom rule in DOCKER-USER to be rejected")
		}
	})

	t.Run("ufw and custom INPUT rule and custom nft table are rejected", func(t *testing.T) {
		raw := `===ND_FW_META===
has_nft=1
has_iptables=1
has_iptables-restore=1
mgr_ufw=Status: active
svc_fail2ban=active
===ND_FW_SSH===
===ND_FW_NFT_JSON===
{"nftables":[
  {"table":{"family":"inet","name":"domain_whitelist"}},
  {"chain":{"family":"inet","table":"domain_whitelist","name":"input_gate","type":"filter","hook":"input","prio":-100,"policy":"accept"}},
  {"rule":{"family":"inet","table":"domain_whitelist","chain":"input_gate","expr":[{"drop":null}]}}
]}
===ND_FW_IPT4===
*filter
:INPUT DROP [0:0]
:FORWARD ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
-A INPUT -p tcp --dport 22 -j ACCEPT
COMMIT
===ND_FW_IPT6===
===ND_FW_END===
`
		got := ParseInspectOutput(raw, now)
		if !got.CustomDetected || len(got.Conflicts) < 4 {
			t.Fatalf("expected multiple conflicts, got %+v", got.Conflicts)
		}
	})

	t.Run("nomad-deck self managed nft table is recognized and not a conflict", func(t *testing.T) {
		raw := `===ND_FW_META===
has_nft=1
===ND_FW_SSH===
===ND_FW_NFT_JSON===
{"nftables":[
  {"table":{"family":"inet","name":"nomad_deck_firewall"}},
  {"chain":{"family":"inet","table":"nomad_deck_firewall","name":"input_gate","type":"filter","hook":"input","prio":-100,"policy":"accept"}},
  {"chain":{"family":"inet","table":"nomad_deck_firewall","name":"forward_gate","type":"filter","hook":"forward","prio":-100,"policy":"accept"}},
  {"rule":{"family":"inet","table":"nomad_deck_firewall","chain":"input_gate","comment":"ndfw:abcdef0123456789","expr":[{"drop":null}]}}
]}
===ND_FW_IPT4===
===ND_FW_IPT6===
===ND_FW_END===
`
		got := ParseInspectOutput(raw, now)
		if got.CustomDetected {
			t.Fatalf("self managed table should not be conflict: %+v", got.Conflicts)
		}
		if got.RuntimeBackend != BackendNFT || !got.RuntimeInput || !got.RuntimeForward || got.RuntimeFingerprint != "abcdef0123456789" {
			t.Fatalf("unexpected runtime state: %+v", got)
		}
	})
}

func TestRenderNFTAndIPTables(t *testing.T) {
	res := &stubResolver{
		v4: map[string][]string{"office.example.com": {"203.0.113.10"}},
		v6: map[string][]string{"office.example.com": {"2001:db8::10"}},
	}
	cfg := Config{
		InputEnabled:    true,
		ForwardEnabled:  true,
		Backend:         BackendAuto,
		IPv6Mode:        IPv6ModeOn,
		ICMPv6AcceptRA:  true,
		ICMPv6AcceptMLD: true,
		Rules: []Rule{
			{Chain: ChainInput, Src: "office.example.com", Enabled: true},
			{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "443", Enabled: true},
			{Chain: ChainForward, Src: "172.17.0.0/16", Enabled: true},
			{Chain: ChainForward, Src: "office.example.com", Proto: "tcp", Dport: "8080-8082", Enabled: true},
		},
	}
	plan, _, err := ResolveConfig(context.Background(), cfg, nil, res, time.Now())
	if err != nil {
		t.Fatalf("ResolveConfig: %v", err)
	}
	nft := RenderNFT(plan)
	for _, want := range []string{
		"table inet nomad_deck_firewall",
		"chain input_gate",
		"type filter hook input priority -100; policy accept;",
		"chain forward_gate",
		"type filter hook forward priority -100; policy accept;",
		`comment "ndfw:` + plan.Fingerprint + `"`,
		"ip saddr 203.0.113.10 tcp dport 8080-8082 return",
	} {
		if !strings.Contains(nft, want) {
			t.Fatalf("expected nft output to contain %q, got:\n%s", want, nft)
		}
	}

	iptScript, err := RenderIPTablesApplyScript(plan, true)
	if err != nil {
		t.Fatalf("RenderIPTablesApplyScript: %v", err)
	}
	for _, want := range []string{
		"ensure_jump iptables INPUT NOMAD_DECK_FW",
		"ensure_jump iptables FORWARD NOMAD_DECK_FW_FWD",
		"203.0.113.10,tcp:8080",
		"203.0.113.10,tcp:8082",
		`--comment "ndfw:` + plan.Fingerprint + `"`,
	} {
		if !strings.Contains(iptScript, want) {
			t.Fatalf("expected iptables script to contain %q", want)
		}
	}
}

func TestServiceLifecycleAndCronSync(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	d.Now = func() time.Time { return now }

	key := &db.SSHKey{
		ID: db.NewID(), Name: "k1", Algorithm: "ed25519",
		PublicKey: "ssh-ed25519 AAAA", PrivateKeyEncrypted: "enc", Fingerprint: "SHA256:abc", CreatedAt: now,
	}
	if err := db.InsertSSHKey(ctx, d.Writer, key); err != nil {
		t.Fatalf("insert key: %v", err)
	}
	node := &db.Node{
		ID: db.NewID(), Name: "node-a", Host: "10.1.1.29", SSHPort: 22, SSHUser: "root",
		SSHKeyID: key.ID, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertNode(ctx, d.Writer, node); err != nil {
		t.Fatalf("insert node: %v", err)
	}

	resolver := &stubResolver{
		v4: map[string][]string{"office.example.com": {"10.1.1.5"}},
	}

	remoteCustom := false
	remoteHasManaged := false
	remoteFingerprint := ""
	remoteInput := false
	remoteForward := false
	applyCalls := 0
	cleanupCalls := 0

	runner := func(_ context.Context, _ *db.Node, script string) (string, string, error) {
		if strings.Contains(script, "===ND_FW_META===") {
			ufw := "Status: inactive"
			if remoteCustom {
				ufw = "Status: active"
			}
			nftJSON := `{"nftables":[]}`
			if remoteHasManaged {
				var chains []string
				if remoteInput {
					chains = append(chains, `{"chain":{"family":"inet","table":"nomad_deck_firewall","name":"input_gate","type":"filter","hook":"input","prio":-100,"policy":"accept"}}`)
					chains = append(chains, `{"rule":{"family":"inet","table":"nomad_deck_firewall","chain":"input_gate","comment":"ndfw:`+remoteFingerprint+`","expr":[{"drop":null}]}}`)
				}
				if remoteForward {
					chains = append(chains, `{"chain":{"family":"inet","table":"nomad_deck_firewall","name":"forward_gate","type":"filter","hook":"forward","prio":-100,"policy":"accept"}}`)
				}
				nftJSON = `{"nftables":[{"table":{"family":"inet","name":"nomad_deck_firewall"}},` + strings.Join(chains, ",") + `]}`
			}
			out := "===ND_FW_META===\nhas_nft=1\nhas_docker=1\nmgr_ufw=" + ufw + "\n===ND_FW_SSH===\nssh_connection=10.1.1.5 55555 10.1.1.29 22\n===ND_FW_NFT_JSON===\n" + nftJSON + "\n===ND_FW_IPT4===\n===ND_FW_IPT6===\n===ND_FW_END===\n"
			return out, "", nil
		}
		if strings.Contains(script, "nft delete table") {
			cleanupCalls++
			remoteHasManaged = false
			remoteInput = false
			remoteForward = false
			remoteFingerprint = ""
			return "", "", nil
		}
		if strings.Contains(script, "nft -f -") {
			applyCalls++
			remoteHasManaged = true
			remoteInput = strings.Contains(script, "chain input_gate")
			remoteForward = strings.Contains(script, "chain forward_gate")
			if m := reNDFWComment.FindStringSubmatch(script); len(m) == 2 {
				remoteFingerprint = m[1]
			}
			return "", "", nil
		}
		return "", "", nil
	}

	svc := &Service{DB: d, Resolver: resolver, Runner: runner}
	actor := audit.Actor{Name: "admin"}

	// 1. Custom firewall blocks enabling.
	remoteCustom = true
	_, err = svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			Rules:        []Rule{{Chain: ChainInput, Src: "office.example.com", Enabled: true}},
		},
	})
	var aerr *auth.Error
	if !errors.As(err, &aerr) || aerr.Code != "custom_firewall_conflict" {
		t.Fatalf("expected custom_firewall_conflict, got %v", err)
	}
	if applyCalls != 0 {
		t.Fatalf("must not apply when custom firewall detected")
	}

	// 2. Lockout guard blocks enabling when control-plane IP is not covered.
	remoteCustom = false
	_, err = svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			Rules:        []Rule{{Chain: ChainInput, Src: "198.51.100.1", Enabled: true}},
		},
	})
	if !errors.As(err, &aerr) || aerr.Code != "ssh_lockout_risk" {
		t.Fatalf("expected ssh_lockout_risk, got %v", err)
	}

	// 3. Valid save applies nft rules.
	view, err := svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled:   true,
			ForwardEnabled: true,
			Backend:        BackendAuto,
			IPv6Mode:       IPv6ModeOn,
			ICMPv6AcceptRA: true,
			Rules: []Rule{
				{Chain: ChainInput, Src: "office.example.com", Enabled: true},
				{Chain: ChainForward, Src: "172.17.0.0/16", Enabled: true},
			},
		},
	})
	if err != nil {
		t.Fatalf("Save failed: %v", err)
	}
	if view.Status != StatusActive || view.ActiveBackend != BackendNFT || applyCalls != 1 {
		t.Fatalf("unexpected view after apply: status=%s backend=%s applyCalls=%d", view.Status, view.ActiveBackend, applyCalls)
	}

	// 4. SyncNode with unchanged DNS & intact remote rules does NOT re-apply.
	sr, err := svc.SyncNode(ctx, actor, node.ID, false)
	if err != nil || sr.Changed || applyCalls != 1 {
		t.Fatalf("expected no-op sync, got changed=%v applyCalls=%d err=%v", sr.Changed, applyCalls, err)
	}

	// 5. Simulate host reboot (remote rules vanished) -> control plane recovers them!
	remoteHasManaged = false
	remoteInput = false
	remoteForward = false
	remoteFingerprint = ""
	sr, err = svc.SyncNode(ctx, actor, node.ID, false)
	if err != nil || !sr.Changed || !sr.Recovered || applyCalls != 2 {
		t.Fatalf("expected reboot recovery, got changed=%v recovered=%v applyCalls=%d err=%v", sr.Changed, sr.Recovered, applyCalls, err)
	}

	// 6. Simulate domain IP change -> control plane updates rules via SSH!
	resolver.v4["office.example.com"] = []string{"10.1.1.5", "203.0.113.88"}
	sr, err = svc.SyncNode(ctx, actor, node.ID, false)
	if err != nil || !sr.Changed || sr.Recovered || applyCalls != 3 {
		t.Fatalf("expected DNS delta apply, got changed=%v recovered=%v applyCalls=%d err=%v", sr.Changed, sr.Recovered, applyCalls, err)
	}
	if len(sr.AddedV4) != 1 || sr.AddedV4[0] != "203.0.113.88" {
		t.Fatalf("expected AddedV4=[203.0.113.88], got %v", sr.AddedV4)
	}

	// 7. Disable cleans up remote rules.
	view, err = svc.Disable(ctx, actor, node.ID)
	if err != nil || view.Status != StatusDisabled || cleanupCalls != 1 {
		t.Fatalf("Disable failed: view=%+v cleanupCalls=%d err=%v", view, cleanupCalls, err)
	}
}

func TestDefaultRulesAndControlPlaneWebLockout(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	now := time.Date(2026, 12, 3, 18, 0, 0, 0, time.UTC)
	d.Now = func() time.Time { return now }

	key := &db.SSHKey{
		ID: db.NewID(), Name: "k1", Algorithm: "ed25519",
		PublicKey: "ssh-ed25519 AAAA", PrivateKeyEncrypted: "enc", Fingerprint: "SHA256:abc", CreatedAt: now,
	}
	if err := db.InsertSSHKey(ctx, d.Writer, key); err != nil {
		t.Fatalf("insert key: %v", err)
	}
	cpNode := &db.Node{
		ID: db.NewID(), Name: "cp-host", Host: "10.2.24.178", SSHPort: 22, SSHUser: "root",
		SSHKeyID: key.ID, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertNode(ctx, d.Writer, cpNode); err != nil {
		t.Fatalf("insert node: %v", err)
	}

	runner := func(_ context.Context, _ *db.Node, script string) (string, string, error) {
		if strings.Contains(script, "===ND_FW_META===") {
			return "===ND_FW_META===\nhas_nft=1\n===ND_FW_SSH===\nssh_connection=127.0.0.1 40000 127.0.0.1 22\n===ND_FW_NFT_JSON===\n{\"nftables\":[]}\n===ND_FW_IPT4===\n===ND_FW_IPT6===\n===ND_FW_END===\n", "", nil
		}
		return "", "", nil
	}

	svc := &Service{
		DB:                 d,
		Resolver:           &stubResolver{},
		Runner:             runner,
		ControlPlanePort:   8555,
		IsControlPlaneHost: func(n *db.Node) bool { return n.ID == cpNode.ID },
	}

	// 1. Default view for unconfigured control-plane host pre-fills TCP 22 and TCP 8555 (public port, src optional).
	view, err := svc.Get(ctx, cpNode.ID, "10.2.1.201")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if !view.IsControlPlaneHost || view.ControlPlanePort != 8555 || view.ClientIP != "10.2.1.201" {
		t.Fatalf("unexpected control-plane metadata: %+v", view)
	}
	if len(view.Config.Rules) != 2 || view.Config.Rules[0].Dport != "22" || view.Config.Rules[1].Dport != "8555" {
		t.Fatalf("expected default TCP 22 and 8555 rules, got %+v", view.Config.Rules)
	}

	// 2. Enabling INPUT with ONLY TCP 22 (forgetting 8555) is rejected with web_lockout_risk!
	actor := audit.Actor{Name: "admin", ClientIP: "10.2.1.201"}
	_, err = svc.Save(ctx, actor, cpNode.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			Rules: []Rule{
				{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "22", Enabled: true},
			},
		},
	})
	var aerr *auth.Error
	if !errors.As(err, &aerr) || aerr.Code != "web_lockout_risk" {
		t.Fatalf("expected web_lockout_risk when 8555 omitted on control-plane host, got %v", err)
	}

	// 3. Enabling INPUT with ONLY TCP 8555 (forgetting SSH 22 for external admin IP) is rejected with ssh_lockout_risk!
	_, err = svc.Save(ctx, actor, cpNode.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			Rules: []Rule{
				{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "8555", Enabled: true},
			},
		},
	})
	if !errors.As(err, &aerr) || aerr.Code != "ssh_lockout_risk" {
		t.Fatalf("expected ssh_lockout_risk when SSH 22 omitted on control-plane host, got %v", err)
	}

	// 4. Enabling INPUT with both pure port rules (22 and 8555, no src IP) succeeds!
	saved, err := svc.Save(ctx, actor, cpNode.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			Rules: []Rule{
				{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "22", Enabled: true},
				{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "8555", Enabled: true},
			},
		},
	})
	if err != nil || saved.Status != StatusActive {
		t.Fatalf("expected pure-port 22+8555 to succeed, got status=%v err=%v", saved, err)
	}
}

func TestInspectScriptSyntaxAndSingleNFTPass(t *testing.T) {
	if !strings.Contains(inspectScript, `if [ -z "$nft_json" ]`) {
		t.Fatalf("expected inspectScript to skip duplicate text ruleset dump when nft -j succeeds")
	}
	// Verify POSIX sh syntax.
	if out, err := exec.Command("/bin/sh", "-n", "-c", inspectScript).CombinedOutput(); err != nil {
		t.Fatalf("inspectScript syntax error: %v (%s)", err, out)
	}
}

func TestForwardEmptyAllowlistAndContainerOutbound(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	now := time.Date(2026, 12, 7, 7, 40, 0, 0, time.UTC)
	d.Now = func() time.Time { return now }

	key := &db.SSHKey{
		ID: db.NewID(), Name: "k1", Algorithm: "ed25519",
		PublicKey: "ssh-ed25519 AAAA", PrivateKeyEncrypted: "enc", Fingerprint: "SHA256:abc", CreatedAt: now,
	}
	if err := db.InsertSSHKey(ctx, d.Writer, key); err != nil {
		t.Fatalf("insert key: %v", err)
	}
	node := &db.Node{
		ID: db.NewID(), Name: "aliyun1", Host: "198.51.100.10", SSHPort: 22, SSHUser: "root",
		SSHKeyID: key.ID, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertNode(ctx, d.Writer, node); err != nil {
		t.Fatalf("insert node: %v", err)
	}
	legacyNode := &db.Node{
		ID: db.NewID(), Name: "legacy", Host: "198.51.100.11", SSHPort: 22, SSHUser: "root",
		SSHKeyID: key.ID, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertNode(ctx, d.Writer, legacyNode); err != nil {
		t.Fatalf("insert legacy node: %v", err)
	}
	// Simulate an existing row upgraded via 0024 (column defaults to 0).
	if _, err := d.Writer.ExecContext(ctx, `INSERT INTO node_firewalls (node_id, input_enabled, forward_enabled, updated_at) VALUES (?, 1, 1, ?)`,
		legacyNode.ID, db.FormatTime(now)); err != nil {
		t.Fatalf("insert legacy firewall row: %v", err)
	}

	remoteFP := ""
	remoteInput := false
	remoteForward := false
	includeDockerNets := true
	applyScripts := []string{}
	svc := &Service{
		DB:       d,
		Resolver: &stubResolver{},
		Runner: func(_ context.Context, _ *db.Node, script string) (string, string, error) {
			if strings.Contains(script, "===ND_FW_META===") {
				nftJSON := `{"nftables":[]}`
				if remoteFP != "" {
					var elems []string
					elems = append(elems, `{"table":{"family":"inet","name":"nomad_deck_firewall"}}`)
					if remoteInput {
						elems = append(elems, `{"chain":{"family":"inet","table":"nomad_deck_firewall","name":"input_gate"}}`,
							`{"rule":{"family":"inet","table":"nomad_deck_firewall","chain":"input_gate","comment":"ndfw:`+remoteFP+`","expr":[{"drop":null}]}}`)
					}
					if remoteForward {
						elems = append(elems, `{"chain":{"family":"inet","table":"nomad_deck_firewall","name":"forward_gate"}}`,
							`{"rule":{"family":"inet","table":"nomad_deck_firewall","chain":"forward_gate","comment":"ndfw:`+remoteFP+`","expr":[{"drop":null}]}}`)
					}
					nftJSON = `{"nftables":[` + strings.Join(elems, ",") + `]}`
				}
				ctrSection := ""
				if includeDockerNets {
					ctrSection = "egress_if=eth0\n" +
						"docker_bridge=fae4ef3b9293b6082c9c3bdcec2093d1594814414c73026242b8252cd97d7d9c|docker0|172.17.0.0/16,\n" +
						"docker_bridge=abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890||172.18.0.0/16,fd00:18::/64,\n" +
						"cni_bridge=nomad|172.26.64.0/20,\n"
				}
				return "===ND_FW_META===\nhas_nft=1\nhas_iptables=1\nhas_iptables-restore=1\nhas_ipset=1\nhas_docker=1\n===ND_FW_SSH===\nssh_connection=10.1.1.5 50000 198.51.100.10 22\n===ND_FW_NFT_JSON===\n" + nftJSON + "\n===ND_FW_IPT4===\n===ND_FW_IPT6===\n===ND_FW_CONTAINERS===\n" + ctrSection + "===ND_FW_END===\n", "", nil
			}
			if strings.Contains(script, "nft -f -") {
				applyScripts = append(applyScripts, script)
				remoteInput = strings.Contains(script, "chain input_gate")
				remoteForward = strings.Contains(script, "chain forward_gate")
				if m := reNDFWComment.FindStringSubmatch(script); len(m) == 2 {
					remoteFP = m[1]
				}
			}
			return "", "", nil
		},
	}

	actor := audit.Actor{Name: "admin"}

	// 0a. New host defaults ForwardAllowContainerOutbound=true & ForwardAllowSameBridge=true; legacy migrated row keeps both false.
	newView, err := svc.Get(ctx, node.ID, "")
	if err != nil || !newView.Config.AllowContainerOutbound() || !newView.Config.AllowSameBridge() {
		t.Fatalf("expected new host default AllowContainerOutbound=true & AllowSameBridge=true, got %+v err=%v", newView, err)
	}
	legacyView, err := svc.Get(ctx, legacyNode.ID, "")
	if err != nil || legacyView.Config.AllowContainerOutbound() || legacyView.Config.AllowSameBridge() {
		t.Fatalf("expected legacy host AllowContainerOutbound=false & AllowSameBridge=false after migration, got %+v err=%v", legacyView, err)
	}

	// 1. INPUT empty still requires confirm_empty.
	_, err = svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled:                  true,
			ForwardEnabled:                true,
			ForwardAllowContainerOutbound: BoolPtr(true),
			Rules:                         []Rule{},
		},
	})
	var aerr *auth.Error
	if !errors.As(err, &aerr) || aerr.Code != "empty_allowlist" {
		t.Fatalf("expected empty_allowlist for empty INPUT, got %v", err)
	}

	// 2. FORWARD empty + ForwardAllowContainerOutbound=true + ForwardAllowSameBridge=true succeeds without confirm_empty.
	cfg := Config{
		InputEnabled:                  true,
		ForwardEnabled:                true,
		ForwardAllowContainerOutbound: BoolPtr(true),
		ForwardAllowSameBridge:        BoolPtr(true),
		Backend:                       BackendAuto,
		IPv6Mode:                      IPv6ModeOn,
		ICMPv6AcceptRA:                true,
		ICMPv6AcceptMLD:               true,
		Rules: []Rule{
			{Chain: ChainInput, Src: "", Proto: "tcp", Dport: "22", Enabled: true},
		},
	}
	view, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: cfg})
	if err != nil {
		t.Fatalf("Save with empty FORWARD failed: %v", err)
	}
	if view.Status != StatusActive || !view.Config.AllowContainerOutbound() || !view.Config.AllowSameBridge() {
		t.Fatalf("unexpected view: %+v", view)
	}
	if len(applyScripts) != 1 {
		t.Fatalf("expected 1 apply script, got %d", len(applyScripts))
	}
	nftScript := applyScripts[0]
	fwdIdx := strings.Index(nftScript, "chain forward_gate")
	if fwdIdx < 0 {
		t.Fatalf("missing forward_gate in nft script:\n%s", nftScript)
	}
	inSection := nftScript[:fwdIdx]
	fwdSection := nftScript[fwdIdx:]
	for _, unexpected := range []string{`iifname "br-*"`, `iifname "docker*"`, `iifname "cni*"`} {
		if strings.Contains(nftScript, unexpected) {
			t.Fatalf("must not emit broad interface wildcard %s:\n%s", unexpected, nftScript)
		}
	}
	for _, expected := range []string{
		`set fwd_priv_v4`,
		`10.0.0.0/8`,
		`172.16.0.0/12`,
		`192.168.0.0/16`,
		`100.64.0.0/10`,
		`169.254.0.0/16`,
		`set fwd_priv_v6`,
		`fc00::/7`,
		`fe80::/10`,
	} {
		if !strings.Contains(nftScript, expected) {
			t.Fatalf("expected %s in nft script:\n%s", expected, nftScript)
		}
	}
	for _, rule := range []string{
		`iifname "docker0" oifname "eth0" ip saddr 172.17.0.0/16 ip daddr != @fwd_priv_v4 return`,
		`iifname "br-abcdef123456" oifname "eth0" ip saddr 172.18.0.0/16 ip daddr != @fwd_priv_v4 return`,
		`iifname "br-abcdef123456" oifname "eth0" ip6 saddr fd00:18::/64 ip6 daddr != @fwd_priv_v6 return`,
		`iifname "nomad" oifname "eth0" ip saddr 172.26.64.0/20 ip daddr != @fwd_priv_v4 return`,
		`iifname "docker0" oifname "docker0" ip saddr 172.17.0.0/16 ip daddr 172.17.0.0/16 return`,
		`iifname "br-abcdef123456" oifname "br-abcdef123456" ip saddr 172.18.0.0/16 ip daddr 172.18.0.0/16 return`,
		`iifname "br-abcdef123456" oifname "br-abcdef123456" ip6 saddr fd00:18::/64 ip6 daddr fd00:18::/64 return`,
		`iifname "nomad" oifname "nomad" ip saddr 172.26.64.0/20 ip daddr 172.26.64.0/20 return`,
	} {
		if !strings.Contains(fwdSection, rule) {
			t.Fatalf("expected %s in forward_gate:\n%s", rule, fwdSection)
		}
		if strings.Contains(inSection, rule) {
			t.Fatalf("did not expect container rule %s in input_gate", rule)
		}
	}

	// SyncNode with empty FORWARD must succeed as no-op.
	sr, err := svc.SyncNode(ctx, actor, node.ID, false)
	if err != nil || sr.Changed {
		t.Fatalf("expected empty FORWARD SyncNode no-op, got changed=%v err=%v", sr, err)
	}

	// 3. Omitting ForwardAllowContainerOutbound and ForwardAllowSameBridge (nil) on Save preserves existing stored values (true).
	omittedCfg := cfg
	omittedCfg.ForwardAllowContainerOutbound = nil
	omittedCfg.ForwardAllowSameBridge = nil
	viewPreserved, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: omittedCfg})
	if err != nil || !viewPreserved.Config.AllowContainerOutbound() || !viewPreserved.Config.AllowSameBridge() {
		t.Fatalf("expected omitted flags to preserve true, got %+v err=%v", viewPreserved, err)
	}

	// 4a. Disabling ForwardAllowContainerOutbound while keeping ForwardAllowSameBridge=true removes outbound rules but keeps same-bridge rules.
	cfg.ForwardAllowContainerOutbound = BoolPtr(false)
	cfg.ForwardAllowSameBridge = BoolPtr(true)
	viewSameBridgeOnly, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: cfg})
	if err != nil {
		t.Fatalf("Save with SameBridge only failed: %v", err)
	}
	if viewSameBridgeOnly.AppliedSnapshot.Fingerprint == view.AppliedSnapshot.Fingerprint {
		t.Fatalf("expected fingerprint to change when disabling forward_allow_container_outbound")
	}
	lastApply := applyScripts[len(applyScripts)-1]
	if strings.Contains(lastApply, `fwd_priv_v4`) || strings.Contains(lastApply, `oifname "eth0"`) {
		t.Fatalf("did not expect container outbound rule when disabled:\n%s", lastApply)
	}
	if !strings.Contains(lastApply, `iifname "docker0" oifname "docker0" ip saddr 172.17.0.0/16 ip daddr 172.17.0.0/16 return`) {
		t.Fatalf("expected same-bridge rule when ForwardAllowSameBridge=true:\n%s", lastApply)
	}

	// 4b. Disabling both removes all container rules and updates fingerprint again.
	cfg.ForwardAllowSameBridge = BoolPtr(false)
	view2, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: cfg})
	if err != nil {
		t.Fatalf("Save with both container toggles false failed: %v", err)
	}
	if view2.AppliedSnapshot.Fingerprint == viewSameBridgeOnly.AppliedSnapshot.Fingerprint {
		t.Fatalf("expected fingerprint to change when disabling forward_allow_same_bridge")
	}
	lastApply = applyScripts[len(applyScripts)-1]
	if strings.Contains(lastApply, `iifname "docker0"`) || strings.Contains(lastApply, `fwd_priv_v4`) {
		t.Fatalf("did not expect any container rule when both disabled:\n%s", lastApply)
	}
	// Omitting on Save while stored values are false preserves false.
	viewPreservedFalse, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: omittedCfg})
	if err != nil || viewPreservedFalse.Config.AllowContainerOutbound() || viewPreservedFalse.Config.AllowSameBridge() {
		t.Fatalf("expected omitted flags to preserve false, got %+v err=%v", viewPreservedFalse, err)
	}

	// 5. Verify iptables preview includes confirmed container outbound & same-bridge rules only for FORWARD when enabled.
	cfg.ForwardAllowContainerOutbound = BoolPtr(true)
	cfg.ForwardAllowSameBridge = BoolPtr(true)
	cfg.Backend = BackendIPTables
	prev, err := svc.Preview(ctx, node.ID, cfg, "10.1.1.5", 22, BackendIPTables, "", &InspectResult{
		ContainerBridges: view.Inspect.ContainerBridges,
		EgressIfaces:     view.Inspect.EgressIfaces,
	})
	if err != nil {
		t.Fatalf("Preview iptables failed: %v", err)
	}
	iptFwdIdx := strings.Index(prev.Ruleset, IPTForwardChain)
	if iptFwdIdx < 0 {
		t.Fatalf("missing %s in iptables preview:\n%s", IPTForwardChain, prev.Ruleset)
	}
	iptIn := prev.Ruleset[:iptFwdIdx]
	iptFwd := prev.Ruleset[iptFwdIdx:]
	for _, pat := range []string{
		"-i docker0 -o eth0 -s 172.17.0.0/16 -m set ! --match-set ndfw_fwd_priv_v4 dst -j RETURN",
		"-i br-abcdef123456 -o eth0 -s 172.18.0.0/16 -m set ! --match-set ndfw_fwd_priv_v4 dst -j RETURN",
		"-i br-abcdef123456 -o eth0 -s fd00:18::/64 -m set ! --match-set ndfw_fwd_priv_v6 dst -j RETURN",
		"-i nomad -o eth0 -s 172.26.64.0/20 -m set ! --match-set ndfw_fwd_priv_v4 dst -j RETURN",
		"-i docker0 -o docker0 -s 172.17.0.0/16 -d 172.17.0.0/16 -j RETURN",
		"-i br-abcdef123456 -o br-abcdef123456 -s 172.18.0.0/16 -d 172.18.0.0/16 -j RETURN",
		"-i br-abcdef123456 -o br-abcdef123456 -s fd00:18::/64 -d fd00:18::/64 -j RETURN",
		"-i nomad -o nomad -s 172.26.64.0/20 -d 172.26.64.0/20 -j RETURN",
	} {
		if !strings.Contains(iptFwd, pat) {
			t.Fatalf("expected %q in iptables FORWARD preview:\n%s", pat, iptFwd)
		}
		if strings.Contains(iptIn, pat) {
			t.Fatalf("did not expect %q in iptables INPUT preview", pat)
		}
	}

	// 5b. Verify IPv6 off omits IPv6 same-bridge rules in nft preview.
	cfgV6Off := cfg
	cfgV6Off.Backend = BackendNFT
	cfgV6Off.IPv6Mode = IPv6ModeOff
	prevV6Off, err := svc.Preview(ctx, node.ID, cfgV6Off, "10.1.1.5", 22, BackendNFT, "", &InspectResult{
		ContainerBridges: view.Inspect.ContainerBridges,
		EgressIfaces:     view.Inspect.EgressIfaces,
	})
	if err != nil {
		t.Fatalf("Preview nft ipv6_mode=off failed: %v", err)
	}
	if strings.Contains(prevV6Off.Ruleset, `fd00:18::/64`) {
		t.Fatalf("did not expect ipv6 same-bridge/outbound rule when ipv6_mode=off:\n%s", prevV6Off.Ruleset)
	}
	if !strings.Contains(prevV6Off.Ruleset, `iifname "docker0" oifname "docker0" ip saddr 172.17.0.0/16 ip daddr 172.17.0.0/16 return`) {
		t.Fatalf("expected ipv4 same-bridge rule when ipv6_mode=off:\n%s", prevV6Off.Ruleset)
	}

	// 6. Fail-closed when no container bridges/egress interfaces exist on host.
	includeDockerNets = false
	cfg.Backend = BackendAuto
	viewNoNet, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: cfg})
	if err != nil {
		t.Fatalf("Save with no detected container nets failed: %v", err)
	}
	lastApply = applyScripts[len(applyScripts)-1]
	if strings.Contains(lastApply, `fwd_priv_v4`) || strings.Contains(lastApply, `oifname`) {
		t.Fatalf("expected fail-closed when no container bridges/egress detected, got:\n%s (view=%+v)", lastApply, viewNoNet)
	}
}
