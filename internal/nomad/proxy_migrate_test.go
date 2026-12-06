package nomad

import (
	"bytes"
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
)

func TestMigrateProxyScopesKeepsEffectiveProxies(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	keys, _ := crypto.NewKeyringForTest(bytes.Repeat([]byte{5}, 32))
	pm := &netx.Manager{DB: d, Keys: keys}
	svc := &Service{DB: d, Proxy: pm, Keys: keys}

	sysPW := "sys-pw"
	clusterPW, err := keys.EncryptString("cluster-pw", db.ClusterPullProxyAAD("c1"))
	if err != nil {
		t.Fatal(err)
	}
	now := d.NowString()
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		if err := pm.Save(ctx, tx, &netx.ProxyConfig{Type: "http", Host: "10.0.0.2", Port: 3128, Username: "sys"}, &sysPW); err != nil {
			return err
		}
		for k, v := range map[string]bool{netx.SettingUseForDockerPull: true, netx.SettingUseForNomadArtifact: false, netx.SettingUseForPkgManager: true} {
			if err := db.PutSettingJSON(ctx, tx, k, v, now); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
			VALUES ('k1', 'k', 'ed25519', 'pub', 'priv', 'fp', 1, ?, ?)`, now, now); err != nil {
			return err
		}
		for _, n := range []*db.Node{
			{ID: "n1", Name: "n1", Host: "10.1.0.1"},
			{ID: "n2", Name: "n2", Host: "10.1.0.2", OutboundProxyJSON: `{"mode":"none"}`},
			{ID: "n3", Name: "n3", Host: "10.1.0.3"},
		} {
			n.SSHUser, n.SSHKeyID, n.CreatedAt, n.UpdatedAt = "root", "k1", d.Now(), d.Now()
			if err := db.InsertNode(ctx, tx, n); err != nil {
				return err
			}
		}
		cfg := `{"http_port":4646,"docker_defaults":{"log_max_size":"20m","pull_proxy":{"mode":"custom","url":"http://10.9.9.9:8080","username":"cu","password_encrypted":"` + clusterPW + `"}}}`
		if err := db.InsertCluster(ctx, tx, &db.Cluster{ID: "c1", Name: "nomad1", Type: "nomad", Mode: "cluster", Region: "global", Datacenter: "dc1",
			ConfigJSON: cfg, InitState: db.InitInitialized, CreatedAt: d.Now(), UpdatedAt: d.Now()}); err != nil {
			return err
		}
		for _, m := range []*db.ClusterNode{
			{ID: "m1", NodeID: "n1", NodeName: "n1", NodeHost: "10.1.0.1"},
			{ID: "m2", NodeID: "n2", NodeName: "n2", NodeHost: "10.1.0.2"},
		} {
			m.ClusterID, m.ClusterType, m.Role, m.InstallState, m.NodeConfigJSON, m.CreatedAt, m.UpdatedAt = "c1", "nomad", RoleClient, "installed", `{}`, d.Now(), d.Now()
			if err := db.InsertClusterNode(ctx, tx, m); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	if err := svc.MigrateProxyScopes(ctx); err != nil {
		t.Fatal(err)
	}

	cl, err := svc.loadCluster(ctx, d.Reader, "c1")
	if err != nil {
		t.Fatal(err)
	}
	// Docker pull (custom), Artifact (direct) and package manager (system)
	// all differ: the cluster proxy takes the Docker pull value.
	if cl.Settings.Proxy == nil || cl.Settings.Proxy.Mode != "custom" || cl.Settings.Proxy.URL != "http://10.9.9.9:8080" {
		t.Fatalf("unexpected cluster proxy: %+v", cl.Settings.Proxy)
	}
	if strings.Contains(string(cl.Settings.DockerDefaults), "pull_proxy") || !strings.Contains(string(cl.Settings.DockerDefaults), `"log_max_size":"20m"`) {
		t.Fatalf("docker defaults must drop only pull_proxy: %s", cl.Settings.DockerDefaults)
	}
	if cl.Settings.ArtifactProxy != nil {
		t.Fatalf("legacy cluster artifact proxy must be cleared: %+v", cl.Settings.ArtifactProxy)
	}
	for _, k := range legacyHostProxySwitches {
		var v bool
		if err := db.GetSettingJSON(ctx, d.Reader, k, &v); err == nil {
			t.Fatalf("legacy switch %s must be removed", k)
		}
	}

	members, err := db.ListClusterNodes(ctx, d.Reader, "c1")
	if err != nil {
		t.Fatal(err)
	}
	m1 := members[0]
	if m1.NodeID != "n1" {
		m1 = members[1]
	}
	host := func(id string) *dockerHost {
		dh, err := svc.loadDockerHost(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return dh
	}
	n1 := host("n1")
	if got, _, err := svc.pullProxyURL(ctx, n1); err != nil || got != "http://cu:cluster-pw@10.9.9.9:8080" {
		t.Fatalf("n1 docker pull must keep the cluster custom proxy, got %q err=%v", got, err)
	}
	if p, err := svc.packageManagerProxy(ctx, n1); err != nil || !strings.HasPrefix(p.URL, "http://sys:") {
		t.Fatalf("n1 package manager must keep the control-plane proxy, got %+v err=%v", p, err)
	}
	if got, _, err := svc.effectiveArtifactProxy(ctx, cl, members, m1); err != nil || got != "" {
		t.Fatalf("n1 artifacts must stay direct, got %q err=%v", got, err)
	}
	// n2 had a host default: untouched and still direct.
	n2 := host("n2")
	if n2.node.PkgProxyJSON != "{}" || strings.Contains(n2.node.DockerConfigJSON, "pull_proxy") {
		t.Fatalf("n2 must not get consumer settings: pkg=%s docker=%s", n2.node.PkgProxyJSON, n2.node.DockerConfigJSON)
	}
	if got, _, err := svc.pullProxyURL(ctx, n2); err != nil || got != "" {
		t.Fatalf("n2 must stay direct, got %q err=%v", got, err)
	}
	// n3 is outside clusters and followed both switches: host default system.
	n3 := host("n3")
	if p := netx.ParseScopedProxyJSON(n3.node.OutboundProxyJSON); p == nil || p.Mode != "system" {
		t.Fatalf("n3 host default must reference the control plane: %s", n3.node.OutboundProxyJSON)
	}
	if got, _, err := svc.pullProxyURL(ctx, n3); err != nil || !strings.HasPrefix(got, "http://sys:") {
		t.Fatalf("n3 docker pull must keep the control-plane proxy, got %q err=%v", got, err)
	}

	// A second run changes nothing.
	snapshot := func() string {
		var b strings.Builder
		rows, err := d.Reader.QueryContext(ctx, `SELECT config_json FROM clusters UNION ALL SELECT node_config_json FROM cluster_nodes
			UNION ALL SELECT outbound_proxy_json || pkg_proxy_json || docker_config_json FROM nodes`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var s string
			_ = rows.Scan(&s)
			b.WriteString(s)
		}
		return b.String()
	}
	before := snapshot()
	if err := svc.MigrateProxyScopes(ctx); err != nil {
		t.Fatal(err)
	}
	if after := snapshot(); after != before {
		t.Fatalf("second run must be a no-op\nbefore=%s\nafter=%s", before, after)
	}
}
