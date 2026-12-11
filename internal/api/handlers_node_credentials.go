package api

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/db"
)

func (a *API) exportNodeCredentials(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
		Passphrase      string `json:"passphrase"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	_, c, ok := a.driver(w, r)
	if !ok {
		return
	}
	var task *db.OperationTask
	var err error
	switch c.Type {
	case "nomad":
		task, err = a.Nomad.ExportNodeCredentials(r.Context(), a.actor(r), chi.URLParam(r, "id"), in.Passphrase)
	case "consul":
		task, err = a.Consul.ExportNodeCredentials(r.Context(), a.actor(r), chi.URLParam(r, "id"), in.Passphrase)
	default:
		task, err = a.Vault.ExportNodeCredentials(r.Context(), a.actor(r), chi.URLParam(r, "id"), in.Passphrase)
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	taskResponse(w, task)
}

// mountNodeCredentials registers the node credentials routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountNodeCredentials(_, admin chi.Router) {
	admin.Post("/clusters/{id}/credentials/export", a.exportNodeCredentials)
}
