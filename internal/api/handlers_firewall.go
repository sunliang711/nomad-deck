package api

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/firewall"
)

func (a *API) getNodeFirewall(w http.ResponseWriter, r *http.Request) {
	if a.Firewall == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "防火墙模块未初始化")
		return
	}
	v, err := a.Firewall.Get(r.Context(), chi.URLParam(r, "id"), clientIPFrom(r.Context()))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"firewall": v})
}

func (a *API) inspectNodeFirewall(w http.ResponseWriter, r *http.Request) {
	if a.Firewall == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "防火墙模块未初始化")
		return
	}
	v, err := a.Firewall.Inspect(r.Context(), a.actor(r), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"firewall": v})
}

func (a *API) previewNodeFirewall(w http.ResponseWriter, r *http.Request) {
	if a.Firewall == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "防火墙模块未初始化")
		return
	}
	var req struct {
		Config           firewall.Config            `json:"config"`
		SSHClientIP      string                     `json:"ssh_client_ip"`
		SSHServerPort    int                        `json:"ssh_server_port"`
		BackendHint      string                     `json:"backend_hint"`
		ContainerBridges []firewall.ContainerBridge `json:"container_bridges"`
		EgressIfaces     []string                   `json:"egress_ifaces"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	res, err := a.Firewall.Preview(
		r.Context(), chi.URLParam(r, "id"), req.Config,
		req.SSHClientIP, req.SSHServerPort, req.BackendHint, clientIPFrom(r.Context()),
		&firewall.InspectResult{ContainerBridges: req.ContainerBridges, EgressIfaces: req.EgressIfaces},
	)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"preview": res})
}

func (a *API) saveNodeFirewall(w http.ResponseWriter, r *http.Request) {
	if a.Firewall == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "防火墙模块未初始化")
		return
	}
	var req firewall.SaveRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	v, err := a.Firewall.Save(r.Context(), a.actor(r), chi.URLParam(r, "id"), req)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"firewall": v})
}

func (a *API) syncNodeFirewall(w http.ResponseWriter, r *http.Request) {
	if a.Firewall == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "防火墙模块未初始化")
		return
	}
	var req struct {
		Force bool `json:"force"`
	}
	if r.ContentLength != 0 {
		if !decodeJSON(w, r, &req) {
			return
		}
	}
	res, err := a.Firewall.SyncNode(r.Context(), a.actor(r), chi.URLParam(r, "id"), req.Force)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"firewall":   res.View,
		"changed":    res.Changed,
		"recovered":  res.Recovered,
		"degraded":   res.Degraded,
		"summary":    res.Summary,
		"added_v4":   res.AddedV4,
		"removed_v4": res.RemovedV4,
		"added_v6":   res.AddedV6,
		"removed_v6": res.RemovedV6,
	})
}

func (a *API) disableNodeFirewall(w http.ResponseWriter, r *http.Request) {
	if a.Firewall == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "防火墙模块未初始化")
		return
	}
	v, err := a.Firewall.Disable(r.Context(), a.actor(r), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"firewall": v})
}

// mountFirewall registers the firewall routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountFirewall(session, admin chi.Router) {
	session.Get("/nodes/{id}/firewall", a.getNodeFirewall)
	admin.Post("/nodes/{id}/firewall/inspect", a.inspectNodeFirewall)
	admin.Post("/nodes/{id}/firewall/preview", a.previewNodeFirewall)
	admin.Put("/nodes/{id}/firewall", a.saveNodeFirewall)
	admin.Post("/nodes/{id}/firewall/sync", a.syncNodeFirewall)
	admin.Post("/nodes/{id}/firewall/disable", a.disableNodeFirewall)
}
