package release

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"nomad-deck/internal/db"
)

func cacheTestDB(t *testing.T) *db.DB {
	t.Helper()
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	now := time.Now()
	key := &db.SSHKey{ID: db.NewID(), Name: "k", Algorithm: "ed25519", PublicKey: "ssh-ed25519 AAAA",
		PrivateKeyEncrypted: "enc", Fingerprint: "SHA256:k", CreatedAt: now}
	if err := db.InsertSSHKey(ctx, d.Writer, key); err != nil {
		t.Fatal(err)
	}
	node := &db.Node{ID: db.NewID(), Name: "host-a", Host: "10.0.0.1", SSHPort: 22, SSHUser: "root", SSHKeyID: key.ID,
		DockerVersion: "27.3.1", CreatedAt: now, UpdatedAt: now}
	if err := db.InsertNode(ctx, d.Writer, node); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateNodeDocker(ctx, d.Writer, node.ID, "managed", "running", "27.3.1", "{}", now); err != nil {
		t.Fatal(err)
	}
	cl := &db.Cluster{ID: db.NewID(), Name: "prod", Type: "nomad", Mode: "single", ConfigJSON: `{"cni_version":"v1.9.0"}`,
		CreatedAt: now, UpdatedAt: now}
	if err := db.InsertCluster(ctx, d.Writer, cl); err != nil {
		t.Fatal(err)
	}
	m := &db.ClusterNode{ID: db.NewID(), ClusterID: cl.ID, ClusterType: "nomad", NodeID: node.ID, Role: "server",
		AdvertiseAddr: "10.0.0.1", InstallState: "installed", InstalledVersion: "1.9.3", KeptVersionsJSON: `["1.9.2","1.9.3"]`}
	if err := db.InsertClusterNode(ctx, d.Writer, m); err != nil {
		t.Fatal(err)
	}
	if err := db.PutSettingJSON(ctx, d.Writer, "defaults.vault_version", "1.18.0", db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	return d
}

// cacheFixture writes one cached artifact last used at used (zero: never
// marked) and cached at cachedAt; complete=false leaves a partial download.
func cacheFixture(t *testing.T, root, id string, a Artifact, complete bool, cachedAt, used time.Time) {
	t.Helper()
	dir := filepath.Join(root, filepath.FromSlash(id))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "payload"), make([]byte, 1000), 0o600); err != nil {
		t.Fatal(err)
	}
	if complete {
		b, _ := json.Marshal(a)
		meta := filepath.Join(dir, "artifact.json")
		if err := os.WriteFile(meta, b, 0o600); err != nil {
			t.Fatal(err)
		}
		_ = os.Chtimes(meta, cachedAt, cachedAt)
	}
	if !used.IsZero() {
		_ = os.WriteFile(filepath.Join(dir, cacheUsedFile), []byte(used.UTC().Format(time.RFC3339)), 0o600)
	}
	_ = os.Chtimes(dir, cachedAt, cachedAt)
}

func TestReleaseCacheKeepAndClean(t *testing.T) {
	ctx := context.Background()
	d := cacheTestDB(t)
	root := t.TempDir()
	p := &Provider{DB: d, CacheDir: root}
	old := time.Now().AddDate(0, 0, -200)
	recent := time.Now().AddDate(0, 0, -10)
	hc := func(product, version string) Artifact { return Artifact{Product: product, Version: version} }

	cacheFixture(t, root, "hashicorp/nomad/1.9.3/linux_amd64", hc("nomad", "1.9.3"), true, old, time.Time{})
	cacheFixture(t, root, "hashicorp/nomad/1.9.3/linux_arm64", hc("nomad", "1.9.3"), true, old, time.Time{})
	cacheFixture(t, root, "hashicorp/nomad/1.9.2/linux_amd64", hc("nomad", "1.9.2"), true, old, time.Time{})
	cacheFixture(t, root, "hashicorp/nomad/1.8.0/linux_amd64", hc("nomad", "1.8.0"), true, old, time.Time{})
	cacheFixture(t, root, "hashicorp/nomad/1.9.9/linux_amd64", hc("nomad", "1.9.9"), true, old, recent)
	cacheFixture(t, root, "hashicorp/nomad/1.7.7/linux_amd64", Artifact{}, false, old, time.Time{})
	cacheFixture(t, root, "hashicorp/nomad/1.7.8/linux_amd64", Artifact{}, false, time.Now(), time.Time{})
	cacheFixture(t, root, "hashicorp/vault/1.18.0/linux_arm64", hc("vault", "1.18.0"), true, old, time.Time{})
	cacheFixture(t, root, "cni/v1.9.0/linux_amd64", hc("cni", "v1.9.0"), true, old, time.Time{})
	cacheFixture(t, root, "cni/v1.8.0/linux_amd64", hc("cni", "v1.8.0"), true, old, time.Time{})
	dk := "docker/ubuntu/jammy/amd64/"
	cacheFixture(t, root, dk+"docker-ce/5_27.3.1-1_ubuntu.22.04_jammy", hc("docker-ce", "5:27.3.1-1~ubuntu.22.04~jammy"), true, old, time.Time{})
	cacheFixture(t, root, dk+"docker-ce/5_26.1.0-1_ubuntu.22.04_jammy", hc("docker-ce", "5:26.1.0-1~ubuntu.22.04~jammy"), true, old, time.Time{})
	cacheFixture(t, root, dk+"containerd.io/1.7.20-1", hc("containerd.io", "1.7.20-1"), true, old, time.Time{})
	cacheFixture(t, root, dk+"containerd.io/1.7.22-1", hc("containerd.io", "1.7.22-1"), true, old, time.Time{})

	rep, err := p.CacheReport(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.Entries) != 14 || rep.RetentionDays != DefaultCacheRetentionDays {
		t.Fatalf("entries=%d retention=%d", len(rep.Entries), rep.RetentionDays)
	}
	byID := map[string]*CacheEntry{}
	var stale []string
	for _, e := range rep.Entries {
		byID[e.ID] = e
		if e.Stale {
			stale = append(stale, e.ID)
		}
	}
	sort.Strings(stale)
	wantStale := []string{
		"cni/v1.8.0/linux_amd64",
		dk + "containerd.io/1.7.20-1",
		dk + "docker-ce/5_26.1.0-1_ubuntu.22.04_jammy",
		"hashicorp/nomad/1.7.7/linux_amd64",
		"hashicorp/nomad/1.8.0/linux_amd64",
	}
	if len(stale) != len(wantStale) {
		t.Fatalf("stale = %v, want %v", stale, wantStale)
	}
	for i := range stale {
		if stale[i] != wantStale[i] {
			t.Fatalf("stale = %v, want %v", stale, wantStale)
		}
	}
	wantKeep := map[string]KeepReason{
		"hashicorp/nomad/1.9.3/linux_arm64":            {KeepClusterCurrent, "prod"},
		"hashicorp/nomad/1.9.2/linux_amd64":            {KeepClusterKept, "prod"},
		"hashicorp/vault/1.18.0/linux_arm64":           {KeepDefault, "vault"},
		"cni/v1.9.0/linux_amd64":                       {KeepClusterCNI, "prod"},
		dk + "docker-ce/5_27.3.1-1_ubuntu.22.04_jammy": {KeepHostDocker, "host-a"},
		dk + "containerd.io/1.7.22-1":                  {Type: KeepDockerBundle},
		"hashicorp/nomad/1.7.8/linux_amd64":            {Type: KeepRecent},
	}
	for id, want := range wantKeep {
		e := byID[id]
		if e == nil || len(e.Keep) != 1 || e.Keep[0] != want {
			t.Fatalf("%s keep = %+v, want %+v", id, e, want)
		}
	}
	if e := byID["hashicorp/nomad/1.9.9/linux_amd64"]; e.Stale || len(e.Keep) != 0 || !e.LastUsedAt.After(old) {
		t.Fatalf("recently used entry: %+v", e)
	}
	if e := byID[dk+"docker-ce/5_27.3.1-1_ubuntu.22.04_jammy"]; e.Upstream != "27.3.1" || e.Platform != "ubuntu-jammy/amd64" {
		t.Fatalf("docker entry: %+v", e)
	}
	var staleBytes int64
	for _, id := range wantStale {
		staleBytes += byID[id].SizeBytes
	}
	if rep.StaleCount != 5 || rep.StaleBytes != staleBytes || rep.TotalBytes <= staleBytes {
		t.Fatalf("stale totals: %d / %d", rep.StaleCount, rep.StaleBytes)
	}

	// Kept entries cannot be deleted by hand; unknown ids are rejected.
	if _, err := p.DeleteCacheEntry(ctx, "hashicorp/nomad/1.9.3/linux_amd64"); !errors.Is(err, ErrCacheEntryKept) {
		t.Fatalf("delete kept: %v", err)
	}
	if _, err := p.DeleteCacheEntry(ctx, "../../etc"); !errors.Is(err, ErrCacheEntryNotFound) {
		t.Fatalf("delete unknown: %v", err)
	}
	// An entry inside retention can be deleted by hand.
	if _, err := p.DeleteCacheEntry(ctx, "hashicorp/nomad/1.9.9/linux_amd64"); err != nil {
		t.Fatalf("delete unused: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "hashicorp/nomad/1.9.9")); !os.IsNotExist(err) {
		t.Fatalf("empty version dir left behind: %v", err)
	}

	var logs []string
	res, err := p.CleanCache(ctx, time.Now().AddDate(0, 0, -DefaultCacheRetentionDays), func(f string, a ...any) { logs = append(logs, f) })
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Removed) != 5 || res.Kept != 8 {
		t.Fatalf("removed=%d kept=%d", len(res.Removed), res.Kept)
	}
	for _, id := range wantStale {
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(id))); !os.IsNotExist(err) {
			t.Fatalf("%s still cached", id)
		}
	}
	for id := range wantKeep {
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(id))); err != nil {
			t.Fatalf("%s removed: %v", id, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "hashicorp")); err != nil {
		t.Fatalf("kind directory removed: %v", err)
	}
}

func TestReleaseCacheMarksUse(t *testing.T) {
	payload := []byte("cni archive")
	sum := sha256.Sum256(payload)
	digest := hex.EncodeToString(sum[:])
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(payload) }))
	defer srv.Close()
	root := t.TempDir()
	c := &CNI{BaseURL: srv.URL, CacheDir: root, Extra: CNIChecksums{"v9.9.9": {"amd64": digest}}}
	if _, err := c.Fetch(context.Background(), srv.Client(), "v9.9.9", "amd64", nil); err != nil {
		t.Fatal(err)
	}
	usedPath := filepath.Join(root, "cni", "v9.9.9", "linux_amd64", cacheUsedFile)
	if _, err := os.Stat(usedPath); err != nil {
		t.Fatalf("download not marked used: %v", err)
	}
	_ = os.WriteFile(usedPath, []byte(time.Now().AddDate(0, 0, -30).UTC().Format(time.RFC3339)), 0o600)
	if _, err := c.Fetch(context.Background(), srv.Client(), "v9.9.9", "amd64", nil); err != nil {
		t.Fatal(err)
	}
	entries, err := scanCache(root)
	if err != nil || len(entries) != 1 {
		t.Fatalf("scan: %v %v", entries, err)
	}
	if time.Since(entries[0].LastUsedAt) > time.Minute {
		t.Fatalf("cache hit not marked used: %v", entries[0].LastUsedAt)
	}
}
