package api

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/migration"
)

// barrierGuard rejects state-changing requests while the control plane is
// under a global maintenance barrier (for example during an import), except for
// authentication login/logout so admins can inspect status or recover sessions.
func (a *API) barrierGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			if r.URL.Path != "/api/v1/auth/login" && r.URL.Path != "/api/v1/auth/logout" {
				if a.Ops != nil {
					if reason := a.Ops.Barrier(); reason != "" {
						writeError(w, http.StatusServiceUnavailable, "maintenance", "控制面处于全局维护状态（"+reason+"），暂不接受变更")
						return
					}
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) migrationExport(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string               `json:"current_password"`
		Passphrase      string               `json:"passphrase"`
		Selection       *migration.Selection `json:"selection"`
		Include         []string             `json:"include"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	if in.Selection == nil && len(in.Include) == 0 {
		a.writeErr(w, r, a.Migration.ValidateSelection(r.Context(), nil))
		return
	}
	actor := a.actor(r)
	name := fmt.Sprintf("nomad-deck-%s.ndbundle", time.Now().UTC().Format("20060102T150405Z"))
	dw := &deferredDownloadWriter{w: w, contentType: "application/octet-stream", filename: name}
	m, err := a.Migration.Export(r.Context(), migration.ExportOptions{Kind: migration.KindMigration, Selection: in.Selection, Include: in.Include,
		Passphrase: in.Passphrase, CreatedBy: actor.Name}, dw)
	summary := map[string]any{"include": in.Include}
	if in.Selection != nil {
		summary["include"] = in.Selection.Items
	}
	if m != nil {
		summary["rows"], summary["log_files"] = m.Rows, m.LogFiles
	}
	_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{Actor: actor, Action: "migration.export", ResourceType: "control_plane",
		Summary: summary, Err: err})
	if err != nil {
		if !dw.wrote {
			a.writeErr(w, r, err)
			return
		}
		a.Log.Error("migration export failed", "err", err)
	}
}

// migrationPreview accepts multipart form data: "passphrase" and
// "strategy" fields followed by the bundle in a "file" part.
func (a *API) migrationPreview(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, migration.MaxBundleSize+1<<20)
	mr, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", "需要 multipart/form-data 请求")
		return
	}
	fields := map[string]string{}
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			writeError(w, http.StatusBadRequest, "invalid_argument", "缺少 file 部分")
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_argument", "上传内容无法解析")
			return
		}
		switch part.FormName() {
		case "passphrase", "strategy":
			b, _ := io.ReadAll(io.LimitReader(part, 1024))
			fields[part.FormName()] = strings.TrimRight(string(b), "\r\n")
		case "file":
			if fields["strategy"] == "" {
				writeError(w, http.StatusBadRequest, "invalid_argument", "strategy 字段必须位于 file 之前")
				return
			}
			p := principalFrom(r.Context())
			rep, err := a.Migration.Preview(r.Context(), p.Session.ID, p.Admin.ID, part, fields["passphrase"], fields["strategy"])
			_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{Actor: a.actor(r), Action: "migration.preview", ResourceType: "control_plane",
				Summary: map[string]any{"strategy": fields["strategy"]}, Err: err})
			if err != nil {
				a.writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"report": rep})
			return
		}
	}
}

func (a *API) migrationApply(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PreviewToken    string `json:"preview_token"`
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	p := principalFrom(r.Context())
	res, err := a.Migration.Apply(r.Context(), a.actor(r), p.Session.ID, p.Admin.ID, in.PreviewToken)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res, "relogin_required": true})
}

func (a *API) migrationActivate(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	n, err := a.Migration.Activate(r.Context(), a.actor(r))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	if a.Cron != nil {
		a.Cron.Reschedule(r.Context())
	}
	writeJSON(w, http.StatusOK, map[string]any{"activated": true, "released_clusters": n})
}

// mountMigration registers the migration routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountMigration(_, admin chi.Router) {
	admin.Post("/migration/export", a.migrationExport)
	admin.Post("/migration/import/preview", a.migrationPreview)
	admin.Post("/migration/import/apply", a.migrationApply)
	admin.Post("/migration/activate", a.migrationActivate)
}
