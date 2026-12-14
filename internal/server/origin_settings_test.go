package server

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"nomad-deck/internal/config"
)

func TestDynamicOriginPolicyViaSettings(t *testing.T) {
	orig := localHostsFunc
	t.Cleanup(func() { localHostsFunc = orig })
	localHostsFunc = func() []string { return []string{"127.0.0.1", "localhost", "10.1.1.29"} }

	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	cfg.Listen = "0.0.0.0:8555"
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	app, err := Open(context.Background(), &cfg, log)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	app.ready.Store(true)
	srv := httptest.NewTLSServer(app.API.Handler())
	defer srv.Close()

	e := &env{t: t, app: app, srv: srv}
	localOrigin := "https://10.1.1.29:8555"
	c := e.client()
	setupReq := func(method, path string, body any, originHdr string) (int, map[string]any) {
		return c.do(method, path, body, map[string]string{"Origin": originHdr})
	}

	tok, err := app.Auth.PrepareSetupToken(context.Background())
	if err != nil || tok == "" {
		t.Fatalf("PrepareSetupToken: %q %v", tok, err)
	}
	if code, body := setupReq("POST", "/api/v1/auth/setup", map[string]any{
		"setup_token": tok, "username": "root", "password": adminPass,
	}, localOrigin); code != http.StatusCreated {
		t.Fatalf("setup: %d %v", code, body)
	}
	if code, body := setupReq("POST", "/api/v1/auth/login", map[string]any{
		"username": "root", "password": adminPass,
	}, localOrigin); code != http.StatusOK {
		t.Fatalf("login: %d %v", code, body)
	} else {
		c.csrf, _ = body["csrf_token"].(string)
	}

	// Initially unknown external domain is rejected.
	ndeckOrigin := "https://ndeck.lan.rustez.cc"
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{"ssh.timeout_sec": 20}, ndeckOrigin); code != 403 || errCode(b) != "origin_rejected" {
		t.Fatalf("expected origin_rejected before config, got %d %v", code, b)
	}

	// Invalid public_url / empty strict list must fail validation.
	if code, _ := setupReq("PUT", "/api/v1/settings", map[string]any{
		config.SettingPublicURL: "https://*.lan.rustez.cc",
	}, localOrigin); code != 400 {
		t.Fatalf("wildcard public_url should be rejected, got %d", code)
	}
	if code, _ := setupReq("PUT", "/api/v1/settings", map[string]any{
		config.SettingOriginMode: config.OriginModeStrict,
	}, localOrigin); code != 400 {
		t.Fatalf("strict mode without origins should be rejected, got %d", code)
	}

	// Admin configures public_url in compat mode -> takes effect immediately while keeping localOrigin.
	code, resp := setupReq("PUT", "/api/v1/settings", map[string]any{
		config.SettingPublicURL:      "HTTPS://NDECK.LAN.RUSTEZ.CC/",
		config.SettingOriginMode:     config.OriginModeCompat,
		config.SettingAllowedOrigins: []string{"https://alt.lan.rustez.cc", "https://alt.lan.rustez.cc"},
	}, localOrigin)
	if code != 200 {
		t.Fatalf("putSettings compat: %d %v", code, resp)
	}
	if resp["restart_required"] != false {
		t.Fatalf("origin settings should hot-reload without restart: %v", resp)
	}

	// Both localOrigin and newly configured domains work immediately.
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{"ssh.timeout_sec": 20}, ndeckOrigin); code != 200 {
		t.Fatalf("ndeckOrigin should succeed in compat mode: %d %v", code, b)
	}
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{"ssh.timeout_sec": 21}, "https://alt.lan.rustez.cc"); code != 200 {
		t.Fatalf("allowed_origins entry should succeed: %d %v", code, b)
	}
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{"ssh.timeout_sec": 22}, localOrigin); code != 200 {
		t.Fatalf("localOrigin should remain allowed in compat mode: %d %v", code, b)
	}

	// Switch to strict mode -> localOrigin must now be rejected immediately, configured domains remain allowed.
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{
		config.SettingOriginMode: config.OriginModeStrict,
	}, ndeckOrigin); code != 200 {
		t.Fatalf("switch to strict: %d %v", code, b)
	}
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{"ssh.timeout_sec": 23}, localOrigin); code != 403 || errCode(b) != "origin_rejected" {
		t.Fatalf("localOrigin must be rejected in strict mode, got %d %v", code, b)
	}
	if code, b := setupReq("PUT", "/api/v1/settings", map[string]any{"ssh.timeout_sec": 24}, ndeckOrigin); code != 200 {
		t.Fatalf("ndeckOrigin must succeed in strict mode: %d %v", code, b)
	}

	// Persistence across reopen.
	_ = app.Close()
	app2, err := Open(context.Background(), &cfg, log)
	if err != nil {
		t.Fatalf("re-Open: %v", err)
	}
	defer app2.Close()
	if !app2.API.IsAllowedOrigin(ndeckOrigin) || app2.API.IsAllowedOrigin(localOrigin) {
		t.Fatalf("persisted strict origin policy not restored after reopen")
	}
}
