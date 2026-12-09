package api

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/migration"
)

// workloadSourcePreview lists source resource identifiers before download.
func (a *API) workloadSourcePreview(w http.ResponseWriter, r *http.Request) {
	var in migration.WorkloadScope
	if !decodeJSON(w, r, &in) {
		return
	}
	report, err := a.WorkloadMigration.SourcePreview(r.Context(), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, report)
}

// workloadExport verifies the acting administrator before delivering the bundle.
func (a *API) workloadExport(w http.ResponseWriter, r *http.Request) {
	var in struct {
		migration.WorkloadExport
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	data, err := a.WorkloadMigration.Export(r.Context(), a.actor(r), in.WorkloadExport)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="nomad-workloads.ndworkload"`)
	_, _ = w.Write(data)
}

// workloadUpload keeps bounded uploads in memory, including plaintext bundles.
func workloadUpload(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	const maxBody = migration.MaxBundleSize + (1 << 20)
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "无法读取迁移包")
		return nil, false
	}
	defer r.MultipartForm.RemoveAll()
	f, h, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "请选择迁移包")
		return nil, false
	}
	defer f.Close()
	reader := bufio.NewReader(f)
	magic, _ := reader.Peek(len(migration.Magic))
	var data []byte
	if string(magic) == migration.Magic {
		data, err = migration.ReadWorkloadBundle(io.NopCloser(reader), r.FormValue("passphrase"))
	} else if h.Size <= migration.MaxWorkloadBundle && string(magic) == "NDWL" {
		data, err = io.ReadAll(reader)
	} else {
		writeError(w, http.StatusBadRequest, "invalid_argument", "无效的迁移包")
		return nil, false
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "无法读取工作负载，检查迁移包与口令")
		return nil, false
	}
	return data, true
}

// workloadImportPreview scans an upload and binds the result to the current session.
func (a *API) workloadImportPreview(w http.ResponseWriter, r *http.Request) {
	data, ok := workloadUpload(w, r)
	if !ok {
		return
	}
	p := principalFrom(r.Context())
	report, err := a.WorkloadMigration.Preview(r.Context(), a.actor(r), p.Session.ID, r.FormValue("integration_id"), r.FormValue("source_cluster_id"), r.FormValue("passphrase"), data)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, report)
}

// workloadImportApply verifies the administrator and resolves approved conflicts.
func (a *API) workloadImportApply(w http.ResponseWriter, r *http.Request) {
	data, ok := workloadUpload(w, r)
	if !ok || !a.verifyPassword(w, r, r.FormValue("current_password")) {
		return
	}
	var overwrite []string
	if err := json.Unmarshal([]byte(r.FormValue("overwrite")), &overwrite); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "覆盖项格式无效")
		return
	}
	stopJobs := true
	if raw := strings.TrimSpace(r.FormValue("stop_jobs")); raw != "" {
		parsed, err := strconv.ParseBool(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_argument", "Job 停止选项格式无效")
			return
		}
		stopJobs = parsed
	}
	p := principalFrom(r.Context())
	result, err := a.WorkloadMigration.ApplyWithOptions(r.Context(), a.actor(r), p.Session.ID, r.FormValue("integration_id"), r.FormValue("source_cluster_id"), r.FormValue("preview_token"), r.FormValue("passphrase"), data, migration.WorkloadApplyOptions{
		Overwrite: overwrite,
		StopJobs:  stopJobs,
	})
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, result)
}

// listWorkloadHistory lists the imported read-only histories.
func (a *API) listWorkloadHistory(w http.ResponseWriter, r *http.Request) {
	items, err := a.WorkloadMigration.History(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"archives": items})
}

// downloadWorkloadHistory verifies the administrator before releasing an archive.
func (a *API) downloadWorkloadHistory(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	data, err := a.WorkloadMigration.HistoryData(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", `attachment; filename="nomad-workload-history.json"`)
	_, _ = w.Write(data)
}

// mountWorkloadMigration registers the workload migration routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountWorkloadMigration(_, admin chi.Router) {
	admin.Post("/workload-migration/export/preview", a.workloadSourcePreview)
	admin.Post("/workload-migration/export", a.workloadExport)
	admin.Post("/workload-migration/import/preview", a.workloadImportPreview)
	admin.Post("/workload-migration/import/apply", a.workloadImportApply)
	admin.Get("/workload-migration/history", a.listWorkloadHistory)
	admin.Post("/workload-migration/history/{id}/download", a.downloadWorkloadHistory)
}
