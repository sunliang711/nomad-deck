package auth

import (
	"context"
	"testing"
	"time"

	"nomad-deck/internal/db"
)

func TestParseSessionDuration(t *testing.T) {
	cases := []struct {
		raw     string
		wantStr string
		wantDur time.Duration
		wantErr bool
	}{
		{"30d", "30d", 30 * 24 * time.Hour, false},
		{"24h", "24h", 24 * time.Hour, false},
		{"90m", "90m", 90 * time.Minute, false},
		{"400d", "400d", 400 * 24 * time.Hour, false},
		{"9600h", "9600h", 9600 * time.Hour, false},
		{" 7d ", "7d", 7 * 24 * time.Hour, false},
		{"", "", 0, true},
		{"0d", "", 0, true},
		{"-5m", "", 0, true},
		{"1.5h", "", 0, true},
		{"10w", "", 0, true},
		{"401d", "", 0, true},
		{"99999999999999999d", "", 0, true},
	}
	for _, tc := range cases {
		gotStr, gotDur, err := ParseSessionDuration(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Errorf("ParseSessionDuration(%q) expected error, got %q (%v)", tc.raw, gotStr, gotDur)
			}
			continue
		}
		if err != nil {
			t.Errorf("ParseSessionDuration(%q) unexpected error: %v", tc.raw, err)
			continue
		}
		if gotStr != tc.wantStr || gotDur != tc.wantDur {
			t.Errorf("ParseSessionDuration(%q) = (%q, %v), want (%q, %v)", tc.raw, gotStr, gotDur, tc.wantStr, tc.wantDur)
		}
	}
}

func TestSessionDurationSettingDefaultsAndOverrides(t *testing.T) {
	svc := newTestAuthService(t, nil)
	ctx := context.Background()

	if got := SessionDurationSetting(ctx, svc.DB.Reader, SettingSessionTTL, DefaultSessionTTL); got != 30*24*time.Hour {
		t.Fatalf("default TTL = %v, want 720h", got)
	}
	if got := SessionDurationSetting(ctx, svc.DB.Reader, SettingSessionIdle, DefaultSessionIdle); got != 24*time.Hour {
		t.Fatalf("default Idle = %v, want 24h", got)
	}

	// Legacy keys are intentionally ignored.
	if err := db.PutSettingJSON(ctx, svc.DB.Writer, "auth.session_ttl_hours", 168, svc.DB.NowString()); err != nil {
		t.Fatal(err)
	}
	if err := db.PutSettingJSON(ctx, svc.DB.Writer, "auth.session_idle_minutes", 60, svc.DB.NowString()); err != nil {
		t.Fatal(err)
	}
	if got := SessionDurationSetting(ctx, svc.DB.Reader, SettingSessionTTL, DefaultSessionTTL); got != 30*24*time.Hour {
		t.Fatalf("legacy TTL should be ignored, got %v", got)
	}
	if got := SessionDurationSetting(ctx, svc.DB.Reader, SettingSessionIdle, DefaultSessionIdle); got != 24*time.Hour {
		t.Fatalf("legacy Idle should be ignored, got %v", got)
	}

	if err := db.PutSettingJSON(ctx, svc.DB.Writer, SettingSessionTTL, "7d", svc.DB.NowString()); err != nil {
		t.Fatal(err)
	}
	if err := db.PutSettingJSON(ctx, svc.DB.Writer, SettingSessionIdle, "90m", svc.DB.NowString()); err != nil {
		t.Fatal(err)
	}
	if got := SessionDurationSetting(ctx, svc.DB.Reader, SettingSessionTTL, DefaultSessionTTL); got != 7*24*time.Hour {
		t.Fatalf("TTL override = %v, want 168h", got)
	}
	if got := SessionDurationSetting(ctx, svc.DB.Reader, SettingSessionIdle, DefaultSessionIdle); got != 90*time.Minute {
		t.Fatalf("Idle override = %v, want 90m", got)
	}
}
