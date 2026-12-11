package api

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
)

func (a *API) consulCluster(w http.ResponseWriter, r *http.Request) (*db.Cluster, bool) {
	c, err := db.GetCluster(r.Context(), a.DB.Reader, chi.URLParam(r, "id"))
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "集群不存在")
		return nil, false
	}
	if err != nil {
		a.writeErr(w, r, err)
		return nil, false
	}
	if c.Type != "consul" {
		writeError(w, http.StatusBadRequest, "wrong_cluster_type", "该操作只适用于 Consul 集群")
		return nil, false
	}
	return c, true
}

func (a *API) consulListServices(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.ListServices(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"services": out})
}

func (a *API) consulGetServiceHealth(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.GetServiceHealth(r.Context(), c.ID, chi.URLParam(r, "name"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"instances": out})
}

// consulKVList lists key names only; values may hold secrets and are read
// through the admin-only consulKVGet.
func (a *API) consulKVList(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	keys, err := a.Consul.KVListKeys(r.Context(), c.ID, r.URL.Query().Get("prefix"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"keys": keys})
}

func (a *API) consulKVGet(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	entry, err := a.Consul.KVGet(r.Context(), c.ID, r.URL.Query().Get("key"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entry": entry})
}

func (a *API) consulKVPut(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	var in struct {
		Key   string `json:"key"`
		Value string `json:"value"`
		Flags uint64 `json:"flags"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := a.Consul.KVPut(r.Context(), a.actor(r), c.ID, in.Key, in.Value, in.Flags); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulKVDelete(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	key := r.URL.Query().Get("key")
	recurse := r.URL.Query().Get("recurse") == "true"
	if err := a.Consul.KVDelete(r.Context(), a.actor(r), c.ID, key, recurse); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulListPolicies(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.ListPolicies(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"policies": out})
}

func (a *API) consulGetPolicy(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.GetPolicy(r.Context(), c.ID, chi.URLParam(r, "name"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"policy": out})
}

func (a *API) consulPutPolicy(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	var in consul.ACLPolicy
	if !decodeJSON(w, r, &in) {
		return
	}
	if name := chi.URLParam(r, "name"); name != "" {
		in.Name = name
	}
	if err := a.Consul.PutPolicy(r.Context(), a.actor(r), c.ID, in); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulDeletePolicy(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	if err := a.Consul.DeletePolicy(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "name")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulListRoles(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.ListRoles(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"roles": out})
}

func (a *API) consulPutRole(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	var in consul.ACLRole
	if !decodeJSON(w, r, &in) {
		return
	}
	if id := chi.URLParam(r, "role_id"); id != "" {
		in.ID = id
	}
	out, err := a.Consul.PutRole(r.Context(), a.actor(r), c.ID, in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"role": out})
}

func (a *API) consulDeleteRole(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	if err := a.Consul.DeleteRole(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "role_id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulListTokens(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.ListTokens(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": out})
}

func (a *API) consulCreateToken(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	var in consul.ACLToken
	if !decodeJSON(w, r, &in) {
		return
	}
	out, err := a.Consul.CreateToken(r.Context(), a.actor(r), c.ID, in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, map[string]any{"token": out})
}

func (a *API) consulDeleteToken(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	if err := a.Consul.DeleteToken(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "accessor_id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulListIntentions(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.ListIntentions(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"intentions": out})
}

func (a *API) consulPutIntention(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	var in consul.Intention
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := a.Consul.PutIntention(r.Context(), a.actor(r), c.ID, in); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulDeleteIntention(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	src := r.URL.Query().Get("source")
	dst := r.URL.Query().Get("destination")
	if err := a.Consul.DeleteIntention(r.Context(), a.actor(r), c.ID, src, dst); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) consulConnectCARoots(w http.ResponseWriter, r *http.Request) {
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	out, err := a.Consul.ConnectCARoots(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"roots": out})
}

func (a *API) consulRevealManagementToken(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	tok, err := a.Consul.RevealManagementToken(r.Context(), a.actor(r), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"secret_id": tok})
}

func (a *API) consulUILogin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	c, ok := a.consulCluster(w, r)
	if !ok {
		return
	}
	uiURL, tok, err := a.Consul.UIAccess(r.Context(), a.actor(r), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"url": uiURL, "secret_id": tok})
}

func (a *API) mountConsul(session, admin chi.Router) {
	session.Get("/consul/{id}/services", a.consulListServices)
	session.Get("/consul/{id}/services/{name}", a.consulGetServiceHealth)
	session.Get("/consul/{id}/kv", a.consulKVList)
	session.Get("/consul/{id}/acl/policies", a.consulListPolicies)
	session.Get("/consul/{id}/acl/policies/{name}", a.consulGetPolicy)
	session.Get("/consul/{id}/acl/roles", a.consulListRoles)
	session.Get("/consul/{id}/acl/tokens", a.consulListTokens)
	session.Get("/consul/{id}/connect/intentions", a.consulListIntentions)
	session.Get("/consul/{id}/connect/ca-roots", a.consulConnectCARoots)

	admin.Get("/consul/{id}/kv/item", a.consulKVGet)
	admin.Put("/consul/{id}/kv", a.consulKVPut)
	admin.Delete("/consul/{id}/kv", a.consulKVDelete)
	admin.Put("/consul/{id}/acl/policies/{name}", a.consulPutPolicy)
	admin.Delete("/consul/{id}/acl/policies/{name}", a.consulDeletePolicy)
	admin.Post("/consul/{id}/acl/roles", a.consulPutRole)
	admin.Put("/consul/{id}/acl/roles/{role_id}", a.consulPutRole)
	admin.Delete("/consul/{id}/acl/roles/{role_id}", a.consulDeleteRole)
	admin.Post("/consul/{id}/acl/tokens", a.consulCreateToken)
	admin.Delete("/consul/{id}/acl/tokens/{accessor_id}", a.consulDeleteToken)
	admin.Put("/consul/{id}/connect/intentions", a.consulPutIntention)
	admin.Delete("/consul/{id}/connect/intentions", a.consulDeleteIntention)
	admin.Post("/consul/{id}/management-token/reveal", a.consulRevealManagementToken)
	admin.Post("/consul/{id}/ui-login", a.consulUILogin)
}
