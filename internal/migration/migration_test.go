package migration

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	_ "nomad-deck/internal/nomad" // registers the Docker proxy encrypted fields
	"nomad-deck/internal/ops"
)

// Every encrypted location known to the startup self-check must be
// handled by bundles.
func TestSecretRegistryCoversEncryptedFields(t *testing.T) {
	known := map[string]bool{}
	for _, c := range db.SecretColumns {
		known[c.Field] = true
		if !contains(insertOrder, c.Table) {
			t.Errorf("secret column %s is in a table bundles never carry", c.Field)
		}
	}
	for _, f := range db.EncryptedFields {
		if !known[f.Name] {
			t.Errorf("encrypted field %s has no SecretColumn", f.Name)
		}
	}
}

func instance(t *testing.T, keyByte byte) *Service {
	t.Helper()
	dir := t.TempDir()
	d, err := db.Open(context.Background(), filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	keys, _ := crypto.NewKeyringForTest(bytes.Repeat([]byte{keyByte}, 32))
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	engine := ops.NewEngine(d, log, dir)
	return &Service{DB: d, Keys: keys, Audit: &audit.Recorder{DB: d, Log: log}, Ops: engine, DataDir: dir, Log: log}
}

func TestEverySecretRoundTrips(t *testing.T) {
	ctx := context.Background()
	src := instance(t, 1)
	enc := func(pt, aad string) string {
		ct, err := src.Keys.EncryptString(pt, aad)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	now := src.DB.NowString()
	stmts := []struct {
		q    string
		args []any
	}{
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('proxy.password', ?, 1, ?), ('control_plane.activated', 'true', 0, ?)`,
			[]any{enc("pw", db.SettingAAD("proxy.password")), now, now}},
		{`INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
			VALUES ('k1', 'k', 'ed25519', 'p', ?, 'fp', 1, ?, ?)`, []any{enc("ssh-private", db.SSHKeyAAD("k1")), now, now}},
		{`INSERT INTO nodes (id, name, host, ssh_user, ssh_key_id, docker_config_json, outbound_proxy_json, pkg_proxy_json, created_at, updated_at)
			VALUES ('n1', 'n', '10.0.0.1', 'root', 'k1', ?, ?, ?, ?, ?)`,
			[]any{
				`{"pull_proxy":{"url":"http://p:3128","password_encrypted":"` + enc("node-proxy", db.NodePullProxyAAD("n1")) + `"}}`,
				`{"mode":"custom","url":"http://p:3128","username":"u","password_encrypted":"` + enc("node-outbound-proxy", db.NodeOutboundProxyAAD("n1")) + `"}`,
				`{"mode":"custom","url":"http://p:3128","username":"u","password_encrypted":"` + enc("node-pkg-proxy", db.NodePkgProxyAAD("n1")) + `"}`,
				now, now,
			}},
		{`INSERT INTO clusters (id, name, type, mode, ca_key_encrypted, client_key_encrypted, gossip_key_encrypted, gossip_key_pending_encrypted,
			admin_token_encrypted, config_json, created_at, updated_at) VALUES ('c1', 'c', 'vault', 'single', ?, ?, ?, ?, ?, ?, ?, ?)`,
			[]any{enc("ca", db.ClusterCAKeyAAD("c1")), enc("client", db.ClusterClientKeyAAD("c1")), enc("gossip", db.ClusterGossipKeyAAD("c1")),
				enc("pending", db.ClusterGossipPendingAAD("c1")), enc("token", db.ClusterAdminTokenAAD("c1")),
				`{"docker_defaults":{"pull_proxy":{"password_encrypted":"` + enc("cluster-proxy", db.ClusterPullProxyAAD("c1")) + `"}},"artifact_proxy":{"password_encrypted":"` + enc("cluster-artifact-proxy", db.ClusterArtifactProxyAAD("c1")) + `"},"proxy":{"password_encrypted":"` + enc("cluster-proxy-chain", db.ClusterProxyAAD("c1")) + `"}}`, now, now}},
		{`INSERT INTO cluster_nodes (id, cluster_id, cluster_type, node_id, role, advertise_addr, api_addr, cluster_addr, node_config_json, created_at, updated_at)
			VALUES ('cn1', 'c1', 'vault', 'n1', 'server_client', '10.0.0.1', 'https://10.0.0.1:4646', '', ?, ?, ?)`,
			[]any{`{"artifact_proxy":{"url":"http://p:3128","password_encrypted":"` + enc("node-artifact-proxy", db.NodeArtifactProxyAAD("cn1")) + `"}}`, now, now}},
		{`INSERT INTO vault_secrets_custody (cluster_id, bootstrap_root_token_encrypted, admin_token_encrypted, updated_at) VALUES ('c1', ?, ?, ?)`,
			[]any{enc("root", db.VaultRootTokenAAD("c1")), enc("vault-admin", db.VaultAdminTokenAAD("c1")), now}},
		{`INSERT INTO vault_unseal_key_generations (cluster_id, generation, key_shares, key_threshold, unseal_keys_encrypted, state, created_at)
			VALUES ('c1', 2, 5, 3, ?, 'active', ?)`, []any{enc(`["k1","k2"]`, db.VaultUnsealKeysAAD("c1", 2)), now}},
		{`INSERT INTO consul_cluster_secrets (cluster_id, dns_token_accessor, dns_token_encrypted, updated_at)
			VALUES ('c1', 'acc-dns', ?, ?)`, []any{enc("consul-dns", db.ConsulDNSTokenAAD("c1")), now}},
		{`INSERT INTO consul_node_tokens (cluster_id, node_id, accessor_id, token_encrypted, updated_at)
			VALUES ('c1', 'n1', 'acc-node', ?, ?)`, []any{enc("consul-node", db.ConsulNodeTokenAAD("c1", "n1")), now}},
		{`INSERT INTO cluster_integrations (id, name, integration_type, source_cluster_id, target_cluster_id, auth_path, config_json, created_at, updated_at)
			VALUES ('ig1', 'nc1', 'nomad_consul', 'c1', 'c1', 'nomad-workloads', ?, ?, ?)`,
			[]any{`{"consul_server_token_encrypted":"` + enc("csrv", db.IntegrationConsulServerTokenAAD("ig1")) + `","consul_client_token_encrypted":"` + enc("ccli", db.IntegrationConsulClientTokenAAD("ig1")) + `"}`, now, now}},
		{`INSERT INTO job_revisions (id, cluster_id, namespace, job_id, revision_no, source, edit_mode, variables_encrypted, job_json_encrypted,
			submit_status, created_at) VALUES ('r1', 'c1', 'default', 'web', 1, 'workbench', 'hcl', ?, ?, 'confirmed', ?)`,
			[]any{enc("vars", db.JobVariablesAAD("r1")), enc("{}", db.JobJSONAAD("r1")), now}},
		{`INSERT INTO job_dependencies (id, cluster_id, source_namespace, source_job_id, target_namespace, target_job_id, service_name, note, created_by, created_at)
			VALUES ('jd1', 'c1', 'default', 'job1', 'default', 'redis', 'redis', 'cache', 'root', ?)`, []any{now}},
	}
	for _, st := range stmts {
		if _, err := src.DB.Writer.Exec(st.q, st.args...); err != nil {
			t.Fatalf("%s: %v", st.q, err)
		}
	}
	var buf bytes.Buffer
	m, err := src.Export(ctx, ExportOptions{Include: []string{"job_revisions"}, Passphrase: "long-enough-pass", CreatedBy: "t"}, &buf)
	if err != nil {
		t.Fatal(err)
	}
	if m.Rows["system_settings"] != 1 {
		t.Fatalf("instance-local settings are not exported: %v", m.Rows)
	}
	for _, s := range []string{"ssh-private", "vault-admin", "node-proxy"} {
		if bytes.Contains(buf.Bytes(), []byte(s)) {
			t.Fatalf("%s visible in the bundle", s)
		}
	}
	if got, err := ReadManifest(io.NopCloser(bytes.NewReader(buf.Bytes())), "long-enough-pass"); err != nil || got.Rows["clusters"] != 1 {
		t.Fatalf("manifest: %+v %v", got, err)
	}

	dst := instance(t, 2)
	if _, err := dst.DB.Writer.Exec(`INSERT INTO admins (id, username, password_hash, role, created_at, updated_at) VALUES ('a', 'root', 'x', 'admin', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	rep, err := dst.Preview(ctx, "s", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyReplace)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := dst.Apply(ctx, audit.Actor{Name: "root"}, "other-session", "a", rep.PreviewToken); err == nil {
		t.Fatal("a preview token is bound to its session")
	}
	rep, _ = dst.Preview(ctx, "s", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyReplace)
	if _, err := dst.Apply(ctx, audit.Actor{Name: "root"}, "s", "a", rep.PreviewToken); err != nil {
		t.Fatal(err)
	}
	if dst.Ops.Barrier() != "" {
		t.Fatal("the barrier is lowered after the import")
	}
	// Every secret decrypts with the target key under its row binding.
	for _, sc := range db.SecretColumns {
		rows, err := dst.DB.Reader.Query(`SELECT * FROM ` + sc.Table)
		if err != nil {
			t.Fatal(err)
		}
		cols, _ := rows.Columns()
		found := false
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			_ = rows.Scan(ptrs...)
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			if sc.Applies != nil && !sc.Applies(row) {
				continue
			}
			ct := db.RowString(row, sc.Column)
			if len(sc.JSONPath) > 0 {
				doc := map[string]any{}
				_ = jsonUnmarshal(ct, &doc)
				parent, leaf := walk(doc, sc.JSONPath, false)
				if parent == nil {
					continue
				}
				ct, _ = parent[leaf].(string)
			}
			if ct == "" {
				continue
			}
			if _, err := src.Keys.Decrypt(ct, sc.AAD(row)); err == nil {
				t.Errorf("%s still uses the source key", sc.Field)
			}
			if _, err := dst.Keys.Decrypt(ct, sc.AAD(row)); err != nil {
				t.Errorf("%s: %v", sc.Field, err)
			}
			found = true
		}
		rows.Close()
		if !found {
			t.Errorf("%s was not restored", sc.Field)
		}
	}
	// A bundle with a different schema version is refused.
	if _, err := dst.DB.Writer.Exec(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'future', ?)`, now); err != nil {
		t.Fatal(err)
	}
	if _, err := dst.Preview(ctx, "s", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyReplace); err == nil ||
		!strings.Contains(err.Error(), "结构版本") {
		t.Fatalf("schema mismatch: %v", err)
	}
	entries, _ := os.ReadDir(filepath.Join(dst.DataDir, "tmp", "imports"))
	if len(entries) != 0 {
		t.Fatalf("uploaded bundles are removed, %d left", len(entries))
	}
}

func TestSafeKeepConfigOnlyExportAndReplace(t *testing.T) {
	ctx := context.Background()
	src := instance(t, 1)
	now := src.DB.NowString()
	enc := func(pt, aad string) string {
		ct, err := src.Keys.EncryptString(pt, aad)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	srcTargets := `[{"id":"tgt_sk1","name":"SafeKeep-Primary","type":"safekeep","enabled":true,"retention_count":14,"snapshot_retention_count":7,"safekeep_url":"https://sk-src.example.com","safekeep_api_key":"sk-src-key","safekeep_subpath":"nd","safekeep_mode":"sync"}]`
	for _, st := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('proxy.password', ?, 1, ?)`, []any{enc("src-proxy", db.SettingAAD("proxy.password")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.enabled', 'true', 0, ?)`, []any{now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.passphrase', ?, 1, ?)`, []any{enc("src-backup-pass", db.SettingAAD("backup.passphrase")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.targets', ?, 1, ?)`, []any{enc(srcTargets, db.SettingAAD("backup.targets")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.selection', '{"items":["nomad_jobs"]}', 0, ?)`, []any{now}},
	} {
		if _, err := src.DB.Writer.Exec(st.q, st.args...); err != nil {
			t.Fatalf("%s: %v", st.q, err)
		}
	}

	var buf bytes.Buffer
	m, err := src.Export(ctx, ExportOptions{Selection: &Selection{Items: []string{SelectSafeKeep}}, Passphrase: "long-enough-pass", CreatedBy: "t"}, &buf)
	if err != nil {
		t.Fatal(err)
	}
	if m.Rows["system_settings"] != 4 {
		t.Fatalf("expected only 4 backup.* settings exported, got %v", m.Rows)
	}
	if bytes.Contains(buf.Bytes(), []byte("src-proxy")) || bytes.Contains(buf.Bytes(), []byte("sk-src-key")) {
		t.Fatal("plaintext secrets visible in bundle")
	}

	dst := instance(t, 2)
	dstEnc := func(pt, aad string) string {
		ct, err := dst.Keys.EncryptString(pt, aad)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	if _, err := dst.DB.Writer.Exec(`INSERT INTO admins (id, username, password_hash, role, created_at, updated_at) VALUES ('a', 'root', 'x', 'admin', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := dst.DB.Writer.Exec(`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('proxy.password', ?, 1, ?), ('backup.targets', ?, 1, ?)`,
		dstEnc("dst-proxy", db.SettingAAD("proxy.password")), now, dstEnc(`[{"id":"old","name":"Old","type":"safekeep"}]`, db.SettingAAD("backup.targets")), now); err != nil {
		t.Fatal(err)
	}

	rep, err := dst.Preview(ctx, "s", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyReplace)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.Tables) != 1 || rep.Tables[0].Table != "system_settings" || rep.Tables[0].Replaced != 1 {
		t.Fatalf("unexpected replace table impact: %+v", rep.Tables)
	}
	if _, err := dst.Apply(ctx, audit.Actor{Name: "root"}, "s", "a", rep.PreviewToken); err != nil {
		t.Fatal(err)
	}

	// Non-SafeKeep settings on target must remain intact.
	rawProxy, _, err := db.GetSetting(ctx, dst.DB.Reader, "proxy.password")
	if err != nil {
		t.Fatal(err)
	}
	if pt, err := dst.Keys.DecryptString(rawProxy, db.SettingAAD("proxy.password")); err != nil || pt != "dst-proxy" {
		t.Fatalf("target proxy.password changed: %q err=%v", pt, err)
	}

	// SafeKeep config restored and re-encrypted under target master key.
	targets, err := dst.loadSafeKeepTargets(ctx, dst.DB.Reader)
	if err != nil || len(targets) != 1 || targets[0]["id"] != "tgt_sk1" || targets[0]["safekeep_api_key"] != "sk-src-key" {
		t.Fatalf("restored targets mismatch: %+v err=%v", targets, err)
	}
	rawPass, _, err := db.GetSetting(ctx, dst.DB.Reader, "backup.passphrase")
	if err != nil {
		t.Fatal(err)
	}
	if pt, err := dst.Keys.DecryptString(rawPass, db.SettingAAD("backup.passphrase")); err != nil || pt != "src-backup-pass" {
		t.Fatalf("restored passphrase mismatch: %q err=%v", pt, err)
	}
	var enabled bool
	if err := db.GetSettingJSON(ctx, dst.DB.Reader, "backup.enabled", &enabled); err != nil || enabled {
		t.Fatalf("backup.enabled must be false before Activate: %v %v", enabled, err)
	}
	if _, err := dst.Activate(ctx, audit.Actor{Name: "root"}); err != nil {
		t.Fatal(err)
	}
	if err := db.GetSettingJSON(ctx, dst.DB.Reader, "backup.enabled", &enabled); err != nil || !enabled {
		t.Fatalf("backup.enabled must become true after Activate with enabled target: %v %v", enabled, err)
	}
}

func TestSafeKeepConfigMergeAndCronTargetRewrite(t *testing.T) {
	ctx := context.Background()
	src := instance(t, 1)
	now := src.DB.NowString()
	enc := func(pt, aad string) string {
		ct, err := src.Keys.EncryptString(pt, aad)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	srcTargets := `[
		{"id":"tgt_shared","name":"SafeKeep-DR","type":"safekeep","enabled":true,"safekeep_url":"https://sk-src-1.example.com","safekeep_api_key":"key-1"},
		{"id":"tgt_second","name":"SafeKeep-2","type":"safekeep","enabled":true,"safekeep_url":"https://sk-src-2.example.com","safekeep_api_key":"key-2"}
	]`
	for _, st := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.enabled', 'true', 0, ?)`, []any{now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.passphrase', ?, 1, ?)`, []any{enc("src-pass", db.SettingAAD("backup.passphrase")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.targets', ?, 1, ?)`, []any{enc(srcTargets, db.SettingAAD("backup.targets")), now}},
		{`INSERT INTO cron_jobs (id, job_key, name, cron_expr, enabled, payload_json, is_builtin, updated_at) VALUES ('cj1', 'custom-cj1', 'SK-Job', '0 4 * * *', 1, '{"type":"safekeep_backup","target_id":"tgt_shared"}', 0, ?)`, []any{now}},
	} {
		if _, err := src.DB.Writer.Exec(st.q, st.args...); err != nil {
			t.Fatalf("%s: %v", st.q, err)
		}
	}

	var buf bytes.Buffer
	if _, err := src.Export(ctx, ExportOptions{Selection: &Selection{Items: []string{SelectSafeKeep, "cron_jobs"}}, Passphrase: "long-enough-pass", CreatedBy: "t"}, &buf); err != nil {
		t.Fatal(err)
	}

	dst := instance(t, 2)
	dstEnc := func(pt, aad string) string {
		ct, err := dst.Keys.EncryptString(pt, aad)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	dstTargets := `[{"id":"tgt_shared","name":"SafeKeep-DR","type":"safekeep","enabled":true,"safekeep_url":"https://sk-dst.example.com","safekeep_api_key":"dst-key"}]`
	for _, st := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO admins (id, username, password_hash, role, created_at, updated_at) VALUES ('a', 'root', 'x', 'admin', ?, ?)`, []any{now, now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('proxy.password', ?, 1, ?)`, []any{dstEnc("dst-proxy", db.SettingAAD("proxy.password")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.passphrase', ?, 1, ?)`, []any{dstEnc("dst-pass", db.SettingAAD("backup.passphrase")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('backup.targets', ?, 1, ?)`, []any{dstEnc(dstTargets, db.SettingAAD("backup.targets")), now}},
	} {
		if _, err := dst.DB.Writer.Exec(st.q, st.args...); err != nil {
			t.Fatalf("%s: %v", st.q, err)
		}
	}

	rep, err := dst.Preview(ctx, "s", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyMerge)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.Renamed) == 0 || !strings.Contains(rep.Renamed[0], "SafeKeep-DR") {
		t.Fatalf("expected SafeKeep target rename notice in preview, got %+v", rep.Renamed)
	}
	if _, err := dst.Apply(ctx, audit.Actor{Name: "root"}, "s", "a", rep.PreviewToken); err != nil {
		t.Fatal(err)
	}

	merged, err := dst.loadSafeKeepTargets(ctx, dst.DB.Reader)
	if err != nil || len(merged) != 3 {
		t.Fatalf("expected 3 merged SafeKeep targets, got %+v err=%v", merged, err)
	}
	var renamedID string
	names := map[string]string{}
	for _, mt := range merged {
		nm, _ := mt["name"].(string)
		id, _ := mt["id"].(string)
		names[nm] = id
		if nm == "SafeKeep-DR-导入" {
			renamedID = id
		}
	}
	if names["SafeKeep-DR"] != "tgt_shared" || renamedID == "" || renamedID == "tgt_shared" || names["SafeKeep-2"] != "tgt_second" {
		t.Fatalf("unexpected merged targets: %+v", merged)
	}

	// Existing target passphrase must be preserved.
	rawPass, _, _ := db.GetSetting(ctx, dst.DB.Reader, "backup.passphrase")
	if pt, err := dst.Keys.DecryptString(rawPass, db.SettingAAD("backup.passphrase")); err != nil || pt != "dst-pass" {
		t.Fatalf("target passphrase was overwritten: %q err=%v", pt, err)
	}

	// Custom cron job target_id must point to the newly assigned ID.
	var payloadJSON string
	if err := dst.DB.Reader.QueryRow(`SELECT payload_json FROM cron_jobs WHERE name = 'SK-Job'`).Scan(&payloadJSON); err != nil {
		t.Fatal(err)
	}
	var pl map[string]any
	if err := jsonUnmarshal(payloadJSON, &pl); err != nil || pl["target_id"] != renamedID {
		t.Fatalf("expected cron job target_id rewritten to %q, got %s", renamedID, payloadJSON)
	}
}

func TestSMTPConfigMigrationIsolated(t *testing.T) {
	ctx := context.Background()
	src := instance(t, 1)
	now := src.DB.NowString()
	enc := func(svc *Service, pt, aad string) string {
		ct, err := svc.Keys.EncryptString(pt, aad)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	smtpJSON := `{"enabled":true,"host":"smtp.src.local","port":465,"tls_mode":"tls","username":"bot","from":"bot@src.local","to":["ops@src.local"],"rules":{"backup_control_plane":"always"}}`
	for _, st := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('proxy.password', ?, 1, ?)`, []any{enc(src, "src-proxy", db.SettingAAD("proxy.password")), now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('smtp.config', ?, 0, ?)`, []any{smtpJSON, now}},
		{`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('smtp.password', ?, 1, ?)`, []any{enc(src, "src-smtp-pw", db.SettingAAD("smtp.password")), now}},
	} {
		if _, err := src.DB.Writer.Exec(st.q, st.args...); err != nil {
			t.Fatal(err)
		}
	}

	var buf bytes.Buffer
	m, err := src.Export(ctx, ExportOptions{Selection: &Selection{Items: []string{SelectSMTP}}, Passphrase: "long-enough-pass", CreatedBy: "t"}, &buf)
	if err != nil {
		t.Fatal(err)
	}
	if m.Rows["system_settings"] != 2 {
		t.Fatalf("expected 2 smtp.* settings exported, got %v", m.Rows)
	}
	if bytes.Contains(buf.Bytes(), []byte("src-proxy")) || bytes.Contains(buf.Bytes(), []byte("src-smtp-pw")) {
		t.Fatal("plaintext secret leaked in bundle")
	}

	// Merge into fresh target without existing SMTP imports SMTP settings and keeps unrelated settings.
	dstFresh := instance(t, 2)
	if _, err := dstFresh.DB.Writer.Exec(`INSERT INTO admins (id, username, password_hash, role, created_at, updated_at) VALUES ('a', 'root', 'x', 'admin', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := dstFresh.DB.Writer.Exec(`INSERT INTO system_settings (key, value, is_secret, updated_at) VALUES ('proxy.password', ?, 1, ?)`,
		enc(dstFresh, "dst-proxy", db.SettingAAD("proxy.password")), now); err != nil {
		t.Fatal(err)
	}
	rep, err := dstFresh.Preview(ctx, "s", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyMerge)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := dstFresh.Apply(ctx, audit.Actor{Name: "root"}, "s", "a", rep.PreviewToken); err != nil {
		t.Fatal(err)
	}
	rawPW, _, err := db.GetSetting(ctx, dstFresh.DB.Reader, "smtp.password")
	if err != nil {
		t.Fatal(err)
	}
	if pt, err := dstFresh.Keys.DecryptString(rawPW, db.SettingAAD("smtp.password")); err != nil || pt != "src-smtp-pw" {
		t.Fatalf("expected re-encrypted smtp.password, got %q err=%v", pt, err)
	}
	rawCfg, _, err := db.GetSetting(ctx, dstFresh.DB.Reader, "smtp.config")
	if err != nil || !strings.Contains(rawCfg, "smtp.src.local") {
		t.Fatalf("expected merged smtp.config, got %q err=%v", rawCfg, err)
	}

	// Replace on target preserves existing proxy.password while replacing smtp.*.
	if _, err := dstFresh.DB.Writer.Exec(`UPDATE system_settings SET value = '{"enabled":true,"host":"old.local"}', updated_at = ? WHERE key = 'smtp.config'`, now); err != nil {
		t.Fatal(err)
	}
	rep2, err := dstFresh.Preview(ctx, "s2", "a", bytes.NewReader(buf.Bytes()), "long-enough-pass", StrategyReplace)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep2.Tables) != 1 || rep2.Tables[0].Replaced != 2 {
		t.Fatalf("expected only 2 smtp.* rows replaced, got %+v", rep2.Tables)
	}
	if _, err := dstFresh.Apply(ctx, audit.Actor{Name: "root"}, "s2", "a", rep2.PreviewToken); err != nil {
		t.Fatal(err)
	}
	rawProxy, _, _ := db.GetSetting(ctx, dstFresh.DB.Reader, "proxy.password")
	if pt, err := dstFresh.Keys.DecryptString(rawProxy, db.SettingAAD("proxy.password")); err != nil || pt != "dst-proxy" {
		t.Fatalf("unrelated proxy.password changed: %q err=%v", pt, err)
	}
	rawCfg2, _, _ := db.GetSetting(ctx, dstFresh.DB.Reader, "smtp.config")
	if !strings.Contains(rawCfg2, "smtp.src.local") {
		t.Fatalf("smtp.config was not replaced: %q", rawCfg2)
	}
}

func jsonUnmarshal(s string, v any) error { return json.Unmarshal([]byte(s), v) }
