package db

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"nomad-deck/internal/crypto"
)

func TestOpenIsIdempotentAndChecksKeys(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "t.db")
	d, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	v, err := d.SchemaVersion(ctx)
	if err != nil || v < 1 {
		t.Fatalf("schema version %d %v", v, err)
	}
	kr1, _ := crypto.NewKeyringForTest(make([]byte, 32))
	ct, _ := kr1.EncryptString("x", SSHKeyAAD("k1"))
	if err := InsertSSHKey(ctx, d.Writer, &SSHKey{ID: "k1", Name: "k", Algorithm: "ed25519", PublicKey: "p",
		PrivateKeyEncrypted: ct, Fingerprint: "f", CreatedAt: d.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := PutSetting(ctx, d.Writer, "proxy.password", "not-a-ciphertext", true, d.NowString()); err != nil {
		t.Fatal(err)
	}
	d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal("reopen must not re-apply migrations:", err)
	}
	defer d.Close()
	problems, err := CheckKeyIDs(ctx, d.Reader, crypto.KeyIDOf, kr1.Has)
	if err != nil {
		t.Fatal(err)
	}
	if len(problems) != 1 || problems[0].Field != "system_settings.value" {
		t.Fatalf("expected one malformed secret setting, got %v", problems)
	}
	other := []byte("0123456789abcdef0123456789abcdef")
	kr2, _ := crypto.NewKeyringForTest(other)
	problems, _ = CheckKeyIDs(ctx, d.Reader, crypto.KeyIDOf, kr2.Has)
	if len(problems) != 2 {
		t.Fatalf("expected unknown key + malformed, got %v", problems)
	}
}

func TestAuditListFilters(t *testing.T) {
	ctx := context.Background()
	d, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	for i, act := range []string{"auth.login", "auth.login", "admin.create"} {
		res := "success"
		if i == 1 {
			res = "failed"
		}
		if err := InsertAuditLog(ctx, d.Writer, &AuditLog{ID: NewID(), Action: act, ResourceName: "alice_%",
			RequestSummaryJSON: "{}", Result: res, CreatedAt: d.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	logs, _ := ListAuditLogs(ctx, d.Reader, AuditFilter{Action: "auth.login", Result: "failed"})
	if len(logs) != 1 {
		t.Fatalf("filter: %d", len(logs))
	}
	logs, _ = ListAuditLogs(ctx, d.Reader, AuditFilter{Keyword: "e_%"})
	if len(logs) != 3 {
		t.Fatalf("keyword with wildcards must be literal: %d", len(logs))
	}
	page, _ := ListAuditLogs(ctx, d.Reader, AuditFilter{Limit: 2})
	rest, _ := ListAuditLogs(ctx, d.Reader, AuditFilter{Before: page[1].ID})
	if len(page) != 2 || len(rest) != 1 {
		t.Fatalf("pagination: %d %d", len(page), len(rest))
	}
}

func TestNodesAllowSharedMachineIDWithForeignKeysIntact(t *testing.T) {
	ctx := context.Background()
	d, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	now := d.Now()
	if err := InsertSSHKey(ctx, d.Writer, &SSHKey{
		ID: "k1", Name: "default", Algorithm: "ed25519", PublicKey: "ssh-ed25519 AAAA",
		PrivateKeyEncrypted: "ct", Fingerprint: "SHA256:abc", IsDefault: true, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	for _, n := range []*Node{
		{ID: "n1", Name: "node-1", Host: "10.0.0.1", SSHPort: 22, SSHUser: "root", SSHKeyID: "k1", CreatedAt: now, UpdatedAt: now},
		{ID: "n2", Name: "node-2", Host: "10.0.0.2", SSHPort: 22, SSHUser: "root", SSHKeyID: "k1", CreatedAt: now, UpdatedAt: now},
	} {
		if err := InsertNode(ctx, d.Writer, n); err != nil {
			t.Fatal(err)
		}
		n.MachineID = "shared-clone-mid"
		n.Status = "online"
		if err := UpdateNodeProbe(ctx, d.Writer, n, now); err != nil {
			t.Fatalf("UpdateNodeProbe(%s) failed: %v", n.ID, err)
		}
	}
	rows, err := ListNodesByMachineID(ctx, d.Reader, "shared-clone-mid")
	if err != nil || len(rows) != 2 {
		t.Fatalf("expected 2 nodes sharing machine_id, got %d (%v)", len(rows), err)
	}
}

func TestMigrationSafeKeepBackupWeekly(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "t.db")
	d, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}

	// Simulate an existing DB with the legacy daily default before migrations 14 and 15.
	now := d.Now()
	if err := InsertCronJob(ctx, d.Writer, &CronJob{
		ID: "sk1", JobKey: SafeKeepBackupJobKey, Name: SafeKeepBackupJobName,
		ScheduleType: "cron", CronExpr: "30 1 * * *", TimeoutSeconds: 1800,
		OverlapPolicy: "skip_if_running", MisfirePolicy: "skip", Enabled: true,
		IsBuiltin: true, NextRunAt: now.Add(time.Hour), UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version IN (14, 15)`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	got, err := GetCronJobByKey(ctx, d.Reader, SafeKeepBackupJobKey)
	if err != nil {
		t.Fatal(err)
	}
	if got.CronExpr != "0 0 * * 1" || got.ScheduleType != "weekly" || !got.NextRunAt.IsZero() {
		t.Fatalf("expected legacy daily default to migrate to weekly preset, got %+v", got)
	}

	// Upgrading from 30 1 * * 0 (migration 14) must also switch to the weekly Monday preset.
	got.ScheduleType = "cron"
	got.CronExpr = "30 1 * * 0"
	got.NextRunAt = now.Add(time.Hour)
	if err := UpdateCronJob(ctx, d.Writer, got); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 15`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	got, err = GetCronJobByKey(ctx, d.Reader, SafeKeepBackupJobKey)
	if err != nil {
		t.Fatal(err)
	}
	if got.CronExpr != "0 0 * * 1" || got.ScheduleType != "weekly" || !got.NextRunAt.IsZero() {
		t.Fatalf("expected Sunday cron default to migrate to weekly preset, got %+v", got)
	}

	// Custom user schedules must be preserved when migration 15 runs.
	got.ScheduleType = "cron"
	got.CronExpr = "0 4 * * 5"
	if err := UpdateCronJob(ctx, d.Writer, got); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 15`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	got, err = GetCronJobByKey(ctx, d.Reader, SafeKeepBackupJobKey)
	if err != nil {
		t.Fatal(err)
	}
	if got.CronExpr != "0 4 * * 5" {
		t.Fatalf("expected custom schedule to be preserved, got %q", got.CronExpr)
	}
}

func TestMigrationSafeKeepDefaultSMTPSelection(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "test.db")
	d, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	now := d.NowString()
	if err := PutSettingJSON(ctx, d.Writer, "backup.selection", map[string]any{
		"items": []string{"nomad_jobs", "vault_kv", "vault_jwt_roles", "safekeep_config"},
	}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 18`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	var sel struct {
		Items []string `json:"items"`
	}
	if err := GetSettingJSON(ctx, d.Reader, "backup.selection", &sel); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range sel.Items {
		if item == "smtp_config" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected smtp_config appended by migration 18, got %v", sel.Items)
	}
}

func TestUpdateClusterSettingsPreservesRenamedName(t *testing.T) {
	ctx := context.Background()
	d, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	now := d.Now()
	cl := &Cluster{ID: NewID(), Name: "old-name", Type: "nomad", Mode: "single", ConfigJSON: `{"a":1}`, CreatedAt: now, UpdatedAt: now}
	if err := InsertCluster(ctx, d.Writer, cl); err != nil {
		t.Fatal(err)
	}
	// Simulate a settings caller that loaded the cluster before RenameCluster ran.
	stale, err := GetCluster(ctx, d.Reader, cl.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := RenameCluster(ctx, d.Writer, cl.ID, "new-name", d.Now()); err != nil {
		t.Fatal(err)
	}
	stale.PublicAPIURL = "https://nomad.example.com:4646"
	stale.ConfigJSON = `{"a":2}`
	if err := UpdateClusterSettings(ctx, d.Writer, stale, d.Now()); err != nil {
		t.Fatal(err)
	}
	got, err := GetCluster(ctx, d.Reader, cl.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "new-name" {
		t.Fatalf("UpdateClusterSettings clobbered renamed name: got %q, want %q", got.Name, "new-name")
	}
	if got.PublicAPIURL != "https://nomad.example.com:4646" || got.ConfigJSON != `{"a":2}` {
		t.Fatalf("settings were not saved: %+v", got)
	}
}

func TestMigrationSystemProxyCheckAbnormalInterval(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "proxy_abn.db")
	d, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	now := d.Now()
	if err := InsertCronJob(ctx, d.Writer, &CronJob{
		ID: "spc1", JobKey: "system_proxy_check", Name: "系统代理连通性检测",
		ScheduleType: "cron", CronExpr: "*/30 * * * *", TimeoutSeconds: 300,
		OverlapPolicy: "skip_if_running", MisfirePolicy: "skip", Enabled: true,
		ConfigJSON: "{}", IsBuiltin: true, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 31`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	// Unset config gets default abnormal_interval=2m on upgrade.
	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	got, err := GetCronJobByKey(ctx, d.Reader, "system_proxy_check")
	if err != nil {
		t.Fatal(err)
	}
	if got.ConfigJSON != `{"abnormal_interval":"2m"}` {
		t.Fatalf("expected default abnormal_interval=2m after migration 31, got %q", got.ConfigJSON)
	}

	// Custom value (e.g. 5m) must be preserved if migration runs again.
	got.ConfigJSON = `{"abnormal_interval":"5m"}`
	if err := UpdateCronJob(ctx, d.Writer, got); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 31`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	got, err = GetCronJobByKey(ctx, d.Reader, "system_proxy_check")
	if err != nil {
		t.Fatal(err)
	}
	if got.ConfigJSON != `{"abnormal_interval":"5m"}` {
		t.Fatalf("expected custom abnormal_interval=5m preserved, got %q", got.ConfigJSON)
	}

	// If user disables abnormal_interval (clears to {}), reopening DB must not re-apply migration 31.
	got.ConfigJSON = `{}`
	if err := UpdateCronJob(ctx, d.Writer, got); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	got, err = GetCronJobByKey(ctx, d.Reader, "system_proxy_check")
	if err != nil {
		t.Fatal(err)
	}
	if got.ConfigJSON != `{}` {
		t.Fatalf("expected cleared config preserved across reopen, got %q", got.ConfigJSON)
	}
}

func TestMigration32HealthCheckAbnormalIntervalDefault(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "test.db")
	d, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	now := d.Now()
	for _, j := range []*CronJob{
		{ID: NewID(), JobKey: "cluster_health_check", Name: "主机与集群健康巡检", ScheduleType: "cron", CronExpr: "*/5 * * * *", TimeoutSeconds: 300, OverlapPolicy: "skip_if_running", MisfirePolicy: "skip", Enabled: true, ConfigJSON: "{}", IsBuiltin: true, UpdatedAt: now},
		{ID: NewID(), JobKey: "job_health_check", Name: "Job 中心健康巡检", ScheduleType: "every_10_minutes", CronExpr: "*/10 * * * *", TimeoutSeconds: 300, OverlapPolicy: "skip_if_running", MisfirePolicy: "skip", Enabled: true, ConfigJSON: `{"abnormal_interval":"5m"}`, IsBuiltin: true, UpdatedAt: now},
	} {
		if err := InsertCronJob(ctx, d.Writer, j); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := d.Writer.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 32`); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()

	d, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	c, err := GetCronJobByKey(ctx, d.Reader, "cluster_health_check")
	if err != nil || c.ConfigJSON != `{"abnormal_interval":"2m"}` {
		t.Fatalf("cluster_health_check expected default 2m, got %+v err=%v", c, err)
	}
	j, err := GetCronJobByKey(ctx, d.Reader, "job_health_check")
	if err != nil || j.ConfigJSON != `{"abnormal_interval":"5m"}` {
		t.Fatalf("job_health_check expected custom 5m preserved, got %+v err=%v", j, err)
	}
}
