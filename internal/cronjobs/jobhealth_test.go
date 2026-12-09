package cronjobs

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"nomad-deck/internal/cron"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"strings"
	"sync"
	"testing"
	"time"
)

func insertTestNomadCluster(t *testing.T, d *db.DB, id, name, health string, maintenance bool) *db.Cluster {
	t.Helper()
	c := &db.Cluster{
		ID:              id,
		Name:            name,
		Type:            "nomad",
		Mode:            "single",
		Region:          "global",
		Datacenter:      "dc1",
		InitState:       db.InitInitialized,
		HealthStatus:    health,
		MaintenanceMode: maintenance,
		ConfigJSON:      "{}",
		CreatedAt:       d.Now(),
		UpdatedAt:       d.Now(),
	}
	if err := db.InsertCluster(context.Background(), d.Writer, c); err != nil {
		t.Fatalf("insert cluster: %v", err)
	}
	return c
}

type fakeNomadCluster struct {
	mu          sync.Mutex
	jobs        []nomadJobListItem
	allocs      []nomadAllocItem
	deployments []nomadDeploymentItem
	evals       map[string][]nomadEvalItem
	checks      map[string]map[string]nomadCheckResult
	jobDetails  map[string]map[string]any
}

func (f *fakeNomadCluster) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		p := r.URL.Path
		switch {
		case p == "/v1/jobs":
			_ = json.NewEncoder(w).Encode(f.jobs)
		case p == "/v1/allocations":
			_ = json.NewEncoder(w).Encode(f.allocs)
		case p == "/v1/deployments":
			_ = json.NewEncoder(w).Encode(f.deployments)
		case strings.HasPrefix(p, "/v1/client/allocation/") && strings.HasSuffix(p, "/checks"):
			allocID := strings.TrimSuffix(strings.TrimPrefix(p, "/v1/client/allocation/"), "/checks")
			if chks, ok := f.checks[allocID]; ok {
				_ = json.NewEncoder(w).Encode(chks)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{})
		case strings.HasPrefix(p, "/v1/job/") && strings.HasSuffix(p, "/evaluations"):
			jobID := strings.TrimSuffix(strings.TrimPrefix(p, "/v1/job/"), "/evaluations")
			_ = json.NewEncoder(w).Encode(f.evals[jobID])
		case strings.HasPrefix(p, "/v1/job/"):
			jobID := strings.TrimPrefix(p, "/v1/job/")
			if detail, ok := f.jobDetails[jobID]; ok {
				_ = json.NewEncoder(w).Encode(detail)
				return
			}
			http.NotFound(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestJobHealthCheckComprehensive(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	now := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	curNow := now

	s := newScheduler(t, d, engine)
	s.Now = func() time.Time { return curNow }

	cProd := insertTestNomadCluster(t, d, "c-prod", "prod-nomad", "healthy", false)
	_ = insertTestNomadCluster(t, d, "c-down", "down-nomad", "unreachable", false)

	oldSubmit := now.Add(-20 * time.Minute).UnixNano()
	recentSubmit := now.Add(-30 * time.Second).UnixNano()
	staleBatchTime := now.Add(-48 * time.Hour).UnixNano()
	recentBatchTime := now.Add(-2 * time.Hour).UnixNano()

	fake := &fakeNomadCluster{
		jobs: []nomadJobListItem{
			// 1. Healthy running service
			{
				ID: "web-ok", Namespace: "default", Type: "service", Status: "running", SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"web": {Running: 1}}},
			},
			// 2. Stopped service (should be ignored)
			{ID: "stopped-svc", Namespace: "default", Type: "service", Status: "dead", Stop: true, SubmitTime: oldSubmit},
			// 3. Scaled-to-zero service WITH un-GC'd historical failed count (must NOT alert)
			{
				ID: "zero-svc", Namespace: "default", Type: "service", Status: "dead", Stop: false, SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"app": {Failed: 2}}},
			},
			// 4. Newly submitted pending service within grace period (should not alert)
			{ID: "new-pending", Namespace: "default", Type: "service", Status: "pending", SubmitTime: recentSubmit},
			// 5. Stuck pending service past grace period (critical + eval explanation)
			{
				ID: "stuck-api", Namespace: "default", Type: "service", Status: "pending", SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"api": {Queued: 1}}},
			},
			// 6. Service failing Nomad native health check
			{
				ID: "gw-badcheck", Namespace: "default", Type: "service", Status: "running", SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"gw": {Running: 1}}},
			},
			// 7. CrashLooping service
			{
				ID: "worker-crash", Namespace: "default", Type: "service", Status: "running", SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"worker": {Running: 1}}},
			},
			// 8. Periodic job whose latest child failed
			{ID: "nightly-sync", Namespace: "default", Type: "batch", Status: "running", Periodic: true, SubmitTime: oldSubmit},
			{
				ID: "nightly-sync/periodic-100", ParentID: "nightly-sync", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: now.Add(-2 * time.Hour).UnixNano(),
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"sync": {Complete: 1}}},
			},
			{
				ID: "nightly-sync/periodic-200", ParentID: "nightly-sync", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: now.Add(-10 * time.Minute).UnixNano(),
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"sync": {Failed: 1}}},
			},
			// 9. One-off batch job failed recently (should alert)
			{ID: "migrate-recent", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: recentBatchTime},
			// 10. One-off batch job failed 48h ago (outside 24h window -> should NOT alert)
			{ID: "migrate-old", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: staleBatchTime},
			// 11. Ignored by namespace
			{ID: "broken-in-test", Namespace: "test", Type: "service", Status: "pending", SubmitTime: oldSubmit},
			// 12. Ignored by job prefix
			{ID: "debug-broken", Namespace: "default", Type: "service", Status: "pending", SubmitTime: oldSubmit},
		},
		allocs: []nomadAllocItem{
			{
				ID: "alloc-web-ok-old-failed", Namespace: "default", JobID: "web-ok", TaskGroup: "web", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "failed", NextAllocation: "alloc-web-ok-1111", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"web": {State: "dead", Failed: true}},
			},
			{
				ID: "alloc-web-ok-1111", Namespace: "default", JobID: "web-ok", TaskGroup: "web", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{
					// Cumulative Restarts=2 across 30 days, only 1 restart in last 15m -> NOT CrashLoop.
					"web": {
						State:       "running",
						Restarts:    2,
						LastRestart: now.Add(-3 * time.Minute).Format(time.RFC3339),
						Events: []nomadTaskEvent{
							{Type: "Restarting", Time: now.Add(-25 * 24 * time.Hour).UnixNano(), DisplayMessage: "Task restarting"},
							{Type: "Terminated", Time: now.Add(-3 * time.Minute).UnixNano(), DisplayMessage: "Exit Code: 1", ExitCode: 1},
							{Type: "Restarting", Time: now.Add(-3 * time.Minute).UnixNano(), DisplayMessage: "Task restarting"},
						},
					},
				},
			},
			{
				ID: "alloc-gw-bad-2222", Namespace: "default", JobID: "gw-badcheck", TaskGroup: "gw", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"gw": {State: "running", Restarts: 0}},
			},
			{
				ID: "alloc-crash-3333", Namespace: "default", JobID: "worker-crash", TaskGroup: "worker", NodeName: "n2",
				DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{
					"worker": {
						State:       "running",
						Restarts:    4,
						LastRestart: now.Add(-3 * time.Minute).Format(time.RFC3339),
						Events: []nomadTaskEvent{
							{Type: "Terminated", Time: now.Add(-8 * time.Minute).UnixNano(), DisplayMessage: "Exit Code: 137, OOM Killed", ExitCode: 137},
							{Type: "Restarting", Time: now.Add(-8 * time.Minute).UnixNano(), DisplayMessage: "Task restarting in 15s"},
							{Type: "Terminated", Time: now.Add(-3 * time.Minute).UnixNano(), DisplayMessage: "Exit Code: 137, OOM Killed", ExitCode: 137},
							{Type: "Restarting", Time: now.Add(-3 * time.Minute).UnixNano(), DisplayMessage: "Task restarting in 15s"},
						},
					},
				},
			},
			{
				ID: "alloc-per-fail-4444", Namespace: "default", JobID: "nightly-sync/periodic-200", TaskGroup: "sync", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "failed", CreateTime: now.Add(-10 * time.Minute).UnixNano(), ModifyTime: now.Add(-9 * time.Minute).UnixNano(),
				TaskStates: map[string]nomadTaskState{
					"sync": {State: "dead", Failed: true, Events: []nomadTaskEvent{{Type: "Terminated", DisplayMessage: "Exit Code: 1", ExitCode: 1}}},
				},
			},
			{
				ID: "alloc-batch-new-5555", Namespace: "default", JobID: "migrate-recent", TaskGroup: "run", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "failed", CreateTime: recentBatchTime, ModifyTime: recentBatchTime,
				TaskStates: map[string]nomadTaskState{
					"run": {State: "dead", Failed: true, Events: []nomadTaskEvent{{Type: "Driver Failure", DisplayMessage: "failed to pull image"}}},
				},
			},
			{
				ID: "alloc-batch-old-6666", Namespace: "default", JobID: "migrate-old", TaskGroup: "run", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "failed", CreateTime: staleBatchTime, ModifyTime: staleBatchTime,
			},
		},
		evals: map[string][]nomadEvalItem{
			"stuck-api": {
				{
					ID: "eval-1", Status: "complete", ModifyIndex: 50,
					FailedTGAllocs: map[string]any{
						"api": map[string]any{"NodesEvaluated": 0},
					},
				},
			},
		},
		checks: map[string]map[string]nomadCheckResult{
			"alloc-web-ok-1111": {
				"hash-chk-1": {ID: "hash-chk-1", Check: "http-alive", Service: "web", Status: "success", Output: "200 OK"},
			},
			"alloc-gw-bad-2222": {
				"hash-chk-2": {ID: "hash-chk-2", Check: "http-health", Service: "gateway", Status: "failure", Output: "connection refused"},
			},
		},
		jobDetails: map[string]map[string]any{
			"zero-svc": {
				"TaskGroups": []map[string]any{{"Name": "app", "Count": 0}},
			},
		},
	}

	srv := fake.server(t)
	p := &Platform{
		NomadAPI: func(ctx context.Context, clusterID string) (*nomad.Client, error) {
			if clusterID == cProd.ID {
				return &nomad.Client{Addr: srv.URL, HTTP: srv.Client()}, nil
			}
			return nil, context.DeadlineExceeded
		},
	}
	Install(s, p)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}

	// Configure ignore_namespaces and ignore_job_prefixes via Scheduler.Update.
	jobRow := jobByKey(t, s, "job_health_check")
	if jobRow.ScheduleType != "every_10_minutes" || jobRow.CronExpr != "*/10 * * * *" {
		t.Fatalf("unexpected default schedule: %s %s", jobRow.ScheduleType, jobRow.CronExpr)
	}
	if _, err := s.Update(ctx, admin, jobRow.ID, cron.JobInput{
		Config: json.RawMessage(`{"ignore_namespaces":["test"," test "],"ignore_job_prefixes":["debug-"]}`),
	}); err != nil {
		t.Fatalf("update ignore config: %v", err)
	}
	jobRow = jobByKey(t, s, "job_health_check")

	run := &cron.Run{Job: jobRow}
	summary, err := p.jobHealthCheck(s)(ctx, run)
	if err != nil {
		t.Fatalf("jobHealthCheck err: %v", err)
	}
	if !strings.Contains(summary, "异常 5") || !strings.Contains(summary, "忽略 2") || !strings.Contains(summary, "跳过集群 1") {
		t.Fatalf("unexpected summary: %s\nlog:\n%s", summary, run.Detail())
	}

	gotAlerts := s.JobAlerts()
	if len(gotAlerts) != 5 {
		t.Fatalf("expected 5 alerts, got %d: %+v", len(gotAlerts), gotAlerts)
	}
	byID := map[string]cron.JobAlert{}
	for _, a := range gotAlerts {
		byID[a.JobID] = a
	}
	if a, ok := byID["stuck-api"]; !ok || a.Severity != "critical" || !strings.Contains(strings.Join(a.Reasons, "\n"), "没有匹配的可用节点") {
		t.Fatalf("stuck-api alert mismatch: %+v", a)
	}
	if a, ok := byID["gw-badcheck"]; !ok || a.Severity != "critical" || !strings.Contains(strings.Join(a.Reasons, "\n"), "http-health") || strings.Contains(strings.Join(a.Reasons, "\n"), "hash-chk-2") || !strings.Contains(strings.Join(a.Reasons, "\n"), "connection refused") {
		t.Fatalf("gw-badcheck alert mismatch: %+v", a)
	}
	if a, ok := byID["worker-crash"]; !ok || !strings.Contains(strings.Join(a.Reasons, "\n"), "频繁重启") || !strings.Contains(strings.Join(a.Reasons, "\n"), "OOM Killed") {
		t.Fatalf("worker-crash alert mismatch: %+v", a)
	}
	if a, ok := byID["nightly-sync"]; !ok || a.JobType != "periodic" || !strings.Contains(strings.Join(a.Reasons, "\n"), "nightly-sync/periodic-200") {
		t.Fatalf("nightly-sync alert mismatch: %+v", a)
	}
	if a, ok := byID["migrate-recent"]; !ok || !strings.Contains(strings.Join(a.Reasons, "\n"), "failed to pull image") {
		t.Fatalf("migrate-recent alert mismatch: %+v", a)
	}

	// Next run: prod cluster temporarily becomes unreachable -> existing alerts must be preserved (no false recovery).
	curNow = now.Add(10 * time.Minute)
	cProd.HealthStatus = "unreachable"
	if err := db.SetClusterHealth(ctx, d.Writer, cProd.ID, "unreachable", d.Now()); err != nil {
		t.Fatal(err)
	}
	run2 := &cron.Run{Job: jobRow}
	if _, err := p.jobHealthCheck(s)(ctx, run2); err != nil {
		t.Fatalf("unreachable run err: %v", err)
	}
	if len(s.JobAlerts()) != 5 {
		t.Fatalf("unreachable cluster must preserve existing 5 alerts, got %d", len(s.JobAlerts()))
	}

	// Cluster recovers and all jobs become healthy -> alerts clear cleanly.
	curNow = now.Add(20 * time.Minute)
	if err := db.SetClusterHealth(ctx, d.Writer, cProd.ID, "healthy", d.Now()); err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	fake.jobs = []nomadJobListItem{
		{
			ID: "web-ok", Namespace: "default", Type: "service", Status: "running", SubmitTime: oldSubmit,
			JobSummary: &struct {
				Summary  map[string]nomadTGSummary `json:"Summary"`
				Children *struct {
					Pending int `json:"Pending"`
					Running int `json:"Running"`
					Dead    int `json:"Dead"`
				} `json:"Children"`
			}{Summary: map[string]nomadTGSummary{"web": {Running: 1}}},
		},
		{ID: "nightly-sync", Namespace: "default", Type: "batch", Status: "running", Periodic: true, SubmitTime: oldSubmit},
		{
			ID: "nightly-sync/periodic-300", ParentID: "nightly-sync", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: curNow.Add(-2 * time.Minute).UnixNano(),
			JobSummary: &struct {
				Summary  map[string]nomadTGSummary `json:"Summary"`
				Children *struct {
					Pending int `json:"Pending"`
					Running int `json:"Running"`
					Dead    int `json:"Dead"`
				} `json:"Children"`
			}{Summary: map[string]nomadTGSummary{"sync": {Complete: 1}}},
		},
	}
	fake.allocs = []nomadAllocItem{
		{
			ID: "alloc-web-ok-1111", Namespace: "default", JobID: "web-ok", TaskGroup: "web", NodeName: "n1",
			DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
			TaskStates: map[string]nomadTaskState{"web": {State: "running", Restarts: 0}},
		},
	}
	fake.mu.Unlock()

	run3 := &cron.Run{Job: jobRow}
	sum3, err := p.jobHealthCheck(s)(ctx, run3)
	if err != nil {
		t.Fatalf("recovery run err: %v", err)
	}
	if !strings.Contains(sum3, "异常 0") {
		t.Fatalf("expected 0 unhealthy, got %s", sum3)
	}
	if len(s.JobAlerts()) != 0 {
		t.Fatalf("expected 0 alerts after recovery, got %+v", s.JobAlerts())
	}
}

func TestJobHealthConfigValidation(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	s := newScheduler(t, d, engine)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	j := jobByKey(t, s, "job_health_check")

	if _, err := s.Update(ctx, admin, j.ID, cron.JobInput{
		Config: json.RawMessage(`{"ignore_namespaces":"not-a-list"}`),
	}); err == nil {
		t.Fatal("expected error for non-array ignore_namespaces")
	}
	if _, err := s.Update(ctx, admin, j.ID, cron.JobInput{
		Config: json.RawMessage(`{"ignore_job_prefixes":[123]}`),
	}); err == nil {
		t.Fatal("expected error for non-string element in ignore_job_prefixes")
	}
	updated, err := s.Update(ctx, admin, j.ID, cron.JobInput{
		Config: json.RawMessage(`{"ignore_namespaces":["dev"," ","dev","staging"],"ignore_job_prefixes":["tmp-",""]}`),
	})
	if err != nil {
		t.Fatalf("valid config failed: %v", err)
	}
	cfg := parseJobHealthConfig(updated)
	if len(cfg.IgnoreNamespaces) != 2 || cfg.IgnoreNamespaces[0] != "dev" || cfg.IgnoreNamespaces[1] != "staging" {
		t.Fatalf("unexpected ignore_namespaces: %+v", cfg.IgnoreNamespaces)
	}
	if len(cfg.IgnoreJobPrefixes) != 1 || cfg.IgnoreJobPrefixes[0] != "tmp-" {
		t.Fatalf("unexpected ignore_job_prefixes: %+v", cfg.IgnoreJobPrefixes)
	}
	if parseReminderInterval(updated) != 0 {
		t.Fatalf("default reminder interval should be 0, got %v", parseReminderInterval(updated))
	}
	if _, err := s.Update(ctx, admin, j.ID, cron.JobInput{
		Config: json.RawMessage(`{"reminder_interval":"weekly"}`),
	}); err == nil {
		t.Fatal("expected error for invalid reminder_interval")
	}
	updated, err = s.Update(ctx, admin, j.ID, cron.JobInput{
		Config: json.RawMessage(`{"reminder_interval":"daily"}`),
	})
	if err != nil || parseReminderInterval(updated) != 24*time.Hour {
		t.Fatalf("daily reminder failed: %v %v", err, parseReminderInterval(updated))
	}
	clusterJob := jobByKey(t, s, "cluster_health_check")
	updatedCluster, err := s.Update(ctx, admin, clusterJob.ID, cron.JobInput{
		Config: json.RawMessage(`{"reminder_interval":"hourly"}`),
	})
	if err != nil || parseReminderInterval(updatedCluster) != time.Hour {
		t.Fatalf("hourly reminder failed: %v %v", err, parseReminderInterval(updatedCluster))
	}
	updatedCluster, err = s.Update(ctx, admin, clusterJob.ID, cron.JobInput{
		Config: json.RawMessage(`{"reminder_interval":"none"}`),
	})
	if err != nil || parseReminderInterval(updatedCluster) != 0 {
		t.Fatalf("none reminder failed: %v %v", err, parseReminderInterval(updatedCluster))
	}
}

func TestJobHealthDeploymentAndTrackerCopy(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	curNow := now

	s := newScheduler(t, d, engine)
	s.Now = func() time.Time { return curNow }
	c := insertTestNomadCluster(t, d, "c1", "nomad-1", "healthy", false)
	oldSubmit := now.Add(-30 * time.Minute).UnixNano()

	fake := &fakeNomadCluster{
		jobs: []nomadJobListItem{
			// Current version has failed deployment
			{ID: "dep-fail", Namespace: "default", Type: "service", Status: "running", JobModifyIndex: 100, SubmitTime: oldSubmit},
			// Stale failed deployment from earlier JobModifyIndex (must NOT alert)
			{ID: "dep-stale", Namespace: "default", Type: "service", Status: "running", JobModifyIndex: 200, SubmitTime: oldSubmit},
			// Active rolling update (suppresses transient pending)
			{ID: "dep-rolling", Namespace: "default", Type: "service", Status: "pending", JobModifyIndex: 300, SubmitTime: oldSubmit},
			// Task whose restarts jump between runs
			{ID: "delta-crash", Namespace: "default", Type: "service", Status: "running", JobModifyIndex: 400, SubmitTime: oldSubmit},
		},
		allocs: []nomadAllocItem{
			{
				ID: "alloc-delta-1", Namespace: "default", JobID: "delta-crash", TaskGroup: "app", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"app": {State: "running", Restarts: 1}},
			},
		},
		deployments: []nomadDeploymentItem{
			{ID: "d1", Namespace: "default", JobID: "dep-fail", Status: "failed", StatusDescription: "Failed due to unhealthy allocations", CreateIndex: 101, ModifyIndex: 102},
			{ID: "d2", Namespace: "default", JobID: "dep-stale", Status: "failed", StatusDescription: "old error", CreateIndex: 150, ModifyIndex: 155},
			{ID: "d3", Namespace: "default", JobID: "dep-rolling", Status: "running", CreateIndex: 301, ModifyIndex: 302},
		},
	}
	srv := fake.server(t)
	p := &Platform{
		NomadAPI: func(ctx context.Context, clusterID string) (*nomad.Client, error) {
			return &nomad.Client{Addr: srv.URL, HTTP: srv.Client()}, nil
		},
	}
	Install(s, p)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	j := jobByKey(t, s, "job_health_check")

	// Run 1: only dep-fail alerts (dep-stale ignored, dep-rolling suppressed, delta-crash has 1 restart baseline).
	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	alerts := s.JobAlerts()
	if len(alerts) != 1 || alerts[0].JobID != "dep-fail" {
		t.Fatalf("run 1 alerts = %+v, want only dep-fail", alerts)
	}

	// Run 2: delta-crash jumps from 1 -> 3 restarts without LastRestart -> flagged via restart delta.
	curNow = now.Add(10 * time.Minute)
	fake.mu.Lock()
	fake.allocs[0].TaskStates["app"] = nomadTaskState{State: "running", Restarts: 3}
	fake.mu.Unlock()

	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	alerts = s.JobAlerts()
	if len(alerts) != 2 {
		t.Fatalf("run 2 alerts = %+v, want dep-fail + delta-crash", alerts)
	}

	// Verify jobHealthMailCopy formatting directly on tracker.
	var tr healthTracker
	loc := time.FixedZone("CST", 8*3600)
	prob := healthProblem{Key: jobProblemKey(c.ID, "default", "dep-fail"), Title: "集群 nomad-1 · Job dep-fail（running）异常", Lines: []string{"最近一次部署状态为 failed"}}
	m1 := tr.observeWithOptions(now, []healthProblem{prob}, time.Hour, loc, jobHealthMailCopy, nil)
	if m1 == nil || !strings.HasPrefix(m1.Subject, "Job 中心健康巡检异常：新增 1 项") {
		t.Fatalf("unexpected alert mail: %+v", m1)
	}
	// Skip key while cluster unreachable -> must not emit recovery.
	if mSkip := tr.observeWithOptions(now.Add(10*time.Minute), nil, time.Hour, loc, jobHealthMailCopy, func(k string) bool {
		return strings.HasPrefix(k, "job:"+c.ID+":")
	}); mSkip != nil {
		t.Fatalf("skipped cluster key must not trigger mail: %+v", mSkip)
	}
	// Recovery once cluster is reachable again.
	mRec := tr.observeWithOptions(now.Add(20*time.Minute), nil, time.Hour, loc, jobHealthMailCopy, nil)
	if mRec == nil || !mRec.Recovery || !strings.HasPrefix(mRec.Subject, "Job 中心健康巡检已恢复") || !strings.Contains(mRec.Body, "当前巡检范围内所有 Job 均正常") {
		t.Fatalf("unexpected recovery mail: %+v", mRec)
	}
}

func TestJobHealthReviewRegressions(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	curNow := now

	s := newScheduler(t, d, engine)
	s.Now = func() time.Time { return curNow }
	c := insertTestNomadCluster(t, d, "c-reg", "reg-nomad", "healthy", false)
	oldSubmit := now.Add(-30 * time.Minute).UnixNano()

	fake := &fakeNomadCluster{
		jobs: []nomadJobListItem{
			// Failed deployment whose alloc was healed in place -> must NOT alert
			{ID: "healed-dep", Namespace: "default", Type: "service", Status: "running", JobModifyIndex: 100, SubmitTime: oldSubmit},
			// Parameterized job with 4 failed dispatched children -> rolled up into 1 alert
			{ID: "worker-tpl", Namespace: "default", Type: "batch", Status: "running", ParameterizedJob: true, SubmitTime: oldSubmit},
			{ID: "worker-tpl/dispatch-1", ParentID: "worker-tpl", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: now.Add(-40 * time.Minute).UnixNano()},
			{ID: "worker-tpl/dispatch-2", ParentID: "worker-tpl", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: now.Add(-30 * time.Minute).UnixNano()},
			{ID: "worker-tpl/dispatch-3", ParentID: "worker-tpl", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: now.Add(-20 * time.Minute).UnixNano()},
			{ID: "worker-tpl/dispatch-4", ParentID: "worker-tpl", Namespace: "default", Type: "batch", Status: "dead", SubmitTime: now.Add(-10 * time.Minute).UnixNano()},
		},
		allocs: []nomadAllocItem{
			{
				ID: "alloc-healed-1", Namespace: "default", JobID: "healed-dep", TaskGroup: "app", NodeName: "n1",
				DesiredStatus: "run", ClientStatus: "running", DeploymentID: "dep-healed", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"app": {State: "running"}},
			},
			{ID: "a-d1", Namespace: "default", JobID: "worker-tpl/dispatch-1", TaskGroup: "run", DesiredStatus: "run", ClientStatus: "failed", CreateTime: now.Add(-40 * time.Minute).UnixNano(), ModifyTime: now.Add(-39 * time.Minute).UnixNano()},
			{ID: "a-d2", Namespace: "default", JobID: "worker-tpl/dispatch-2", TaskGroup: "run", DesiredStatus: "run", ClientStatus: "failed", CreateTime: now.Add(-30 * time.Minute).UnixNano(), ModifyTime: now.Add(-29 * time.Minute).UnixNano()},
			{ID: "a-d3", Namespace: "default", JobID: "worker-tpl/dispatch-3", TaskGroup: "run", DesiredStatus: "run", ClientStatus: "failed", CreateTime: now.Add(-20 * time.Minute).UnixNano(), ModifyTime: now.Add(-19 * time.Minute).UnixNano()},
			{ID: "a-d4", Namespace: "default", JobID: "worker-tpl/dispatch-4", TaskGroup: "run", DesiredStatus: "run", ClientStatus: "failed", CreateTime: now.Add(-10 * time.Minute).UnixNano(), ModifyTime: now.Add(-9 * time.Minute).UnixNano()},
		},
		deployments: []nomadDeploymentItem{
			{
				ID: "dep-healed", Namespace: "default", JobID: "healed-dep", Status: "failed", StatusDescription: "old fail", CreateIndex: 101, ModifyIndex: 102,
				TaskGroups: map[string]struct {
					DesiredTotal    int  `json:"DesiredTotal"`
					HealthyAllocs   int  `json:"HealthyAllocs"`
					UnhealthyAllocs int  `json:"UnhealthyAllocs"`
					DesiredCanaries int  `json:"DesiredCanaries"`
					Promoted        bool `json:"Promoted"`
				}{"app": {DesiredTotal: 1}},
			},
		},
	}
	srv := fake.server(t)
	p := &Platform{
		NomadAPI: func(ctx context.Context, clusterID string) (*nomad.Client, error) {
			return &nomad.Client{Addr: srv.URL, HTTP: srv.Client()}, nil
		},
	}
	Install(s, p)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	j := jobByKey(t, s, "job_health_check")

	// Run 1: healed-dep must NOT alert; 4 failed dispatches roll up into 1 parameterized alert.
	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	alerts := s.JobAlerts()
	if len(alerts) != 1 || alerts[0].JobID != "worker-tpl" || alerts[0].JobType != "parameterized" {
		t.Fatalf("expected 1 rolled-up parameterized alert, got %+v", alerts)
	}
	if !strings.Contains(strings.Join(alerts[0].Reasons, "\n"), "其余还有 1 个异常派发实例") {
		t.Fatalf("expected truncated summary line, got %+v", alerts[0].Reasons)
	}

	// Entering maintenance mode must silently forget tracked keys (no recovery mail) and clear dashboard alerts.
	curNow = now.Add(10 * time.Minute)
	if err := db.SetClusterMaintenance(ctx, d.Writer, c.ID, true, "planned work", d.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	if len(s.JobAlerts()) != 0 {
		t.Fatalf("maintenance cluster alerts should clear from dashboard, got %+v", s.JobAlerts())
	}
	if since := p.jobAlerts.sinceOf(jobProblemKey(c.ID, "default", "worker-tpl")); !since.IsZero() {
		t.Fatalf("maintenance cluster tracker key should be forgotten silently, still active since %v", since)
	}

	// Leave maintenance -> alerts again; then disabling job_health_check must clear dashboard snapshot & tracker.
	curNow = now.Add(20 * time.Minute)
	if err := db.SetClusterMaintenance(ctx, d.Writer, c.ID, false, "", d.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	if len(s.JobAlerts()) != 1 {
		t.Fatalf("expected alert after leaving maintenance, got %+v", s.JobAlerts())
	}
	off := false
	if _, err := s.Update(ctx, admin, j.ID, cron.JobInput{Enabled: &off}); err != nil {
		t.Fatal(err)
	}
	if len(s.JobAlerts()) != 0 {
		t.Fatalf("disabling job_health_check must clear dashboard job alerts, got %+v", s.JobAlerts())
	}
	if since := p.jobAlerts.sinceOf(jobProblemKey(c.ID, "default", "worker-tpl")); !since.IsZero() {
		t.Fatalf("disabling job_health_check must reset tracker, still active since %v", since)
	}
}

func TestJobHealthStalePendingAllocDetails(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	now := time.Date(2026, 12, 8, 15, 0, 0, 0, time.UTC)

	s := newScheduler(t, d, engine)
	s.Now = func() time.Time { return now }
	_ = insertTestNomadCluster(t, d, "c-pend", "n1", "healthy", false)
	oldSubmit := now.Add(-30 * time.Minute).UnixNano()

	fake := &fakeNomadCluster{
		jobs: []nomadJobListItem{
			// JobSummary claims Starting=1, but no active pending alloc exists (e.g. stopped/rescheduled) -> must NOT alert.
			{
				ID: "phantom-starting", Namespace: "default", Type: "service", Status: "running", SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"app": {Running: 1, Starting: 1}}},
			},
			// Real stuck pending alloc -> must report alloc ID, node, duration, and latest task event.
			{
				ID: "real-starting", Namespace: "default", Type: "service", Status: "running", SubmitTime: oldSubmit,
				JobSummary: &struct {
					Summary  map[string]nomadTGSummary `json:"Summary"`
					Children *struct {
						Pending int `json:"Pending"`
						Running int `json:"Running"`
						Dead    int `json:"Dead"`
					} `json:"Children"`
				}{Summary: map[string]nomadTGSummary{"app": {Running: 1, Starting: 1}}},
			},
		},
		allocs: []nomadAllocItem{
			{
				ID: "alloc-phantom-run", Namespace: "default", JobID: "phantom-starting", TaskGroup: "app", NodeName: "node1",
				DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"app": {State: "running"}},
			},
			{
				ID: "alloc-phantom-old-pending", Namespace: "default", JobID: "phantom-starting", TaskGroup: "app", NodeName: "node1",
				DesiredStatus: "stop", ClientStatus: "pending", CreateTime: oldSubmit,
			},
			{
				ID: "alloc-real-run", Namespace: "default", JobID: "real-starting", TaskGroup: "app", NodeName: "node1",
				DesiredStatus: "run", ClientStatus: "running", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"app": {State: "running"}},
			},
			{
				ID: "alloc-real-stuck-9999", Namespace: "default", JobID: "real-starting", TaskGroup: "app", NodeName: "node2",
				DesiredStatus: "run", ClientStatus: "pending", CreateTime: now.Add(-12 * time.Minute).UnixNano(),
				TaskStates: map[string]nomadTaskState{
					"qb": {
						State: "pending",
						Events: []nomadTaskEvent{
							{Type: "Task Setup", DisplayMessage: "Downloading image linuxserver/qbittorrent:latest"},
						},
					},
				},
			},
		},
	}
	srv := fake.server(t)
	p := &Platform{
		NomadAPI: func(ctx context.Context, clusterID string) (*nomad.Client, error) {
			return &nomad.Client{Addr: srv.URL, HTTP: srv.Client()}, nil
		},
	}
	Install(s, p)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	j := jobByKey(t, s, "job_health_check")
	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	alerts := s.JobAlerts()
	if len(alerts) != 1 || alerts[0].JobID != "real-starting" {
		t.Fatalf("expected only real-starting alert, got %+v", alerts)
	}
	joined := strings.Join(alerts[0].Reasons, "\n")
	for _, want := range []string{"alloc-re", "节点 node2", "已持续 12 分钟", "任务 qb", "Downloading image"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected reason to contain %q, got:\n%s", want, joined)
		}
	}
}

func TestJobHealthDeploymentHealedByJobVersion(t *testing.T) {
	ctx := context.Background()
	d, engine := testDB(t)
	now := time.Date(2026, 12, 8, 16, 0, 0, 0, time.UTC)

	s := newScheduler(t, d, engine)
	s.Now = func() time.Time { return now }
	_ = insertTestNomadCluster(t, d, "c-ver", "n-aliyun", "healthy", false)
	oldSubmit := now.Add(-30 * time.Minute).UnixNano()
	v6 := uint64(6)
	v7 := uint64(7)

	fake := &fakeNomadCluster{
		jobs: []nomadJobListItem{
			// Rescheduled alloc has empty DeploymentID but runs the exact target JobVersion 7 -> healed, must NOT alert.
			{ID: "openresty-gateway", Namespace: "default", Type: "service", Status: "running", JobModifyIndex: 340, SubmitTime: oldSubmit},
			// Deployment for v7 failed while only older v6 alloc is still running -> MUST still alert.
			{ID: "stuck-on-old-ver", Namespace: "default", Type: "service", Status: "running", JobModifyIndex: 350, SubmitTime: oldSubmit},
		},
		allocs: []nomadAllocItem{
			{
				ID: "1fc45d5a-0000", Namespace: "default", JobID: "openresty-gateway", JobVersion: &v7, TaskGroup: "gw", NodeName: "aliyun1",
				DesiredStatus: "run", ClientStatus: "running", DeploymentID: "", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"openresty": {State: "running"}},
			},
			{
				ID: "old-ver-alloc-1", Namespace: "default", JobID: "stuck-on-old-ver", JobVersion: &v6, TaskGroup: "app", NodeName: "aliyun1",
				DesiredStatus: "run", ClientStatus: "running", DeploymentID: "dep-v6", CreateTime: oldSubmit,
				TaskStates: map[string]nomadTaskState{"app": {State: "running"}},
			},
		},
		deployments: []nomadDeploymentItem{
			{
				ID: "dep-gw-v7", Namespace: "default", JobID: "openresty-gateway", JobVersion: &v7, Status: "failed", StatusDescription: "Failed due to progress deadline", CreateIndex: 341, ModifyIndex: 345,
				TaskGroups: map[string]struct {
					DesiredTotal    int  `json:"DesiredTotal"`
					HealthyAllocs   int  `json:"HealthyAllocs"`
					UnhealthyAllocs int  `json:"UnhealthyAllocs"`
					DesiredCanaries int  `json:"DesiredCanaries"`
					Promoted        bool `json:"Promoted"`
				}{"gw": {DesiredTotal: 1}},
			},
			{
				ID: "dep-old-v7", Namespace: "default", JobID: "stuck-on-old-ver", JobVersion: &v7, Status: "failed", StatusDescription: "Failed due to unhealthy allocations", CreateIndex: 351, ModifyIndex: 355,
				TaskGroups: map[string]struct {
					DesiredTotal    int  `json:"DesiredTotal"`
					HealthyAllocs   int  `json:"HealthyAllocs"`
					UnhealthyAllocs int  `json:"UnhealthyAllocs"`
					DesiredCanaries int  `json:"DesiredCanaries"`
					Promoted        bool `json:"Promoted"`
				}{"app": {DesiredTotal: 1}},
			},
		},
		checks: map[string]map[string]nomadCheckResult{
			"1fc45d5a-0000": {
				"chk-http": {ID: "chk-http", Check: "http-health", Service: "openresty-gateway", Status: "success", Output: "200 OK"},
			},
		},
	}
	srv := fake.server(t)
	p := &Platform{
		NomadAPI: func(ctx context.Context, clusterID string) (*nomad.Client, error) {
			return &nomad.Client{Addr: srv.URL, HTTP: srv.Client()}, nil
		},
	}
	Install(s, p)
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	j := jobByKey(t, s, "job_health_check")
	if _, err := p.jobHealthCheck(s)(ctx, &cron.Run{Job: j}); err != nil {
		t.Fatal(err)
	}
	alerts := s.JobAlerts()
	if len(alerts) != 1 || alerts[0].JobID != "stuck-on-old-ver" {
		t.Fatalf("expected only stuck-on-old-ver alert, got %+v", alerts)
	}
}
