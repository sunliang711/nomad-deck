package jobs

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"flag"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

// The golden files pin the full output (messages, check order and fix
// actions) of the preflight and Vault requirement analysis, so a refactor
// of either cannot change what the user sees without updating them.
var updateGolden = flag.Bool("update-golden", false, "rewrite testdata/*.golden.json")

func checkGolden(t *testing.T, name string, got any) {
	t.Helper()
	b, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	b = append(b, '\n')
	path := filepath.Join("testdata", name)
	if *updateGolden {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s (run with -update-golden): %v", path, err)
	}
	if !bytes.Equal(want, b) {
		t.Fatalf("%s differs from the output; run with -update-golden after checking the change.\n%s", path, firstDiff(string(want), string(b)))
	}
}

func firstDiff(want, got string) string {
	wl, gl := strings.Split(want, "\n"), strings.Split(got, "\n")
	for i := 0; i < len(wl) || i < len(gl); i++ {
		var w, g string
		if i < len(wl) {
			w = wl[i]
		}
		if i < len(gl) {
			g = gl[i]
		}
		if w != g {
			return "line " + itoa(i+1) + ":\n- " + w + "\n+ " + g
		}
	}
	return ""
}

// fakeNomad serves the endpoints the preflight reads.
type fakeNomad struct {
	namespaces  string
	pools       string
	nodes       string
	nodesStatus int
	details     map[string]string
	allocs      map[string]string
}

func (f *fakeNomad) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	p := strings.TrimPrefix(r.URL.Path, "/v1/")
	switch {
	case p == "namespaces":
		_, _ = w.Write([]byte(orDefault(f.namespaces, `[{"Name":"default"}]`)))
	case p == "node/pools":
		_, _ = w.Write([]byte(orDefault(f.pools, `[{"Name":"default"}]`)))
	case p == "nodes":
		if f.nodesStatus != 0 {
			w.WriteHeader(f.nodesStatus)
			return
		}
		_, _ = w.Write([]byte(orDefault(f.nodes, `[]`)))
	case strings.HasPrefix(p, "node/") && strings.HasSuffix(p, "/allocations"):
		id := strings.TrimSuffix(strings.TrimPrefix(p, "node/"), "/allocations")
		if a, ok := f.allocs[id]; ok {
			_, _ = w.Write([]byte(a))
			return
		}
		_, _ = w.Write([]byte(`[]`))
	case strings.HasPrefix(p, "node/"):
		id := strings.TrimPrefix(p, "node/")
		if d, ok := f.details[id]; ok {
			_, _ = w.Write([]byte(d))
			return
		}
		_, _ = w.Write([]byte(`{"ID":"` + id + `"}`))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

type goldenMember struct {
	host, name, clientID, role, config string
}

func goldenDB(t *testing.T, tls bool, clusterConfig string, members []goldenMember) *db.DB {
	t.Helper()
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	now := time.Now()
	c := &db.Cluster{ID: "c", Name: "dev", Type: "nomad", Mode: "cluster", Region: "global", Datacenter: "dc1", TLSEnabled: tls,
		ConfigJSON: orDefault(clusterConfig, `{}`), InitState: db.InitInitialized, CreatedAt: now, UpdatedAt: now}
	err = d.WithTx(ctx, func(tx *sql.Tx) error {
		if err := db.InsertCluster(ctx, tx, c); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
			VALUES ('k', 'k', 'ed25519', 'x', 'x', 'x', 1, ?, ?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
			return err
		}
		for _, m := range members {
			if _, err := tx.Exec(`INSERT INTO nodes (id, name, host, ssh_user, ssh_key_id, created_at, updated_at) VALUES (?, ?, '127.0.0.1', 'root', 'k', ?, ?)`,
				m.host, m.host, db.FormatTime(now), db.FormatTime(now)); err != nil {
				return err
			}
			cfg := map[string]any{"node_name": m.name}
			if m.clientID != "" {
				cfg["client_node_id"] = m.clientID
			}
			if m.config != "" {
				var extra map[string]any
				if err := json.Unmarshal([]byte(m.config), &extra); err != nil {
					return err
				}
				for k, v := range extra {
					cfg[k] = v
				}
			}
			b, _ := json.Marshal(cfg)
			if err := db.InsertClusterNode(ctx, tx, &db.ClusterNode{ID: db.NewID(), ClusterID: c.ID, ClusterType: "nomad", NodeID: m.host,
				Role: orDefault(m.role, nomad.RoleClient), AdvertiseAddr: "127.0.0.1", InstallState: "installed",
				NodeConfigJSON: string(b), CreatedAt: now, UpdatedAt: now}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

type preflightGolden struct {
	Name   string           `json:"name"`
	Issues []string         `json:"issues"`
	Checks []PreflightCheck `json:"checks"`
}

const (
	nodeExec   = `{"ID":"n-1","Name":"c1","Datacenter":"dc1","NodePool":"default","Status":"ready","SchedulingEligibility":"eligible","Drivers":{"exec":{"Detected":true,"Healthy":true}}}`
	nodeDocker = `{"ID":"n-1","Name":"c1","Datacenter":"dc1","NodePool":"default","Status":"ready","SchedulingEligibility":"eligible","Drivers":{"docker":{"Detected":true,"Healthy":true},"exec":{"Detected":true,"Healthy":true}}}`
	nodeRaw2   = `{"ID":"n-2","Name":"c2","Datacenter":"dc1","NodePool":"default","Status":"ready","SchedulingEligibility":"eligible","Drivers":{"raw_exec":{"Detected":true,"Healthy":true},"exec":{"Detected":true,"Healthy":true}}}`
)

func group(name string, extra map[string]any, tasks ...map[string]any) map[string]any {
	g := map[string]any{"Name": name}
	ts := make([]any, 0, len(tasks))
	for _, t := range tasks {
		ts = append(ts, t)
	}
	g["Tasks"] = ts
	for k, v := range extra {
		g[k] = v
	}
	return g
}

func task(name, driver string, cfg map[string]any) map[string]any {
	t := map[string]any{"Name": name, "Driver": driver}
	if cfg != nil {
		t["Config"] = cfg
	}
	return t
}

func job(id string, groups ...map[string]any) Job {
	gs := make([]any, 0, len(groups))
	for _, g := range groups {
		gs = append(gs, g)
	}
	return Job{"ID": id, "Namespace": "default", "Datacenters": []any{"dc1"}, "TaskGroups": gs}
}

func ports(vals ...int) map[string]any {
	rps := make([]any, 0, len(vals))
	for _, v := range vals {
		rps = append(rps, map[string]any{"Label": "p" + itoa(v), "Value": float64(v)})
	}
	return map[string]any{"Networks": []any{map[string]any{"ReservedPorts": rps}}}
}

func TestPreflightGolden(t *testing.T) {
	ctx := context.Background()
	appliedConsul := &ConsulIntegrationRef{ID: "ci", Name: "nc", Status: "applied", NomadSideEnabled: true, TargetClusterID: "cc",
		TargetClusterName: "consul", ConsulTLSEnabled: true, ConnectEnabled: true, IntentionsQueried: true,
		ColocatedHostIDs: map[string]bool{"h1": true}}
	appliedVault := []VaultIntegrationRef{{ID: "vi", Name: "nv", Status: "applied", NomadSideEnabled: true, TargetClusterID: "vc",
		TargetClusterName: "vault", VaultTLSEnabled: true}}
	vaultJobTask := map[string]any{"Name": "app", "Driver": "exec", "Vault": map[string]any{"Role": "demo"},
		"Templates": []any{map[string]any{"DestPath": "secrets/app.env",
			"EmbeddedTmpl": `{{ with secret "secret/data/apps/demo" }}MSG={{ .Data.data.message }}{{ end }}`}}}
	connectGroup := group("api", map[string]any{
		"Networks": []any{map[string]any{"Mode": "bridge"}},
		"Services": []any{map[string]any{"Name": "api", "Connect": map[string]any{"SidecarService": map[string]any{}}}},
	}, task("api", "docker", nil))
	bridgeGroup := group("web", map[string]any{"Networks": []any{map[string]any{"Mode": "bridge"}}}, task("web", "exec", nil))
	caBinds := task("nginx", "docker", map[string]any{"volumes": []any{
		"/opt/nomad-deck/nomad/etc/nomad.d/tls/vault-ca.crt:/etc/ssl/vault-ca.crt:ro",
		"/opt/nomad-deck/nomad/etc/nomad.d/tls/consul-ca.crt:/etc/ssl/consul-ca.crt:ro",
		"/opt/nomad-deck/nomad/etc/nomad.d/tls/ca.pem:/etc/ssl/nomad-ca.pem:ro",
	}})
	dockerVolsOn := `{"ID":"n-1","Drivers":{"docker":{"Detected":true,"Healthy":true,"Attributes":{"driver.docker.volumes.enabled":"true"}}}}`

	type scenario struct {
		name    string
		nomad   fakeNomad
		job     Job
		db      func(t *testing.T) *db.DB
		vault   []VaultIntegrationRef
		vaultOn bool
		consul  *ConsulIntegrationRef
		consOn  bool
	}
	members2 := []goldenMember{{host: "h1", name: "c1", clientID: "n-1"}, {host: "h2", name: "c2"}}
	scenarios := []scenario{
		{name: "stopped", nomad: fakeNomad{nodes: `[` + nodeExec + `]`}, job: func() Job {
			j := job("s", group("g", nil, task("t", "docker", nil)))
			j["Stop"] = true
			return j
		}()},
		{name: "namespace_and_pool_missing", nomad: fakeNomad{nodes: `[` + nodeExec + `]`, pools: `[{"Name":"default"},{"Name":"all"}]`},
			job: func() Job {
				j := job("np", group("g", nil, task("t", "exec", nil)))
				j["Namespace"], j["NodePool"] = "missing-ns", "gpu"
				return j
			}()},
		{name: "nodes_unreadable", nomad: fakeNomad{nodesStatus: 500}, job: job("x", group("g", nil, task("t", "exec", nil)))},
		{name: "no_client_nodes", job: job("x", group("g", nil, task("t", "exec", nil)))},
		{name: "all_ineligible", nomad: fakeNomad{nodes: `[` + strings.Replace(nodeExec, `"Status":"ready"`, `"Status":"ready","Drain":true`, 1) + `]`},
			job: job("x", group("g", nil, task("t", "exec", nil)))},
		{name: "datacenter_out_of_scope", nomad: fakeNomad{nodes: `[` + nodeExec + `]`}, job: func() Job {
			j := job("x", group("g", nil, task("t", "exec", nil)))
			j["Datacenters"] = []any{"dc9"}
			return j
		}()},
		{name: "drivers_missing", nomad: fakeNomad{nodes: `[` + nodeExec + `]`},
			job: job("d", group("g", nil, task("web", "docker", nil), task("sh", "raw_exec", nil), task("jar", "java", nil), task("ok", "exec", nil)))},
		{name: "drivers_unhealthy", nomad: fakeNomad{nodes: `[{"ID":"n-1","Name":"c1","Datacenter":"dc1","NodePool":"default","Status":"ready","SchedulingEligibility":"eligible","Drivers":{"docker":{"Detected":true,"Healthy":false},"java":{"Detected":true,"Healthy":false}}}]`},
			job: job("d", group("g", nil, task("web", "docker", nil), task("jar", "java", nil)))},
		{name: "cross_node_mismatch", nomad: fakeNomad{nodes: `[` + nodeDocker + `,` + nodeRaw2 + `]`,
			details: map[string]string{"n-2": `{"ID":"n-2","HostVolumes":{"pgdata":{}}}`}},
			job: job("db", group("db", map[string]any{"Volumes": map[string]any{"data": map[string]any{"Type": "host", "Source": "pgdata"}, "x": map[string]any{"Type": "csi", "Source": "c"}}},
				task("pg", "docker", nil)))},
		{name: "host_volume_ready_and_missing", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`,
			details: map[string]string{"n-1": `{"ID":"n-1","HostVolumes":{"pgdata":{}}}`}},
			job: job("db", group("db", map[string]any{"Volumes": map[string]any{
				"a": map[string]any{"Type": "host", "Source": "pgdata"}, "b": map[string]any{"Type": "host", "Source": "logs"}}},
				task("pg", "exec", nil)))},
		{name: "static_ports", nomad: fakeNomad{nodes: `[` + nodeDocker + `,` + strings.Replace(nodeDocker, `"n-1","Name":"c1"`, `"n-2","Name":"c2"`, 1) + `]`,
			allocs: map[string]string{
				"n-1": `[{"JobID":"caddy","Namespace":"default","ClientStatus":"running","DesiredStatus":"run","AllocatedResources":{"Shared":{"Ports":[{"Value":80},{"Value":443}]}}},{"JobID":"old","ClientStatus":"complete","AllocatedResources":{"Shared":{"Ports":[{"Value":8080}]}}}]`,
				"n-2": `[{"JobID":"edge","Namespace":"default","ClientStatus":"pending","DesiredStatus":"run","AllocatedResources":{"Shared":{"Ports":[{"Value":80}]}}},{"JobID":"gone","ClientStatus":"running","DesiredStatus":"stop","AllocatedResources":{"Shared":{"Ports":[{"Value":9000}]}}}]`,
			}},
			job: job("gw", group("gateway", ports(443, 80), task("nginx", "docker", nil)), group("api", ports(9000, 8080), task("api", "docker", nil)),
				group("tls", ports(443), task("t", "docker", nil)))},
		{name: "static_ports_same_job", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`,
			allocs: map[string]string{"n-1": `[{"JobID":"caddy","Namespace":"default","ClientStatus":"running","DesiredStatus":"run","AllocatedResources":{"Shared":{"Ports":[{"Value":80}]}}}]`}},
			job: job("caddy", group("gateway", ports(80), task("caddy", "docker", nil)))},
		{name: "docker_volumes_disabled", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`,
			details: map[string]string{"n-1": `{"ID":"n-1","Attributes":{"driver.docker.volumes.enabled":"false"}}`}},
			job: job("v", group("binds", nil, task("a", "docker", map[string]any{"volumes": []any{"/srv/data:/data"}})),
				group("named", nil, task("b", "docker", map[string]any{"mounts": []any{map[string]any{"type": "volume", "source": "pgdata", "target": "/d"}}})),
				group("plain", nil, task("c", "docker", map[string]any{"volume_driver": "local", "volumes": []any{"vol:/x"}, "mount": []any{map[string]any{"type": "bind", "source": "/etc/x"}, map[string]any{"target": "/anon"}}}))),
		},
		{name: "docker_volumes_enabled", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`, details: map[string]string{"n-1": dockerVolsOn}},
			job: job("v", group("binds", nil, task("a", "docker", map[string]any{"volumes": []any{"/srv/data:/data"}})),
				group("named", nil, task("b", "docker", map[string]any{"mounts": []any{map[string]any{"type": "volume", "source": "pgdata"}}})))},
		{name: "ca_mounts_without_integrations", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`, details: map[string]string{"n-1": dockerVolsOn}},
			job: job("ca", group("g", nil, caBinds)), vaultOn: true, consOn: true,
			db: func(t *testing.T) *db.DB { return goldenDB(t, false, "", nil) }},
		{name: "ca_mounts_with_integrations", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`, details: map[string]string{"n-1": dockerVolsOn}},
			job: job("ca", group("g", nil, caBinds)), vault: appliedVault, vaultOn: true, consul: appliedConsul, consOn: true,
			db: func(t *testing.T) *db.DB { return goldenDB(t, true, "", nil) }},
		{name: "ca_mounts_no_inspectors", nomad: fakeNomad{nodes: `[` + nodeDocker + `]`, details: map[string]string{"n-1": dockerVolsOn}},
			job: job("ca", group("g", nil, caBinds)),
			db:  func(t *testing.T) *db.DB { return goldenDB(t, false, "", nil) }},
		{name: "bridge_cni_disabled", nomad: fakeNomad{nodes: `[` + nodeExec + `]`}, job: job("b", bridgeGroup),
			db: func(t *testing.T) *db.DB { return goldenDB(t, false, `{"client_defaults":{"cni":false}}`, members2) }},
		{name: "bridge_cni_inherited", nomad: fakeNomad{nodes: `[` + nodeExec + `]`}, job: job("b", bridgeGroup),
			db: func(t *testing.T) *db.DB { return goldenDB(t, false, `{"client_defaults":{"cni":true}}`, members2) }},
		{name: "bridge_cni_by_member_name", nomad: fakeNomad{nodes: `[` + strings.Replace(nodeExec, `"n-1","Name":"c1"`, `"n-7","Name":"c2"`, 1) + `]`},
			job: job("b", bridgeGroup),
			db: func(t *testing.T) *db.DB {
				return goldenDB(t, false, `{"client_defaults":{"cni":false}}`, []goldenMember{{host: "h2", name: "c2", config: `{"overrides":["cni"],"cni":true}`}, {host: "h3", name: "s1", role: nomad.RoleServer}})
			}},
		{name: "connect_colocated", nomad: fakeNomad{nodes: `[` + nodeDocker + `,` + strings.Replace(nodeDocker, `"n-1","Name":"c1"`, `"n-2","Name":"c2"`, 1) + `]`},
			job: job("c", connectGroup), consul: appliedConsul, consOn: true,
			db: func(t *testing.T) *db.DB { return goldenDB(t, false, `{"client_defaults":{"cni":true}}`, members2) }},
		{name: "connect_not_colocated", nomad: fakeNomad{nodes: `[` + strings.Replace(nodeDocker, `"n-1","Name":"c1"`, `"n-2","Name":"c2"`, 1) + `]`},
			job: job("c", connectGroup), consul: appliedConsul, consOn: true,
			db: func(t *testing.T) *db.DB { return goldenDB(t, false, `{"client_defaults":{"cni":true}}`, members2) }},
		{name: "connect_split_requirements", nomad: fakeNomad{nodes: `[` + nodeDocker + `,` + strings.Replace(nodeDocker, `"n-1","Name":"c1"`, `"n-2","Name":"c2"`, 1) + `]`},
			job: job("c", connectGroup), consul: appliedConsul, consOn: true,
			db: func(t *testing.T) *db.DB {
				return goldenDB(t, false, `{"client_defaults":{"cni":false}}`, []goldenMember{{host: "h1", name: "c1", clientID: "n-1"}, {host: "h2", name: "c2", config: `{"overrides":["cni"],"cni":true}`}})
			}},
		{name: "docker_volumes_from_members", nomad: fakeNomad{nodes: `[` + nodeDocker + `,` + strings.Replace(nodeDocker, `"n-1","Name":"c1"`, `"n-2","Name":"c2"`, 1) + `]`},
			job: job("v", group("named", nil, task("b", "docker", map[string]any{"mounts": []any{map[string]any{"type": "volume", "source": "pgdata"}}}))),
			db: func(t *testing.T) *db.DB {
				return goldenDB(t, false, `{"client_defaults":{"docker":{"volumes":false}}}`, []goldenMember{{host: "h1", name: "c1", clientID: "n-1"}, {host: "h2", name: "c2", config: `{"overrides":["docker"],"docker":{"volumes":true}}`}})
			}},
		{name: "vault_blocking_with_scheduling", nomad: fakeNomad{nodes: `[` + nodeExec + `]`},
			job: job("vj", group("g", nil, vaultJobTask, task("web", "docker", nil))), vaultOn: true, consOn: true},
		{name: "vault_blocking_without_nodes", job: job("vj", group("g", nil, vaultJobTask)), vaultOn: true},
	}

	var out []preflightGolden
	for _, sc := range scenarios {
		srv := httptest.NewServer(&sc.nomad)
		c, err := nomad.NewClient(srv.URL, "", "", nil, 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{}
		if sc.db != nil {
			s.DB = sc.db(t)
		}
		if sc.vaultOn {
			igs := sc.vault
			s.VaultInspector = func(context.Context, string) ([]VaultIntegrationRef, KVSecretChecker) { return igs, nil }
		}
		if sc.consOn {
			ref := sc.consul
			s.ConsulInspector = func(context.Context, string) (*ConsulIntegrationRef, map[string]bool) { return ref, nil }
		}
		issues, checks := s.PreflightDetailed(ctx, c, "c", sc.job)
		srv.Close()
		out = append(out, preflightGolden{Name: sc.name, Issues: issues, Checks: checks})
	}
	checkGolden(t, "preflight.golden.json", out)
}

type analyzeGolden struct {
	Name   string              `json:"name"`
	Report JobValidationReport `json:"report"`
	KVRead []string            `json:"kv_reads,omitempty"`
}

func TestAnalyzeJobRequirementsGolden(t *testing.T) {
	tpl := func(dest, body string) map[string]any { return map[string]any{"DestPath": dest, "EmbeddedTmpl": body} }
	vtask := func(name, role string, tpls ...map[string]any) map[string]any {
		t := map[string]any{"Name": name, "Driver": "docker"}
		if role != "-" {
			t["Vault"] = map[string]any{"Role": role}
		}
		ts := make([]any, 0, len(tpls))
		for _, x := range tpls {
			ts = append(ts, x)
		}
		t["Templates"] = ts
		return t
	}
	read := func(path, fields string) string {
		return `{{ with secret "` + path + `" }}` + fields + `{{ end }}`
	}
	ready := VaultIntegrationRef{ID: "vi", Name: "nv", Status: "applied", NomadSideEnabled: true, TargetClusterID: "vc", TargetClusterName: "vault",
		KVMountsQueried: true, KVMounts: []string{"secret/", "kv"},
		Roles: []VaultRoleRef{
			{ID: "r1", RoleName: "demo", PolicyName: "p-demo", Status: "applied", BoundNamespace: "default", PolicyMode: "explicit", SecretPaths: []string{"secret/apps/demo"}, TokenPeriod: "1h"},
			{ID: "r2", RoleName: "draft", PolicyName: "p-draft", Status: "draft", BoundNamespace: "prod", SecretPaths: []string{"secret/apps/x"}},
			{ID: "r3", RoleName: "writer", PolicyName: "p-w", Status: "applied", PolicyMode: "explicit", SecretPaths: []string{"secret/certs/*"}, CustomPolicyHCL: `path "secret/data/certs/*" { capabilities = ["read"] }`},
			{ID: "r4", RoleName: "tmpl", PolicyName: "p-t", Status: "applied", PolicyMode: "templated", SecretPaths: []string{"kv"}},
		}}
	kv := map[string]map[string]bool{
		"secret/apps/demo":  {"message": true},
		"secret/apps/other": {"a": true},
		"kv/team/app":       {},
	}
	var reads []string
	checker := func(vaultID, mount, path string) (map[string]bool, bool, error) {
		reads = append(reads, vaultID+":"+mount+"/"+path)
		if mount == "kv" && path == "broken" {
			return nil, false, errFake
		}
		keys, ok := kv[mount+"/"+path]
		return keys, ok, nil
	}
	allPaths := Job{"Namespace": "default", "TaskGroups": []any{map[string]any{"Name": "g", "Tasks": []any{
		vtask("ok", "demo", tpl("secrets/a.env", read("secret/data/apps/demo", "{{ .Data.data.message }} {{ or .Data.data.opt \"x\" }}"))),
		vtask("missing-key", "demo", tpl("secrets/b.env", read("secret/data/apps/demo", "{{ .Data.data.absent }}"))),
		vtask("uncovered", "demo", tpl("secrets/c.env", read("secret/data/apps/other", "{{ .Data.data.a }}"))),
		vtask("no-secret", "demo", tpl("secrets/d.env", read("secret/data/apps/none", "{{ .Data.data.k }}"))),
		vtask("no-mount", "demo", tpl("secrets/e.env", read("unmounted/data/x", "{{ .Data.data.k }}"))),
		vtask("no-data", "demo", tpl("secrets/f.env", read("secret/apps/demo", "{{ .Data.data.message }}"))),
		vtask("draft-role", "draft", tpl("secrets/g.env", read("secret/data/apps/x", "{{ .Data.data.k }}"))),
		vtask("ghost-role", "ghost", tpl("secrets/h.env", read("kv/data/team/app", "{{ .Data.data.k }}"))),
		vtask("broken-kv", "tmpl", tpl("secrets/i.env", read("kv/data/broken", "{{ .Data.data.k }}"))),
		vtask("no-vault-block", "-", tpl("secrets/j.env", "# {{ with secret \"secret/data/ignored\" }}{{ end }}\n"+read("secret/data/apps/demo", "{{ .Data.data.message }}"))),
		vtask("writer", "writer",
			tpl("local/push.sh", "VAULT_KV_PATH={{ or .Data.data.kv_path \"secret/data/certs/site\" }}\ncurl -X POST -H \"X-Vault-Token: $VAULT_TOKEN\" $VAULT_ADDR/v1/$VAULT_KV_PATH"),
			tpl("secrets/cert.pem", read("secret/data/certs/site", "{{ .Data.data.cert }}"))),
		vtask("gateway", "-", tpl("local/nginx.conf", "ssl_certificate /secrets/cert.pem;")),
		vtask("traefik", "-", tpl("local/traefik.yml", "providers:\n  nomad:\n    endpoint:\n      address: http://127.0.0.1:4646\n      tls:\n        ca: /etc/ssl/nomad-ca.pem\n")),
	}}}}

	cases := []struct {
		name string
		j    Job
		igs  []VaultIntegrationRef
		kv   bool
		acl  bool
		ns   string
	}{
		{name: "nil_job"},
		{name: "no_integration", j: allPaths},
		{name: "not_applied", j: allPaths, igs: []VaultIntegrationRef{{ID: "d", Name: "draft-ig", Status: "draft", Roles: ready.Roles}}},
		{name: "drifted", j: allPaths, igs: []VaultIntegrationRef{func() VaultIntegrationRef { r := ready; r.ConfigDrifted = true; return r }()}, kv: true},
		{name: "drifted_with_reasons", j: allPaths, igs: []VaultIntegrationRef{func() VaultIntegrationRef {
			r := ready
			r.ConfigDrifted, r.DriftReasons = true, []string{"CA 变更", "地址变更"}
			return r
		}()}, kv: true},
		{name: "ready_with_kv", j: allPaths, igs: []VaultIntegrationRef{{ID: "x", Name: "other", Status: "draft"}, ready}, kv: true, acl: true},
		{name: "ready_without_kv_checker", j: allPaths, igs: []VaultIntegrationRef{ready}},
		{name: "ready_mounts_not_queried", j: allPaths, igs: []VaultIntegrationRef{func() VaultIntegrationRef { r := ready; r.KVMountsQueried = false; return r }()}, kv: true},
		{name: "fallback_namespace", j: func() Job {
			j := Job{"TaskGroups": allPaths["TaskGroups"]}
			return j
		}(), igs: []VaultIntegrationRef{ready}, kv: true, ns: "prod"},
		{name: "no_target_cluster", j: allPaths, igs: []VaultIntegrationRef{func() VaultIntegrationRef { r := ready; r.TargetClusterID = ""; return r }()}},
	}
	var out []analyzeGolden
	for _, tc := range cases {
		reads = nil
		var chk KVSecretChecker
		if tc.kv {
			chk = checker
		}
		rep := AnalyzeJobRequirements(tc.j, tc.igs, tc.ns, chk, tc.acl)
		out = append(out, analyzeGolden{Name: tc.name, Report: rep, KVRead: append([]string(nil), reads...)})
	}
	checkGolden(t, "analyze_vault.golden.json", out)
}

var errFake = &fakeErr{}

type fakeErr struct{}

func (*fakeErr) Error() string { return "vault sealed" }
