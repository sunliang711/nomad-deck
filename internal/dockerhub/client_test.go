package dockerhub

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseRepoRef(t *testing.T) {
	cases := []struct {
		in      string
		ns      string
		repo    string
		display string
		wantErr bool
	}{
		{in: "nginx", ns: "library", repo: "nginx", display: "nginx"},
		{in: "library/nginx", ns: "library", repo: "nginx", display: "nginx"},
		{in: "docker.io/library/redis", ns: "library", repo: "redis", display: "redis"},
		{in: "docker.io/nginx/nginx-ingress", ns: "nginx", repo: "nginx-ingress", display: "nginx/nginx-ingress"},
		{in: "grafana/grafana", ns: "grafana", repo: "grafana", display: "grafana/grafana"},
		{in: "", wantErr: true},
		{in: "nginx:alpine", wantErr: true},
		{in: "a/b/c", wantErr: true},
		{in: "../etc/passwd", wantErr: true},
		{in: "nginx?foo=bar", wantErr: true},
	}
	for _, tc := range cases {
		ns, repo, display, err := ParseRepoRef(tc.in)
		if tc.wantErr {
			if !errors.Is(err, ErrInvalidRepo) {
				t.Errorf("ParseRepoRef(%q) err = %v, want ErrInvalidRepo", tc.in, err)
			}
			continue
		}
		if err != nil {
			t.Errorf("ParseRepoRef(%q) unexpected err = %v", tc.in, err)
			continue
		}
		if ns != tc.ns || repo != tc.repo || display != tc.display {
			t.Errorf("ParseRepoRef(%q) = (%q, %q, %q), want (%q, %q, %q)",
				tc.in, ns, repo, display, tc.ns, tc.repo, tc.display)
		}
	}
}

func TestSearchOfficialAndQueryAndCaching(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/v2/repositories/library/":
			if r.URL.Query().Get("page") != "1" {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"message":"pagination offset too large for anonymous requests; sign in to page further"}`))
				return
			}
			_, _ = w.Write([]byte(`{
				"count": 181,
				"next": "https://hub.docker.com/v2/repositories/library/?page=2&page_size=100",
				"results": [
					{"name":"redis","namespace":"library","description":"Redis cache","star_count":100,"pull_count":500},
					{"name":"nginx","namespace":"library","description":"Nginx web server","star_count":200,"pull_count":900}
				]
			}`))
		case "/v2/search/repositories/":
			if got := r.URL.Query().Get("query"); got != "postgres" {
				t.Fatalf("query = %q, want postgres", got)
			}
			if got := r.URL.Query().Get("is_official"); got != "true" {
				t.Fatalf("is_official = %q, want true", got)
			}
			_, _ = w.Write([]byte(`{
				"count": 1,
				"next": "",
				"results": [
					{"repo_name":"postgres","short_description":"PostgreSQL","star_count":1500,"pull_count":10000,"is_official":true,"is_automated":false}
				]
			}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	c := NewClient()
	c.BaseURL = srv.URL
	c.Now = func() time.Time { return now }

	// Empty query loads official library sorted by pull count desc.
	res1, err := c.Search(context.Background(), srv.Client(), SearchOptions{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if res1.Cached || len(res1.Items) != 2 || res1.Items[0].Name != "nginx" || res1.Items[1].Name != "redis" {
		t.Fatalf("unexpected official catalog result: %+v", res1)
	}

	// Second call hits cache.
	res2, err := c.Search(context.Background(), srv.Client(), SearchOptions{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if !res2.Cached || hits.Load() != 1 {
		t.Fatalf("expected cached hit without upstream call; cached=%v hits=%d", res2.Cached, hits.Load())
	}

	// Keyword search with officialOnly.
	q1, err := c.Search(context.Background(), srv.Client(), SearchOptions{Query: "postgres", OfficialOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if q1.Cached || len(q1.Items) != 1 || q1.Items[0].Namespace != "library" || q1.Items[0].Name != "postgres" {
		t.Fatalf("unexpected search result: %+v", q1)
	}

	// Advance past searchCacheTTL -> cache expires.
	now = now.Add(6 * time.Minute)
	q2, err := c.Search(context.Background(), srv.Client(), SearchOptions{Query: "postgres", OfficialOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if q2.Cached || hits.Load() != 3 {
		t.Fatalf("expected cache expiry after TTL; cached=%v hits=%d", q2.Cached, hits.Load())
	}
}

func TestListTagsAndErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/repositories/library/nginx/tags/":
			if r.URL.Query().Get("name") != "alpine" {
				t.Fatalf("filter = %q, want alpine", r.URL.Query().Get("name"))
			}
			_, _ = w.Write([]byte(`{
				"count": 1,
				"next": null,
				"results": [{
					"name": "alpine",
					"full_size": 12345,
					"tag_last_pushed": "2026-12-10T01:00:00Z",
					"images": [
						{"os":"linux","architecture":"amd64","size":12345},
						{"os":"linux","architecture":"amd64","size":12345},
						{"os":"unknown","architecture":"unknown","size":0},
						{"os":"linux","architecture":"arm","variant":"v7","size":11000}
					]
				}]
			}`))
		case "/v2/repositories/missing/repo/tags/":
			w.WriteHeader(http.StatusNotFound)
		case "/v2/repositories/throttled/repo/tags/":
			w.WriteHeader(http.StatusTooManyRequests)
		case "/v2/repositories/deep/repo/tags/":
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"message":"pagination offset too large for anonymous requests; sign in to page further"}`))
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.BaseURL = srv.URL

	tags, err := c.ListTags(context.Background(), srv.Client(), TagsOptions{
		Repository: "nginx",
		Filter:     "alpine",
	})
	if err != nil {
		t.Fatal(err)
	}
	if tags.Repository != "nginx" || len(tags.Items) != 1 || len(tags.Items[0].Images) != 2 {
		t.Fatalf("unexpected tags result: %+v", tags)
	}
	if tags.Items[0].Images[1].Variant != "v7" {
		t.Fatalf("expected arm/v7 variant preserved, got %+v", tags.Items[0].Images)
	}

	if _, err := c.ListTags(context.Background(), srv.Client(), TagsOptions{Repository: "missing/repo"}); !errors.Is(err, ErrRepoNotFound) {
		t.Fatalf("expected ErrRepoNotFound, got %v", err)
	}
	if _, err := c.ListTags(context.Background(), srv.Client(), TagsOptions{Repository: "throttled/repo"}); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("expected ErrRateLimited, got %v", err)
	}
	if _, err := c.ListTags(context.Background(), srv.Client(), TagsOptions{Repository: "deep/repo", Page: 50}); !errors.Is(err, ErrPaginationLimit) {
		t.Fatalf("expected ErrPaginationLimit, got %v", err)
	}
}
