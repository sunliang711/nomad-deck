package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/volume"
)

func withRouteParams(req *http.Request, kv ...string) *http.Request {
	rctx := chi.NewRouteContext()
	for i := 0; i+1 < len(kv); i += 2 {
		rctx.URLParams.Add(kv[i], kv[i+1])
	}
	return req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
}

func TestVolumeTransferConcurrencyLimit(t *testing.T) {
	a := &API{}
	rel1, ok := a.acquireVolumeTransfer("n1")
	if !ok {
		t.Fatal("first acquire on n1 should succeed")
	}
	rel2, ok := a.acquireVolumeTransfer("n1")
	if !ok {
		t.Fatal("second acquire on n1 should succeed")
	}
	if a.hasVolumeTransferCapacity("n1") {
		t.Fatal("n1 should report no remaining capacity")
	}
	if _, ok := a.acquireVolumeTransfer("n1"); ok {
		t.Fatal("third concurrent acquire on n1 should be rejected")
	}
	rel1()
	if !a.hasVolumeTransferCapacity("n1") {
		t.Fatal("n1 should have capacity after release")
	}
	rel3, ok := a.acquireVolumeTransfer("n1")
	if !ok {
		t.Fatal("acquire after release should succeed")
	}
	rel2()
	rel3()
}

func TestWriteVolumeErrSerializesInUse(t *testing.T) {
	a := &API{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/volumes/pgdata/export-ticket", nil)
	a.writeVolumeErr(rec, req, &volume.InUseError{
		Message: "volume in use",
		InUse:   []string{"postgres-1", "worker-2"},
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("status=%d want 409", rec.Code)
	}
	var payload struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		InUse []string `json:"in_use"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Error.Code != "volume_in_use" || len(payload.InUse) != 2 {
		t.Fatalf("unexpected payload: %+v", payload)
	}
}

func TestIsVolumeExportFormPost(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/volumes/pgdata/export", strings.NewReader("ticket=abc"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if !isVolumeExportFormPost(req) {
		t.Fatal("expected docker volume form export POST to be allowed")
	}

	hvReq := httptest.NewRequest(http.MethodPost, "/api/v1/clusters/c1/nodes/n1/host-volumes/pgdata/export", strings.NewReader("ticket=abc"))
	hvReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if !isVolumeExportFormPost(hvReq) {
		t.Fatal("expected host volume form export POST to be allowed")
	}

	otherReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/prune", strings.NewReader("x=1"))
	otherReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if isVolumeExportFormPost(otherReq) {
		t.Fatal("other endpoints must not accept form CSRF fallback")
	}
}

func TestDockerVolumeExportTicketValidationAndPostExport(t *testing.T) {
	a := &API{Nomad: &nomad.Service{}, Volumes: &volume.Service{Nomad: &nomad.Service{}}}
	principal := &auth.Principal{
		Admin:   &db.Admin{ID: "admin-1", Username: "owner", Role: db.RoleAdmin},
		Session: &db.Session{ID: "sess-1"},
	}

	// Short passphrase (< 6) rejected before touching DB/SSH.
	req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/volumes/pgdata/export-ticket", strings.NewReader(`{"passphrase":"12345"}`))
	req = withRouteParams(req, "id", "n1", "name", "pgdata")
	req = req.WithContext(context.WithValue(req.Context(), ctxPrincipal, principal))
	rec := httptest.NewRecorder()
	a.dockerVolumeExportTicket(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("short passphrase status=%d want 400 body=%s", rec.Code, rec.Body.String())
	}

	// Capacity exhaustion caught upfront at export-ticket with 429.
	r1, _ := a.acquireVolumeTransfer("n1")
	r2, _ := a.acquireVolumeTransfer("n1")
	busyReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/volumes/pgdata/export-ticket", strings.NewReader(`{}`))
	busyReq = withRouteParams(busyReq, "id", "n1", "name", "pgdata")
	busyReq = busyReq.WithContext(context.WithValue(busyReq.Context(), ctxPrincipal, principal))
	busyRec := httptest.NewRecorder()
	a.dockerVolumeExportTicket(busyRec, busyReq)
	r1()
	r2()
	if busyRec.Code != http.StatusTooManyRequests {
		t.Fatalf("busy ticket status=%d want 429 body=%s", busyRec.Code, busyRec.Body.String())
	}

	// Invalid ticket via POST form body returns 403 and sets X-Frame-Options: SAMEORIGIN for iframe error capture.
	postReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/volumes/pgdata/export", strings.NewReader("ticket=bogus&dl_nonce=abcdef123456"))
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postReq = withRouteParams(postReq, "id", "n1", "name", "pgdata")
	postReq = postReq.WithContext(context.WithValue(postReq.Context(), ctxPrincipal, principal))
	postRec := httptest.NewRecorder()
	a.dockerVolumeExport(postRec, postReq)
	if postRec.Code != http.StatusForbidden {
		t.Fatalf("invalid ticket status=%d want 403 body=%s", postRec.Code, postRec.Body.String())
	}
	if postRec.Header().Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatalf("X-Frame-Options=%q want SAMEORIGIN", postRec.Header().Get("X-Frame-Options"))
	}

	// Empty local_path in JSON import rejected with 400.
	impReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/n1/docker/volumes/import", strings.NewReader(`{"volume_name":"pgdata","mode":"replace"}`))
	impReq.Header.Set("Content-Type", "application/json")
	impReq = withRouteParams(impReq, "id", "n1")
	impReq = impReq.WithContext(context.WithValue(impReq.Context(), ctxPrincipal, principal))
	impRec := httptest.NewRecorder()
	a.dockerVolumeImport(impRec, impReq)
	if impRec.Code != http.StatusBadRequest {
		t.Fatalf("missing local_path status=%d want 400 body=%s", impRec.Code, impRec.Body.String())
	}
}
