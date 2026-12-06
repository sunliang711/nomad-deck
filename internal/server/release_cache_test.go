package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReleaseCacheRoutes(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	cache := filepath.Join(e.app.Config.DataDir, "cache", "releases")
	add := func(rel, product, version string, used time.Time) {
		dir := filepath.Join(cache, filepath.FromSlash(rel))
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		_ = os.WriteFile(filepath.Join(dir, product+".gz"), make([]byte, 512), 0o600)
		meta, _ := json.Marshal(map[string]string{"product": product, "version": version})
		_ = os.WriteFile(filepath.Join(dir, "artifact.json"), meta, 0o600)
		_ = os.WriteFile(filepath.Join(dir, "last_used"), []byte(used.UTC().Format(time.RFC3339)), 0o600)
	}
	add("hashicorp/nomad/1.8.0/linux_amd64", "nomad", "1.8.0", time.Now().AddDate(0, 0, -200))
	add("hashicorp/nomad/1.9.0/linux_amd64", "nomad", "1.9.0", time.Now().Add(-time.Hour))
	add("hashicorp/vault/1.18.0/linux_amd64", "vault", "1.18.0", time.Now().AddDate(0, 0, -10))

	viewer := e.makeViewer(t, root)
	code, b := viewer.do("GET", "/api/v1/release-cache", nil, nil)
	if code != 200 || len(b["entries"].([]any)) != 3 || b["stale_count"].(float64) != 1 || b["retention_days"].(float64) != 90 {
		t.Fatalf("report: %d %v", code, b)
	}
	if code, _ := viewer.do("POST", "/api/v1/release-cache/cleanup", map[string]any{}, nil); code != 403 {
		t.Fatalf("viewer cleanup: %d", code)
	}

	// Used an hour ago: kept, cannot be deleted.
	if code, b := root.do("POST", "/api/v1/release-cache/delete", map[string]any{"id": "hashicorp/nomad/1.9.0/linux_amd64"}, nil); code != 409 || b["error"].(map[string]any)["code"] != "cache_entry_kept" {
		t.Fatalf("delete kept: %d %v", code, b)
	}
	if code, _ := root.do("POST", "/api/v1/release-cache/delete", map[string]any{"id": "../../master.key"}, nil); code != 404 {
		t.Fatalf("delete outside cache: %d", code)
	}
	if code, b := root.do("POST", "/api/v1/release-cache/delete", map[string]any{"id": "hashicorp/vault/1.18.0/linux_amd64"}, nil); code != 200 {
		t.Fatalf("delete unused: %d %v", code, b)
	}
	code, b = root.do("POST", "/api/v1/release-cache/cleanup", map[string]any{}, nil)
	if code != 200 || len(b["removed"].([]any)) != 1 {
		t.Fatalf("cleanup: %d %v", code, b)
	}
	for rel, want := range map[string]bool{"hashicorp/nomad/1.8.0": false, "hashicorp/vault": false, "hashicorp/nomad/1.9.0/linux_amd64": true} {
		_, err := os.Stat(filepath.Join(cache, filepath.FromSlash(rel)))
		if (err == nil) != want {
			t.Fatalf("%s exists=%v, want %v", rel, err == nil, want)
		}
	}
}
