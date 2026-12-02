package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/integration"
	"nomad-deck/internal/jobs"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/nomaddev"
	"nomad-deck/internal/snapstore"
	"nomad-deck/internal/vault"
)

// TestWorkloadCodec checks optional encryption and lossless KV encoding.
func TestWorkloadCodec(t *testing.T) {
	a := `{"version":1,"mount_accessor":"auth_jwt_source","namespace":"*","jobs":[],"secrets":[{"path":"secret/apps/demo","data":{"value":"fixture-private-value","exact":9007199254740993}}],"roles":[],"policies":{},"records":{}}`
	for _, passphrase := range []string{"", "fixture-passphrase"} {
		var bundle bytes.Buffer
		if err := snapstore.SealStream(&bundle, strings.NewReader(a), workloadMagic, map[string]int{"version": 1}, passphrase); err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(bundle.Bytes(), []byte("fixture-private-value")) != (passphrase == "") {
			t.Fatal("incorrect plaintext visibility")
		}
		got, err := openWorkload(bundle.Bytes(), passphrase)
		if err != nil || got.Secrets[0].Data["exact"] != json.Number("9007199254740993") {
			t.Fatalf("lossless round trip: %v", err)
		}
		if passphrase != "" {
			if _, err := openWorkload(bundle.Bytes(), ""); err == nil {
				t.Fatal("accepted encrypted archive without its passphrase")
			}
			if _, err := openWorkload(bundle.Bytes(), "wrong-password"); err == nil {
				t.Fatal("accepted incorrect passphrase")
			}
			bundle.Bytes()[9] ^= 1
			if _, err := openWorkload(bundle.Bytes(), passphrase); err == nil {
				t.Fatal("accepted unexpected KDF parameters")
			}
		}
	}
	for _, value := range []string{"secret/../x", "secret/a/*", "secret/a//b", "secret/a/%2F", "secret/a/"} {
		if _, _, ok := splitWorkloadPath(value); ok {
			t.Fatalf("accepted invalid path %q", value)
		}
	}
	if validWorkloadPasswordHash("$argon2id$v=19$m=4000000,t=5,p=1$invalid$invalid") {
		t.Fatal("accepted an unbounded login hash")
	}
}

// workloadVaultDev launches a disposable local Vault without saving its token.
func workloadVaultDev(t *testing.T, bin string) (*vault.Client, string) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := listener.Addr().String()
	listener.Close()
	token := "workload-local-dev-token"
	cmd := exec.Command(bin, "server", "-dev", "-dev-no-store-token", "-dev-root-token-id="+token, "-dev-listen-address="+addr)
	cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	c, err := vault.NewClient("http://"+addr, "", token, 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		if h, err := c.Health(t.Context()); err == nil && h.Initialized && !h.Sealed {
			return c, token
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("local Vault did not become ready")
	return nil, ""
}

// workloadSeed links the test services in the source instance's temporary database.
func workloadSeed(t *testing.T, d *nomaddev.Env, name, nodeID, nomadID, nomadURL string, vc *vault.Client, tok string) string {
	t.Helper()
	ctx := t.Context()
	now := d.DB.Now()
	vaultID := db.NewID()
	integrationID := db.NewID()
	err := d.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if err := db.InsertCluster(ctx, tx, &db.Cluster{ID: vaultID, Name: name + "-vault", Type: "vault", Mode: "single", PublicAPIURL: vc.Addr, InitState: db.InitInitialized, CreatedAt: now, UpdatedAt: now}); err != nil {
			return err
		}
		if err := db.InsertClusterNode(ctx, tx, &db.ClusterNode{ID: db.NewID(), ClusterID: vaultID, ClusterType: "vault", NodeID: nodeID, Role: "voter", APIAddr: vc.Addr, InstallState: "installed", CreatedAt: now, UpdatedAt: now}); err != nil {
			return err
		}
		custody := &db.VaultCustody{ClusterID: vaultID, KeyShares: 1, KeyThreshold: 1, UpdatedAt: now}
		if err := db.InsertCustody(ctx, tx, custody); err != nil {
			return err
		}
		custody.Initialized = true
		var err error
		if custody.AdminTokenEncrypted, err = d.Keys.EncryptString(tok, db.VaultAdminTokenAAD(vaultID)); err != nil {
			return err
		}
		if err := db.SaveCustody(ctx, tx, custody, now); err != nil {
			return err
		}
		if err := db.InsertIntegration(ctx, tx, &db.Integration{ID: integrationID, Name: name, Type: integration.TypeNomadVault, SourceClusterID: nomadID, TargetClusterID: vaultID,
			AuthPath: "workload", ConfigJSON: fmt.Sprintf(`{"jwks_mode":"static","jwks_url":%q}`, nomadURL+"/.well-known/jwks.json"), CreatedAt: now, UpdatedAt: now}); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE cluster_integrations SET nomad_side_enabled = 1 WHERE id = ?`, integrationID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.Get(nomadURL + "/.well-known/jwks.json")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	keys, err := integration.JWKSToPEM(doc)
	if err != nil {
		t.Fatal(err)
	}
	values := []string{}
	for _, key := range keys {
		values = append(values, key)
	}
	if err := vc.Request(ctx, http.MethodPost, "sys/auth/workload", map[string]any{"type": "jwt", "description": "Managed by NomadDeck integration " + integrationID}, nil); err != nil {
		t.Fatal(err)
	}
	if err := vc.Request(ctx, http.MethodPost, "auth/workload/config", map[string]any{"jwt_validation_pubkeys": values}, nil); err != nil {
		t.Fatal(err)
	}
	return integrationID
}

// TestWorkloadMigrationRoundTrip verifies writes against local Nomad and Vault processes.
func TestWorkloadMigrationRoundTrip(t *testing.T) {
	if testing.Short() {
		t.Skip("requires local Nomad and Vault dev agents")
	}
	bin, err := exec.LookPath("vault")
	if err != nil {
		t.Skip("vault binary not found")
	}
	src, dst := nomaddev.Start(t), nomaddev.Start(t)
	ctx := t.Context()
	now := src.DB.Now()
	dstCluster := *dst.Cluster
	dstCluster.Name = "target-nomad"
	dstCluster.PublicAPIURL = dst.Addr
	dstCluster.AdminTokenEncrypted, err = src.Keys.EncryptString(dst.Token, db.ClusterAdminTokenAAD(dstCluster.ID))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.InsertCluster(ctx, src.DB.Writer, &dstCluster); err != nil {
		t.Fatal(err)
	}
	if _, err := src.DB.Writer.ExecContext(ctx, `INSERT INTO nodes (id, name, host, ssh_user, ssh_key_id, created_at, updated_at)
		VALUES ('h2', 'target-dev', '127.0.0.2', 'root', 'k', ?, ?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertClusterNode(ctx, src.DB.Writer, &db.ClusterNode{ID: db.NewID(), ClusterID: dstCluster.ID, ClusterType: "nomad", NodeID: "h2", Role: nomad.RoleServerClient,
		AdvertiseAddr: "127.0.0.1", APIAddr: dst.Addr, InstallState: "installed", NodeConfigJSON: `{"node_name":"dev"}`, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	sv, st := workloadVaultDev(t, bin)
	dv, dt := workloadVaultDev(t, bin)
	source := workloadSeed(t, src, "source", "h1", src.Cluster.ID, src.Addr, sv, st)
	target := workloadSeed(t, src, "target", "h2", dstCluster.ID, dst.Addr, dv, dt)
	js := &jobs.Service{DB: src.DB, Keys: src.Keys, Audit: src.Audit, Ops: src.Ops, Nomad: src.Nomad}
	vs := &vault.Service{DB: src.DB, Keys: src.Keys, Audit: src.Audit}
	is := &integration.Service{DB: src.DB, Keys: src.Keys, Nomad: src.Nomad, Vault: vs}
	s := &Workloads{DB: src.DB, Keys: src.Keys, Audit: src.Audit, DataDir: src.Dir, Jobs: js, Nomad: src.Nomad, Vault: vs, Integrations: is}
	actor := audit.Actor{ID: "fixture-admin", Name: "fixture"}
	hcl := `job "archived" { datacenters = ["*"] group "g" { task "pause" { driver = "raw_exec" config { command = "/bin/true" } } } }`
	job := jobs.Job{"ID": "archived", "Name": "archived", "Namespace": "default", "Type": "service", "Datacenters": []string{"*"}, "Stop": true, "TaskGroups": []any{
		map[string]any{"Name": "g", "Count": 1, "Tasks": []any{map[string]any{"Name": "pause", "Driver": "raw_exec", "Config": map[string]any{"command": "/bin/true"}}}},
	}}
	if err := src.Raw().Request(ctx, http.MethodPost, "jobs", map[string]any{"Job": job, "Submission": map[string]any{"Source": hcl, "Format": "hcl2", "Variables": `message = "from-file"`, "VariableFlags": map[string]string{"key": "fixture"}}}, nil); err != nil {
		t.Fatal(err)
	}
	job["ID"], job["Name"] = "json-only", "json-only"
	if err := src.Raw().Request(ctx, http.MethodPost, "jobs", map[string]any{"Job": job}, nil); err != nil {
		t.Fatal(err)
	}
	if err := sv.PutPolicy(ctx, "demo", `path "secret/data/app/demo" { capabilities = ["read"] }`); err != nil {
		t.Fatal(err)
	}
	role := map[string]any{"role_type": "jwt", "bound_audiences": []string{"vault.io"}, "bound_claims": map[string]string{"nomad_namespace": "default"}, "user_claim": "sub", "token_policies": []string{"demo"}}
	if err := sv.Request(ctx, http.MethodPost, "auth/workload/role/demo", role, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := sv.KVWrite(ctx, "secret", "app/demo", true, map[string]any{"value": "fixture-private", "exact": json.Number("9007199254740993")}, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := dv.KVWrite(ctx, "secret", "app/demo", true, map[string]any{"value": "target-private"}, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := src.DB.Writer.ExecContext(ctx, `INSERT INTO cron_jobs(id, job_key, name, cron_expr, updated_at) VALUES ('src-job','archived-job','Archived schedule','0 0 * * *',?)`, db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	if _, err := src.DB.Writer.ExecContext(ctx, `INSERT INTO cron_job_runs(id,cron_job_id,run_key,scheduled_for,trigger_type,status,started_at) VALUES ('old-run','src-job','old-key',?,'scheduled','success',?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	hash, err := crypto.HashPassword("workload-test-account")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.InsertAdmin(ctx, src.DB.Writer, &db.Admin{ID: "existing", Username: "existing-admin", PasswordHash: hash, Role: db.RoleAdmin, CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	// Exercise full exports with two clusters of each type and reusable resource names.
	migration := &Service{DB: src.DB, Keys: src.Keys, Audit: src.Audit, Ops: src.Ops, DataDir: src.Dir, Workloads: s}
	link, err := s.workloadIntegration(ctx, source)
	if err != nil {
		t.Fatal(err)
	}
	destination, err := s.workloadIntegration(ctx, target)
	if err != nil {
		t.Fatal(err)
	}
	for _, client := range []*vault.Client{sv, dv} {
		if err := client.Request(ctx, http.MethodPost, "sys/mounts/apps/shared/kv", map[string]any{"type": "kv", "options": map[string]string{"version": "2"}}, nil); err != nil {
			t.Fatal(err)
		}
		if err := client.Request(ctx, http.MethodPost, "sys/auth/teams/secondary", map[string]any{"type": "jwt"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := sv.KVWrite(ctx, "apps/shared/kv", "nested/tree/x+y", true, map[string]any{"value": "fixture-nested"}, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := sv.KVWrite(ctx, "secret", "app/deleted", true, map[string]any{"value": "fixture-deleted"}, 0); err != nil {
		t.Fatal(err)
	}
	if err := sv.Request(ctx, http.MethodDelete, "secret/data/app/deleted", nil, nil); err != nil {
		t.Fatal(err)
	}
	secondaryRole := map[string]any{
		"role_type": "jwt", "bound_audiences": []string{"vault.io"}, "user_claim": "sub", "token_policies": []string{"demo", "default"},
	}
	if err := sv.Request(ctx, http.MethodPost, "auth/teams/secondary/role/demo", secondaryRole, nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		selection       Selection
		jobs, roles, kv int
		origins         int
	}{
		{Selection{Items: []string{SelectJobs}}, 2, 0, 0, 2},
		{Selection{Items: []string{SelectRoles}}, 0, 2, 0, 2},
		{Selection{Items: []string{SelectKV}}, 0, 0, 3, 2},
		{Selection{Items: []string{SelectJobs, SelectRoles, SelectKV, "admins"}, WorkloadScope: WorkloadScope{IntegrationID: "removed-link", Namespace: "legacy"}, Paths: []string{"obsolete/path"}}, 2, 2, 3, 4},
	} {
		var out bytes.Buffer
		manifest, err := migration.Export(ctx, ExportOptions{Selection: &tc.selection, Passphrase: "fixture-bundle-pass"}, &out)
		if err != nil {
			t.Fatal(err)
		}
		tables := []string{}
		if tc.selection.has("admins") {
			tables = append(tables, "admins")
		}
		if !slices.Equal(manifest.Tables, tables) || bytes.Contains(out.Bytes(), []byte("fixture-private")) {
			t.Fatalf("unexpected selected bundle manifest: %v", manifest.Tables)
		}
		payload, err := ReadWorkloadBundle(io.NopCloser(bytes.NewReader(out.Bytes())), "fixture-bundle-pass")
		if err != nil {
			t.Fatal(err)
		}
		archive, err := openWorkload(payload, "")
		if err != nil || archive.Version != allWorkloadsVersion || len(archive.Sources) != tc.origins {
			t.Fatalf("incorrect workload sources for %v: %v", tc.selection.Items, err)
		}
		var jobs, roles, kv int
		for _, group := range archive.Sources {
			jobs += len(group.Workload.Jobs)
			roles += len(group.Workload.Roles)
			kv += len(group.Workload.Secrets)
		}
		if jobs != tc.jobs || roles != tc.roles || kv != tc.kv {
			t.Fatalf("incorrect resources for %v: jobs=%d, roles=%d, kv=%d", tc.selection.Items, jobs, roles, kv)
		}
		if !tc.selection.has("admins") {
			continue
		}
		dryRun, err := migration.Preview(ctx, "grouped", actor.ID, bytes.NewReader(out.Bytes()), "fixture-bundle-pass", StrategyMerge)
		if err != nil || dryRun.WorkloadOrigins == nil || len(*dryRun.WorkloadOrigins) != tc.origins {
			t.Fatalf("grouped origins not visible in bundle dry-run: %v", err)
		}
		if _, err := s.Preview(ctx, actor, "grouped", "nomad:"+dstCluster.ID, link.TargetClusterID, "", payload); err == nil {
			t.Fatal("accepted target of the wrong cluster type")
		}
		vaultTarget := "vault:" + destination.TargetClusterID
		preview, err := s.Preview(ctx, actor, "grouped", vaultTarget, link.TargetClusterID, "", payload)
		if err != nil || preview.Token == "" || len(preview.Items) != 6 {
			t.Fatalf("grouped Vault preview: %v, %v", preview, err)
		}
		if _, err := s.Apply(ctx, actor, "grouped", vaultTarget, destination.TargetClusterID, preview.Token, "", payload, nil); err == nil {
			t.Fatal("accepted a different source than previewed")
		}
		result, err := s.Apply(ctx, actor, "grouped", vaultTarget, link.TargetClusterID, preview.Token, "", payload, nil)
		if err != nil || result.Failed != "" || len(result.Applied) != 4 || !slices.Equal(result.Skipped, []string{"kv:secret/app/demo", "policy:default"}) {
			t.Fatalf("grouped Vault restore: %v, %v", result, err)
		}
		if _, err := dv.KVReadMigrationData(ctx, "apps/shared/kv", "nested/tree/x+y"); err != nil {
			t.Fatal(err)
		}
		syncedRoles, err := db.ListRoles(ctx, src.DB.Reader, destination.ID)
		if err != nil || len(syncedRoles) != 1 || syncedRoles[0].RoleName != "demo" || syncedRoles[0].Status != "applied" {
			t.Fatalf("expected imported role demo to sync to integration_roles: %+v %v", syncedRoles, err)
		}
		// Keep the first mount's role and policy absent for the original v1 restore assertions.
		if _, err := src.DB.Writer.ExecContext(ctx, `DELETE FROM integration_roles WHERE integration_id = ?`, destination.ID); err != nil {
			t.Fatal(err)
		}
		if err := dv.Request(ctx, http.MethodDelete, "auth/workload/role/demo", nil, nil); err != nil {
			t.Fatal(err)
		}
		if err := dv.Request(ctx, http.MethodDelete, "sys/policies/acl/demo", nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := migration.Export(ctx, ExportOptions{Selection: &Selection{}}, io.Discard); err == nil {
		t.Fatal("accepted an empty bundle selection")
	}
	review, err := s.SourcePreview(ctx, WorkloadScope{IntegrationID: source, Namespace: "*"})
	if err != nil || len(review.Paths) != 1 || review.Paths[0] != "secret/app/demo" {
		t.Fatalf("source preflight: %+v %v", review, err)
	}
	opt := WorkloadExport{WorkloadScope: WorkloadScope{IntegrationID: source, Namespace: "*"}, Review: review.Review, Paths: review.Paths, Include: []string{"admins", "cron_job_runs"}}
	oldPolicy := `path "secret/data/app/demo" { capabilities = ["read"] }`
	if err := sv.PutPolicy(ctx, "demo", oldPolicy+"\n# changed after review\n"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Export(ctx, actor, opt); err == nil {
		t.Fatal("export accepted changed source policy")
	}
	if err := sv.PutPolicy(ctx, "demo", oldPolicy); err != nil {
		t.Fatal(err)
	}
	bundle, err := s.Export(ctx, actor, opt)
	if err != nil {
		t.Fatal(err)
	}
	archive, err := openWorkload(bundle, "")
	if err != nil || len(archive.Jobs) != 2 || len(archive.Roles) != 1 {
		t.Fatalf("unexpected archive: %v", err)
	}
	for _, j := range archive.Jobs {
		if !j.Stopped || (j.ID == "archived") != (j.HCL != "") {
			t.Fatalf("incorrect job export for %s", j.ID)
		}
	}
	if _, err := src.DB.Writer.ExecContext(ctx, `DELETE FROM cron_jobs WHERE id = 'src-job'`); err != nil {
		t.Fatal(err)
	}
	stale, err := s.Preview(ctx, actor, "session", target, "", "", bundle)
	if err != nil || stale.Token == "" {
		t.Fatalf("initial preflight: %+v %v", stale, err)
	}
	if _, err := dv.KVWrite(ctx, "secret", "app/demo", true, map[string]any{"value": "changed-target"}, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Apply(ctx, actor, "session", target, "", stale.Token, "", bundle, []string{"kv:secret/app/demo"}); err == nil {
		t.Fatal("accepted stale target preflight")
	}
	preview, err := s.Preview(ctx, actor, "session", target, "", "", bundle)
	if err != nil || preview.Token == "" {
		t.Fatalf("preflight: %+v %v", preview, err)
	}
	redacted, _ := json.Marshal(preview)
	if bytes.Contains(redacted, []byte("fixture-private")) || bytes.Contains(redacted, []byte(hash)) {
		t.Fatal("preview contains private data")
	}
	if _, err := s.Apply(ctx, actor, "wrong-session", target, "", preview.Token, "", bundle, nil); err == nil {
		t.Fatal("accepted foreign preview")
	}
	result, err := s.Apply(ctx, actor, "session", target, "", preview.Token, "", bundle, nil)
	if err != nil || result.Failed != "" || result.HistoryID == "" {
		t.Fatalf("restore: %+v %v", result, err)
	}
	if _, err := s.Apply(ctx, actor, "session", target, "", preview.Token, "", bundle, nil); err == nil {
		t.Fatal("accepted consumed preview")
	}
	for _, id := range []string{"archived", "json-only"} {
		var j struct{ Stop bool }
		if err := dst.Raw().Request(ctx, http.MethodGet, "job/"+id, nil, &j); err != nil || !j.Stop {
			t.Fatalf("stopped job %s was not restored: %v", id, err)
		}
	}
	var sub struct{ Source, Variables string }
	if err := dst.Raw().Request(ctx, http.MethodGet, "job/archived/submission?version=0", nil, &sub); err != nil || sub.Source != hcl || sub.Variables != `message = "from-file"` {
		t.Fatalf("HCL source and variables were not restored: %v", err)
	}
	secret, err := dv.KVReadMigrationData(ctx, "secret", "app/demo")
	if err != nil || string(secret["value"].(json.RawMessage)) != `"changed-target"` {
		t.Fatalf("unapproved secret was overwritten: %v", err)
	}
	if policy, err := dv.GetPolicy(ctx, "demo"); err != nil || policy != oldPolicy {
		t.Fatalf("policy was not restored: %v", err)
	}
	var restoredRole struct {
		Data map[string]any `json:"data"`
	}
	if err := dv.Request(ctx, http.MethodGet, "auth/workload/role/demo", nil, &restoredRole); err != nil || len(workloadRolePolicies(restoredRole.Data)) != 1 || workloadRolePolicies(restoredRole.Data)[0] != "demo" {
		t.Fatalf("JWT role was not restored: %v", err)
	}
	opt.Passphrase = "encrypted-fixture-passphrase"
	encrypted, err := s.Export(ctx, actor, opt)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encrypted, []byte("fixture-private")) {
		t.Fatal("encrypted bundle contains plaintext KV values")
	}
	approve, err := s.Preview(ctx, actor, "session", target, "", opt.Passphrase, encrypted)
	if err != nil || approve.Token == "" {
		t.Fatalf("encrypted bundle preflight: %+v %v", approve, err)
	}
	if r, err := s.Apply(ctx, actor, "session", target, "", approve.Token, opt.Passphrase, encrypted, []string{"kv:secret/app/demo"}); err != nil || r.Failed != "" {
		t.Fatalf("approved overwrite: %+v %v", r, err)
	}
	sourceSecret, err := sv.KVReadMigrationData(ctx, "secret", "app/demo")
	if err != nil {
		t.Fatal(err)
	}
	secret, err = dv.KVReadMigrationData(ctx, "secret", "app/demo")
	if err != nil || workloadFingerprint(secret) != workloadFingerprint(sourceSecret) {
		t.Fatalf("restored secret differs from the data returned by Vault: %v", err)
	}
	history, err := s.HistoryData(ctx, result.HistoryID)
	if err != nil || !bytes.Contains(history, []byte("Archived schedule")) {
		t.Fatalf("unmatched schedule was not archived: %v", err)
	}
	if _, err := db.GetCronJobByKey(context.Background(), src.DB.Reader, "archived-job"); err != db.ErrNotFound {
		t.Fatalf("history recreated a schedule: %v", err)
	}
}

// TestWorkloadAutoCreateMissingKVMount verifies missing KV v2 mounts are created on apply while conflicting mounts stay blocked.
func TestWorkloadAutoCreateMissingKVMount(t *testing.T) {
	ctx := t.Context()
	svc := instance(t, 1)
	now := svc.DB.Now()
	vs := &vault.Service{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit}
	w := &Workloads{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit, Vault: vs}
	actor := audit.Actor{ID: "fixture-admin", Name: "fixture"}

	var (
		mu      sync.Mutex
		mounts  = map[string]vault.Mount{"legacy/": {Type: "kv", Options: map[string]string{"version": "1"}}, "existing/": {Type: "kv", Options: map[string]string{"version": "2"}}}
		created = map[string]int{}
		written = map[string]map[string]any{}
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/sys/health":
			_, _ = io.WriteString(w, `{"initialized":true,"sealed":false,"standby":false}`)
		case r.URL.Path == "/v1/sys/mounts" && r.Method == http.MethodGet:
			mu.Lock()
			defer mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"data": mounts})
		case strings.HasPrefix(r.URL.Path, "/v1/sys/mounts/") && r.Method == http.MethodPost:
			mount := strings.TrimPrefix(r.URL.Path, "/v1/sys/mounts/")
			var body struct {
				Type    string            `json:"type"`
				Options map[string]string `json:"options"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			defer mu.Unlock()
			mounts[mount+"/"] = vault.Mount{Type: body.Type, Options: body.Options}
			created[mount]++
			w.WriteHeader(http.StatusNoContent)
		case strings.Contains(r.URL.Path, "/data/") && r.Method == http.MethodPost:
			key := strings.TrimPrefix(r.URL.Path, "/v1/")
			var body struct {
				Data map[string]any `json:"data"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			defer mu.Unlock()
			written[key] = body.Data
			_, _ = io.WriteString(w, `{"data":{"version":1}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	vaultID := db.NewID()
	if err := db.InsertCluster(ctx, svc.DB.Writer, &db.Cluster{ID: vaultID, Name: "target-vault", Type: "vault", Mode: "single", PublicAPIURL: server.URL, InitState: db.InitInitialized, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertSSHKey(ctx, svc.DB.Writer, &db.SSHKey{ID: "k", Name: "k", Algorithm: "ed25519", PublicKey: "fixture", PrivateKeyEncrypted: "fixture", Fingerprint: "fp", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DB.Writer.ExecContext(ctx, `INSERT INTO nodes(id,name,host,ssh_user,ssh_key_id,created_at,updated_at) VALUES('n1','n1','127.0.0.1','root','k',?,?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertClusterNode(ctx, svc.DB.Writer, &db.ClusterNode{ID: db.NewID(), ClusterID: vaultID, ClusterType: "vault", NodeID: "n1", Role: "voter", APIAddr: server.URL, InstallState: "installed", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	custody := &db.VaultCustody{ClusterID: vaultID, KeyShares: 1, KeyThreshold: 1, UpdatedAt: now}
	if err := db.InsertCustody(ctx, svc.DB.Writer, custody); err != nil {
		t.Fatal(err)
	}
	custody.Initialized = true
	var err error
	if custody.AdminTokenEncrypted, err = svc.Keys.EncryptString("fixture-token", db.VaultAdminTokenAAD(vaultID)); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveCustody(ctx, svc.DB.Writer, custody, now); err != nil {
		t.Fatal(err)
	}

	target := "vault:" + vaultID
	seal := func(payload string) []byte {
		var buf bytes.Buffer
		if err := snapstore.SealStream(&buf, strings.NewReader(payload), workloadMagic, map[string]int{"version": 2}, ""); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}

	// Missing mounts are warned and created once during apply.
	bundle := seal(`{"version":2,"sources":[{"id":"src-vault","name":"src","type":"vault","workload":{"version":2,"secrets":[{"mount":"secret","path":"app/a","data":{"k":"v1"}},{"mount":"secret","path":"app/b","data":{"k":"v2"}},{"mount":"apps/shared/kv","path":"db","data":{"k":"v3"}}]}}]}`)
	stale, err := w.Preview(ctx, actor, "s1", target, "src-vault", "", bundle)
	if err != nil || stale.Token == "" || len(stale.Blocked) != 0 {
		t.Fatalf("expected preview to allow missing mounts: %+v %v", stale, err)
	}
	for _, want := range []string{"导入时将自动创建目标 Vault KV v2 挂载 apps/shared/kv", "导入时将自动创建目标 Vault KV v2 挂载 secret"} {
		if !slices.Contains(stale.Warnings, want) {
			t.Fatalf("missing warning %q in %v", want, stale.Warnings)
		}
	}

	// Creating a mount out-of-band invalidates the preview token state.
	mu.Lock()
	mounts["secret/"] = vault.Mount{Type: "kv", Options: map[string]string{"version": "2"}}
	mu.Unlock()
	if _, err := w.Apply(ctx, actor, "s1", target, "src-vault", stale.Token, "", bundle, nil); err == nil {
		t.Fatal("expected stale preview error when mount changed out-of-band")
	}
	mu.Lock()
	delete(mounts, "secret/")
	mu.Unlock()

	preview, err := w.Preview(ctx, actor, "s1", target, "src-vault", "", bundle)
	if err != nil || preview.Token == "" {
		t.Fatalf("re-preview failed: %+v %v", preview, err)
	}
	res, err := w.Apply(ctx, actor, "s1", target, "src-vault", preview.Token, "", bundle, nil)
	if err != nil || res.Failed != "" || len(res.Applied) != 3 {
		t.Fatalf("apply with auto-created mounts failed: %+v %v", res, err)
	}
	mu.Lock()
	if created["secret"] != 1 || created["apps/shared/kv"] != 1 || len(written) != 3 {
		t.Fatalf("unexpected mount creations or writes: created=%v written=%v", created, written)
	}
	mu.Unlock()

	// Existing non-KV-v2 mounts and overlapping paths must still be blocked.
	nonV2 := seal(`{"version":2,"sources":[{"id":"src-vault","name":"src","type":"vault","workload":{"version":2,"secrets":[{"mount":"legacy","path":"app/a","data":{"k":"v1"}}]}}]}`)
	blocked, err := w.Preview(ctx, actor, "s1", target, "src-vault", "", nonV2)
	if err != nil || blocked.Token != "" || !slices.Contains(blocked.Blocked, "目标 Vault 挂载 legacy 已存在但不是 KV v2") {
		t.Fatalf("expected non-KV-v2 mount to be blocked: %+v %v", blocked, err)
	}
	overlap := seal(`{"version":2,"sources":[{"id":"src-vault","name":"src","type":"vault","workload":{"version":2,"secrets":[{"mount":"existing/sub","path":"app/a","data":{"k":"v1"}}]}}]}`)
	blockedOverlap, err := w.Preview(ctx, actor, "s1", target, "src-vault", "", overlap)
	if err != nil || blockedOverlap.Token != "" || !slices.Contains(blockedOverlap.Blocked, "目标 Vault 挂载 existing/sub 与现有挂载 existing 路径冲突") {
		t.Fatalf("expected overlapping mount to be blocked: %+v %v", blockedOverlap, err)
	}
}

// TestWorkloadSyncImportedRoleToIntegration verifies imported Vault JWT roles sync to matching cluster_integrations.
func TestWorkloadSyncImportedRoleToIntegration(t *testing.T) {
	ctx := t.Context()
	svc := instance(t, 1)
	now := svc.DB.Now()
	vs := &vault.Service{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit}
	w := &Workloads{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit, Vault: vs}
	actor := audit.Actor{ID: "fixture-admin", Name: "fixture"}

	var (
		mu          sync.Mutex
		vaultRole   map[string]any
		vaultPolicy string
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/sys/health":
			_, _ = io.WriteString(w, `{"initialized":true,"sealed":false,"standby":false}`)
		case r.URL.Path == "/v1/sys/auth" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{
				"jwt-nomad/": map[string]any{"type": "jwt", "accessor": "auth_jwt_target123"},
				"other-jwt/": map[string]any{"type": "jwt", "accessor": "auth_jwt_other456"},
			}})
		case r.URL.Path == "/v1/sys/policies/acl/nomad-demo-web" && r.Method == http.MethodGet:
			mu.Lock()
			defer mu.Unlock()
			if vaultPolicy == "" {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"policy": vaultPolicy}})
		case r.URL.Path == "/v1/sys/policies/acl/nomad-demo-web" && r.Method == http.MethodPut:
			var body struct {
				Policy string `json:"policy"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			vaultPolicy = body.Policy
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case r.URL.Path == "/v1/auth/jwt-nomad/role/web" && r.Method == http.MethodGet:
			mu.Lock()
			defer mu.Unlock()
			if vaultRole == nil {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": vaultRole})
		case r.URL.Path == "/v1/auth/jwt-nomad/role/web" && r.Method == http.MethodPost:
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			vaultRole = body
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case r.URL.Path == "/v1/auth/other-jwt/role/extra" && r.Method == http.MethodGet:
			http.NotFound(w, r)
		case r.URL.Path == "/v1/auth/other-jwt/role/extra" && r.Method == http.MethodPost:
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	nomadID, vaultID, intID := db.NewID(), db.NewID(), db.NewID()
	if err := db.InsertCluster(ctx, svc.DB.Writer, &db.Cluster{ID: nomadID, Name: "nomad1", Type: "nomad", Mode: "single", InitState: db.InitInitialized, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertCluster(ctx, svc.DB.Writer, &db.Cluster{ID: vaultID, Name: "vault1", Type: "vault", Mode: "single", PublicAPIURL: server.URL, InitState: db.InitInitialized, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertSSHKey(ctx, svc.DB.Writer, &db.SSHKey{ID: "k", Name: "k", Algorithm: "ed25519", PublicKey: "fixture", PrivateKeyEncrypted: "fixture", Fingerprint: "fp", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DB.Writer.ExecContext(ctx, `INSERT INTO nodes(id,name,host,ssh_user,ssh_key_id,created_at,updated_at) VALUES('n1','n1','127.0.0.1','root','k',?,?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertClusterNode(ctx, svc.DB.Writer, &db.ClusterNode{ID: db.NewID(), ClusterID: vaultID, ClusterType: "vault", NodeID: "n1", Role: "voter", APIAddr: server.URL, InstallState: "installed", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	custody := &db.VaultCustody{ClusterID: vaultID, KeyShares: 1, KeyThreshold: 1, UpdatedAt: now}
	if err := db.InsertCustody(ctx, svc.DB.Writer, custody); err != nil {
		t.Fatal(err)
	}
	custody.Initialized = true
	var err error
	if custody.AdminTokenEncrypted, err = svc.Keys.EncryptString("fixture-token", db.VaultAdminTokenAAD(vaultID)); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveCustody(ctx, svc.DB.Writer, custody, now); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertIntegration(ctx, svc.DB.Writer, &db.Integration{
		ID: intID, Name: "demo", Type: integration.TypeNomadVault, SourceClusterID: nomadID, TargetClusterID: vaultID, AuthPath: "jwt-nomad", Status: "applied", CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}

	var buf bytes.Buffer
	payload := `{"version":2,"sources":[{"id":"src-vault","name":"src","type":"vault","workload":{"version":2,"auth_mounts":{"jwt-nomad":{"accessor":"auth_jwt_src123","type":"jwt"},"other-jwt":{"accessor":"auth_jwt_other_src","type":"jwt"}},"policies":{"default":"","nomad-demo-web":"path \"secret/data/apps/web\" {\n  capabilities = [\"read\"]\n}\n"},"roles":[{"mount":"jwt-nomad","name":"web","data":{"role_type":"jwt","bound_claims":{"nomad_namespace":"prod","nomad_job_id":"web"},"token_policies":["nomad-demo-web"],"token_period":1800}},{"mount":"other-jwt","name":"extra","data":{"role_type":"jwt","token_policies":["default"]}}]}}]}`
	if err := snapstore.SealStream(&buf, strings.NewReader(payload), workloadMagic, map[string]int{"version": 2}, ""); err != nil {
		t.Fatal(err)
	}
	bundle := buf.Bytes()

	target := "vault:" + vaultID
	preview, err := w.Preview(ctx, actor, "s1", target, "src-vault", "", bundle)
	if err != nil || preview.Token == "" {
		t.Fatalf("preview failed: %+v %v", preview, err)
	}
	res, err := w.Apply(ctx, actor, "s1", target, "src-vault", preview.Token, "", bundle, nil)
	if err != nil || res.Failed != "" || len(res.Applied) != 3 {
		t.Fatalf("apply failed: %+v %v", res, err)
	}

	roles, err := db.ListRoles(ctx, svc.DB.Reader, intID)
	if err != nil || len(roles) != 1 {
		t.Fatalf("expected 1 synced integration role, got %+v (%v)", roles, err)
	}
	r := roles[0]
	if r.RoleName != "web" || r.PolicyName != "nomad-demo-web" || r.Status != "applied" || r.TokenPeriod != "30m" || r.SecretPathsJSON != `["secret/apps/web"]` || !strings.Contains(r.BoundClaimsJSON, `"nomad_namespace":"prod"`) || !strings.Contains(r.CustomPolicyHCL, `secret/data/apps/web`) {
		t.Fatalf("unexpected synced role fields: %+v", r)
	}

	// Overwriting an existing role updates the existing row in place rather than failing uniqueness.
	bundle2 := func() []byte {
		var b bytes.Buffer
		p := `{"version":2,"sources":[{"id":"src-vault","name":"src","type":"vault","workload":{"version":2,"auth_mounts":{"jwt-nomad":{"accessor":"auth_jwt_src123","type":"jwt"}},"policies":{"nomad-demo-web":"path \"secret/data/apps/web-v2\" {\n  capabilities = [\"read\"]\n}\n"},"roles":[{"mount":"jwt-nomad","name":"web","data":{"role_type":"jwt","bound_claims":{"nomad_namespace":"staging"},"token_policies":["nomad-demo-web"],"token_period":7200}}]}}]}`
		if err := snapstore.SealStream(&b, strings.NewReader(p), workloadMagic, map[string]int{"version": 2}, ""); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}()
	preview2, err := w.Preview(ctx, actor, "s1", target, "src-vault", "", bundle2)
	if err != nil || preview2.Token == "" {
		t.Fatalf("second preview failed: %+v %v", preview2, err)
	}
	res2, err := w.Apply(ctx, actor, "s1", target, "src-vault", preview2.Token, "", bundle2, []string{"policy:nomad-demo-web", "role:jwt-nomad/web"})
	if err != nil || res2.Failed != "" {
		t.Fatalf("overwrite apply failed: %+v %v", res2, err)
	}
	roles2, err := db.ListRoles(ctx, svc.DB.Reader, intID)
	if err != nil || len(roles2) != 1 || roles2[0].ID != r.ID || roles2[0].TokenPeriod != "2h" || roles2[0].SecretPathsJSON != `["secret/apps/web-v2"]` {
		t.Fatalf("expected updated existing role row, got %+v (%v)", roles2, err)
	}
}

// TestWorkloadImportJobStopControl verifies running exported jobs default to stopped on import
// while preserving the exported source status and supporting explicit opt-out.
func TestWorkloadImportJobStopControl(t *testing.T) {
	ctx := t.Context()
	svc := instance(t, 1)
	now := svc.DB.Now()

	var (
		mu        sync.Mutex
		submitted = map[string]bool{}
		existing  = map[string]bool{}
	)
	nomadSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/status/leader" && r.Method == http.MethodGet:
			_, _ = io.WriteString(w, `"127.0.0.1:4647"`)
		case r.URL.Path == "/v1/namespaces" && r.Method == http.MethodGet:
			_, _ = io.WriteString(w, `[{"Name":"default"}]`)
		case strings.HasPrefix(r.URL.Path, "/v1/job/") && strings.HasSuffix(r.URL.Path, "/versions") && r.Method == http.MethodGet:
			_, _ = io.WriteString(w, `{"Versions":[]}`)
		case strings.HasPrefix(r.URL.Path, "/v1/job/") && r.Method == http.MethodGet:
			id := strings.TrimPrefix(r.URL.Path, "/v1/job/")
			mu.Lock()
			ok := existing[id]
			stop := submitted[id]
			mu.Unlock()
			if !ok {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"ID": id, "Namespace": "default", "Stop": stop, "Version": 1, "JobModifyIndex": 10})
		case r.URL.Path == "/v1/jobs" && r.Method == http.MethodPost:
			var body struct {
				Job map[string]any `json:"Job"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			id, _ := body.Job["ID"].(string)
			stop, _ := body.Job["Stop"].(bool)
			mu.Lock()
			existing[id] = true
			submitted[id] = stop
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"EvalID": "eval-1", "JobModifyIndex": 10})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(nomadSrv.Close)

	nomadID := db.NewID()
	encTok, err := svc.Keys.EncryptString("fixture-nomad-token", db.ClusterAdminTokenAAD(nomadID))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.InsertCluster(ctx, svc.DB.Writer, &db.Cluster{ID: nomadID, Name: "target-nomad", Type: "nomad", Mode: "single", PublicAPIURL: nomadSrv.URL, AdminTokenEncrypted: encTok, InitState: db.InitInitialized, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertSSHKey(ctx, svc.DB.Writer, &db.SSHKey{ID: "k", Name: "k", Algorithm: "ed25519", PublicKey: "fixture", PrivateKeyEncrypted: "fixture", Fingerprint: "fp", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DB.Writer.ExecContext(ctx, `INSERT INTO nodes(id,name,host,ssh_user,ssh_key_id,created_at,updated_at) VALUES('n1','n1','127.0.0.1','root','k',?,?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertClusterNode(ctx, svc.DB.Writer, &db.ClusterNode{ID: db.NewID(), ClusterID: nomadID, ClusterType: "nomad", NodeID: "n1", Role: nomad.RoleServerClient, APIAddr: nomadSrv.URL, InstallState: "installed", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	nomadSvc := &nomad.Service{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit}
	js := &jobs.Service{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit, Ops: svc.Ops, Nomad: nomadSvc}
	w := &Workloads{DB: svc.DB, Keys: svc.Keys, Audit: svc.Audit, Jobs: js, Nomad: nomadSvc}
	actor := audit.Actor{ID: "fixture-admin", Name: "fixture"}

	payload := `{"version":2,"sources":[{"id":"src-nomad","name":"src","type":"nomad","workload":{"version":2,"jobs":[{"id":"live-svc","namespace":"default","status":"running","stopped":false,"job":{"ID":"live-svc","Name":"live-svc","Namespace":"default","Type":"service","Stop":false,"TaskGroups":[]}},{"id":"idle-svc","namespace":"default","status":"dead","stopped":true,"job":{"ID":"idle-svc","Name":"idle-svc","Namespace":"default","Type":"service","Stop":true,"TaskGroups":[]}}]}}]}`
	var buf bytes.Buffer
	if err := snapstore.SealStream(&buf, strings.NewReader(payload), workloadMagic, map[string]int{"version": 2}, ""); err != nil {
		t.Fatal(err)
	}
	bundle := buf.Bytes()
	target := "nomad:" + nomadID

	// Preview preserves source running/stopped state.
	preview, err := w.Preview(ctx, actor, "s1", target, "src-nomad", "", bundle)
	if err != nil || preview.Token == "" || len(preview.Items) != 2 {
		t.Fatalf("preview failed: %+v %v", preview, err)
	}
	for _, item := range preview.Items {
		if item.Name == "default/live-svc" && item.Stopped {
			t.Fatalf("expected live-svc preview to preserve source running state: %+v", item)
		}
		if item.Name == "default/idle-svc" && !item.Stopped {
			t.Fatalf("expected idle-svc preview to preserve source stopped state: %+v", item)
		}
	}

	// Default Apply forces all imported jobs into stopped state.
	res, err := w.Apply(ctx, actor, "s1", target, "src-nomad", preview.Token, "", bundle, nil)
	if err != nil || res.Failed != "" || len(res.Applied) != 2 {
		t.Fatalf("default apply failed: %+v %v", res, err)
	}
	mu.Lock()
	liveStop, idleStop := submitted["live-svc"], submitted["idle-svc"]
	mu.Unlock()
	if !liveStop || !idleStop {
		t.Fatalf("expected default apply to stop both jobs, got live=%v idle=%v", liveStop, idleStop)
	}

	// Explicit StopJobs=false restores the source state on overwrite.
	preview2, err := w.Preview(ctx, actor, "s1", target, "src-nomad", "", bundle)
	if err != nil || preview2.Token == "" {
		t.Fatalf("second preview failed: %+v %v", preview2, err)
	}
	res2, err := w.ApplyWithOptions(ctx, actor, "s1", target, "src-nomad", preview2.Token, "", bundle, WorkloadApplyOptions{
		Overwrite: []string{"job:default/live-svc", "job:default/idle-svc"},
		StopJobs:  false,
	})
	if err != nil || res2.Failed != "" || len(res2.Applied) != 2 {
		t.Fatalf("apply with StopJobs=false failed: %+v %v", res2, err)
	}
	mu.Lock()
	liveStop, idleStop = submitted["live-svc"], submitted["idle-svc"]
	mu.Unlock()
	if liveStop || !idleStop {
		t.Fatalf("expected StopJobs=false to restore live=false idle=true, got live=%v idle=%v", liveStop, idleStop)
	}
}
