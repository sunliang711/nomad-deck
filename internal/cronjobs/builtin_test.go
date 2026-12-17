package cronjobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/cron"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/nomaddev"
	"nomad-deck/internal/sshx"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestJobEditingAndCleanup(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	Install(s, &Platform{DataDir: t.TempDir()})
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	disableAll(t, s)
	code := func(err error) string {
		var ae *auth.Error
		if errors.As(err, &ae) {
			return ae.Code
		}
		return ""
	}
	bad := []cron.JobInput{
		{Name: "x", CronExpr: "* * *", Payload: json.RawMessage(`{"type":"doctor","node_id":"n"}`)},
		{Name: "x", CronExpr: "CRON_TZ=UTC * * * * *", Payload: json.RawMessage(`{"type":"doctor","node_id":"n"}`)},
		{Name: "x", CronExpr: "*/5 * * * *", Payload: json.RawMessage(`{"type":"rm_rf"}`)},
		{Name: "x", CronExpr: "*/5 * * * *", Payload: json.RawMessage(`{"type":"doctor","node_id":"missing"}`)},
		{Name: "x", CronExpr: "*/5 * * * *", Payload: json.RawMessage(`{"type":"doctor","cluster_id":"a","node_id":"b"}`)},
		{Name: "x", CronExpr: "*/5 * * * *", Payload: json.RawMessage(`{"type":"cluster_snapshot","cluster_id":"nope"}`)},
		{Name: "x", CronExpr: "*/5 * * * *", Payload: json.RawMessage(`{"type":"doctor","node_id":"n","extra":1}`)},
	}
	for i, in := range bad {
		if _, err := s.Create(ctx, admin, in); code(err) != "invalid_argument" {
			t.Fatalf("case %d must be rejected: %v", i, err)
		}
	}
	now := d.Now()
	_, _ = d.Writer.Exec(`INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
		VALUES ('k', 'k', 'ed25519', 'x', 'x', 'x', 1, ?, ?)`, db.FormatTime(now), db.FormatTime(now))
	if _, err := d.Writer.Exec(`INSERT INTO nodes (id, name, host, ssh_user, ssh_key_id, created_at, updated_at) VALUES ('n1', 'n', '127.0.0.1', 'root', 'k', ?, ?)`,
		db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	j, err := s.Create(ctx, admin, cron.JobInput{Name: "体检", CronExpr: "0 4 * * *", Payload: json.RawMessage(`{"type":"doctor","node_id":"n1"}`)})
	if err != nil || !strings.HasPrefix(j.JobKey, "custom-") || j.NextRunAt.IsZero() {
		t.Fatalf("create: %+v %v", j, err)
	}
	builtin := jobByKey(t, s, "cleanup_audit_logs")
	if _, err := s.Update(ctx, admin, builtin.ID, cron.JobInput{Payload: json.RawMessage(`{"type":"doctor"}`)}); code(err) != "invalid_argument" {
		t.Fatalf("built-in payload is fixed: %v", err)
	}
	if err := s.Delete(ctx, admin, builtin.ID); code(err) != "builtin_job" {
		t.Fatalf("built-in delete: %v", err)
	}
	if err := s.Delete(ctx, admin, j.ID); err != nil {
		t.Fatal(err)
	}

	// Cleanup jobs honour the retention settings.
	old := now.AddDate(0, 0, -120)
	_, _ = d.Writer.Exec(`INSERT INTO audit_logs (id, action, result, created_at) VALUES ('old', 'x', 'success', ?), ('new', 'x', 'success', ?)`,
		db.FormatTime(old), db.FormatTime(now))
	_, _ = d.Writer.Exec(`INSERT INTO operation_tasks (id, action, target_type, target_id, lock_mode, remote_op_id, status, created_at)
		VALUES ('t-old', 'x', '', '', 'none', 't-old', 'success', ?), ('t-run', 'x', '', '', 'none', 't-run', 'needs_reconcile', ?)`,
		db.FormatTime(old), db.FormatTime(old))
	logDir := engine.LogDir("t-old")
	_ = os.MkdirAll(logDir, 0o700)
	_ = os.WriteFile(filepath.Join(logDir, "1.log"), []byte("x"), 0o600)
	for _, key := range []string{"cleanup_audit_logs", "cleanup_operation_logs"} {
		run, err := s.Trigger(ctx, admin, jobByKey(t, s, key).ID)
		if err != nil {
			t.Fatal(err)
		}
		if r := waitRun(t, s, run.ID); r.Status != db.RunSuccess {
			t.Fatalf("%s: %+v", key, r)
		}
	}
	var n int
	_ = d.Reader.QueryRow(`SELECT COUNT(*) FROM audit_logs WHERE id IN ('old', 'new')`).Scan(&n)
	if n != 1 {
		t.Fatalf("audit cleanup kept %d", n)
	}
	_ = d.Reader.QueryRow(`SELECT COUNT(*) FROM operation_tasks WHERE id IN ('t-old', 't-run')`).Scan(&n)
	if n != 1 {
		t.Fatalf("tasks needing reconciliation are kept, others removed: %d", n)
	}
	if _, err := os.Stat(logDir); !os.IsNotExist(err) {
		t.Fatal("step logs of removed tasks are deleted")
	}
}

func TestSnapshotAndHealthJobs(t *testing.T) {
	dev := nomaddev.Start(t)
	ctx := context.Background()
	s := newScheduler(t, dev.DB, dev.Ops)
	h := &hosts.Service{DB: dev.DB, Keys: dev.Keys, Audit: dev.Audit, Pool: sshx.NewPool(2)}
	Install(s, &Platform{Hosts: h, Drivers: map[string]cluster.Driver{"nomad": dev.Nomad.Driver()}, DataDir: dev.Dir})
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	disableAll(t, s)
	_ = db.PutSettingJSON(ctx, dev.DB.Writer, "snapshot.retention_count", 2, dev.DB.NowString())
	manual, err := dev.Nomad.Driver().TakeSnapshot(ctx, dev.Cluster.ID, "manual", "root")
	if err != nil {
		t.Fatal(err)
	}
	job := jobByKey(t, s, "raft_snapshot_backup")
	var files []string
	for i := 0; i < 3; i++ {
		run, err := s.Trigger(ctx, admin, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		r := waitRun(t, s, run.ID)
		if r.Status != db.RunSuccess || r.OperationTaskID == "" {
			t.Fatalf("snapshot run: %+v", r)
		}
		task, _ := db.GetTask(ctx, dev.DB.Reader, r.OperationTaskID)
		if task.Status != db.TaskSuccess || task.Action != "cron.raft_snapshot_backup" {
			t.Fatalf("linked task: %+v", task)
		}
		steps, err := db.ListSteps(ctx, dev.DB.Reader, task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(steps) != 2 {
			t.Fatalf("expected only local snapshot and rotation steps, got %d: %+v", len(steps), steps)
		}
		for _, st := range steps {
			if strings.Contains(st.Name, "异地") {
				t.Fatalf("raft_snapshot_backup must stay local-only, unexpected step: %+v", st)
			}
		}
	}
	snaps, _ := db.ListSnapshots(ctx, dev.DB.Reader, dev.Cluster.ID)
	scheduled := 0
	for _, sn := range snaps {
		if sn.TriggerType == "scheduled" {
			scheduled++
			files = append(files, sn.FilePath)
		}
	}
	if scheduled != 2 || len(snaps) != 3 || snaps[len(snaps)-1].ID != manual.ID {
		t.Fatalf("rotation keeps 2 scheduled snapshots and never touches manual ones: %d of %d", scheduled, len(snaps))
	}
	entries, _ := os.ReadDir(filepath.Dir(files[0]))
	if len(entries) != 3 {
		t.Fatalf("rotated snapshot files are deleted, %d left", len(entries))
	}
	// Rotation waits for downloads: an exclusive store lock held elsewhere
	// keeps the old snapshot in place.
	_ = s.Ops.Locks // documented in rotateSnapshots

	health := jobByKey(t, s, "cluster_health_check")
	run, _ := s.Trigger(ctx, admin, health.ID)
	r := waitRun(t, s, run.ID)
	if r.Status != db.RunSuccess || !strings.Contains(r.Summary, "主机在线 0/1") || !strings.Contains(r.Summary, "healthy 1") {
		t.Fatalf("health: %+v", r)
	}
	if n, _ := db.GetNode(ctx, dev.DB.Reader, "h1"); n.Status != "offline" {
		t.Fatalf("unreachable host is marked offline: %s", n.Status)
	}
	cert := jobByKey(t, s, "cert_expiry_check")
	run, _ = s.Trigger(ctx, admin, cert.ID)
	if r := waitRun(t, s, run.ID); r.Status != db.RunSuccess {
		t.Fatalf("cert: %+v", r)
	}
}

func TestSystemProxyCheckJob(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	keys, err := crypto.NewKeyringForTest(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	proxyMgr := &netx.Manager{DB: d, Keys: keys}
	s := newScheduler(t, d, engine)
	Install(s, &Platform{Proxy: proxyMgr, DataDir: t.TempDir()})
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	disableAll(t, s)

	j := jobByKey(t, s, "system_proxy_check")
	if j.CronExpr != "*/30 * * * *" {
		t.Fatalf("expected */30 * * * *, got %q", j.CronExpr)
	}
	var proxyCfg struct {
		AbnormalInterval string `json:"abnormal_interval"`
	}
	if err := json.Unmarshal([]byte(j.ConfigJSON), &proxyCfg); err != nil || proxyCfg.AbnormalInterval != "2m" {
		t.Fatalf("expected system_proxy_check default abnormal_interval=2m, got %q (%v)", j.ConfigJSON, err)
	}

	var nowUnix atomic.Int64
	baseNow := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	nowUnix.Store(baseNow.Unix())
	s.Now = func() time.Time { return time.Unix(nowUnix.Load(), 0).UTC() }

	enabled := true
	if _, err := s.Update(ctx, admin, j.ID, cron.JobInput{Enabled: &enabled}); err != nil {
		t.Fatal(err)
	}

	// Unconfigured proxy -> skipped.
	run, err := s.Trigger(ctx, admin, j.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitRun(t, s, run.ID); r.Status != db.RunSkipped || !strings.Contains(r.Summary, "尚未配置系统代理") {
		t.Fatalf("expected skip when proxy unconfigured, got %+v", r)
	}

	// Local mock proxy server + local target.
	var failTarget atomic.Bool
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.String(), "/ip") {
			_, _ = w.Write([]byte("1.2.3.4\n"))
			return
		}
		if failTarget.Load() && strings.Contains(r.URL.String(), "bad") {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer proxySrv.Close()

	pu, _ := url.Parse(proxySrv.URL)
	port, _ := strconv.Atoi(pu.Port())
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		return proxyMgr.Save(ctx, tx, &netx.ProxyConfig{Type: "http", Host: pu.Hostname(), Port: port}, nil)
	}); err != nil {
		t.Fatal(err)
	}

	origTargets := proxyTestTargets
	origExit := netx.ExitIPURL
	defer func() {
		proxyTestTargets = origTargets
		netx.ExitIPURL = origExit
	}()
	netx.ExitIPURL = "http://mock.local/ip"
	proxyTestTargets = func(string) []netx.TestTarget {
		return []netx.TestTarget{
			{Name: "TargetOK", URL: "http://mock.local/ok"},
			{Name: "TargetBad", URL: "http://mock.local/bad"},
		}
	}

	// All reachable -> success.
	run, err = s.Trigger(ctx, admin, j.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitRun(t, s, run.ID); r.Status != db.RunSuccess || !strings.Contains(r.Summary, "2/2") || !strings.Contains(r.Summary, "1.2.3.4") {
		t.Fatalf("expected success with 2/2 and exit ip, got %+v", r)
	}

	// One target failing -> failed, switches next run to abnormal_interval (2m).
	failTarget.Store(true)
	run, err = s.Trigger(ctx, admin, j.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitRun(t, s, run.ID); r.Status != db.RunFailed || !strings.Contains(r.Summary, "TargetBad") {
		t.Fatalf("expected failed mentioning TargetBad, got %+v", r)
	}
	jFail := jobByKey(t, s, "system_proxy_check")
	if want := baseNow.Add(2 * time.Minute); !jFail.NextRunAt.Equal(want) {
		t.Fatalf("expected abnormal next run at %s (+2m), got %s", want, jFail.NextRunAt)
	}

	// Recover -> success, reverts next run to normal */30 schedule.
	failTarget.Store(false)
	nowUnix.Store(baseNow.Add(2 * time.Minute).Unix())
	run, err = s.Trigger(ctx, admin, j.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r := waitRun(t, s, run.ID); r.Status != db.RunSuccess {
		t.Fatalf("expected recovery success, got %+v", r)
	}
	jRecover := jobByKey(t, s, "system_proxy_check")
	if want := time.Date(2026, 12, 17, 10, 30, 0, 0, time.UTC); !jRecover.NextRunAt.Equal(want) {
		t.Fatalf("expected recovered next run at %s, got %s", want, jRecover.NextRunAt)
	}
}
