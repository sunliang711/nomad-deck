package jobs

import (
	"testing"
)

func TestAnalyzeConsulJobRequirementsZeroImpact(t *testing.T) {
	j := Job{
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "web",
				"Services": []any{
					map[string]any{"Name": "web", "Provider": "nomad"},
				},
				"Tasks": []any{
					map[string]any{
						"Name": "app",
						"Templates": []any{
							map[string]any{"EmbeddedTmpl": "PORT=8080\n{{ env \"NOMAD_PORT_http\" }}"},
						},
					},
				},
			},
		},
	}
	rep := AnalyzeConsulJobRequirements(j, nil, nil)
	if len(rep.Blocking) != 0 || len(rep.Checks) != 0 {
		t.Fatalf("non-Consul job must produce zero Consul checks or blockers, got %+v", rep)
	}
}

func TestAnalyzeConsulJobRequirementsConnectAndIntentions(t *testing.T) {
	j := Job{
		"Namespace": "default",
		"TaskGroups": []any{
			map[string]any{
				"Name": "frontend",
				"Services": []any{
					map[string]any{
						"Name": "demo-frontend",
						"Connect": map[string]any{
							"SidecarService": map[string]any{
								"Proxy": map[string]any{
									"Upstreams": []any{
										map[string]any{"DestinationName": "demo-backend", "LocalBindPort": 9001},
									},
								},
							},
						},
					},
				},
			},
		},
	}

	// 1. Missing integration blocks cleanly.
	rep := AnalyzeConsulJobRequirements(j, nil, nil)
	if len(rep.Blocking) == 0 {
		t.Fatalf("expected blocker when Nomad-Consul integration is absent")
	}

	// 2. Active Connect without upstream Intention emits warning.
	ref := &ConsulIntegrationRef{
		ID:                "i1",
		Name:              "nomad-consul",
		Status:            "applied",
		NomadSideEnabled:  true,
		TargetClusterID:   "c1",
		TargetClusterName: "consul-prod",
		ConnectEnabled:    true,
		IntentionsQueried: true,
	}
	rep = AnalyzeConsulJobRequirements(j, ref, map[string]bool{})
	if len(rep.Blocking) != 0 {
		t.Fatalf("unexpected blocker: %+v", rep.Blocking)
	}
	hasWarn := false
	for _, c := range rep.Checks {
		if c.Kind == "consul_intention" && c.Status == "warning" {
			hasWarn = true
		}
	}
	if !hasWarn {
		t.Fatalf("expected missing Connect intention warning, got %+v", rep.Checks)
	}

	// 3. Explicit Intention allow upgrades check to OK.
	rep = AnalyzeConsulJobRequirements(j, ref, map[string]bool{"demo-frontend->demo-backend:allow": true})
	for _, c := range rep.Checks {
		if c.Kind == "consul_intention" && c.Status != "ok" {
			t.Fatalf("expected OK intention check, got %+v", c)
		}
	}
}
