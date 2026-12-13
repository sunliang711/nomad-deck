package server

import (
	"context"
	"net"
	"strings"
	"testing"

	"nomad-deck/internal/config"
	"nomad-deck/internal/db"
	"nomad-deck/internal/firewall"
)

type testDNSResolver struct {
	v4 map[string][]string
}

func (r *testDNSResolver) LookupIP(_ context.Context, network, host string) ([]net.IP, error) {
	if network == "ip4" {
		var out []net.IP
		for _, ip := range r.v4[host] {
			out = append(out, net.ParseIP(ip))
		}
		if len(out) > 0 {
			return out, nil
		}
	}
	return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
}

func TestHostFirewallAPIAndRBAC(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	if err := e.app.Cron.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.app.Cron.Stop)
	viewer := e.makeViewer(t, root)

	code, b := root.do("POST", "/api/v1/nodes", map[string]any{
		"name":     "fw-node-1",
		"host":     "10.1.1.29",
		"ssh_user": "root",
	}, nil)
	if code != 201 {
		t.Fatalf("create node: %d %v", code, b)
	}
	nodeID := b["node"].(map[string]any)["id"].(string)

	dns := &testDNSResolver{v4: map[string][]string{"office.example.com": {"10.1.1.5"}}}
	remoteCustom := false
	remoteManaged := false
	remoteFP := ""
	e.app.Firewall.Resolver = dns
	e.app.Firewall.Runner = func(_ context.Context, _ *db.Node, script string) (string, string, error) {
		if strings.Contains(script, "===ND_FW_META===") {
			ufw := "Status: inactive"
			if remoteCustom {
				ufw = "Status: active"
			}
			nftJSON := `{"nftables":[]}`
			if remoteManaged {
				nftJSON = `{"nftables":[{"table":{"family":"inet","name":"nomad_deck_firewall"}},{"chain":{"family":"inet","table":"nomad_deck_firewall","name":"input_gate","type":"filter","hook":"input","prio":-100,"policy":"accept"}},{"rule":{"family":"inet","table":"nomad_deck_firewall","chain":"input_gate","comment":"ndfw:` + remoteFP + `","expr":[{"drop":null}]}}]}`
			}
			return "===ND_FW_META===\nhas_nft=1\nhas_docker=1\nmgr_ufw=" + ufw + "\n===ND_FW_SSH===\nssh_connection=10.1.1.5 40000 10.1.1.29 22\n===ND_FW_NFT_JSON===\n" + nftJSON + "\n===ND_FW_IPT4===\n===ND_FW_IPT6===\n===ND_FW_END===\n", "", nil
		}
		if strings.Contains(script, "nft delete table") {
			remoteManaged = false
			remoteFP = ""
			return "", "", nil
		}
		if strings.Contains(script, "nft -f -") {
			remoteManaged = true
			if idx := strings.Index(script, "ndfw:"); idx > 0 {
				rest := script[idx+5:]
				if end := strings.IndexByte(rest, '"'); end > 0 {
					remoteFP = rest[:end]
				}
			}
			return "", "", nil
		}
		return "", "", nil
	}

	// Viewer can read firewall config, but cannot inspect/save/sync/disable.
	if code, _ := viewer.do("GET", "/api/v1/nodes/"+nodeID+"/firewall", nil, nil); code != 200 {
		t.Fatalf("viewer GET firewall: %d", code)
	}
	if code, _ := viewer.do("POST", "/api/v1/nodes/"+nodeID+"/firewall/inspect", map[string]any{}, nil); code != 403 {
		t.Fatalf("viewer inspect should be 403, got %d", code)
	}
	if code, _ := viewer.do("PUT", "/api/v1/nodes/"+nodeID+"/firewall", map[string]any{"config": firewall.DefaultConfig()}, nil); code != 403 {
		t.Fatalf("viewer save should be 403, got %d", code)
	}

	// Admin inspect on clean host.
	code, res := root.do("POST", "/api/v1/nodes/"+nodeID+"/firewall/inspect", map[string]any{}, nil)
	if code != 200 {
		t.Fatalf("inspect: %d %v", code, res)
	}
	fw := res["firewall"].(map[string]any)
	inspect := fw["inspect"].(map[string]any)
	if inspect["ssh_client_ip"] != "10.1.1.5" {
		t.Fatalf("expected ssh_client_ip 10.1.1.5, got %v", inspect["ssh_client_ip"])
	}

	// Preview works without mutating host.
	cfg := map[string]any{
		"input_enabled":          true,
		"forward_enabled":        false,
		"backend":                "auto",
		"ipv6_mode":              "on",
		"icmpv6_accept_ra":       true,
		"icmpv6_accept_mld":      true,
		"icmpv6_accept_echo":     false,
		"icmpv6_accept_redirect": false,
		"rules": []map[string]any{
			{"chain": "input", "src": "office.example.com", "enabled": true},
		},
	}
	code, prev := root.do("POST", "/api/v1/nodes/"+nodeID+"/firewall/preview", map[string]any{
		"config":          cfg,
		"ssh_client_ip":   "10.1.1.5",
		"ssh_server_port": 22,
	}, nil)
	if code != 200 || !strings.Contains(prev["preview"].(map[string]any)["ruleset"].(string), "chain input_gate") {
		t.Fatalf("preview failed: %d %v", code, prev)
	}

	// Custom firewall refuses apply with 409.
	remoteCustom = true
	if code, errBody := root.do("PUT", "/api/v1/nodes/"+nodeID+"/firewall", map[string]any{"config": cfg}, nil); code != 409 {
		t.Fatalf("expected 409 on custom firewall, got %d %v", code, errBody)
	}

	// Clearing custom firewall allows save & apply (omitted container forwarding toggles default true on new host).
	remoteCustom = false
	code, saved := root.do("PUT", "/api/v1/nodes/"+nodeID+"/firewall", map[string]any{"config": cfg}, nil)
	if code != 200 || saved["firewall"].(map[string]any)["status"] != "active" {
		t.Fatalf("save & apply failed: %d %v", code, saved)
	}
	savedCfg := saved["firewall"].(map[string]any)["config"].(map[string]any)
	if savedCfg["forward_allow_container_outbound"] != true || savedCfg["forward_allow_same_bridge"] != true {
		t.Fatalf("expected default container outbound & same-bridge toggles true on new host, got %v", saved["firewall"])
	}

	// Explicit false disables both, and subsequent omitted save preserves false.
	cfgExplicitFalse := map[string]any{
		"input_enabled":                    true,
		"forward_enabled":                  true,
		"forward_allow_container_outbound": false,
		"forward_allow_same_bridge":        false,
		"backend":                          "auto",
		"ipv6_mode":                        "on",
		"icmpv6_accept_ra":                 true,
		"icmpv6_accept_mld":                true,
		"icmpv6_accept_echo":               false,
		"icmpv6_accept_redirect":           false,
		"rules":                            cfg["rules"],
	}
	code, savedFalse := root.do("PUT", "/api/v1/nodes/"+nodeID+"/firewall", map[string]any{"config": cfgExplicitFalse}, nil)
	savedFalseCfg := savedFalse["firewall"].(map[string]any)["config"].(map[string]any)
	if code != 200 || savedFalseCfg["forward_allow_container_outbound"] != false || savedFalseCfg["forward_allow_same_bridge"] != false {
		t.Fatalf("expected explicit container toggles false, got %d %v", code, savedFalse)
	}
	code, savedPreserved := root.do("PUT", "/api/v1/nodes/"+nodeID+"/firewall", map[string]any{"config": cfg}, nil)
	savedPreservedCfg := savedPreserved["firewall"].(map[string]any)["config"].(map[string]any)
	if code != 200 || savedPreservedCfg["forward_allow_container_outbound"] != false || savedPreservedCfg["forward_allow_same_bridge"] != false {
		t.Fatalf("expected omitted container toggles to preserve false, got %d %v", code, savedPreserved)
	}

	// Sync detects DNS change and updates remote rules.
	dns.v4["office.example.com"] = []string{"10.1.1.5", "203.0.113.50"}
	code, synced := root.do("POST", "/api/v1/nodes/"+nodeID+"/firewall/sync", map[string]any{}, nil)
	if code != 200 || synced["changed"] != true {
		t.Fatalf("sync after DNS change failed: %d %v", code, synced)
	}

	// Scheduled slots + permanent rules round-trip over HTTP API.
	schedCfg := map[string]any{
		"input_enabled":     true,
		"forward_enabled":   true,
		"backend":           "auto",
		"ipv6_mode":         "on",
		"icmpv6_accept_ra":  true,
		"icmpv6_accept_mld": true,
		"timezone":          "Asia/Shanghai",
		"input_slots": []map[string]any{
			{"id": "day", "start": "08:00", "end": "21:00", "label": "Daytime"},
			{"id": "eve", "start": "21:00", "end": "23:00", "label": "Evening"},
		},
		"rules": []map[string]any{
			{"chain": "input", "src": "office.example.com", "enabled": true},
			{"chain": "input", "slot_id": "day", "src": "", "proto": "tcp", "dport": "443", "enabled": true},
			{"chain": "input", "slot_id": "eve", "src": "", "proto": "tcp", "dport": "8443", "enabled": true},
		},
	}
	code, schedPrev := root.do("POST", "/api/v1/nodes/"+nodeID+"/firewall/preview", map[string]any{
		"config":          schedCfg,
		"ssh_client_ip":   "10.1.1.5",
		"ssh_server_port": 22,
	}, nil)
	if code != 200 || !strings.Contains(schedPrev["preview"].(map[string]any)["ruleset"].(string), `goto input_slot_0`) {
		t.Fatalf("scheduled preview failed: %d %v", code, schedPrev)
	}
	code, schedSaved := root.do("PUT", "/api/v1/nodes/"+nodeID+"/firewall", map[string]any{"config": schedCfg}, nil)
	if code != 200 || schedSaved["firewall"].(map[string]any)["effective_timezone"] != "Asia/Shanghai" {
		t.Fatalf("scheduled save failed: %d %v", code, schedSaved)
	}

	// Disable cleans up remote table.
	code, dis := root.do("POST", "/api/v1/nodes/"+nodeID+"/firewall/disable", map[string]any{}, nil)
	if code != 200 || dis["firewall"].(map[string]any)["status"] != "disabled" || remoteManaged {
		t.Fatalf("disable failed: %d %v remoteManaged=%v", code, dis, remoteManaged)
	}

	// Built-in cron job host_firewall_sync exists.
	code, crons := root.do("GET", "/api/v1/cron-jobs", nil, nil)
	if code != 200 {
		t.Fatalf("list cron jobs: %d", code)
	}
	foundCron := false
	for _, raw := range crons["cron_jobs"].([]any) {
		if raw.(map[string]any)["job_key"] == "host_firewall_sync" {
			foundCron = true
			break
		}
	}
	if !foundCron {
		t.Fatalf("expected built-in cron job host_firewall_sync to be seeded")
	}
}

func TestDynamicOriginCheckerForLateDHCP(t *testing.T) {
	orig := localHostsFunc
	t.Cleanup(func() { localHostsFunc = orig })

	// Simulate boot before DHCP obtains 10.2.24.178.
	current := []string{"127.0.0.1", "localhost"}
	localHostsFunc = func() []string { return current }

	cfg := &config.Config{
		Listen: "0.0.0.0:8555",
		TLS:    config.TLSConfig{Mode: config.TLSModeAuto},
	}
	initial, check, err := NewOriginChecker(cfg)
	if err != nil {
		t.Fatalf("NewOriginChecker: %v", err)
	}
	if initial["https://10.2.24.178:8555"] {
		t.Fatalf("DHCP IP should not be in initial map yet")
	}
	if check == nil {
		t.Fatalf("expected dynamic origin checker when public_url is empty")
	}

	// DHCP lease arrives after startup.
	current = []string{"127.0.0.1", "localhost", "10.2.24.178"}
	if !check("https://10.2.24.178:8555") {
		t.Fatalf("expected dynamic checker to accept newly acquired DHCP IP")
	}
	if check("https://evil.example.com:8555") {
		t.Fatalf("expected unknown external origin to remain rejected")
	}

	// Explicit public_url stays strictly static.
	cfg.Server.PublicURL = "https://deck.example.com"
	staticInitial, staticCheck, err := NewOriginChecker(cfg)
	if err != nil {
		t.Fatalf("NewOriginChecker(public_url): %v", err)
	}
	if staticCheck != nil || !staticInitial["https://deck.example.com"] {
		t.Fatalf("expected strict static origin when public_url is set")
	}
}

func TestHostTerminalAcceptsDynamicOrigin(t *testing.T) {
	e := newEnv(t)
	admin := e.setup(t)

	status, body := admin.do("POST", "/api/v1/nodes", map[string]any{
		"name": "dhcp-term-host", "host": "127.0.0.1", "ssh_user": "root",
	}, nil)
	if status != 201 {
		t.Fatalf("create node: %d %v", status, body)
	}
	nodeID := body["node"].(map[string]any)["id"].(string)

	// Simulate an origin absent from startup AllowedOrigins, accepted via IsAllowedOrigin.
	dynOrigin := "https://10.2.24.178:8555"
	delete(e.app.API.AllowedOrigins, dynOrigin)
	e.app.API.IsAllowedOrigin = func(origin string) bool { return origin == dynOrigin }

	// Calling hostTerminal with dynOrigin must pass Origin check (failing later on missing ticket, not 403 origin_rejected).
	code, resp := admin.do("GET", "/api/v1/nodes/"+nodeID+"/terminal", nil, map[string]string{
		"Origin": dynOrigin,
	})
	if code == 403 && errCode(resp) == "origin_rejected" {
		t.Fatalf("hostTerminal rejected dynamic origin %s: %v", dynOrigin, resp)
	}
}
