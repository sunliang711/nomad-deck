package nomad

import (
	"bytes"
	"context"
	"database/sql"
	"nomad-deck/internal/docker"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
)

func TestRenderArtifactProxyFile(t *testing.T) {
	base := NodeConfig{
		Region: "global", Datacenter: "dc1", NodeName: "n1",
		Advertise: "10.0.0.1", HTTPPort: 4646, RPCPort: 4647, SerfPort: 4648,
		ArtifactProxy: true,
	}
	// Pure server omits 84-artifact-proxy.hcl even when ArtifactProxy is true.
	serverCfg := base
	serverCfg.Role = RoleServer
	serverFiles, err := RenderFiles(serverCfg)
	if err != nil {
		t.Fatalf("server RenderFiles: %v", err)
	}
	for _, f := range serverFiles {
		if f.Name == ArtifactProxyFile {
			t.Fatalf("pure server must not render %s", ArtifactProxyFile)
		}
	}

	// Client and Server+Client include 84-artifact-proxy.hcl.
	for _, role := range []string{RoleClient, RoleServerClient} {
		cfg := base
		cfg.Role = role
		files, err := RenderFiles(cfg)
		if err != nil {
			t.Fatalf("%s RenderFiles: %v", role, err)
		}
		var found string
		for _, f := range files {
			if f.Name == ArtifactProxyFile {
				found = string(f.Content)
			}
		}
		if !strings.Contains(found, `set_environment_variables = "http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,no_proxy,NO_PROXY"`) {
			t.Fatalf("%s missing artifact env allowlist in %s: %q", role, ArtifactProxyFile, found)
		}
	}
}

func TestEffectiveArtifactProxyAndPreviewSync(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	keys, _ := crypto.NewKeyringForTest(bytes.Repeat([]byte{7}, 32))
	pm := &netx.Manager{DB: d, Keys: keys}
	svc := &Service{DB: d, Proxy: pm, Keys: keys}

	now := d.NowString()
	pw := "s3cr3t"
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		if err := pm.Save(ctx, tx, &netx.ProxyConfig{
			Type: "http", Host: "10.2.1.115", Port: 9605, Username: "user", NoProxy: []string{"10.99.0.0/16"},
		}, &pw); err != nil {
			return err
		}
		// Legacy switches no longer affect managed hosts.
		return db.PutSettingJSON(ctx, tx, netx.SettingUseForNomadArtifact, false, now)
	}); err != nil {
		t.Fatal(err)
	}

	// Create one Nomad cluster + one linked Vault cluster to verify NO_PROXY auto-exclusion.
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
			VALUES ('k1', 'k', 'ed25519', 'pub', 'priv', 'fp', 1, ?, ?)`, now, now); err != nil {
			return err
		}
		for _, n := range []*db.Node{
			{ID: "n1", Name: "n1", Host: "10.2.208.39", SSHUser: "root", SSHKeyID: "k1", CreatedAt: d.Now(), UpdatedAt: d.Now()},
			{ID: "v1", Name: "v1", Host: "10.2.208.40", SSHUser: "root", SSHKeyID: "k1", CreatedAt: d.Now(), UpdatedAt: d.Now()},
		} {
			if err := db.InsertNode(ctx, tx, n); err != nil {
				return err
			}
		}
		if err := db.InsertCluster(ctx, tx, &db.Cluster{
			ID: "c1", Name: "nomad1", Type: "nomad", Mode: "single", Region: "global", Datacenter: "dc1",
			ConfigJSON: `{"http_port":4646,"rpc_port":4647,"serf_port":4648,"proxy":{"mode":"system"}}`, InitState: db.InitInitialized,
			CreatedAt: d.Now(), UpdatedAt: d.Now(),
		}); err != nil {
			return err
		}
		if err := db.InsertCluster(ctx, tx, &db.Cluster{
			ID: "vc1", Name: "vault1", Type: "vault", Mode: "single", Region: "global", Datacenter: "dc1",
			ConfigJSON: `{}`, InitState: db.InitInitialized, CreatedAt: d.Now(), UpdatedAt: d.Now(),
		}); err != nil {
			return err
		}
		if err := db.InsertClusterNode(ctx, tx, &db.ClusterNode{
			ID: "m1", ClusterID: "c1", NodeID: "n1", NodeName: "n1", NodeHost: "10.2.208.39",
			Role: RoleServerClient, AdvertiseAddr: "10.2.208.39", InstallState: "installed",
			NodeConfigJSON: `{"node_name":"n1"}`, CreatedAt: d.Now(), UpdatedAt: d.Now(),
		}); err != nil {
			return err
		}
		if err := db.InsertClusterNode(ctx, tx, &db.ClusterNode{
			ID: "vm1", ClusterID: "vc1", NodeID: "v1", NodeName: "v1", NodeHost: "10.2.208.40",
			Role: "server", AdvertiseAddr: "10.2.208.40", InstallState: "installed",
			NodeConfigJSON: `{}`, CreatedAt: d.Now(), UpdatedAt: d.Now(),
		}); err != nil {
			return err
		}
		return db.InsertIntegration(ctx, tx, &db.Integration{
			ID: "i1", Name: "nv", Type: "nomad_vault_jwt", SourceClusterID: "c1", TargetClusterID: "vc1",
			ConfigJSON: `{}`, Status: "applied", CreatedAt: d.Now(), UpdatedAt: d.Now(),
		})
	}); err != nil {
		t.Fatal(err)
	}

	cl, err := svc.loadCluster(ctx, d.Reader, "c1")
	if err != nil {
		t.Fatal(err)
	}
	members, err := db.ListClusterNodes(ctx, d.Reader, "c1")
	if err != nil {
		t.Fatal(err)
	}

	proxyURL, noProxy, err := svc.effectiveArtifactProxy(ctx, cl, members, members[0])
	if err != nil || proxyURL != "http://user:s3cr3t@10.2.1.115:9605" {
		t.Fatalf("expected system proxy url, got %q err=%v", proxyURL, err)
	}
	for _, want := range []string{"127.0.0.1", "localhost", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "10.2.208.39", "10.2.208.40", "10.99.0.0/16"} {
		if !slices.Contains(noProxy, want) {
			t.Fatalf("noProxy missing %q: %v", want, noProxy)
		}
	}

	// Preview sync must detect c1 and require single-node confirmation.
	pv, err := svc.PreviewArtifactProxySync(ctx)
	if err != nil || pv.Count != 1 || !pv.RequiresSingleConfirm || !slices.Contains(pv.Clusters, "nomad1") {
		t.Fatalf("unexpected sync preview: %+v err=%v", pv, err)
	}

	// Node override "none" excludes it from sync preview and disables proxy.
	mc := memberConfig(members[0])
	mc.ArtifactProxy = &docker.PullProxy{Mode: "none"}
	setMemberConfig(members[0], mc)
	if err := db.UpdateClusterNodeInstall(ctx, d.Writer, members[0], d.Now()); err != nil {
		t.Fatal(err)
	}
	proxyURL, _, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0])
	if err != nil || proxyURL != "" {
		t.Fatalf("node none override should disable proxy, got %q err=%v", proxyURL, err)
	}
	pv, err = svc.PreviewArtifactProxySync(ctx)
	if err != nil || pv.Count != 0 {
		t.Fatalf("overridden cluster should not require sync: %+v err=%v", pv, err)
	}

	// Custom node override decrypts password with NodeArtifactProxyAAD and includes custom no_proxy.
	customPass := "node-secret"
	customProxy := &docker.PullProxy{Mode: "custom", URL: "http://10.8.0.1:8080", Username: "bob", NoProxy: []string{"192.168.10.0/24"}}
	if err := applyProxyPassword(&customProxy, nil, &customPass, db.NodeArtifactProxyAAD(members[0].ID), keys); err != nil {
		t.Fatal(err)
	}
	mc.ArtifactProxy = customProxy
	setMemberConfig(members[0], mc)
	if err := db.UpdateClusterNodeInstall(ctx, d.Writer, members[0], d.Now()); err != nil {
		t.Fatal(err)
	}
	proxyURL, noProxy, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0])
	if err != nil || proxyURL != "http://bob:node-secret@10.8.0.1:8080" || !slices.Contains(noProxy, "192.168.10.0/24") {
		t.Fatalf("custom node proxy mismatch: %q %v err=%v", proxyURL, noProxy, err)
	}

	// Clearing username removes encrypted password cleanly.
	noUser := &docker.PullProxy{Mode: "custom", URL: "http://10.8.0.1:8080"}
	if err := applyProxyPassword(&noUser, customProxy, nil, db.NodeArtifactProxyAAD(members[0].ID), keys); err != nil {
		t.Fatal(err)
	}
	if noUser.PasswordEncrypted != "" {
		t.Fatalf("clearing username must clear encrypted password, got %q", noUser.PasswordEncrypted)
	}

	// A direct cluster can be overridden by node "system"; SyncNomadArtifactSystemProxy enforces quorum gate.
	cl.Settings.Proxy = nil
	if err := svc.saveSettings(ctx, cl); err != nil {
		t.Fatal(err)
	}
	mc.ArtifactProxy = &docker.PullProxy{Mode: "system"}
	setMemberConfig(members[0], mc)
	if err := db.UpdateClusterNodeInstall(ctx, d.Writer, members[0], d.Now()); err != nil {
		t.Fatal(err)
	}
	proxyURL, _, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0])
	if err != nil || proxyURL != "http://user:s3cr3t@10.2.1.115:9605" {
		t.Fatalf("node system override should beat cluster none: %q err=%v", proxyURL, err)
	}
	if _, err := svc.SyncNomadArtifactSystemProxy(ctx, audit.Actor{Name: "admin"}, false); err == nil || !strings.Contains(err.Error(), "单机模式") {
		t.Fatalf("expected quorum_gate error without confirmSingle, got %v", err)
	}

	// SOCKS5 system proxy must be rejected for system mode.
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		return pm.Save(ctx, tx, &netx.ProxyConfig{Type: "socks5", Host: "10.2.1.115", Port: 1080}, nil)
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.effectiveArtifactProxy(ctx, cl, members, members[0]); err == nil || !strings.Contains(err.Error(), "SOCKS5") {
		t.Fatalf("expected SOCKS5 error, got %v", err)
	}

	// Pure server member ignores artifact proxy even under SOCKS5 system proxy.
	srv := &db.ClusterNode{ID: "m-srv", ClusterID: "c1", NodeID: "n1", Role: RoleServer}
	if p, _, err := svc.effectiveArtifactProxy(ctx, cl, members, srv); err != nil || p != "" {
		t.Fatalf("pure server must ignore artifact proxy, got %q err=%v", p, err)
	}

	// Host default outbound proxy is inherited when the member artifact_proxy is unset.
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		return pm.Save(ctx, tx, &netx.ProxyConfig{Type: "http", Host: "10.2.1.115", Port: 9605}, nil)
	}); err != nil {
		t.Fatal(err)
	}
	mc.ArtifactProxy = nil
	setMemberConfig(members[0], mc)
	if err := db.UpdateClusterNodeInstall(ctx, d.Writer, members[0], d.Now()); err != nil {
		t.Fatal(err)
	}
	hostEnc, err := keys.EncryptString("host-art-pw", db.NodeOutboundProxyAAD("n1"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.Exec(`UPDATE nodes SET outbound_proxy_json = ? WHERE id = 'n1'`,
		`{"mode":"custom","url":"http://10.7.7.7:3128","username":"hu","password_encrypted":"`+hostEnc+`","no_proxy":["internal.local"]}`); err != nil {
		t.Fatal(err)
	}
	proxyURL, noProxy, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0])
	if err != nil || proxyURL != "http://hu:host-art-pw@10.7.7.7:3128" || !slices.Contains(noProxy, "internal.local") {
		t.Fatalf("expected artifact proxy to inherit host outbound proxy, got %q %v err=%v", proxyURL, noProxy, err)
	}

	// The host default outbound proxy wins over the cluster proxy.
	cl.Settings.Proxy = &docker.PullProxy{Mode: "system"}
	if proxyURL, _, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0]); err != nil || proxyURL != "http://hu:host-art-pw@10.7.7.7:3128" {
		t.Fatalf("host outbound proxy should win over the cluster proxy, got %q err=%v", proxyURL, err)
	}
	// Without a host-level setting the cluster proxy applies.
	if _, err := d.Writer.Exec(`UPDATE nodes SET outbound_proxy_json = '{}' WHERE id = 'n1'`); err != nil {
		t.Fatal(err)
	}
	if proxyURL, _, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0]); err != nil || proxyURL != "http://10.2.1.115:9605" {
		t.Fatalf("cluster proxy should apply without host-level settings, got %q err=%v", proxyURL, err)
	}
	// A direct cluster without host-level settings means direct.
	cl.Settings.Proxy = nil
	if proxyURL, _, err = svc.effectiveArtifactProxy(ctx, cl, members, members[0]); err != nil || proxyURL != "" {
		t.Fatalf("no setting at any level must be direct, got %q err=%v", proxyURL, err)
	}
}
