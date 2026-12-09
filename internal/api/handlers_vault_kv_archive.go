package api

import (
	"errors"
	"io"
	"net/http"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/vault"
)

// vaultKVExport downloads the selected KV v2 directory as an admin-only archive.
func (a *API) vaultKVExport(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.vaultCluster(w, r); !ok {
		return
	}
	var in struct {
		Passphrase string `json:"passphrase"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	q := r.URL.Query()
	data, err := a.Vault.KVExport(r.Context(), a.actor(r), chi.URLParam(r, "id"), q.Get("mount"), q.Get("path"), in.Passphrase)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", `attachment; filename="vault-kv-backup.json"`)
	if in.Passphrase != "" {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="vault-kv-backup.ndkv"`)
	}
	_, _ = w.Write(data)
}

// vaultKVImport accepts a bounded multipart archive and restores it under the requested directory.
func (a *API) vaultKVImport(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.vaultCluster(w, r); !ok {
		return
	}
	// Keep the upload in memory, including plaintext archives.
	const maxBody = vault.KVArchiveMaxBytes + (64 << 10)
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseMultipartForm(maxBody); err != nil {
		var sizeError *http.MaxBytesError
		if errors.As(err, &sizeError) {
			writeError(w, http.StatusRequestEntityTooLarge, "kv_archive_too_large", "KV 备份文件最大为 16 MiB")
		} else {
			writeError(w, http.StatusBadRequest, "invalid_argument", "无法读取 KV 备份上传内容")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "请选择 KV 备份文件")
		return
	}
	defer file.Close()
	if header.Size > vault.KVArchiveMaxBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "kv_archive_too_large", "KV 备份文件最大为 16 MiB")
		return
	}
	data, err := io.ReadAll(file)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "无法读取 KV 备份文件")
		return
	}
	passphrase := ""
	if values := r.MultipartForm.Value["passphrase"]; len(values) > 0 {
		passphrase = values[0]
	}
	q := r.URL.Query()
	result, err := a.Vault.KVImport(r.Context(), a.actor(r), chi.URLParam(r, "id"), q.Get("mount"), q.Get("path"), passphrase, data)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, result)
}

// mountVaultKVArchive registers the vault kv archive routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountVaultKVArchive(_, admin chi.Router) {
	admin.Post("/vault/{id}/kv/export", a.vaultKVExport)
	admin.Post("/vault/{id}/kv/import", a.vaultKVImport)
}
