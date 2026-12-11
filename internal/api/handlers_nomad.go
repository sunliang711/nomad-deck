package api

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

// nomadCluster loads a cluster and checks it is a Nomad cluster.
func (a *API) nomadCluster(w http.ResponseWriter, r *http.Request) (*db.Cluster, bool) {
	c, err := db.GetCluster(r.Context(), a.DB.Reader, chi.URLParam(r, "id"))
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "集群不存在")
		return nil, false
	}
	if err != nil {
		a.writeErr(w, r, err)
		return nil, false
	}
	if c.Type != "nomad" {
		writeError(w, http.StatusBadRequest, "wrong_cluster_type", "该操作只适用于 Nomad 集群")
		return nil, false
	}
	return c, true
}

// taskOrNoContent answers 202 with a task, or 204 when nothing was queued.
func taskOrNoContent(w http.ResponseWriter, t *db.OperationTask) {
	if t == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	taskResponse(w, t)
}

func (a *API) updateCluster(w http.ResponseWriter, r *http.Request) {
	c, err := db.GetCluster(r.Context(), a.DB.Reader, chi.URLParam(r, "id"))
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "集群不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	var t *db.OperationTask
	switch c.Type {
	case "nomad":
		var in nomad.SettingsInput
		if !decodeJSON(w, r, &in) {
			return
		}
		t, err = a.Nomad.UpdateSettings(r.Context(), a.actor(r), c.ID, in)
	case "consul":
		var in consul.SettingsInput
		if !decodeJSON(w, r, &in) {
			return
		}
		t, err = a.Consul.UpdateSettings(r.Context(), a.actor(r), c.ID, in)
	default:
		writeError(w, http.StatusBadRequest, "wrong_cluster_type", "该操作只适用于 Nomad 或 Consul 集群")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskOrNoContent(w, t)
}

func (a *API) updateNodeConfig(w http.ResponseWriter, r *http.Request) {
	c, err := db.GetCluster(r.Context(), a.DB.Reader, chi.URLParam(r, "id"))
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "集群不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	var t *db.OperationTask
	switch c.Type {
	case "nomad":
		var in nomad.NodeConfigInput
		if !decodeJSON(w, r, &in) {
			return
		}
		t, err = a.Nomad.UpdateNodeConfig(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "node_id"), in)
	case "consul":
		var in consul.NodeConfigInput
		if !decodeJSON(w, r, &in) {
			return
		}
		t, err = a.Consul.UpdateNodeConfig(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "node_id"), in)
	default:
		writeError(w, http.StatusBadRequest, "wrong_cluster_type", "该操作只适用于 Nomad 或 Consul 集群")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskOrNoContent(w, t)
}

func (a *API) testNomadArtifactProxy(w http.ResponseWriter, r *http.Request) {
	var in nomad.ArtifactProxyTestInput
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	res, err := a.Nomad.TestArtifactProxy(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "node_id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func (a *API) addNomadHostVolume(w http.ResponseWriter, r *http.Request) {
	var in nomad.AddHostVolumeInput
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	t, err := a.Nomad.AddHostVolume(r.Context(), a.actor(r), c.ID, in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskOrNoContent(w, t)
}

func (a *API) rotateGossip(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	c, err := db.GetCluster(r.Context(), a.DB.Reader, chi.URLParam(r, "id"))
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "集群不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	var t *db.OperationTask
	switch c.Type {
	case "nomad":
		t, err = a.Nomad.RotateGossip(r.Context(), a.actor(r), c.ID)
	case "consul":
		t, err = a.Consul.RotateGossip(r.Context(), a.actor(r), c.ID)
	default:
		writeError(w, http.StatusBadRequest, "wrong_cluster_type", "该操作只适用于 Nomad 或 Consul 集群")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskResponse(w, t)
}

// ---- Governance ----

func (a *API) nomadListNamespaces(w http.ResponseWriter, r *http.Request) {
	out, err := a.Nomad.ListNamespaces(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"namespaces": out})
}

func (a *API) nomadPutNamespace(create bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in nomad.Namespace
		if !decodeJSON(w, r, &in) {
			return
		}
		if !create {
			in.Name = chi.URLParam(r, "name")
		}
		if err := a.Nomad.PutNamespace(r.Context(), a.actor(r), chi.URLParam(r, "id"), in, create); err != nil {
			a.writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *API) nomadDeleteNamespace(w http.ResponseWriter, r *http.Request) {
	if err := a.Nomad.DeleteNamespace(r.Context(), a.actor(r), chi.URLParam(r, "id"), chi.URLParam(r, "name")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) nomadListNodePools(w http.ResponseWriter, r *http.Request) {
	out, err := a.Nomad.ListNodePools(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"node_pools": out})
}

func (a *API) nomadPutNodePool(create bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Name        string            `json:"name"`
			Description string            `json:"description"`
			Meta        map[string]string `json:"meta"`
		}
		if !decodeJSON(w, r, &in) {
			return
		}
		if !create {
			in.Name = chi.URLParam(r, "name")
		}
		np := nomad.NodePool{Name: in.Name, Description: in.Description, Meta: in.Meta}
		if err := a.Nomad.PutNodePool(r.Context(), a.actor(r), chi.URLParam(r, "id"), np, create); err != nil {
			a.writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *API) nomadDeleteNodePool(w http.ResponseWriter, r *http.Request) {
	if err := a.Nomad.DeleteNodePool(r.Context(), a.actor(r), chi.URLParam(r, "id"), chi.URLParam(r, "name")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) nomadListPolicies(w http.ResponseWriter, r *http.Request) {
	out, err := a.Nomad.ListPolicies(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"policies": out, "templates": nomad.PolicyTemplates})
}

func (a *API) nomadGetPolicy(w http.ResponseWriter, r *http.Request) {
	p, err := a.Nomad.GetPolicy(r.Context(), chi.URLParam(r, "id"), chi.URLParam(r, "name"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"policy": p})
}

func (a *API) nomadPutPolicy(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Description string `json:"description"`
		Rules       string `json:"rules"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	p := nomad.ACLPolicy{Name: chi.URLParam(r, "name"), Description: in.Description, Rules: in.Rules}
	if err := a.Nomad.PutPolicy(r.Context(), a.actor(r), chi.URLParam(r, "id"), p); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) nomadDeletePolicy(w http.ResponseWriter, r *http.Request) {
	if err := a.Nomad.DeletePolicy(r.Context(), a.actor(r), chi.URLParam(r, "id"), chi.URLParam(r, "name")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) nomadListRoles(w http.ResponseWriter, r *http.Request) {
	out, err := a.Nomad.ListRoles(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"roles": out})
}

func (a *API) nomadPutRole(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name        string   `json:"name"`
		Description string   `json:"description"`
		Policies    []string `json:"policies"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	role, err := a.Nomad.PutRole(r.Context(), a.actor(r), chi.URLParam(r, "id"),
		nomad.ACLRole{ID: chi.URLParam(r, "role_id"), Name: in.Name, Description: in.Description, Policies: in.Policies})
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"role": role})
}

func (a *API) nomadDeleteRole(w http.ResponseWriter, r *http.Request) {
	if err := a.Nomad.DeleteRole(r.Context(), a.actor(r), chi.URLParam(r, "id"), chi.URLParam(r, "role_id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) nomadListTokens(w http.ResponseWriter, r *http.Request) {
	out, err := a.Nomad.ListTokens(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": out})
}

func (a *API) nomadCreateToken(w http.ResponseWriter, r *http.Request) {
	var in nomad.TokenInput
	if !decodeJSON(w, r, &in) {
		return
	}
	tok, err := a.Nomad.CreateToken(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, map[string]any{"token": tok})
}

func (a *API) nomadRevealToken(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	tok, err := a.Nomad.RevealToken(r.Context(), a.actor(r), c.ID, chi.URLParam(r, "accessor_id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"token": tok})
}

func (a *API) nomadRevokeToken(w http.ResponseWriter, r *http.Request) {
	if err := a.Nomad.RevokeToken(r.Context(), a.actor(r), chi.URLParam(r, "id"), chi.URLParam(r, "accessor_id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) nomadRevealManagementToken(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	tok, err := a.Nomad.RevealManagementToken(r.Context(), a.actor(r), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"management_token": tok})
}

func (a *API) nomadUILogin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
		TargetURL       string `json:"target_url"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok || !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	link, err := a.Nomad.CreateUILogin(r.Context(), a.actor(r), c.ID, in.TargetURL)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, link)
}

func (a *API) testNomadClusterProxy(w http.ResponseWriter, r *http.Request) {
	var in nomad.ClusterProxyTestInput
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	rows, err := a.Nomad.TestClusterProxy(r.Context(), a.actor(r), c.ID, in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": rows})
}

func (a *API) revealNomadClusterProxyPassword(w http.ResponseWriter, r *http.Request) {
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	pass, err := a.Nomad.RevealClusterProxyPassword(r.Context(), a.actor(r), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"password": pass})
}

// mountNomad registers the nomad routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountNomad(session, admin chi.Router) {
	session.Get("/nomad/{id}/namespaces", a.nomadListNamespaces)
	session.Get("/nomad/{id}/node-pools", a.nomadListNodePools)
	session.Get("/nomad/{id}/acl/policies", a.nomadListPolicies)
	session.Get("/nomad/{id}/acl/policies/{name}", a.nomadGetPolicy)
	session.Get("/nomad/{id}/acl/roles", a.nomadListRoles)
	session.Get("/nomad/{id}/acl/tokens", a.nomadListTokens)
	admin.Post("/clusters/{id}/gossip/rotate", a.rotateGossip)
	admin.Put("/clusters/{id}", a.updateCluster)
	admin.Put("/clusters/{id}/nodes/{node_id}/config", a.updateNodeConfig)
	admin.Post("/clusters/{id}/nodes/{node_id}/artifact-proxy/test", a.testNomadArtifactProxy)
	admin.Post("/clusters/{id}/proxy/test", a.testNomadClusterProxy)
	admin.Post("/clusters/{id}/proxy/reveal", a.revealNomadClusterProxyPassword)
	admin.Post("/nomad/{id}/namespaces", a.nomadPutNamespace(true))
	admin.Put("/nomad/{id}/namespaces/{name}", a.nomadPutNamespace(false))
	admin.Delete("/nomad/{id}/namespaces/{name}", a.nomadDeleteNamespace)
	admin.Post("/nomad/{id}/node-pools", a.nomadPutNodePool(true))
	admin.Put("/nomad/{id}/node-pools/{name}", a.nomadPutNodePool(false))
	admin.Delete("/nomad/{id}/node-pools/{name}", a.nomadDeleteNodePool)
	admin.Put("/nomad/{id}/acl/policies/{name}", a.nomadPutPolicy)
	admin.Delete("/nomad/{id}/acl/policies/{name}", a.nomadDeletePolicy)
	admin.Post("/nomad/{id}/acl/roles", a.nomadPutRole)
	admin.Put("/nomad/{id}/acl/roles/{role_id}", a.nomadPutRole)
	admin.Delete("/nomad/{id}/acl/roles/{role_id}", a.nomadDeleteRole)
	admin.Post("/nomad/{id}/acl/tokens", a.nomadCreateToken)
	admin.Post("/nomad/{id}/acl/tokens/{accessor_id}/reveal", a.nomadRevealToken)
	admin.Delete("/nomad/{id}/acl/tokens/{accessor_id}", a.nomadRevokeToken)
	admin.Post("/nomad/{id}/management-token/reveal", a.nomadRevealManagementToken)
	admin.Post("/nomad/{id}/ui-login", a.nomadUILogin)
	admin.Post("/nomad/{id}/host-volumes", a.addNomadHostVolume)
}
