package api

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/dockerhub"
	"nomad-deck/internal/netx"
)

func TestDockerHubHandlers(t *testing.T) {
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/repositories/library/":
			_, _ = w.Write([]byte(`{
				"count": 1,
				"next": null,
				"results": [{"name":"nginx","namespace":"library","description":"Nginx","star_count":100,"pull_count":500}]
			}`))
		case "/v2/search/repositories/":
			_, _ = w.Write([]byte(`{
				"count": 1,
				"next": "",
				"results": [{"repo_name":"redis","short_description":"Redis","star_count":50,"pull_count":200,"is_official":true}]
			}`))
		case "/v2/repositories/library/redis/tags/":
			_, _ = w.Write([]byte(`{
				"count": 1,
				"next": null,
				"results": [{"name":"7-alpine","full_size":15000,"images":[{"os":"linux","architecture":"amd64","size":15000}]}]
			}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer hub.Close()

	dir := t.TempDir()
	d, err := db.Open(context.Background(), filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	keys, err := crypto.LoadKeyring(crypto.LoadOptions{DataDir: dir, AllowGenerate: true})
	if err != nil {
		t.Fatal(err)
	}

	dh := dockerhub.NewClient()
	dh.BaseURL = hub.URL
	a := &API{
		DB:        d,
		Proxy:     &netx.Manager{DB: d, Keys: keys},
		DockerHub: dh,
		Log:       slog.New(slog.NewTextHandler(io.Discard, nil)),
	}

	// Official catalog when q is empty.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/docker-hub/repositories", nil)
	rec := httptest.NewRecorder()
	a.searchDockerHub(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("search empty status=%d body=%s", rec.Code, rec.Body.String())
	}
	var searchBody struct {
		Items           []dockerhub.Repo `json:"items"`
		ProxyConfigured bool             `json:"proxy_configured"`
		UsedProxy       bool             `json:"used_proxy"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &searchBody); err != nil {
		t.Fatal(err)
	}
	if len(searchBody.Items) != 1 || searchBody.Items[0].Name != "nginx" || searchBody.ProxyConfigured || searchBody.UsedProxy {
		t.Fatalf("unexpected search body: %+v", searchBody)
	}

	// Missing repo parameter returns 400.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/docker-hub/tags", nil)
	rec = httptest.NewRecorder()
	a.listDockerHubTags(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing repo status=%d want=400", rec.Code)
	}

	// Tags lookup succeeds.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/docker-hub/tags?repo=redis", nil)
	rec = httptest.NewRecorder()
	a.listDockerHubTags(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("tags status=%d body=%s", rec.Code, rec.Body.String())
	}
	var tagsBody struct {
		Repository string          `json:"repository"`
		Items      []dockerhub.Tag `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &tagsBody); err != nil {
		t.Fatal(err)
	}
	if tagsBody.Repository != "redis" || len(tagsBody.Items) != 1 || tagsBody.Items[0].Name != "7-alpine" {
		t.Fatalf("unexpected tags body: %+v", tagsBody)
	}

	// Requesting proxy when unconfigured returns 400 proxy_not_configured.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/docker-hub/repositories?q=redis&use_proxy=true", nil)
	rec = httptest.NewRecorder()
	a.searchDockerHub(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("use_proxy unconfigured status=%d want=400 body=%s", rec.Code, rec.Body.String())
	}
}
