package release

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"nomad-deck/internal/db"
)

// Release cache housekeeping: listing what is cached, why each artifact is
// kept, and removing artifacts nothing uses any more.

// DefaultCacheRetentionDays is how long an unused artifact stays cached.
const DefaultCacheRetentionDays = 90

// cacheRecentWindow protects artifacts served moments ago: a deployment may
// still be distributing them after Fetch returned.
const cacheRecentWindow = 24 * time.Hour

const cacheUsedFile = "last_used"

// markUsed records when a cached artifact was last served.
func markUsed(dir string) {
	_ = os.WriteFile(filepath.Join(dir, cacheUsedFile), []byte(time.Now().UTC().Format(time.RFC3339)), 0o600)
}

// Cache entry kinds and their directory depth below the cache root.
var cacheLayouts = []struct {
	kind  string
	parts []string
}{
	{"hashicorp", []string{"hashicorp", "*", "*", "*"}},     // product/version/os_arch
	{"cni", []string{"cni", "*", "*"}},                      // version/linux_arch
	{"docker", []string{"docker", "*", "*", "*", "*", "*"}}, // distro/release/arch/package/version
}

// Keep reasons. A kept entry is never removed by cleanup or by hand.
const (
	KeepClusterCurrent = "cluster_current" // installed on members of a Nomad / Vault cluster
	KeepClusterKept    = "cluster_kept"    // retained on members for rollback
	KeepClusterCNI     = "cluster_cni"     // CNI version selected by a Nomad cluster
	KeepHostDocker     = "host_docker"     // Docker Engine installed on a host
	KeepDockerBundle   = "docker_bundle"   // newest companion package installed with a kept engine
	KeepDefault        = "default_version" // default version in system settings
	KeepRecent         = "recent"          // served in the last 24 hours
)

// KeepReason says why an entry is kept; Name is the cluster, host or setting.
type KeepReason struct {
	Type string `json:"type"`
	Name string `json:"name,omitempty"`
}

// CacheEntry is one cached artifact directory.
type CacheEntry struct {
	ID         string       `json:"id"` // path relative to the cache root
	Kind       string       `json:"kind"`
	Product    string       `json:"product"`
	Version    string       `json:"version"`
	Upstream   string       `json:"upstream"` // MAJOR.MINOR.PATCH
	Platform   string       `json:"platform"`
	SizeBytes  int64        `json:"size_bytes"`
	CachedAt   time.Time    `json:"cached_at"`
	LastUsedAt time.Time    `json:"last_used_at"`
	Complete   bool         `json:"complete"`
	Keep       []KeepReason `json:"keep"`
	// Stale entries are removed by the next cleanup.
	Stale bool `json:"stale"`

	target string // docker distro/release/arch
}

// CacheReport is the cache listing with totals.
type CacheReport struct {
	Entries        []*CacheEntry `json:"entries"`
	TotalBytes     int64         `json:"total_bytes"`
	StaleBytes     int64         `json:"stale_bytes"`
	StaleCount     int           `json:"stale_count"`
	RetentionDays  int           `json:"retention_days"`
	Cutoff         time.Time     `json:"cutoff"`
	DiskFreeBytes  uint64        `json:"disk_free_bytes"`
	DiskTotalBytes uint64        `json:"disk_total_bytes"`
}

// ErrCacheEntryNotFound and ErrCacheEntryKept are returned by DeleteCacheEntry.
var (
	ErrCacheEntryNotFound = errors.New("缓存条目不存在")
	ErrCacheEntryKept     = errors.New("缓存条目仍在使用，不能删除")
)

// scanCache lists the cached artifact directories under root.
func scanCache(root string) ([]*CacheEntry, error) {
	var out []*CacheEntry
	for _, l := range cacheLayouts {
		dirs, err := filepath.Glob(filepath.Join(append([]string{root}, l.parts...)...))
		if err != nil {
			return nil, err
		}
		for _, dir := range dirs {
			st, err := os.Stat(dir)
			if err != nil || !st.IsDir() {
				continue
			}
			rel, err := filepath.Rel(root, dir)
			if err != nil {
				continue
			}
			out = append(out, readEntry(l.kind, filepath.ToSlash(rel), dir, st.ModTime()))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func readEntry(kind, id, dir string, dirTime time.Time) *CacheEntry {
	seg := strings.Split(id, "/")
	e := &CacheEntry{ID: id, Kind: kind, CachedAt: dirTime, Keep: []KeepReason{}}
	switch kind {
	case "hashicorp":
		e.Product, e.Version, e.Platform = seg[1], seg[2], strings.Replace(seg[3], "_", "/", 1)
	case "cni":
		e.Product, e.Version, e.Platform = "cni", seg[1], strings.Replace(seg[2], "_", "/", 1)
	case "docker":
		e.Product, e.Version, e.Platform = seg[4], seg[5], seg[1]+"-"+seg[2]+"/"+seg[3]
		e.target = strings.Join(seg[1:4], "/")
	}
	files, _ := os.ReadDir(dir)
	for _, f := range files {
		if info, err := f.Info(); err == nil && !f.IsDir() {
			e.SizeBytes += info.Size()
		}
	}
	metaPath := filepath.Join(dir, "artifact.json")
	if b, err := os.ReadFile(metaPath); err == nil {
		var a Artifact
		if json.Unmarshal(b, &a) == nil && a.Version != "" {
			e.Complete = true
			e.Product, e.Version = a.Product, a.Version
			if st, err := os.Stat(metaPath); err == nil {
				e.CachedAt = st.ModTime()
			}
		}
	}
	e.Upstream = e.Version
	if kind == "docker" {
		e.Upstream, _ = debVersionParts(e.Version)
	}
	// last_used is written on every download and cache hit; entries cached
	// before it existed fall back to the download time.
	e.LastUsedAt = e.CachedAt
	if b, err := os.ReadFile(filepath.Join(dir, cacheUsedFile)); err == nil {
		if t, err := time.Parse(time.RFC3339, strings.TrimSpace(string(b))); err == nil {
			e.LastUsedAt = t
		}
	}
	return e
}

// cacheKeeps collects the versions the managed fleet still needs.
type cacheKeeps struct {
	hashi  map[string]map[string][]KeepReason // product -> version
	cni    map[string][]KeepReason
	docker map[string][]KeepReason // engine version
}

func (k *cacheKeeps) addHashi(product, version string, r KeepReason) {
	if version == "" {
		return
	}
	if k.hashi[product] == nil {
		k.hashi[product] = map[string][]KeepReason{}
	}
	k.hashi[product][version] = appendReason(k.hashi[product][version], r)
}

func appendReason(rs []KeepReason, r KeepReason) []KeepReason {
	for _, x := range rs {
		if x == r {
			return rs
		}
	}
	return append(rs, r)
}

func (p *Provider) loadKeeps(ctx context.Context) (*cacheKeeps, error) {
	k := &cacheKeeps{hashi: map[string]map[string][]KeepReason{}, cni: map[string][]KeepReason{}, docker: map[string][]KeepReason{}}
	clusters, err := db.ListClusters(ctx, p.DB.Reader, "")
	if err != nil {
		return nil, err
	}
	for _, c := range clusters {
		if c.Type != "nomad" && c.Type != "vault" && c.Type != "consul" {
			continue
		}
		members, err := db.ListClusterNodes(ctx, p.DB.Reader, c.ID)
		if err != nil {
			return nil, err
		}
		for _, m := range members {
			k.addHashi(c.Type, m.InstalledVersion, KeepReason{KeepClusterCurrent, c.Name})
			var kept []string
			_ = json.Unmarshal([]byte(m.KeptVersionsJSON), &kept)
			for _, v := range kept {
				if v != m.InstalledVersion {
					k.addHashi(c.Type, v, KeepReason{KeepClusterKept, c.Name})
				}
			}
		}
		if c.Type == "nomad" {
			var s struct {
				CNIVersion string `json:"cni_version"`
			}
			if json.Unmarshal([]byte(c.ConfigJSON), &s) == nil && s.CNIVersion != "" {
				k.cni[s.CNIVersion] = appendReason(k.cni[s.CNIVersion], KeepReason{KeepClusterCNI, c.Name})
			}
		}
	}
	nodes, err := db.ListNodes(ctx, p.DB.Reader)
	if err != nil {
		return nil, err
	}
	for _, n := range nodes {
		if n.DockerVersion != "" {
			k.docker[n.DockerVersion] = appendReason(k.docker[n.DockerVersion], KeepReason{KeepHostDocker, n.Name})
		}
	}
	for _, product := range []string{"nomad", "vault", "consul"} {
		if v := p.str(ctx, "defaults."+product+"_version"); v != "" && v != "latest" {
			k.addHashi(product, v, KeepReason{KeepDefault, product})
		}
	}
	if v := p.str(ctx, "defaults.docker_version"); v != "" && v != "latest" {
		k.docker[v] = appendReason(k.docker[v], KeepReason{KeepDefault, "docker"})
	}
	return k, nil
}

// classify fills Keep and Stale. Entries last used before cutoff with no
// keep reason are stale; interrupted downloads go stale after a day.
func (k *cacheKeeps) classify(entries []*CacheEntry, cutoff, now time.Time) {
	keptTargets := map[string]bool{}
	for _, e := range entries {
		e.Keep = []KeepReason{}
		switch e.Kind {
		case "hashicorp":
			e.Keep = append(e.Keep, k.hashi[e.Product][e.Version]...)
		case "cni":
			e.Keep = append(e.Keep, k.cni[e.Version]...)
		case "docker":
			if isEngine(e.Product) {
				e.Keep = append(e.Keep, k.docker[e.Upstream]...)
				if len(e.Keep) > 0 && e.Complete {
					keptTargets[e.target] = true
				}
			}
		}
		if !e.Complete {
			e.Keep = []KeepReason{}
		}
	}
	// The companion packages (containerd, buildx, compose) installed with a
	// kept engine are the newest cached ones for that target.
	newest := map[string]*CacheEntry{}
	for _, e := range entries {
		if e.Kind != "docker" || isEngine(e.Product) || !e.Complete || !keptTargets[e.target] {
			continue
		}
		key := e.target + "/" + e.Product
		if cur := newest[key]; cur == nil || compareDebVersions(e.Version, cur.Version) > 0 {
			newest[key] = e
		}
	}
	for _, e := range newest {
		e.Keep = append(e.Keep, KeepReason{Type: KeepDockerBundle})
	}
	for _, e := range entries {
		if now.Sub(e.LastUsedAt) < cacheRecentWindow {
			e.Keep = append(e.Keep, KeepReason{Type: KeepRecent})
		}
		e.Stale = len(e.Keep) == 0 && (!e.Complete || e.LastUsedAt.Before(cutoff))
	}
}

func isEngine(product string) bool { return product == "docker-ce" || product == "docker-ce-cli" }

func compareDebVersions(a, b string) int {
	ua, ra := debVersionParts(a)
	ub, rb := debVersionParts(b)
	return comparePackage(DockerPackage{Upstream: ua, Revision: ra}, DockerPackage{Upstream: ub, Revision: rb})
}

// CacheRetentionDays returns the configured retention for unused artifacts.
func (p *Provider) CacheRetentionDays(ctx context.Context) int {
	return db.IntSetting(ctx, p.DB.Reader, "release.cache_retention_days", DefaultCacheRetentionDays)
}

func (p *Provider) classified(ctx context.Context, cutoff time.Time) ([]*CacheEntry, error) {
	entries, err := scanCache(p.CacheDir)
	if err != nil {
		return nil, err
	}
	keeps, err := p.loadKeeps(ctx)
	if err != nil {
		return nil, err
	}
	keeps.classify(entries, cutoff, time.Now())
	return entries, nil
}

// CacheReport lists the cache with keep reasons and what cleanup would remove.
func (p *Provider) CacheReport(ctx context.Context) (*CacheReport, error) {
	days := p.CacheRetentionDays(ctx)
	cutoff := time.Now().AddDate(0, 0, -days)
	entries, err := p.classified(ctx, cutoff)
	if err != nil {
		return nil, err
	}
	rep := &CacheReport{Entries: entries, RetentionDays: days, Cutoff: cutoff}
	if rep.Entries == nil {
		rep.Entries = []*CacheEntry{}
	}
	for _, e := range entries {
		rep.TotalBytes += e.SizeBytes
		if e.Stale {
			rep.StaleBytes += e.SizeBytes
			rep.StaleCount++
		}
	}
	dir := p.CacheDir
	for dir != "" {
		if _, err := os.Stat(dir); err == nil {
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	rep.DiskFreeBytes, rep.DiskTotalBytes = diskUsage(dir)
	return rep, nil
}

// removeEntry deletes one entry under its download lock, re-checking that
// it was not served meanwhile. It reports whether the entry was removed.
func (p *Provider) removeEntry(e *CacheEntry, cutoff time.Time) (bool, error) {
	dir := filepath.Join(p.CacheDir, filepath.FromSlash(e.ID))
	unlock := lockArtifact(dir)
	defer unlock()
	st, err := os.Stat(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	now := readEntry(e.Kind, e.ID, dir, st.ModTime())
	if time.Since(now.LastUsedAt) < cacheRecentWindow || (now.Complete && !cutoff.IsZero() && !now.LastUsedAt.Before(cutoff)) {
		return false, nil
	}
	if err := os.RemoveAll(dir); err != nil {
		return false, err
	}
	// Drop parent directories left empty, up to the kind directory.
	stop := filepath.Join(p.CacheDir, strings.SplitN(e.ID, "/", 2)[0])
	for parent := filepath.Dir(dir); parent != stop && strings.HasPrefix(parent, stop); parent = filepath.Dir(parent) {
		if os.Remove(parent) != nil {
			break
		}
	}
	return true, nil
}

// DeleteCacheEntry removes one entry that nothing keeps.
func (p *Provider) DeleteCacheEntry(ctx context.Context, id string) (*CacheEntry, error) {
	entries, err := p.classified(ctx, time.Now().AddDate(0, 0, -p.CacheRetentionDays(ctx)))
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.ID != id {
			continue
		}
		if len(e.Keep) > 0 {
			return e, ErrCacheEntryKept
		}
		ok, err := p.removeEntry(e, time.Time{})
		if err != nil {
			return e, err
		}
		if !ok {
			return e, ErrCacheEntryKept
		}
		return e, nil
	}
	return nil, ErrCacheEntryNotFound
}

// CleanResult summarizes a cleanup.
type CleanResult struct {
	Removed    []*CacheEntry `json:"removed"`
	FreedBytes int64         `json:"freed_bytes"`
	Kept       int           `json:"kept"`
	Failed     []string      `json:"failed,omitempty"`
}

// CleanCache removes stale entries: unused since cutoff and kept by nothing.
func (p *Provider) CleanCache(ctx context.Context, cutoff time.Time, logf func(string, ...any)) (*CleanResult, error) {
	if logf == nil {
		logf = func(string, ...any) {}
	}
	entries, err := p.classified(ctx, cutoff)
	if err != nil {
		return nil, err
	}
	res := &CleanResult{Removed: []*CacheEntry{}}
	for _, e := range entries {
		if err := ctx.Err(); err != nil {
			return res, err
		}
		if !e.Stale {
			res.Kept++
			if len(e.Keep) > 0 {
				logf("保留 %s %s（%s）：%s", e.Product, e.Version, e.Platform, describeKeep(e.Keep))
			}
			continue
		}
		ok, err := p.removeEntry(e, cutoff)
		if err != nil {
			res.Failed = append(res.Failed, e.ID)
			logf("删除 %s 失败：%v", e.ID, err)
			continue
		}
		if !ok {
			res.Kept++
			continue
		}
		res.Removed = append(res.Removed, e)
		res.FreedBytes += e.SizeBytes
		state := "最近使用 " + e.LastUsedAt.Local().Format("2006-01-02")
		if !e.Complete {
			state = "下载未完成"
		}
		logf("已删除 %s %s（%s，%s，%s）", e.Product, e.Version, e.Platform, FormatBytes(e.SizeBytes), state)
	}
	if len(res.Failed) > 0 {
		return res, fmt.Errorf("%d 个缓存条目删除失败", len(res.Failed))
	}
	return res, nil
}

func describeKeep(rs []KeepReason) string {
	var parts []string
	for _, r := range rs {
		switch r.Type {
		case KeepClusterCurrent:
			parts = append(parts, "集群 "+r.Name+" 正在使用")
		case KeepClusterKept:
			parts = append(parts, "集群 "+r.Name+" 回退保留")
		case KeepClusterCNI:
			parts = append(parts, "集群 "+r.Name+" 的 CNI 版本")
		case KeepHostDocker:
			parts = append(parts, "主机 "+r.Name+" 已安装")
		case KeepDockerBundle:
			parts = append(parts, "随在用 Docker 版本安装的配套包")
		case KeepDefault:
			parts = append(parts, "系统设置的默认版本")
		case KeepRecent:
			parts = append(parts, "24 小时内使用过")
		}
	}
	return strings.Join(parts, "、")
}

// FormatBytes renders a size as B, KiB, MiB or GiB.
func FormatBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit && exp < 3; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGT"[exp])
}
