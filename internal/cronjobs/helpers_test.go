package cronjobs

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cron"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

var admin = audit.Actor{ID: "a1", Name: "root"}

func newScheduler(t *testing.T, d *db.DB, engine *ops.Engine) *cron.Scheduler {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return &cron.Scheduler{DB: d, Audit: &audit.Recorder{DB: d, Log: log}, Ops: engine, Log: log}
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

func jobByKey(t *testing.T, s *cron.Scheduler, key string) *db.CronJob {
	t.Helper()
	j, err := db.GetCronJobByKey(context.Background(), s.DB.Reader, key)
	if err != nil {
		t.Fatal(err)
	}
	return j
}

func waitRun(t *testing.T, s *cron.Scheduler, id string) *db.CronRun {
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

func disableAll(t *testing.T, s *cron.Scheduler) {
	t.Helper()
	off := false
	jobs, _ := db.ListCronJobs(context.Background(), s.DB.Reader)
	for _, j := range jobs {
		if _, err := s.Update(context.Background(), admin, j.ID, cron.JobInput{Enabled: &off}); err != nil {
			t.Fatal(err)
		}
	}
}
