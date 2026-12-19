package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"nomad-deck/internal/auth"
)

func putSettingsJSON(t *testing.T, a *API, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := asAdminReq(httptest.NewRequest(http.MethodPut, "/api/v1/settings", bytes.NewReader(b)))
	rec := httptest.NewRecorder()
	a.putSettings(rec, req)
	return rec
}

func TestSessionDurationSettingsValidation(t *testing.T) {
	a := newTestSMTPAPI(t)

	// Defaults are 30d / 1d.
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/settings", nil)
	getRec := httptest.NewRecorder()
	a.getSettings(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("getSettings status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var got struct {
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Settings[auth.SettingSessionTTL] != "30d" || got.Settings[auth.SettingSessionIdle] != "1d" {
		t.Fatalf("unexpected defaults: ttl=%v idle=%v", got.Settings[auth.SettingSessionTTL], got.Settings[auth.SettingSessionIdle])
	}

	// Legacy keys are rejected.
	if rec := putSettingsJSON(t, a, map[string]any{"auth.session_ttl_hours": 168}); rec.Code != http.StatusBadRequest {
		t.Fatalf("legacy ttl key should fail, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := putSettingsJSON(t, a, map[string]any{"auth.session_idle_minutes": 60}); rec.Code != http.StatusBadRequest {
		t.Fatalf("legacy idle key should fail, got %d %s", rec.Code, rec.Body.String())
	}

	// Bounds checks.
	for _, tc := range []struct {
		name string
		body map[string]any
	}{
		{"ttl below 1h", map[string]any{auth.SettingSessionTTL: "59m"}},
		{"ttl above 400d", map[string]any{auth.SettingSessionTTL: "401d"}},
		{"idle below 5m", map[string]any{auth.SettingSessionIdle: "4m"}},
		{"idle greater than ttl", map[string]any{auth.SettingSessionTTL: "24h", auth.SettingSessionIdle: "25h"}},
		{"partial idle greater than default ttl", map[string]any{auth.SettingSessionIdle: "31d"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if rec := putSettingsJSON(t, a, tc.body); rec.Code != http.StatusBadRequest {
				t.Fatalf("%s: expected 400, got %d %s", tc.name, rec.Code, rec.Body.String())
			}
		})
	}

	// Equal idle and ttl (<=) is allowed and units are preserved verbatim.
	rec := putSettingsJSON(t, a, map[string]any{
		auth.SettingSessionTTL:  "24h",
		auth.SettingSessionIdle: "24h",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("equal ttl/idle should succeed, got %d %s", rec.Code, rec.Body.String())
	}
	var saved struct {
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Settings[auth.SettingSessionTTL] != "24h" || saved.Settings[auth.SettingSessionIdle] != "24h" {
		t.Fatalf("expected units preserved as 24h/24h, got ttl=%v idle=%v",
			saved.Settings[auth.SettingSessionTTL], saved.Settings[auth.SettingSessionIdle])
	}

	// Lowering ttl below current saved idle is rejected.
	if rec := putSettingsJSON(t, a, map[string]any{auth.SettingSessionTTL: "2h"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("lowering ttl below idle should fail, got %d %s", rec.Code, rec.Body.String())
	}

	// Mixed units work (e.g. 2h ttl, 120m idle).
	if rec := putSettingsJSON(t, a, map[string]any{
		auth.SettingSessionTTL:  "2h",
		auth.SettingSessionIdle: "120m",
	}); rec.Code != http.StatusOK {
		t.Fatalf("mixed units 2h/120m should succeed, got %d %s", rec.Code, rec.Body.String())
	}
}
