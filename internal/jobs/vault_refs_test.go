package jobs

import (
	"slices"
	"testing"
)

func TestExtractJobVaultRefs(t *testing.T) {
	if got := extractJobVaultRefs(Job{"ID": "plain"}); got != nil {
		t.Fatalf("expected nil for plain job, got %+v", got)
	}

	job := Job{
		"ID": "api",
		"TaskGroups": []any{
			map[string]any{
				"Name": "web",
				"Tasks": []any{
					map[string]any{
						"Name": "server",
						"Vault": map[string]any{
							"Role":     "app-web",
							"Policies": []any{"legacy-read"},
						},
						"Templates": []any{
							map[string]any{
								"EmbeddedTmpl": `
# {{- with secret "kv/data/commented" }}
{{/* {{ with secret "kv/data/template-comment" }} */}}
{{- with secret "kv/data/prod/db" -}}
USER={{ .Data.data.username }}
PASS={{ or .Data.data.password "" }}
{{- end -}}
{{- with secret "pki/issue/internal" -}}
CERT={{ .Data.certificate }}
{{- end -}}
`,
							},
						},
					},
					map[string]any{
						"Name": "worker",
						"Vault": map[string]any{
							"Role": "app-worker",
						},
						"Templates": []any{
							map[string]any{
								"EmbeddedTmpl": `{{ with secret (printf "kv/data/%s" "dyn") }}{{ end }}`,
							},
						},
					},
				},
			},
		},
	}

	got := extractJobVaultRefs(job)
	if got == nil {
		t.Fatal("expected non-nil vault refs")
	}
	if !got.HasToken {
		t.Fatal("expected HasToken=true")
	}
	if !slices.Equal(got.Roles, []string{"app-web", "app-worker"}) {
		t.Fatalf("roles = %v, want [app-web app-worker]", got.Roles)
	}
	if !slices.Equal(got.Policies, []string{"legacy-read"}) {
		t.Fatalf("policies = %v, want [legacy-read]", got.Policies)
	}
	if len(got.Secrets) != 3 {
		t.Fatalf("secrets len = %d, want 3: %+v", len(got.Secrets), got.Secrets)
	}
	if got.Secrets[0].Path != "kv/prod/db" || got.Secrets[0].RawPath != "kv/data/prod/db" || !slices.Equal(got.Secrets[0].Keys, []string{"password", "username"}) {
		t.Fatalf("unexpected secret[0]: %+v", got.Secrets[0])
	}
	if got.Secrets[1].Path != "pki/issue/internal" || got.Secrets[1].RawPath != "" {
		t.Fatalf("unexpected secret[1]: %+v", got.Secrets[1])
	}
	if !got.Secrets[2].Dynamic {
		t.Fatalf("expected dynamic secret marker at index 2, got %+v", got.Secrets[2])
	}

	cloned := cloneJobVaultRefs(got)
	cloned.Roles[0] = "mutated"
	cloned.Secrets[0].Keys[0] = "mutated"
	if got.Roles[0] != "app-web" || got.Secrets[0].Keys[0] != "password" {
		t.Fatal("cloneJobVaultRefs did not deep-copy slices")
	}
}
