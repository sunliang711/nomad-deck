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

func TestTraefikNomadProviderRelations(t *testing.T) {
	traefikHTTP := Job{
		"ID":        "traefik-http",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "gateway",
				"Services": []any{
					map[string]any{"Name": "traefik", "Provider": "nomad"},
				},
				"Tasks": []any{
					map[string]any{
						"Name":   "traefik",
						"Driver": "docker",
						"Templates": []any{
							map[string]any{
								"DestPath": "local/traefik.yml",
								"EmbeddedTmpl": `
providers:
  file:
    filename: /etc/traefik/dynamic.yml
  nomad:
    exposedByDefault: false
    endpoint:
      address: https://{{ env "NOMAD_HOST_IP_web" }}:4646
`,
							},
						},
					},
				},
			},
		},
	}

	commentedTraefik := Job{
		"ID":        "traefik-disabled",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "gateway",
				"Tasks": []any{
					map[string]any{
						"Name":   "traefik",
						"Driver": "docker",
						"Templates": []any{
							map[string]any{
								"DestPath": "local/traefik.yml",
								"EmbeddedTmpl": `
providers:
  file:
    filename: /etc/traefik/dynamic.yml
  # nomad:
  #   exposedByDefault: false
`,
							},
						},
					},
				},
			},
		},
	}

	navbox := Job{
		"ID":        "navbox",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "app",
				"Services": []any{
					map[string]any{
						"Name":     "navbox",
						"Provider": "nomad",
						"Tags":     []any{"traefik.enable=true", "traefik.http.routers.navbox.entrypoints=websecure"},
					},
				},
			},
		},
	}

	engram := Job{
		"ID":        "engram-server",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "app",
				"Services": []any{
					map[string]any{"Name": "engram-server", "Provider": "nomad"},
					map[string]any{
						"Name":     "engram",
						"Provider": "nomad",
						"Tags":     []any{"traefik.enable=true"},
					},
				},
			},
		},
	}

	postgres := Job{
		"ID":        "postgres",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "db",
				"Services": []any{
					map[string]any{"Name": "postgres", "Provider": "nomad"},
					map[string]any{"Name": "consul-tagged", "Provider": "consul", "Tags": []any{"traefik.enable=true"}},
				},
			},
		},
	}

	stubs := []JobStub{
		{ID: "traefik-http", Namespace: "default"},
		{ID: "traefik-disabled", Namespace: "default"},
		{ID: "navbox", Namespace: "default"},
		{ID: "engram-server", Namespace: "default"},
		{ID: "postgres", Namespace: "default"},
	}
	metas := []jobMeta{
		extractJobMeta(traefikHTTP),
		extractJobMeta(commentedTraefik),
		extractJobMeta(navbox),
		extractJobMeta(engram),
		extractJobMeta(postgres),
	}
	resolveJobRelations(stubs, metas, nil)

	if len(stubs[0].Calls) != 2 {
		t.Fatalf("expected traefik-http to call 2 jobs (engram-server, navbox), got %+v", stubs[0].Calls)
	}
	if stubs[0].Calls[0].JobID != "engram-server" || stubs[0].Calls[0].Service != "engram" || !slices.Equal(stubs[0].Calls[0].Sources, []string{"traefik_nomad"}) {
		t.Fatalf("unexpected engram-server relation: %+v", stubs[0].Calls[0])
	}
	if stubs[0].Calls[1].JobID != "navbox" || stubs[0].Calls[1].Service != "navbox" || !slices.Equal(stubs[0].Calls[1].Sources, []string{"traefik_nomad"}) {
		t.Fatalf("unexpected navbox relation: %+v", stubs[0].Calls[1])
	}
	if len(stubs[1].Calls) != 0 {
		t.Fatalf("expected commented traefik-disabled to have no calls, got %+v", stubs[1].Calls)
	}
	if len(stubs[2].CalledBy) != 1 || stubs[2].CalledBy[0].JobID != "traefik-http" {
		t.Fatalf("expected navbox to be called by traefik-http, got %+v", stubs[2].CalledBy)
	}
	if len(stubs[4].CalledBy) != 0 {
		t.Fatalf("expected postgres/consul-tagged not to be called by traefik-http, got %+v", stubs[4].CalledBy)
	}
}

func TestTraefikNomadDefaultExposeNamespacesAndCLI(t *testing.T) {
	// Default exposedByDefault=true, scoped to default namespace, configured via mounted YAML + CLI override.
	traefikCLI := Job{
		"ID":        "traefik-cli",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "gw",
				"Tasks": []any{
					map[string]any{
						"Name":   "traefik",
						"Driver": "docker",
						"Config": map[string]any{
							"volumes": []any{"local/static.yml:/etc/traefik/traefik.yml:ro"},
							"args":    []any{"--providers.nomad.namespaces=default"},
						},
						"Templates": []any{
							map[string]any{
								"DestPath":     "local/static.yml",
								"EmbeddedTmpl": "providers:\n  nomad: {}\n",
							},
						},
					},
				},
			},
		},
	}

	svcDefault := Job{
		"ID":        "web",
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "app",
				"Services": []any{
					map[string]any{"Name": "web", "Provider": "nomad"},
					map[string]any{"Name": "internal", "Provider": "nomad", "Tags": []any{"traefik.enable=false"}},
				},
			},
		},
	}

	svcOtherNS := Job{
		"ID":        "other",
		"Namespace": "infra",
		"TaskGroups": []any{
			map[string]any{
				"Name": "app",
				"Services": []any{
					map[string]any{"Name": "other", "Provider": "nomad", "Tags": []any{"traefik.enable=true"}},
				},
			},
		},
	}

	stubs := []JobStub{
		{ID: "traefik-cli", Namespace: "default"},
		{ID: "web", Namespace: "default"},
		{ID: "other", Namespace: "infra"},
	}
	metas := []jobMeta{
		cloneJobMeta(extractJobMeta(traefikCLI)),
		cloneJobMeta(extractJobMeta(svcDefault)),
		cloneJobMeta(extractJobMeta(svcOtherNS)),
	}
	resolveJobRelations(stubs, metas, nil)

	if len(stubs[0].Calls) != 1 || stubs[0].Calls[0].JobID != "web" || stubs[0].Calls[0].Service != "web" {
		t.Fatalf("expected only web (not internal or infra/other), got %+v", stubs[0].Calls)
	}
}
