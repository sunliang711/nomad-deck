package api

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/backup"
)

func (a *API) getBackupConfig(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	cfg, err := a.Backup.GetConfig(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"backup": cfg})
}

func (a *API) putBackupConfig(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	var in struct {
		backup.ConfigInput
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	cfg, err := a.Backup.SaveConfig(r.Context(), a.actor(r), in.ConfigInput)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"backup": cfg})
}

func (a *API) testBackupTarget(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	var in backup.TargetInput
	if !decodeJSON(w, r, &in) {
		return
	}
	res, err := a.Backup.TestTarget(r.Context(), a.actor(r), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func (a *API) runBackup(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	rv, err := a.Backup.RunManual(r.Context(), a.actor(r))
	if err != nil && rv == nil {
		a.writeErr(w, r, err)
		return
	}
	status := http.StatusOK
	if err != nil {
		status = http.StatusBadGateway
	}
	writeJSON(w, status, map[string]any{"run": rv})
}

func (a *API) listBackupHistory(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind != "" && kind != "control_plane" && kind != "raft_snapshot" {
		writeError(w, http.StatusBadRequest, "invalid_argument", "kind 需为 control_plane 或 raft_snapshot")
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	runs, err := a.Backup.ListHistory(r.Context(), kind, limit)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": runs})
}

func (a *API) listTargetSnapshots(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	items, err := a.Backup.ListTargetSnapshots(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": items})
}

func (a *API) importTargetSnapshot(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	var in struct {
		TargetID   string `json:"target_id"`
		Object     string `json:"object"`
		ClusterID  string `json:"cluster_id"`
		Passphrase string `json:"passphrase"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	snap, err := a.Backup.ImportSnapshotFromTarget(r.Context(), a.actor(r), in.TargetID, in.Object, in.ClusterID, in.Passphrase)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"snapshot_id": snap.ID})
}

func (a *API) revealBackupSecret(w http.ResponseWriter, r *http.Request) {
	if a.Backup == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "灾备服务未启用")
		return
	}
	var in struct {
		Kind     string `json:"kind"`
		TargetID string `json:"target_id"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	secret, err := a.Backup.RevealSecret(r.Context(), a.actor(r), in.Kind, in.TargetID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"secret": secret})
}

// mountBackup registers the backup routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountBackup(_, admin chi.Router) {
	admin.Get("/backup/config", a.getBackupConfig)
	admin.Put("/backup/config", a.putBackupConfig)
	admin.Post("/backup/targets/test", a.testBackupTarget)
	admin.Post("/backup/secrets/reveal", a.revealBackupSecret)
	admin.Post("/backup/run", a.runBackup)
	admin.Get("/backup/history", a.listBackupHistory)
	admin.Get("/backup/targets/{id}/snapshots", a.listTargetSnapshots)
	admin.Post("/backup/snapshots/import", a.importTargetSnapshot)
}
