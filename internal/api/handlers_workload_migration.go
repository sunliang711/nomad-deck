package api

import (
	"encoding/json"
	"io"
	"net/http"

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
	const maxBody = migration.MaxWorkloadBundle + (128 << 10)
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseMultipartForm(maxBody); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "无法读取工作负载迁移包，文件上限为 64 MiB")
		return nil, false
	}
	defer r.MultipartForm.RemoveAll()
	f, h, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "请选择工作负载迁移包")
		return nil, false
	}
	defer f.Close()
	if h.Size > migration.MaxWorkloadBundle {
		writeError(w, http.StatusRequestEntityTooLarge, "invalid_argument", "工作负载迁移包最大为 64 MiB")
		return nil, false
	}
	data, err := io.ReadAll(f)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "无法读取工作负载迁移包")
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
	report, err := a.WorkloadMigration.Preview(r.Context(), a.actor(r), p.Session.ID, r.FormValue("integration_id"), r.FormValue("passphrase"), data)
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
	p := principalFrom(r.Context())
	result, err := a.WorkloadMigration.Apply(r.Context(), a.actor(r), p.Session.ID, r.FormValue("integration_id"), r.FormValue("preview_token"), r.FormValue("passphrase"), data, overwrite)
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
