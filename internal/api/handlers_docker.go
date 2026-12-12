package api

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/docker"
	"nomad-deck/internal/nomad"
)

func (a *API) getDocker(w http.ResponseWriter, r *http.Request) {
	v, err := a.Nomad.GetDocker(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"docker": v})
}

func (a *API) dockerAction(w http.ResponseWriter, r *http.Request) {
	var in nomad.DockerInstallInput
	if !decodeJSON(w, r, &in) {
		return
	}
	id := chi.URLParam(r, "id")
	var (
		t   any
		err error
	)
	switch chi.URLParam(r, "action") {
	case "install":
		t, err = a.Nomad.InstallDocker(r.Context(), a.actor(r), id, in, false)
	case "adopt":
		t, err = a.Nomad.InstallDocker(r.Context(), a.actor(r), id, in, true)
	case "upgrade":
		t, err = a.Nomad.UpgradeDocker(r.Context(), a.actor(r), id, in)
	default:
		writeError(w, http.StatusNotFound, "not_found", "不支持的操作")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"task": t})
}

func (a *API) putDockerConfig(w http.ResponseWriter, r *http.Request) {
	var in docker.ConfigInput
	if !decodeJSON(w, r, &in) {
		return
	}
	t, err := a.Nomad.UpdateDockerConfig(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskOrNoContent(w, t)
}

func (a *API) dockerProxyTest(w http.ResponseWriter, r *http.Request) {
	var in docker.ConfigInput
	if !decodeJSON(w, r, &in) {
		return
	}
	res, err := a.Nomad.TestPullProxy(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func (a *API) clusterDockerPlan(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Version string `json:"version"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	p, err := a.Nomad.PlanDockerUpgrade(r.Context(), c.ID, in.Version)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"plan": p})
}

func (a *API) clusterDockerUpgrade(w http.ResponseWriter, r *http.Request) {
	var in nomad.DockerInstallInput
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	t, err := a.Nomad.UpgradeClusterDocker(r.Context(), a.actor(r), c.ID, in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskResponse(w, t)
}

func (a *API) putDockerDefaults(w http.ResponseWriter, r *http.Request) {
	var in docker.ConfigInput
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	if err := a.Nomad.PutDockerDefaults(r.Context(), a.actor(r), c.ID, in); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) clusterDockerStatus(w http.ResponseWriter, r *http.Request) {
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	hosts, err := a.Nomad.ClusterDockerStatus(r.Context(), c.ID)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hosts": hosts})
}

func (a *API) clusterDockerApply(w http.ResponseWriter, r *http.Request) {
	var in nomad.ApplyClusterDockerInput
	if !decodeJSON(w, r, &in) {
		return
	}
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	t, err := a.Nomad.ApplyClusterDockerConfig(r.Context(), a.actor(r), c.ID, in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskResponse(w, t)
}

func (a *API) dockerInstallBatch(w http.ResponseWriter, r *http.Request) {
	var in docker.BatchInstallInput
	if !decodeJSON(w, r, &in) {
		return
	}
	res, err := a.Nomad.InstallDockerBatch(r.Context(), a.actor(r), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": res})
}

func (a *API) inspectDocker(w http.ResponseWriter, r *http.Request) {
	v, err := a.Nomad.InspectDocker(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"inspect": v})
}

func (a *API) pruneDocker(w http.ResponseWriter, r *http.Request) {
	var in struct {
		docker.PruneInput
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	// 卷删除必须验证当前登录账号，密码不进入任务参数和审计记录。
	if len(in.Volumes) > 0 && !a.verifyPassword(w, r, in.CurrentPassword) {
		return
	}
	t, err := a.Nomad.PruneDocker(r.Context(), a.actor(r), chi.URLParam(r, "id"), in.PruneInput)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	taskResponse(w, t)
}

func (a *API) previewHostProxySync(w http.ResponseWriter, r *http.Request) {
	if a.Nomad == nil {
		writeJSON(w, http.StatusOK, nomad.HostProxySyncPreview{})
		return
	}
	p, err := a.Nomad.PreviewHostProxySync(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (a *API) syncHostProxy(w http.ResponseWriter, r *http.Request) {
	if a.Nomad == nil {
		writeJSON(w, http.StatusOK, map[string]any{"task_ids": []string{}, "count": 0})
		return
	}
	var in struct {
		ConfirmSingle bool `json:"confirm_single_node"`
	}
	if r.ContentLength > 0 && !decodeJSON(w, r, &in) {
		return
	}
	taskIDs, err := a.Nomad.SyncHostOutboundProxy(r.Context(), a.actor(r), chi.URLParam(r, "id"), in.ConfirmSingle)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"task_ids": taskIDs, "count": len(taskIDs)})
}

func (a *API) getHostProxy(w http.ResponseWriter, r *http.Request) {
	v, err := a.Nomad.HostProxy(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"proxy": v})
}

func (a *API) putHostProxy(w http.ResponseWriter, r *http.Request) {
	var in nomad.HostProxyInput
	if !decodeJSON(w, r, &in) {
		return
	}
	res, err := a.Nomad.SaveHostProxy(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	v, err := a.Nomad.HostProxy(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"proxy": v, "outbound_changed": res.OutboundChanged, "pkg_changed": res.PkgChanged})
}

func (a *API) testHostProxy(w http.ResponseWriter, r *http.Request) {
	var in nomad.HostProxyTestInput
	if !decodeJSON(w, r, &in) {
		return
	}
	res, err := a.Nomad.TestHostProxy(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func (a *API) revealHostProxyPassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Scope string `json:"scope"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	pass, err := a.Nomad.RevealHostProxyPassword(r.Context(), a.actor(r), chi.URLParam(r, "id"), in.Scope)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"password": pass})
}

// mountDocker registers the docker routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountDocker(session, admin chi.Router) {
	session.Get("/nodes/{id}/docker", a.getDocker)
	session.Get("/nodes/{id}/proxy", a.getHostProxy)
	session.Get("/nodes/{id}/docker/inspect", a.inspectDocker)
	session.Get("/clusters/{id}/docker/status", a.clusterDockerStatus)
	admin.Post("/nodes/{id}/docker/{action}", a.dockerAction)
	admin.Put("/nodes/{id}/docker/config", a.putDockerConfig)
	admin.Put("/nodes/{id}/proxy", a.putHostProxy)
	admin.Post("/nodes/{id}/proxy/test", a.testHostProxy)
	admin.Post("/nodes/{id}/proxy/reveal", a.revealHostProxyPassword)
	admin.Get("/nodes/{id}/outbound-proxy/sync/preview", a.previewHostProxySync)
	admin.Post("/nodes/{id}/outbound-proxy/sync", a.syncHostProxy)
	admin.Post("/nodes/{id}/docker/proxy-test", a.dockerProxyTest)
	admin.Post("/nodes/{id}/docker/prune", a.pruneDocker)
	admin.Post("/clusters/{id}/docker/upgrade/plan", a.clusterDockerPlan)
	admin.Post("/clusters/{id}/docker/upgrade", a.clusterDockerUpgrade)
	admin.Put("/clusters/{id}/docker/defaults", a.putDockerDefaults)
	admin.Post("/clusters/{id}/docker/apply", a.clusterDockerApply)
	admin.Post("/docker/install-batch", a.dockerInstallBatch)
	admin.Get("/docker-hub/repositories", a.searchDockerHub)
	admin.Get("/docker-hub/tags", a.listDockerHubTags)
}
