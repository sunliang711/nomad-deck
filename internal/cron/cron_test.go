package cron

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

var admin = audit.Actor{ID: "a1", Name: "root"}

func newScheduler(t *testing.T, d *db.DB, engine *ops.Engine) *Scheduler {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s := &Scheduler{DB: d, Audit: &audit.Recorder{DB: d, Log: log}, Ops: engine, Log: log}
	return s
}

func testDB(t *testing.T) (*db.DB, *ops.Engine) {
	t.Helper()
	dir := t.TempDir()
	d, err := db.Open(context.Background(), filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	engine := ops.NewEngine(d, slog.New(slog.NewTextHandler(io.Discard, nil)), dir)
	t.Cleanup(engine.Wait)
	return d, engine
}

func jobByKey(t *testing.T, s *Scheduler, key string) *db.CronJob {
	t.Helper()
	j, err := db.GetCronJobByKey(context.Background(), s.DB.Reader, key)
	if err != nil {
		t.Fatal(err)
	}
	return j
}

// waitFinished waits until a run is recorded as finished and the scheduler
// has completed its bookkeeping (job status, audit event).
func waitFinished(t *testing.T, s *Scheduler, id string) *db.CronRun {
	t.Helper()
	r := waitRun(t, s, id)
	waitNotRunning(t, s, r.CronJobID)
	return r
}

// waitNotRunning waits until the scheduler no longer runs the job.
func waitNotRunning(t *testing.T, s *Scheduler, jobID string) {
	t.Helper()
	for i := 0; i < 100; i++ {
		if !s.Running(jobID) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("job still running")
}

// waitJobLastStatus waits until the job's last status is want and returns
// the job (the last read when it never gets there).
func waitJobLastStatus(t *testing.T, s *Scheduler, key, want string) *db.CronJob {
	t.Helper()
	var j *db.CronJob
	for i := 0; i < 100; i++ {
		if j = jobByKey(t, s, key); j.LastStatus == want {
			return j
		}
		time.Sleep(20 * time.Millisecond)
	}
	return j
}

func waitRun(t *testing.T, s *Scheduler, id string) *db.CronRun {
	t.Helper()
	for i := 0; i < 600; i++ {
		r, err := db.GetCronRun(context.Background(), s.DB.Reader, id)
		if err != nil {
			t.Fatal(err)
		}
		if r.Status != db.RunRunning {
			return r
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("run did not finish")
	return nil
}

func disableAll(t *testing.T, s *Scheduler) {
	t.Helper()
	off := false
	jobs, _ := db.ListCronJobs(context.Background(), s.DB.Reader)
	for _, j := range jobs {
		if _, err := s.Update(context.Background(), admin, j.ID, JobInput{Enabled: &off}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSchedulingPolicies(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	release := make(chan struct{})
	var calls atomic.Int32
	s.Register("cert_expiry_check", func(ctx context.Context, r *Run) (string, error) {
		calls.Add(1)
		r.Logf("token=abc123 working")
		<-release
		return "done", nil
	})
	s.Register("self_update_check", func(ctx context.Context, r *Run) (string, error) { return "", Skip("nothing to do") })
	s.Register("cleanup_audit_logs", func(ctx context.Context, r *Run) (string, error) { return "", errors.New("boom") })
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	if len(Builtins) != 13 {
		t.Fatalf("expected 13 built-in jobs, got %d", len(Builtins))
	}
	disableAll(t, s)
	j := jobByKey(t, s, "cert_expiry_check")

	// Manual trigger runs; a second trigger while running is refused.
	run, err := s.Trigger(ctx, admin, j.ID)
	if err != nil || run == nil {
		t.Fatalf("trigger: %v", err)
	}
	if _, err := s.Trigger(ctx, admin, j.ID); err != ErrAlreadyRunning {
		t.Fatalf("overlap must be refused: %v", err)
	}
	// A scheduled window that arrives while running is recorded as skipped.
	at := time.Date(2030, 1, 1, 8, 0, 0, 0, time.UTC)
	skipped, err := s.fire(s.base, j, at, "scheduled", ActorCronForTest())
	if err != nil || skipped == nil || skipped.Status != db.RunSkipped {
		t.Fatalf("skip_if_running: %+v %v", skipped, err)
	}
	close(release)
	got := waitRun(t, s, run.ID)
	if got.Status != db.RunSuccess || got.Summary != "done" || got.TriggerType != "manual" {
		t.Fatalf("run: %+v", got)
	}
	if strings.Contains(got.DetailLog, "abc123") || !strings.Contains(got.DetailLog, "working") {
		t.Fatalf("detail log must be redacted: %q", got.DetailLog)
	}
	// The job's last status is written right after the run record.
	if fresh := waitJobLastStatus(t, s, "cert_expiry_check", db.RunSuccess); fresh.LastStatus != db.RunSuccess {
		t.Fatalf("last status: %+v", fresh)
	}

	// The same scheduled window never runs twice.
	release = make(chan struct{})
	close(release)
	at2 := at.Add(24 * time.Hour)
	first, _ := s.fire(s.base, j, at2, "scheduled", ActorCronForTest())
	waitRun(t, s, first.ID)
	waitNotRunning(t, s, j.ID) // the scheduler finishes the run after its record
	if again, err := s.fire(s.base, j, at2, "scheduled", ActorCronForTest()); err != nil || again != nil {
		t.Fatalf("duplicate window: %+v %v", again, err)
	}

	// queue_one: a trigger during a run is queued and runs afterwards.
	q := "queue_one"
	if _, err := s.Update(ctx, admin, j.ID, JobInput{OverlapPolicy: q}); err != nil {
		t.Fatal(err)
	}
	release = make(chan struct{})
	calls.Store(0)
	run, _ = s.Trigger(ctx, admin, j.ID)
	if queued, err := s.Trigger(ctx, admin, j.ID); err != nil || queued != nil {
		t.Fatalf("queued trigger: %+v %v", queued, err)
	}
	close(release)
	waitRun(t, s, run.ID)
	_ = s.Idle(ctx)
	deadline := time.Now().Add(5 * time.Second)
	for calls.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	_ = s.Idle(ctx)
	if calls.Load() != 2 {
		t.Fatalf("queued run must execute once more, calls %d", calls.Load())
	}

	// Skip and failure outcomes.
	su := jobByKey(t, s, "self_update_check")
	run, _ = s.Trigger(ctx, admin, su.ID)
	if r := waitRun(t, s, run.ID); r.Status != db.RunSkipped || r.Summary != "nothing to do" {
		t.Fatalf("skip: %+v", r)
	}
	ca := jobByKey(t, s, "cleanup_audit_logs")
	run, _ = s.Trigger(ctx, admin, ca.ID)
	if r := waitRun(t, s, run.ID); r.Status != db.RunFailed || r.Summary != "boom" {
		t.Fatalf("failure: %+v", r)
	}

	// Activation gate: cluster jobs pause, local-only jobs keep running.
	if err := db.PutSettingJSON(ctx, d.Writer, SettingActivated, false, d.NowString()); err != nil {
		t.Fatal(err)
	}
	s.Register("vault_token_renew", func(ctx context.Context, r *Run) (string, error) { return "renewed", nil })
	vt := jobByKey(t, s, "vault_token_renew")
	if r, _ := s.Trigger(ctx, admin, vt.ID); r == nil || r.Status != db.RunSkipped || !strings.Contains(r.Summary, "尚未激活") {
		t.Fatalf("inactive control plane must skip: %+v", r)
	}
	run, _ = s.Trigger(ctx, admin, su.ID)
	if r := waitRun(t, s, run.ID); r.Status != db.RunSkipped || r.Summary == "nothing to do" {
		t.Fatalf("self update check is gated: %+v", r)
	}
	_ = db.PutSettingJSON(ctx, d.Writer, SettingActivated, true, d.NowString())
	// Global barrier skips everything.
	engine.SetBarrier("migration import")
	if r, _ := s.Trigger(ctx, admin, vt.ID); r == nil || r.Status != db.RunSkipped || !strings.Contains(r.Summary, "全局维护") {
		t.Fatalf("barrier must skip: %+v", r)
	}
	engine.SetBarrier("")
	run, _ = s.Trigger(ctx, admin, vt.ID)
	if r := waitRun(t, s, run.ID); r.Status != db.RunSuccess {
		t.Fatalf("after barrier: %+v", r)
	}
	runs, _ := s.Runs(ctx, vt.ID, 10)
	if len(runs) != 3 {
		t.Fatalf("history: %d", len(runs))
	}
}

// ActorCronForTest exposes the cron actor to tests.
func ActorCronForTest() audit.Actor { return audit.ActorCron }

func TestMisfirePolicies(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	var ran atomic.Int32
	h := func(ctx context.Context, r *Run) (string, error) { ran.Add(1); return "ok", nil }
	past := d.Now().Add(-3 * time.Hour)
	for _, key := range []string{"cert_expiry_check", "cleanup_audit_logs"} {
		j := jobByKey(t, s, key)
		if key == "cert_expiry_check" {
			j.MisfirePolicy = "run_once"
		}
		j.NextRunAt = past
		_ = db.UpdateCronJob(ctx, d.Writer, j)
	}
	jobs, _ := db.ListCronJobs(ctx, d.Reader)
	for _, j := range jobs {
		if j.JobKey != "cert_expiry_check" && j.JobKey != "cleanup_audit_logs" {
			j.Enabled = false
			_ = db.UpdateCronJob(ctx, d.Writer, j)
		}
	}
	s.Register("cert_expiry_check", h)
	s.Register("cleanup_audit_logs", h)
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	_ = s.Idle(ctx)
	time.Sleep(200 * time.Millisecond)
	_ = s.Idle(ctx)
	if ran.Load() != 1 {
		t.Fatalf("only the run_once job catches up once, ran %d", ran.Load())
	}
	ce := jobByKey(t, s, "cert_expiry_check")
	runs, _ := s.Runs(ctx, ce.ID, 10)
	if len(runs) != 1 || !runs[0].ScheduledFor.Equal(past.Truncate(time.Millisecond)) {
		t.Fatalf("misfire run: %+v", runs)
	}
	for _, key := range []string{"cert_expiry_check", "cleanup_audit_logs"} {
		if j := jobByKey(t, s, key); !j.NextRunAt.After(d.Now()) {
			t.Fatalf("%s next run must move to the future: %v", key, j.NextRunAt)
		}
	}
}

func TestSchedulePresetsTimeoutAndPagination(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	s.Register("cleanup_audit_logs", func(ctx context.Context, _ *Run) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	})
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	disableAll(t, s)

	// Schedule type validation rejects mismatched cron_expr.
	j := jobByKey(t, s, "cleanup_audit_logs")
	if _, err := s.Update(ctx, admin, j.ID, JobInput{
		ScheduleType: "daily",
		CronExpr:     "0 * * * *",
	}); err == nil {
		t.Fatal("expected daily schedule_type to reject hourly expression")
	}
	if _, err := s.Update(ctx, admin, j.ID, JobInput{
		ScheduleType: "every_5_minutes",
		CronExpr:     "* * * * *",
	}); err == nil {
		t.Fatal("expected every_5_minutes schedule_type to reject every-minute expression")
	}
	for _, tc := range []struct {
		kind string
		expr string
	}{
		{"every_minute", "* * * * *"},
		{"every_5_minutes", "*/5 * * * *"},
		{"every_10_minutes", "*/10 * * * *"},
		{"hourly", "0 * * * *"},
		{"daily", "0 0 * * *"},
		{"weekly", "0 0 * * 1"},
		{"monthly", "0 0 1 * *"},
	} {
		if got := InferScheduleType(tc.expr); got != tc.kind {
			t.Fatalf("InferScheduleType(%q) = %q, want %q", tc.expr, got, tc.kind)
		}
		if _, kind, _, err := ValidateSchedule(tc.kind, tc.expr, "Asia/Singapore"); err != nil || kind != tc.kind {
			t.Fatalf("ValidateSchedule(%q, %q) = kind=%q err=%v", tc.kind, tc.expr, kind, err)
		}
	}
	tz := "Asia/Singapore"
	timeout := 1
	updated, err := s.Update(ctx, admin, j.ID, JobInput{
		ScheduleType:   "daily",
		CronExpr:       "0 0 * * *",
		Timezone:       &tz,
		TimeoutSeconds: &timeout,
		Config:         json.RawMessage(`{"retention":"7d"}`),
	})
	if err != nil {
		t.Fatalf("Update failed: %v", err)
	}
	if updated.ScheduleType != "daily" || updated.Timezone != "Asia/Singapore" || updated.TimeoutSeconds != 1 {
		t.Fatalf("unexpected updated job: %+v", updated)
	}

	// PreviewSchedule returns 5 future occurrences in the requested timezone.
	times, resolvedTZ, err := s.PreviewSchedule(ctx, SchedulePreviewRequest{
		ScheduleType:   "weekly",
		CronExpression: "0 5 * * 1",
		Timezone:       "Asia/Shanghai",
	}, 5)
	if err != nil || len(times) != 5 || resolvedTZ != "Asia/Shanghai" {
		t.Fatalf("PreviewSchedule: times=%d tz=%q err=%v", len(times), resolvedTZ, err)
	}

	// Timeout marks run status as timeout and failedOnly filter picks it up.
	run, err := s.Trigger(ctx, admin, j.ID)
	if err != nil {
		t.Fatal(err)
	}
	r := waitRun(t, s, run.ID)
	if r.Status != db.RunTimeout {
		t.Fatalf("expected timeout status, got %q (%+v)", r.Status, r)
	}
	items, total, err := s.RunsPage(ctx, j.ID, true, 1, 20)
	if err != nil || total != 1 || len(items) != 1 || items[0].Status != db.RunTimeout {
		t.Fatalf("RunsPage failedOnly: total=%d len=%d err=%v", total, len(items), err)
	}
}

func TestSafeKeepBackupDefaultWeeklySchedule(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}

	j := jobByKey(t, s, db.SafeKeepBackupJobKey)
	if j.Name != db.SafeKeepBackupJobName || j.ScheduleType != "weekly" || j.CronExpr != "0 0 * * 1" {
		t.Fatalf("unexpected SafeKeep backup default job: %+v", j)
	}

	times, _, err := s.PreviewSchedule(ctx, SchedulePreviewRequest{
		ScheduleType:   j.ScheduleType,
		CronExpression: j.CronExpr,
		Timezone:       "Asia/Shanghai",
	}, 2)
	if err != nil || len(times) != 2 {
		t.Fatalf("PreviewSchedule failed: times=%v err=%v", times, err)
	}
	if got := times[1].Sub(times[0]); got != 7*24*time.Hour {
		t.Fatalf("expected weekly interval (168h), got %v", got)
	}
}

func TestCronExecutionAuditLogging(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	disableAll(t, s)

	var failBackup atomic.Bool
	s.Register(db.SafeKeepBackupJobKey, func(ctx context.Context, r *Run) (string, error) {
		r.Logf("step: backup running")
		if failBackup.Load() {
			return "部分或全部目标备份失败", errors.New("dropbox download failed")
		}
		return "灾备包上传并校验通过", nil
	})
	var failHealth atomic.Bool
	s.Register("cluster_health_check", func(ctx context.Context, r *Run) (string, error) {
		if failHealth.Load() {
			return "", errors.New("health check failed")
		}
		return "主机在线 1/1", nil
	})

	backupJob := jobByKey(t, s, db.SafeKeepBackupJobKey)
	healthJob := jobByKey(t, s, "cluster_health_check")
	admin := audit.Actor{ID: "u1", Name: "admin", ClientIP: "10.0.0.1"}

	// 1. Manual failed run records audit_logs with result=failed, summary and detail_log.
	failBackup.Store(true)
	run, err := s.Trigger(ctx, admin, backupJob.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitFinished(t, s, run.ID); r.Status != db.RunFailed {
		t.Fatalf("expected failed run, got %+v", r)
	}

	logs, err := db.ListAuditLogs(ctx, d.Reader, db.AuditFilter{Action: "cron.run", Limit: 10})
	if err != nil || len(logs) != 1 {
		t.Fatalf("expected 1 cron.run audit log, got %d (err=%v)", len(logs), err)
	}
	if logs[0].Result != "failed" || logs[0].ActorName != "admin" || !strings.Contains(logs[0].ErrorMessage, "dropbox download failed") {
		t.Fatalf("unexpected failed audit log: %+v", logs[0])
	}
	if !strings.Contains(logs[0].RequestSummaryJSON, "step: backup running") || !strings.Contains(logs[0].RequestSummaryJSON, `"trigger_type":"manual"`) {
		t.Fatalf("expected detail_log and trigger_type in audit summary: %s", logs[0].RequestSummaryJSON)
	}

	// 2. Scheduled non-high-frequency job success records audit_logs with system:cron actor.
	failBackup.Store(false)
	schedRun, err := s.fire(s.base, backupJob, time.Now().UTC(), "scheduled", audit.ActorCron)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitFinished(t, s, schedRun.ID); r.Status != db.RunSuccess {
		t.Fatalf("expected success scheduled run, got %+v", r)
	}
	logs, err = db.ListAuditLogs(ctx, d.Reader, db.AuditFilter{Action: "cron.run", Limit: 10})
	if err != nil || len(logs) != 2 {
		t.Fatalf("expected 2 cron.run audit logs, got %d (err=%v)", len(logs), err)
	}
	if logs[0].Result != "success" || logs[0].ActorName != audit.ActorCron.Name || !strings.Contains(logs[0].RequestSummaryJSON, "灾备包上传并校验通过") {
		t.Fatalf("unexpected scheduled audit log: %+v", logs[0])
	}

	// 3. High-frequency routine scheduled success does not flood audit_logs,
	//    while a scheduled failure of the same high-frequency job IS audited.
	hRunOK, err := s.fire(s.base, healthJob, time.Now().UTC(), "scheduled", audit.ActorCron)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitFinished(t, s, hRunOK.ID); r.Status != db.RunSuccess {
		t.Fatalf("expected success health run, got %+v", r)
	}
	logs, _ = db.ListAuditLogs(ctx, d.Reader, db.AuditFilter{Action: "cron.run", Limit: 10})
	if len(logs) != 2 {
		t.Fatalf("expected routine health check not to add audit log, got %d", len(logs))
	}

	failHealth.Store(true)
	hRunFail, err := s.fire(s.base, healthJob, time.Now().UTC().Add(time.Minute), "scheduled", audit.ActorCron)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitFinished(t, s, hRunFail.ID); r.Status != db.RunFailed {
		t.Fatalf("expected failed health run, got %+v", r)
	}
	logs, _ = db.ListAuditLogs(ctx, d.Reader, db.AuditFilter{Action: "cron.run", Limit: 10})
	if len(logs) != 3 || logs[0].Result != "failed" || logs[0].ResourceName != "cluster_health_check" {
		t.Fatalf("expected failed scheduled health check to be audited, got %+v", logs)
	}
}

func TestBuiltinCronStaggerOffsets(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	fw := jobByKey(t, s, "host_firewall_sync")
	unseal := jobByKey(t, s, "vault_auto_unseal_watch")
	health := jobByKey(t, s, "cluster_health_check")

	base := time.Date(2026, 12, 7, 6, 40, 0, 0, time.UTC)
	if got := s.next(ctx, fw, base); !got.Equal(time.Date(2026, 12, 7, 6, 40, 5, 0, time.UTC)) {
		t.Fatalf("expected firewall sync staggered to +5s, got %s", got)
	}
	if got := s.next(ctx, unseal, base); !got.Equal(time.Date(2026, 12, 7, 6, 40, 10, 0, time.UTC)) {
		t.Fatalf("expected vault auto unseal staggered to +10s, got %s", got)
	}
	if got := s.next(ctx, health, base); !got.Equal(time.Date(2026, 12, 7, 6, 40, 25, 0, time.UTC)) {
		t.Fatalf("expected cluster health check staggered to +25s, got %s", got)
	}
	// At or right after the staggered instant, next moves to the following 5-minute window.
	atRun := time.Date(2026, 12, 7, 6, 40, 25, 0, time.UTC)
	if got := s.next(ctx, health, atRun); !got.Equal(time.Date(2026, 12, 7, 6, 45, 25, 0, time.UTC)) {
		t.Fatalf("expected next health check at 06:45:25Z, got %s", got)
	}
	afterRun := time.Date(2026, 12, 7, 6, 40, 26, 0, time.UTC)
	if got := s.next(ctx, health, afterRun); !got.Equal(time.Date(2026, 12, 7, 6, 45, 25, 0, time.UTC)) {
		t.Fatalf("expected next health check after 06:40:26Z at 06:45:25Z, got %s", got)
	}
}

func TestAbnormalIntervalValidationAndScheduling(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)

	var nowUnix atomic.Int64
	scheduledAt := time.Date(2026, 12, 10, 10, 0, 25, 0, time.UTC)
	nowUnix.Store(scheduledAt.Unix())
	s.Now = func() time.Time { return time.Unix(nowUnix.Load(), 0).UTC() }

	var isBad atomic.Bool
	s.Register("cluster_health_check", func(ctx context.Context, r *Run) (string, error) {
		r.SetAbnormal(isBad.Load())
		if isBad.Load() {
			return "1 problem", nil
		}
		return "all good", nil
	})
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	disableAll(t, s)

	health := jobByKey(t, s, "cluster_health_check")
	other := jobByKey(t, s, "cleanup_audit_logs")

	// Non-health-check jobs reject abnormal_interval.
	if _, err := s.Update(ctx, admin, other.ID, JobInput{
		Config: json.RawMessage(`{"abnormal_interval":"1m"}`),
	}); err == nil {
		t.Fatal("expected non-health job to reject abnormal_interval")
	}

	// Below minimum (< 1m) or above normal schedule (> 5m) must be rejected.
	for _, bad := range []string{`{"abnormal_interval":"30s"}`, `{"abnormal_interval":"6m"}`, `{"abnormal_interval":"notaduration"}`} {
		if _, err := s.Update(ctx, admin, health.ID, JobInput{Config: json.RawMessage(bad)}); err == nil {
			t.Fatalf("expected %s to fail validation", bad)
		}
	}

	// Equal to normal schedule (5m <= 5m) and smaller (1m <= 5m) are valid.
	enabled := true
	if _, err := s.Update(ctx, admin, health.ID, JobInput{
		Enabled: &enabled,
		Config:  json.RawMessage(`{"abnormal_interval":"5m"}`),
	}); err != nil {
		t.Fatalf("expected 5m abnormal_interval to succeed on */5 cron: %v", err)
	}
	// Shrinking normal schedule below stored abnormal_interval must be rejected.
	if _, err := s.Update(ctx, admin, health.ID, JobInput{
		ScheduleType: "every_minute",
		CronExpr:     "* * * * *",
	}); err == nil {
		t.Fatal("expected shrinking cron_expr below stored abnormal_interval to fail")
	}

	// Configure normal */5 and abnormal 1m.
	if _, err := s.Update(ctx, admin, health.ID, JobInput{
		Config: json.RawMessage(`{"abnormal_interval":"1m"}`),
	}); err != nil {
		t.Fatalf("update abnormal_interval=1m: %v", err)
	}

	// 1. Trigger a run when abnormal -> NextRunAt must switch to +1m (10:01:25Z) and JobView.Abnormal = true.
	isBad.Store(true)
	run1, err := s.fire(s.base, jobByKey(t, s, "cluster_health_check"), scheduledAt, "scheduled", ActorCronForTest())
	if err != nil || run1 == nil {
		t.Fatalf("fire run1: %v", err)
	}
	waitFinished(t, s, run1.ID)

	j1 := jobByKey(t, s, "cluster_health_check")
	if want := scheduledAt.Add(time.Minute); !j1.NextRunAt.Equal(want) {
		t.Fatalf("expected next run at %s during abnormal state, got %s", want, j1.NextRunAt)
	}
	views, err := s.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	foundAbnormal := false
	for _, v := range views {
		if v.ID == health.ID {
			foundAbnormal = v.Abnormal
		}
	}
	if !foundAbnormal {
		t.Fatal("expected JobView.Abnormal to be true while abnormal state persists")
	}

	// 2. Run at 10:01:25Z and recover -> NextRunAt must revert to normal */5 (10:05:25Z).
	nextScheduled := scheduledAt.Add(time.Minute)
	nowUnix.Store(nextScheduled.Unix() - 1)
	isBad.Store(false)
	run2, err := s.fire(s.base, j1, nextScheduled, "scheduled", ActorCronForTest())
	if err != nil || run2 == nil {
		t.Fatalf("fire run2: %v", err)
	}
	waitFinished(t, s, run2.ID)

	j2 := jobByKey(t, s, "cluster_health_check")
	wantNormal := time.Date(2026, 12, 10, 10, 5, 25, 0, time.UTC)
	if !j2.NextRunAt.Equal(wantNormal) {
		t.Fatalf("expected recovered next run at %s, got %s", wantNormal, j2.NextRunAt)
	}
	if s.isAbnormal(health.ID) {
		t.Fatal("expected abnormal flag to clear after recovery")
	}

	// 3. system_proxy_check seeds with default abnormal_interval=2m and supports updates/clearing.
	proxyJob := jobByKey(t, s, "system_proxy_check")
	if abnormalIntervalStr(proxyJob) != "2m" {
		t.Fatalf("expected system_proxy_check default abnormal_interval=2m, got %q (%s)", abnormalIntervalStr(proxyJob), proxyJob.ConfigJSON)
	}
	if _, err := s.Update(ctx, admin, proxyJob.ID, JobInput{
		Config: json.RawMessage(`{"abnormal_interval":"5m"}`),
	}); err != nil {
		t.Fatalf("expected system_proxy_check abnormal_interval update to succeed: %v", err)
	}
	if got := abnormalIntervalStr(jobByKey(t, s, "system_proxy_check")); got != "5m" {
		t.Fatalf("expected updated abnormal_interval=5m, got %q", got)
	}
	if _, err := s.Update(ctx, admin, proxyJob.ID, JobInput{
		Config: json.RawMessage(`{}`),
	}); err != nil {
		t.Fatalf("expected clearing system_proxy_check abnormal_interval to succeed: %v", err)
	}
	if got := abnormalIntervalStr(jobByKey(t, s, "system_proxy_check")); got != "" {
		t.Fatalf("expected cleared abnormal_interval to be empty, got %q", got)
	}
}
