package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

func TestDockerVolumeCleanupRequiresCurrentAccountPassword(t *testing.T) {
	hash, err := crypto.HashPassword("test-login-password")
	if err != nil {
		t.Fatal(err)
	}
	principal := &auth.Principal{Admin: &db.Admin{ID: "admin", Username: "owner", Role: db.RoleAdmin, PasswordHash: hash}}
	a := &API{Auth: &auth.Service{}, Nomad: &nomad.Service{}}
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"missing password", `{"volumes":["data"],"containers":["--force"]}`, http.StatusForbidden},
		{"wrong password", `{"volumes":["data"],"current_password":"ssh-password","containers":["--force"]}`, http.StatusForbidden},
		{"current account password", `{"volumes":["data"],"current_password":"test-login-password","containers":["--force"]}`, http.StatusBadRequest},
		{"ordinary cleanup needs no password", `{"containers":["--force"]}`, http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/prune", strings.NewReader(tc.body))
			req = req.WithContext(context.WithValue(req.Context(), ctxPrincipal, principal))
			rec := httptest.NewRecorder()
			a.pruneDocker(rec, req)
			if rec.Code != tc.status {
				t.Fatalf("status=%d want=%d body=%s", rec.Code, tc.status, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), "test-login-password") || strings.Contains(rec.Body.String(), "ssh-password") {
				t.Fatal("password leaked in response")
			}
		})
	}
}
