package server

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/config"
	"nomad-deck/internal/db"
)

// localHostsFunc is swappable in tests to simulate DHCP address arrival after boot.
var localHostsFunc = localHosts

// localHosts returns the hostname, localhost and every local interface IP.
func localHosts() []string {
	set := map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true}
	if h, err := os.Hostname(); err == nil && h != "" {
		set[strings.ToLower(h)] = true
	}
	if addrs, err := net.InterfaceAddrs(); err == nil {
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && !ipn.IP.IsLinkLocalUnicast() {
				set[ipn.IP.String()] = true
			}
		}
	}
	out := make([]string, 0, len(set))
	for h := range set {
		out = append(out, h)
	}
	sort.Strings(out)
	return out
}

// CertHosts returns the SANs for the self-signed certificate.
func CertHosts(cfg *config.Config) []string {
	hosts := localHosts()
	if cfg.Server.PublicURL != "" {
		if u, err := url.Parse(cfg.Server.PublicURL); err == nil && u.Hostname() != "" {
			hosts = append(hosts, strings.ToLower(u.Hostname()))
		}
	}
	return dedupe(hosts)
}

// AllowedOrigins returns the origins accepted for state-changing requests.
// With server.public_url set only that origin is accepted; otherwise the
// listen port combined with the hostname, localhost and local IPs.
func AllowedOrigins(cfg *config.Config) (map[string]bool, error) {
	if cfg.Server.PublicURL != "" {
		o, err := cfg.PublicOrigin()
		if err != nil {
			return nil, err
		}
		return map[string]bool{o: true}, nil
	}
	return localOriginsForConfig(cfg)
}

func localOriginsForConfig(cfg *config.Config) (map[string]bool, error) {
	out := map[string]bool{}
	_, port, err := net.SplitHostPort(cfg.Listen)
	if err != nil {
		return nil, err
	}
	scheme := "https"
	if cfg.TLS.Mode == config.TLSModeProxy {
		scheme = "http"
	}
	for _, h := range localHostsFunc() {
		host := h
		if strings.Contains(h, ":") {
			host = "[" + h + "]"
		}
		out[scheme+"://"+host+":"+port] = true
		if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
			out[scheme+"://"+host] = true
		}
	}
	return out, nil
}

// OriginPolicy evaluates allowed UI origins against live DB settings and
// startup configuration, supporting hot reloads when settings change.
type OriginPolicy struct {
	cfg    *config.Config
	reader *sql.DB
	log    *slog.Logger

	mu                sync.RWMutex
	mode              string
	configuredOrigins map[string]bool
	localOrigins      map[string]bool
	lastLocalRefresh  time.Time
}

// NewOriginPolicy constructs an OriginPolicy and loads initial rules from DB.
func NewOriginPolicy(ctx context.Context, cfg *config.Config, reader *sql.DB, log *slog.Logger) (*OriginPolicy, error) {
	p := &OriginPolicy{cfg: cfg, reader: reader, log: log}
	if err := p.Reload(ctx); err != nil {
		return nil, err
	}
	return p, nil
}

// Reload refreshes the effective origin mode and allowlist from DB and config.
func (p *OriginPolicy) Reload(ctx context.Context) error {
	pubURL := p.cfg.Server.PublicURL
	mode := config.OriginModeCompat
	if pubURL != "" {
		mode = config.OriginModeStrict
	}
	var extra []string

	if p.reader != nil {
		var v string
		if err := db.GetSettingJSON(ctx, p.reader, config.SettingPublicURL, &v); err == nil {
			pubURL = v
		} else if !errors.Is(err, db.ErrNotFound) {
			return err
		}
		var m string
		if err := db.GetSettingJSON(ctx, p.reader, config.SettingOriginMode, &m); err == nil {
			if m == config.OriginModeCompat || m == config.OriginModeStrict {
				mode = m
			}
		} else if !errors.Is(err, db.ErrNotFound) {
			return err
		}
		var list []string
		if err := db.GetSettingJSON(ctx, p.reader, config.SettingAllowedOrigins, &list); err == nil {
			extra = list
		} else if !errors.Is(err, db.ErrNotFound) {
			return err
		}
	}

	configured := map[string]bool{}
	if pubURL != "" {
		if norm, err := config.NormalizePublicOrigin(pubURL); err == nil {
			configured[norm] = true
		}
	}
	for _, raw := range extra {
		if norm, err := config.NormalizePublicOrigin(raw); err == nil {
			configured[norm] = true
		}
	}
	if mode == config.OriginModeStrict && len(configured) == 0 && p.cfg.Server.PublicURL != "" {
		if norm, err := p.cfg.PublicOrigin(); err == nil {
			configured[norm] = true
		}
	}

	var locals map[string]bool
	var refreshedAt time.Time
	if mode == config.OriginModeCompat {
		var err error
		locals, err = localOriginsForConfig(p.cfg)
		if err != nil {
			return err
		}
		refreshedAt = time.Now()
	}

	p.mu.Lock()
	p.mode = mode
	p.configuredOrigins = configured
	p.localOrigins = locals
	p.lastLocalRefresh = refreshedAt
	p.mu.Unlock()
	return nil
}

// Allow reports whether origin is accepted under the active origin policy.
func (p *OriginPolicy) Allow(origin string) bool {
	norm := strings.ToLower(strings.TrimSpace(origin))
	if norm == "" {
		return false
	}

	p.mu.RLock()
	if p.configuredOrigins[norm] {
		p.mu.RUnlock()
		return true
	}
	if p.mode != config.OriginModeCompat {
		p.mu.RUnlock()
		return false
	}
	if p.localOrigins[norm] {
		p.mu.RUnlock()
		return true
	}
	shouldRefresh := p.lastLocalRefresh.IsZero() || time.Since(p.lastLocalRefresh) >= time.Second
	p.mu.RUnlock()

	if !shouldRefresh {
		return false
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	if p.mode != config.OriginModeCompat {
		return false
	}
	if p.localOrigins[norm] {
		return true
	}
	if !p.lastLocalRefresh.IsZero() && time.Since(p.lastLocalRefresh) < time.Second {
		return false
	}
	fresh, err := localOriginsForConfig(p.cfg)
	if err != nil {
		return false
	}
	p.localOrigins = fresh
	p.lastLocalRefresh = time.Now()
	return p.localOrigins[norm]
}

// NewOriginChecker returns the initial allowed origin map plus an optional
// dynamic checker used when server.public_url is unset. If the host acquires
// its DHCP address after nomad-deck starts (or switches IP later), the dynamic
// checker refreshes current local interface addresses on cache miss instead of
// permanently rejecting logins with origin_rejected.
func NewOriginChecker(cfg *config.Config) (map[string]bool, func(origin string) bool, error) {
	initial, err := AllowedOrigins(cfg)
	if err != nil {
		return nil, nil, err
	}
	if cfg.Server.PublicURL != "" {
		// Explicit public_url is strictly static.
		return initial, nil, nil
	}

	var (
		mu          sync.RWMutex
		cached      = copyOriginMap(initial)
		lastRefresh time.Time // zero so first miss after boot always refreshes immediately
	)
	check := func(origin string) bool {
		norm := strings.ToLower(strings.TrimSpace(origin))
		if norm == "" {
			return false
		}
		mu.RLock()
		ok := cached[norm]
		shouldRefresh := lastRefresh.IsZero() || time.Since(lastRefresh) >= time.Second
		mu.RUnlock()
		if ok {
			return true
		}
		if !shouldRefresh {
			return false
		}
		mu.Lock()
		defer mu.Unlock()
		if cached[norm] {
			return true
		}
		if !lastRefresh.IsZero() && time.Since(lastRefresh) < time.Second {
			return false
		}
		fresh, err := AllowedOrigins(cfg)
		if err != nil {
			return false
		}
		cached = fresh
		lastRefresh = time.Now()
		return cached[norm]
	}
	return initial, check, nil
}

func copyOriginMap(m map[string]bool) map[string]bool {
	cp := make(map[string]bool, len(m))
	for k, v := range m {
		cp[k] = v
	}
	return cp
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}
