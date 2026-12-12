package jobs

import (
	"context"
	"path/filepath"
	"slices"
	"testing"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
)

func TestExtractJobMetaAndResolveRelations(t *testing.T) {
	redisJob := Job{
		"ID":        "redis",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "cache",
				"Services": []any{
					map[string]any{"Name": "redis", "Provider": "nomad", "PortLabel": "db"},
					map[string]any{"Name": "${var.dyn_svc}", "Provider": "nomad"},
				},
				"Tasks": []any{
					map[string]any{"Name": "redis", "Driver": "docker"},
				},
			},
		},
	}

	apiJob := Job{
		"ID":        "job1",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "app",
				"Services": []any{
					map[string]any{
						"Name": "api",
						"Connect": map[string]any{
							"SidecarService": map[string]any{
								"Proxy": map[string]any{
									"Upstreams": []any{
										map[string]any{"DestinationName": "pg", "DestinationNamespace": "infra"},
									},
								},
							},
						},
					},
				},
				"Tasks": []any{
					map[string]any{
						"Name":   "server",
						"Driver": "docker",
						"Templates": []any{
							map[string]any{
								"EmbeddedTmpl": `
# Commented example should be ignored:
# {{- range nomadService "ignored" }}
{{/* {{ with nomadService "commented_out" }} */}}
{{ with nomadService "redis" }}
REDIS_ADDR={{ (index . 0).Address }}:{{ (index . 0).Port }}
{{ end }}
{{ range service "primary.cache@dc1" }}
CACHE={{ .Address }}
{{ end }}
`,
							},
						},
					},
				},
			},
		},
	}

	pgJob := Job{
		"ID":        "postgres",
		"Namespace": "infra",
		"TaskGroups": []any{
			map[string]any{
				"Name": "db",
				"Services": []any{
					map[string]any{"Name": "pg", "Provider": "consul"},
					map[string]any{"Name": "cache", "Provider": "consul"},
				},
				"Tasks": []any{
					map[string]any{"Name": "pg", "Driver": "docker"},
				},
			},
		},
	}

	stubs := []JobStub{
		{ID: "redis", Namespace: "default"},
		{ID: "job1", Namespace: "default"},
		{ID: "postgres", Namespace: "infra"},
	}
	metas := []jobMeta{
		extractJobMeta(redisJob),
		extractJobMeta(apiJob),
		extractJobMeta(pgJob),
	}
	if !slices.Equal(metas[0].ProvidedServices, []string{"redis"}) {
		t.Fatalf("unexpected redis services: %v", metas[0].ProvidedServices)
	}
	manual := []ManualDependency{
		{
			ID:              "dep-1",
			SourceNamespace: "default",
			SourceJobID:     "job1",
			TargetNamespace: "default",
			TargetJobID:     "redis",
			ServiceName:     "redis",
			Note:            "session store",
		},
		{
			ID:              "dep-2",
			SourceNamespace: "default",
			SourceJobID:     "job1",
			TargetNamespace: "default",
			TargetJobID:     "worker",
			ServiceName:     "rpc",
			Note:            "fixed host",
		},
	}

	resolveJobRelations(stubs, metas, manual)

	if len(stubs[1].Calls) != 4 {
		t.Fatalf("expected 4 calls from job1 (redis, pg, cache, worker), got %+v", stubs[1].Calls)
	}
	var redisCall *JobRelation
	for i := range stubs[1].Calls {
		if stubs[1].Calls[i].JobID == "redis" {
			redisCall = &stubs[1].Calls[i]
			break
		}
	}
	if redisCall == nil {
		t.Fatalf("missing call to redis: %+v", stubs[1].Calls)
	}
	if !slices.Equal(redisCall.Sources, []string{"manual", "nomad_template"}) || redisCall.ManualID != "dep-1" || redisCall.Note != "session store" {
		t.Fatalf("unexpected merged redis call: %+v", *redisCall)
	}

	if len(stubs[0].CalledBy) != 1 || stubs[0].CalledBy[0].JobID != "job1" {
		t.Fatalf("expected redis to be called by job1, got %+v", stubs[0].CalledBy)
	}
	if len(stubs[2].CalledBy) != 2 {
		t.Fatalf("expected postgres to have 2 service calls from job1 (cache + pg), got %+v", stubs[2].CalledBy)
	}
}

func TestManualDependencyCRUDAndPurgeCleanup(t *testing.T) {
	ctx := context.Background()
	database, err := db.Open(ctx, filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()

	now := database.NowString()
	_, err = database.Writer.ExecContext(ctx,
		`INSERT INTO clusters (id, name, type, mode, ca_key_encrypted, client_key_encrypted, gossip_key_encrypted,
		 gossip_key_pending_encrypted, admin_token_encrypted, config_json, created_at, updated_at)
		 VALUES ('c1', 'n1', 'nomad', 'single', 'a', 'b', 'c', '', 'd', '{}', ?, ?)`, now, now)
	if err != nil {
		t.Fatal(err)
	}

	svc := &Service{DB: database}
	actor := audit.Actor{Name: "admin"}

	if _, err := svc.AddDependency(ctx, actor, "c1", ManualDependencyInput{
		SourceNamespace: "default",
		SourceJobID:     "job1",
		TargetNamespace: "default",
		TargetJobID:     "job1",
	}); code(err) != "invalid_argument" {
		t.Fatalf("expected self-loop error, got %v", err)
	}

	dep, err := svc.AddDependency(ctx, actor, "c1", ManualDependencyInput{
		SourceNamespace: "default",
		SourceJobID:     "job1",
		TargetNamespace: "default",
		TargetJobID:     "redis",
		ServiceName:     "redis",
		Note:            "cache",
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := svc.AddDependency(ctx, actor, "c1", ManualDependencyInput{
		SourceNamespace: "default",
		SourceJobID:     "job1",
		TargetNamespace: "default",
		TargetJobID:     "redis",
		ServiceName:     "redis",
	}); code(err) != "conflict" {
		t.Fatalf("expected duplicate conflict, got %v", err)
	}

	list, err := svc.ListDependencies(ctx, "c1")
	if err != nil || len(list) != 1 || list[0].ID != dep.ID {
		t.Fatalf("unexpected dependency list: %+v %v", list, err)
	}

	if err := svc.DeleteDependency(ctx, actor, "c1", dep.ID); err != nil {
		t.Fatal(err)
	}
	list, err = svc.ListDependencies(ctx, "c1")
	if err != nil || len(list) != 0 {
		t.Fatalf("expected empty dependency list after delete, got %+v %v", list, err)
	}

	if _, err := svc.AddDependency(ctx, actor, "c1", ManualDependencyInput{
		SourceNamespace: "default",
		SourceJobID:     "job1",
		TargetNamespace: "default",
		TargetJobID:     "redis",
	}); err != nil {
		t.Fatal(err)
	}
	svc.deleteJobDependencies(ctx, "c1", "default", "redis")
	list, err = svc.ListDependencies(ctx, "c1")
	if err != nil || len(list) != 0 {
		t.Fatalf("expected dependencies referencing purged job to be deleted, got %+v %v", list, err)
	}
}
