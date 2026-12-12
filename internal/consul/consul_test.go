package consul

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
)

func TestRenderFilesTLSAndConnect(t *testing.T) {
	nc := NodeConfig{
		Datacenter:    "dc1",
		NodeName:      "consul-n1",
		Role:          RoleServer,
		Advertise:     "10.2.0.10",
		HTTPPort:      8500,
		HTTPSPort:     8501,
		GRPCPort:      8502,
		GRPCTLSPort:   8503,
		ServerPort:    8300,
		SerfLANPort:   8301,
		DNSPort:       8600,
		Generation:    2,
		Servers:       []string{"10.2.0.10", "10.2.0.11", "10.2.0.12"},
		BootstrapN:    3,
		GossipKey:     "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
		TLS:           true,
		VerifyHTTPS:   false,
		EnableConnect: true,
		AgentToken:    "agent-secret",
		DNSToken:      "dns-secret",
	}
	files, err := RenderFiles(nc)
	if err != nil {
		t.Fatalf("RenderFiles: %v", err)
	}
	byName := map[string]GenerationFile{}
	for _, f := range files {
		byName[f.Name] = f
	}
	base := string(byName["10-base.hcl"].Content)
	for _, want := range []string{
		`datacenter     = "dc1"`,
		`http     = -1`,
		`https    = 8501`,
		`grpc     = -1`,
		`grpc_tls = 8503`,
		`retry_join       = ["10.2.0.11:8301", "10.2.0.12:8301"]`,
		`default_policy           = "deny"`,
	} {
		if !strings.Contains(base, want) {
			t.Fatalf("10-base.hcl missing %q:\n%s", want, base)
		}
	}
	tlsCfg := string(byName["30-tls.hcl"].Content)
	for _, want := range []string{
		"/opt/nomad-deck/consul/etc/releases/2/tls/ca.pem",
		"verify_server_hostname = true",
		"grpc {\n    verify_incoming = false\n  }",
		"https {\n    verify_incoming = false\n  }",
	} {
		if !strings.Contains(tlsCfg, want) {
			t.Fatalf("30-tls.hcl missing %q:\n%s", want, tlsCfg)
		}
	}
	tokFile := byName["35-tokens.hcl"]
	if tokFile.Mode != "0640" || !strings.Contains(string(tokFile.Content), `agent = "agent-secret"`) || !strings.Contains(string(tokFile.Content), `dns   = "dns-secret"`) {
		t.Fatalf("35-tokens.hcl invalid: %+v", tokFile)
	}
	if !strings.Contains(string(byName["20-connect.hcl"].Content), "enabled = true") {
		t.Fatalf("20-connect.hcl missing enabled = true")
	}
}

func TestValidateCustomHCLRejectsManagedBlocks(t *testing.T) {
	if err := ValidateCustomHCL("90.hcl", `limits { http_max_conns_per_client = 200 }`); err != nil {
		t.Fatalf("expected valid custom HCL, got %v", err)
	}
	for _, bad := range []string{
		`tls { defaults { verify_incoming = false } }`,
		`acl { enabled = false }`,
		`ports { https = 9999 }`,
		`datacenter = "other"`,
		`connect { enabled = false }`,
	} {
		if err := ValidateCustomHCL("90.hcl", bad); err == nil {
			t.Fatalf("expected error for %s", bad)
		}
	}
}

func TestDNSForwardScripts(t *testing.T) {
	fwd := DNSForwardScript(8600)
	for _, want := range []string{
		"/etc/systemd/resolved.conf.d/90-nomad-deck-consul.conf",
		"DNS=127.0.0.1:8600",
		"Domains=~consul",
		"/etc/dnsmasq.d/90-nomad-deck-consul.conf",
		"server=/consul/127.0.0.1#8600",
	} {
		if !strings.Contains(fwd, want) {
			t.Fatalf("DNSForwardScript missing %q", want)
		}
	}
	rm := DNSRemoveScript()
	if !strings.Contains(rm, ResolvedDropIn) || !strings.Contains(rm, DnsmasqDropIn) {
		t.Fatalf("DNSRemoveScript missing drop-in paths")
	}
}

func TestAPIClientKVAndIntentions(t *testing.T) {
	var putBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Consul-Token") != "tok-1" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/kv/app/config" && r.URL.RawQuery == "":
			val := base64.StdEncoding.EncodeToString([]byte("hello=world"))
			_ = json.NewEncoder(w).Encode([]map[string]any{{"Key": "app/config", "Value": val, "ModifyIndex": 3}})
		case r.Method == http.MethodPut && r.URL.Path == "/v1/kv/app/config":
			buf := make([]byte, 64)
			n, _ := r.Body.Read(buf)
			putBody = string(buf[:n])
			_, _ = w.Write([]byte("true"))
		case r.Method == http.MethodGet && r.URL.Path == "/v1/connect/intentions":
			_ = json.NewEncoder(w).Encode([]Intention{{SourceName: "web", DestinationName: "api", Action: "allow"}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c, err := NewClient(srv.URL, "", "tok-1", nil, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.KVPut(context.Background(), "app/config", []byte("hello=world"), 0); err != nil {
		t.Fatal(err)
	}
	if putBody != "hello=world" {
		t.Fatalf("KVPut body = %q", putBody)
	}
	e, err := c.KVGet(context.Background(), "app/config")
	if err != nil || e.Value != "hello=world" {
		t.Fatalf("KVGet = %+v, err=%v", e, err)
	}
	ints, err := c.ListIntentions(context.Background())
	if err != nil || len(ints) != 1 || ints[0].DestinationName != "api" {
		t.Fatalf("ListIntentions = %+v, err=%v", ints, err)
	}
}

func TestCreateConsulClusterAndDriverStatus(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "c.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	kr, _ := crypto.NewKeyringForTest(make([]byte, 32))
	now := d.Now()
	_ = db.InsertSSHKey(ctx, d.Writer, &db.SSHKey{
		ID: "k1", Name: "default", Algorithm: "ed25519", PublicKey: "p",
		PrivateKeyEncrypted: "ct", Fingerprint: "fp", IsDefault: true, CreatedAt: now, UpdatedAt: now,
	})
	_ = db.InsertNode(ctx, d.Writer, &db.Node{
		ID: "n1", Name: "node-1", Host: "10.0.0.1", SSHPort: 22, SSHUser: "root", SSHKeyID: "k1", CreatedAt: now, UpdatedAt: now,
	})
	svc := &Service{DB: d, Keys: kr, Audit: &audit.Recorder{DB: d}}
	cl, err := svc.CreateCluster(ctx, audit.Actor{Name: "admin"}, CreateInput{
		Name: "consul-prod", Mode: "single", Datacenter: "dc1",
		Nodes: []MemberInput{{NodeID: "n1", Role: RoleServer}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if cl.Type != "consul" || !cl.TLSEnabled || cl.CACertPEM == "" || cl.GossipKeyEncrypted == "" {
		t.Fatalf("unexpected cluster: %+v", cl)
	}
	drv := svc.Driver()
	st, err := drv.Status(ctx, cl.ID)
	if err != nil {
		t.Fatal(err)
	}
	sr, ok := st.(*StatusReport)
	if !ok || len(sr.Members) != 1 {
		t.Fatalf("unexpected status: %#v", st)
	}
	if err := drv.DeleteUndeployed(ctx, audit.Actor{Name: "admin"}, cl.ID); err != nil {
		t.Fatal(err)
	}
}

func TestInstanceStatusUsesWorstNodeOrServiceCheck(t *testing.T) {
	cases := []struct {
		checks []HealthCheck
		want   string
	}{
		{nil, "passing"},
		{[]HealthCheck{{Status: "passing"}}, "passing"},
		{[]HealthCheck{{Status: "passing"}, {Status: "warning"}}, "warning"},
		{[]HealthCheck{{Status: "warning"}, {Status: "critical"}}, "critical"},
		{[]HealthCheck{{Status: "maintenance"}}, "critical"},
	}
	for _, c := range cases {
		if got := instanceStatus(c.checks); got != c.want {
			t.Fatalf("instanceStatus(%v) = %q, want %q", c.checks, got, c.want)
		}
	}
}

// The state endpoint marks voters in the top-level Voters list; its server
// entries carry Status and NodeStatus, not the Voter/Leader flags of
// /operator/autopilot/health.
func TestAutopilotStateHealthyVoters(t *testing.T) {
	const body = `{
  "Healthy": false, "FailureTolerance": 0, "Leader": "a",
  "Voters": ["a", "b", "c"],
  "Servers": {
    "a": {"ID": "a", "Name": "n1", "NodeStatus": "alive", "Healthy": true, "Status": "leader"},
    "b": {"ID": "b", "Name": "n2", "NodeStatus": "alive", "Healthy": true, "Status": "voter"},
    "c": {"ID": "c", "Name": "n3", "NodeStatus": "failed", "Healthy": false, "Status": "voter"},
    "d": {"ID": "d", "Name": "n4", "NodeStatus": "alive", "Healthy": true, "Status": "non-voter"}
  }
}`
	var ap AutopilotState
	if err := json.Unmarshal([]byte(body), &ap); err != nil {
		t.Fatal(err)
	}
	if got := ap.HealthyVoters(); got != 2 {
		t.Fatalf("HealthyVoters = %d, want 2 (leader and healthy voter, not the non-voter)", got)
	}
	if ap.Servers["c"].NodeStatus != "failed" {
		t.Fatalf("NodeStatus not decoded: %+v", ap.Servers["c"])
	}
}
