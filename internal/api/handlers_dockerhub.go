package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/dockerhub"
	"nomad-deck/internal/netx"
)

func (a *API) dockerHub() *dockerhub.Client {
	if a.DockerHub != nil {
		return a.DockerHub
	}
	a.dockerHubOnce.Do(func() {
		a.dockerHubDef = dockerhub.NewClient()
	})
	return a.dockerHubDef
}

func (a *API) dockerHubHTTPClient(w http.ResponseWriter, r *http.Request) (client *http.Client, usedProxy, proxyConfigured, ok bool) {
	if a.Proxy == nil {
		return &http.Client{Timeout: 15 * time.Second}, false, false, true
	}
	configured, err := a.Proxy.Configured(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return nil, false, false, false
	}
	useProxy := a.Proxy.UseByDefault(r.Context(), netx.SettingUseForDockerInstall)
	if v := r.URL.Query().Get("use_proxy"); v != "" {
		useProxy = v == "true"
	}
	client, _, err = a.Proxy.Client(r.Context(), useProxy, 15*time.Second)
	if errors.Is(err, netx.ErrProxyNotConfigured) {
		writeError(w, http.StatusBadRequest, "proxy_not_configured", "尚未配置系统代理")
		return nil, false, configured, false
	}
	if err != nil {
		a.writeErr(w, r, err)
		return nil, false, configured, false
	}
	return client, useProxy, configured, true
}

func (a *API) writeDockerHubErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, dockerhub.ErrInvalidRepo):
		writeError(w, http.StatusBadRequest, "invalid_argument", err.Error())
	case errors.Is(err, dockerhub.ErrRepoNotFound):
		writeError(w, http.StatusNotFound, "docker_hub_repo_not_found", err.Error())
	case errors.Is(err, dockerhub.ErrPaginationLimit):
		writeError(w, http.StatusBadRequest, "docker_hub_pagination_limit", err.Error())
	case errors.Is(err, dockerhub.ErrForbidden):
		writeError(w, http.StatusBadGateway, "docker_hub_forbidden", err.Error())
	case errors.Is(err, dockerhub.ErrRateLimited):
		writeError(w, http.StatusTooManyRequests, "docker_hub_rate_limited", err.Error())
	default:
		writeError(w, http.StatusBadGateway, "docker_hub_fetch_failed", err.Error())
	}
}

func parsePositiveIntParam(r *http.Request, name string, def int) (int, bool) {
	raw := strings.TrimSpace(r.URL.Query().Get(name))
	if raw == "" {
		return def, true
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 1 {
		return 0, false
	}
	return v, true
}

func (a *API) searchDockerHub(w http.ResponseWriter, r *http.Request) {
	page, ok := parsePositiveIntParam(r, "page", 1)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid_argument", "page 须为正整数")
		return
	}
	pageSize, ok := parsePositiveIntParam(r, "page_size", 20)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid_argument", "page_size 须为正整数")
		return
	}
	client, usedProxy, proxyConfigured, ok := a.dockerHubHTTPClient(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	res, err := a.dockerHub().Search(r.Context(), client, dockerhub.SearchOptions{
		Query:        q.Get("q"),
		OfficialOnly: q.Get("official") == "true",
		Page:         page,
		PageSize:     pageSize,
	})
	if err != nil {
		a.writeDockerHubErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		*dockerhub.SearchResult
		UsedProxy       bool `json:"used_proxy"`
		ProxyConfigured bool `json:"proxy_configured"`
	}{
		SearchResult:    res,
		UsedProxy:       usedProxy,
		ProxyConfigured: proxyConfigured,
	})
}

func (a *API) listDockerHubTags(w http.ResponseWriter, r *http.Request) {
	repo := strings.TrimSpace(r.URL.Query().Get("repo"))
	if repo == "" {
		writeError(w, http.StatusBadRequest, "invalid_argument", "缺少 repo 参数")
		return
	}
	page, ok := parsePositiveIntParam(r, "page", 1)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid_argument", "page 须为正整数")
		return
	}
	pageSize, ok := parsePositiveIntParam(r, "page_size", 25)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid_argument", "page_size 须为正整数")
		return
	}
	client, usedProxy, proxyConfigured, ok := a.dockerHubHTTPClient(w, r)
	if !ok {
		return
	}
	res, err := a.dockerHub().ListTags(r.Context(), client, dockerhub.TagsOptions{
		Repository: repo,
		Filter:     r.URL.Query().Get("q"),
		Page:       page,
		PageSize:   pageSize,
	})
	if err != nil {
		a.writeDockerHubErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		*dockerhub.TagsResult
		UsedProxy       bool `json:"used_proxy"`
		ProxyConfigured bool `json:"proxy_configured"`
	}{
		TagsResult:      res,
		UsedProxy:       usedProxy,
		ProxyConfigured: proxyConfigured,
	})
}
