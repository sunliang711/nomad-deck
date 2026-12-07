package nomad

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func boolPtr(v bool) *bool { return &v }

func sampleConfig(role string) NodeConfig {
	return NodeConfig{Region: "global", Datacenter: "dc1", NodeName: "n1", Role: role, Advertise: "10.0.0.11",
		HTTPPort: 4646, RPCPort: 4647, SerfPort: 4648, Generation: 3, Servers: []string{"10.0.0.11", "10.0.0.12", "10.0.0.13"},
		BootstrapN: 3, GossipKey: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=", TLS: true, Telemetry: true,
		TelemetryOptions: TelemetrySettings{
			CollectionInterval:       "1s",
			DisableHostname:          boolPtr(false),
			PrometheusMetrics:        boolPtr(true),
			PublishAllocationMetrics: boolPtr(true),
			PublishNodeMetrics:       boolPtr(true),
		},
		JobGC:    "4h",
		UI:       UISettings{Label: "prod", LabelBG: "red"}, NodePool: "default", Meta: map[string]string{"rack": "r1"},
		HostVolumes: []HostVolume{{Name: "data", Path: "/srv/data"}},
		HostNetworks: []HostNetwork{
			{Name: "loopback", CIDR: "127.0.0.1/32"},
			{Name: "private", Interface: "lo0", ReservedPorts: "22,80-85"},
		},
		Docker: DockerDriver{
			AllowPrivileged: true,
			Volumes:         true,
			ImageGCDelay:    "100h",
			DanglingContainers: &DanglingContainersGC{
				Enabled:       true,
				DryRun:        false,
				Period:        "10m",
				CreationGrace: "10m",
			},
			ExtraLabels: []string{"job_name", "task_group_name", "task_name", "namespace", "node_name", "short_alloc_id"},
		},
		RawExec: true, Denylist: []string{"java"}, CNI: true, CPUTotal: 4000,
		NetworkInterface: "ens18", PreferredAddressFamily: "ipv4",
		ClusterCustomHCL: `leave_on_interrupt = true`,
		NodeCustomHCL: `client {
  network_interface                  = "lo"
  preferred_address_family           = "ipv4"
  bind_wildcard_default_host_network = false
}`,
		Extra: map[string]string{"60-vault.hcl": "# Managed by NomadDeck\nvault {\n  enabled = true\n}\n"}}
}

func TestRenderFiles(t *testing.T) {
	for _, role := range []string{RoleServer, RoleClient, RoleServerClient} {
		files, err := RenderFiles(sampleConfig(role))
		if err != nil {
			t.Fatal(role, err)
		}
		names := map[string]string{}
		for _, f := range files {
			names[f.Name] = string(f.Content)
			if !strings.HasPrefix(string(f.Content), ManagedMark) {
				t.Errorf("%s/%s lacks the managed marker", role, f.Name)
			}
		}
		base := names["10-base.hcl"]
		if IsServer(role) != strings.Contains(base, "server {") || IsClient(role) != strings.Contains(base, "client {") {
			t.Errorf("%s: wrong role blocks in base:\n%s", role, base)
		}
		if IsServer(role) && strings.Contains(base, `retry_join = ["10.0.0.11:4648"`) {
			t.Errorf("server joins itself")
		}
		if IsClient(role) {
			if !strings.Contains(base, `network_interface        = "ens18"`) || !strings.Contains(base, `preferred_address_family = "ipv4"`) {
				t.Errorf("%s: missing client network settings in base:\n%s", role, base)
			}
		} else if strings.Contains(base, "network_interface") || strings.Contains(base, "preferred_address_family") {
			t.Errorf("%s: server should not render client network settings:\n%s", role, base)
		}
		if _, ok := names["80-docker.hcl"]; ok != IsClient(role) {
			t.Errorf("%s: docker fragment presence wrong", role)
		}
		if IsClient(role) {
			if !strings.Contains(names["71-host-network-loopback.hcl"], `host_network "loopback"`) ||
				!strings.Contains(names["71-host-network-loopback.hcl"], `cidr           = "127.0.0.1/32"`) {
				t.Errorf("%s: missing loopback host_network:\n%s", role, names["71-host-network-loopback.hcl"])
			}
			dockerHCL := names["80-docker.hcl"]
			for _, want := range []string{"dangling_containers {", `period         = "10m"`, `creation_grace = "10m"`, `extra_labels = ["job_name"`} {
				if !strings.Contains(dockerHCL, want) {
					t.Errorf("%s: docker hcl missing %q:\n%s", role, want, dockerHCL)
				}
			}
		} else if _, ok := names["71-host-network-loopback.hcl"]; ok {
			t.Errorf("%s: server should not render host_network", role)
		}
		if !strings.Contains(names["40-telemetry.hcl"], `collection_interval        = "1s"`) ||
			!strings.Contains(names["40-telemetry.hcl"], `disable_hostname           = false`) {
			t.Errorf("%s: telemetry fragment mismatch:\n%s", role, names["40-telemetry.hcl"])
		}
		if _, ok := names["35-ui.hcl"]; !ok {
			t.Errorf("%s: ui fragment presence wrong", role)
		}
		if !strings.Contains(names["30-tls.hcl"], GenerationDir(3)+"/tls/agent.pem") ||
			!strings.Contains(names["30-tls.hcl"], "verify_https_client    = false") {
			t.Errorf("tls fragment: %s", names["30-tls.hcl"])
		}
		if !strings.Contains(names["90-cluster-custom.hcl"], "leave_on_interrupt = true") {
			t.Errorf("%s: missing cluster custom hcl: %s", role, names["90-cluster-custom.hcl"])
		}
		if !strings.Contains(names["95-node-custom.hcl"], `network_interface                  = "lo"`) {
			t.Errorf("%s: missing node custom hcl: %s", role, names["95-node-custom.hcl"])
		}
	}
	if RunUser(RoleServer) != "nomad" || RunUser(RoleClient) != "root" || RunUser(RoleServerClient) != "root" {
		t.Error("run user by role")
	}
	cniScript := CNIInstallScript("/tmp/cni.tgz")
	for _, want := range []string{ModulesLoadFile, SysctlFile, "br_netfilter", "net.bridge.bridge-nf-call-iptables = 1"} {
		if !strings.Contains(cniScript, want) {
			t.Errorf("CNIInstallScript missing %q", want)
		}
	}
}

func TestRenderUISettingsForAllRoles(t *testing.T) {
	for _, role := range []string{RoleServer, RoleClient, RoleServerClient} {
		for _, mode := range []struct {
			name     string
			disabled bool
			enabled  string
		}{
			{name: "enabled", enabled: "enabled = true"},
			{name: "disabled", disabled: true, enabled: "enabled = false"},
		} {
			t.Run(role+"/"+mode.name, func(t *testing.T) {
				cfg := sampleConfig(role)
				cfg.UI.Disabled = mode.disabled
				cfg.UI.VaultUIURL = "https://vault.example.com:8200/ui"
				files, err := RenderFiles(cfg)
				if err != nil {
					t.Fatal(err)
				}
				var ui string
				for _, f := range files {
					if f.Name == "35-ui.hcl" {
						ui = string(f.Content)
					}
				}
				// UI 开关、环境标签和 Vault 链接在所有角色上保持一致。
				for _, want := range []string{mode.enabled, `text = "prod"`, `background_color = "red"`, `ui_url = "https://vault.example.com:8200/ui"`} {
					if !strings.Contains(ui, want) {
						t.Errorf("UI config missing %q:\n%s", want, ui)
					}
				}
			})
		}
	}
}

func TestValidateCustomHCL(t *testing.T) {
	valid := []string{
		"",
		"   \n\t ",
		`client {
  network_interface                  = "lo"
  preferred_address_family           = "ipv4"
  bind_wildcard_default_host_network = false
}`,
		`leave_on_interrupt = true
limits {
  http_max_conns_per_client = 200
}`,
		`server {
  heartbeat_grace = "10s"
}`,
	}
	for _, src := range valid {
		if err := ValidateCustomHCL("95-node-custom.hcl", src); err != nil {
			t.Fatalf("expected valid custom HCL, got %v\n%s", err, src)
		}
	}

	invalid := []struct {
		name string
		src  string
	}{
		{"syntax", `client { network_interface = `},
		{"top_attr_data_dir", `data_dir = "/tmp/nomad"`},
		{"top_attr_bind_addr", `bind_addr = "127.0.0.1"`},
		{"top_block_tls", `tls { http = false }`},
		{"top_block_acl", `acl { enabled = false }`},
		{"top_block_ports", `ports { http = 4646 }`},
		{"top_block_advertise", `advertise { http = "127.0.0.1" }`},
		{"top_block_vault", `vault { enabled = true }`},
		{"server_encrypt", `server { encrypt = "abc" }`},
		{"server_bootstrap", `server { bootstrap_expect = 1 }`},
		{"server_join", `server { server_join { retry_join = ["127.0.0.1"] } }`},
		{"client_enabled", `client { enabled = false }`},
		{"client_join", `client { server_join { retry_join = ["127.0.0.1"] } }`},
		{"too_large", strings.Repeat("# a\n", (maxCustomHCLBytes/4)+10)},
	}
	for _, tc := range invalid {
		if err := ValidateCustomHCL("95-node-custom.hcl", tc.src); err == nil {
			t.Fatalf("case %s: expected error for custom HCL, got nil", tc.name)
		}
	}
}

// TestRenderedConfigValidates runs the real "nomad config validate" on the
// rendered fragments (TLS paths rewritten to a temp directory).
func TestRenderedConfigValidates(t *testing.T) {
	bin, err := exec.LookPath("nomad")
	if err != nil || testing.Short() {
		t.Skip("nomad binary not available")
	}
	for _, role := range []string{RoleServer, RoleClient, RoleServerClient} {
		dir := t.TempDir()
		files, err := RenderFiles(sampleConfig(role))
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range files {
			c := strings.ReplaceAll(string(f.Content), GenerationDir(3), dir)
			c = strings.ReplaceAll(c, DataDir, filepath.Join(dir, "data"))
			if err := os.WriteFile(filepath.Join(dir, f.Name), []byte(c), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		out, err := exec.Command(bin, "config", "validate", dir).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: nomad config validate: %v\n%s", role, err, out)
		}
	}
}

func TestRenderBaseClusterAdvertise(t *testing.T) {
	c := sampleConfig(RoleServerClient)
	c.Advertise, c.ClusterAdvertise = "aliyun.example.com", "172.26.159.151"
	c.Servers, c.BootstrapN = []string{"172.26.159.151"}, 1
	out := RenderBase(c)
	for _, want := range []string{`http = "aliyun.example.com:4646"`, `rpc  = "172.26.159.151:4647"`, `serf = "172.26.159.151:4648"`,
		`retry_join = ["172.26.159.151:4647"]`} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in\n%s", want, out)
		}
	}
	// The only server is the node itself: no server_join to itself.
	if strings.Contains(out, `retry_join = ["172.26.159.151:4648"]`) {
		t.Errorf("server must not join itself:\n%s", out)
	}
	c.ClusterAdvertise = ""
	if out := RenderBase(c); !strings.Contains(out, `rpc  = "aliyun.example.com:4647"`) {
		t.Errorf("empty ClusterAdvertise must fall back to Advertise:\n%s", out)
	}
}
