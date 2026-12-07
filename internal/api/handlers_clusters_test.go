package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

func TestRenameClusterHandler(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	eng := ops.NewEngine(d, log, dir)
	aud := &audit.Recorder{DB: d}
	a := &API{DB: d, Auth: &auth.Service{Audit: aud}, Ops: eng, Log: log}

	now := d.Now()
	nomadCl := &db.Cluster{ID: db.NewID(), Name: "nomad-a", Type: "nomad", Mode: "single", CreatedAt: now, UpdatedAt: now}
	vaultCl := &db.Cluster{ID: db.NewID(), Name: "vault-a", Type: "vault", Mode: "single", CreatedAt: now, UpdatedAt: now}
	if err := db.InsertCluster(ctx, d.Writer, nomadCl); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertCluster(ctx, d.Writer, vaultCl); err != nil {
		t.Fatal(err)
	}

	callRename := func(id, name string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"name": name})
		req := httptest.NewRequest(http.MethodPut, "/api/v1/clusters/"+id+"/name", bytes.NewReader(body))
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("id", id)
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		req = req.WithContext(context.WithValue(req.Context(), ctxPrincipal, &auth.Principal{
			Admin: &db.Admin{ID: "admin-1", Username: "root", Role: db.RoleAdmin},
		}))
		rec := httptest.NewRecorder()
		a.renameCluster(rec, req)
		return rec
	}

	// 1. Invalid names rejected.
	for _, bad := range []string{"", "   ", "-bad", "has space", "中文名"} {
		rec := callRename(nomadCl.ID, bad)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("name %q: status = %d, want 400 (%s)", bad, rec.Code, rec.Body.String())
		}
	}

	// 2. Non-existent cluster returns 404.
	if rec := callRename("missing-id", "valid-name"); rec.Code != http.StatusNotFound {
		t.Fatalf("missing cluster: status = %d, want 404", rec.Code)
	}

	// 3. Duplicate name (across Nomad & Vault) returns 409.
	if rec := callRename(nomadCl.ID, "vault-a"); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate name: status = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}

	// 4. Busy cluster lock returns 409.
	rel, err := eng.Locks.Acquire(ctx, []ops.LockReq{{Key: ops.ClusterLock(nomadCl.ID), Mode: ops.Exclusive}})
	if err != nil {
		t.Fatal(err)
	}
	if rec := callRename(nomadCl.ID, "nomad-renamed"); rec.Code != http.StatusConflict {
		rel()
		t.Fatalf("busy cluster: status = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}
	rel()

	// 5. Same name is idempotent and does not record a redundant audit log.
	if rec := callRename(nomadCl.ID, " nomad-a "); rec.Code != http.StatusOK {
		t.Fatalf("idempotent rename: status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	logs, err := db.ListAuditLogs(ctx, d.Reader, db.AuditFilter{Action: "cluster.rename", Limit: 10})
	if err != nil || len(logs) != 0 {
		t.Fatalf("expected 0 audit entries after no-op rename, got %d (%v)", len(logs), err)
	}

	// 6. Successful rename for both Nomad and Vault records audit and persists.
	rec := callRename(nomadCl.ID, " nomad-prod ")
	if rec.Code != http.StatusOK {
		t.Fatalf("rename nomad: status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	var resp struct {
		Cluster clusterView `json:"cluster"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Cluster.Name != "nomad-prod" {
		t.Fatalf("response name = %q, want nomad-prod", resp.Cluster.Name)
	}
	got, err := db.GetCluster(ctx, d.Reader, nomadCl.ID)
	if err != nil || got.Name != "nomad-prod" {
		t.Fatalf("persisted nomad name = %+v (%v)", got, err)
	}

	if rec := callRename(vaultCl.ID, "vault-prod"); rec.Code != http.StatusOK {
		t.Fatalf("rename vault: status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	logs, err = db.ListAuditLogs(ctx, d.Reader, db.AuditFilter{Action: "cluster.rename", Limit: 10})
	if err != nil || len(logs) != 2 {
		t.Fatalf("expected 2 audit entries, got %d (%v)", len(logs), err)
	}
}
