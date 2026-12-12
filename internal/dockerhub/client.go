// Package dockerhub queries public Docker Hub repository search and tag
// metadata endpoints with bounded in-memory caching.
package dockerhub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultBaseURL is the public Docker Hub API origin.
	DefaultBaseURL = "https://hub.docker.com"

	defaultSearchPageSize = 20
	defaultTagsPageSize   = 25
	maxPage               = 100
	maxPageSize           = 50
	maxResponseBytes      = 4 << 20
	maxCacheEntries       = 128

	searchCacheTTL   = 5 * time.Minute
	tagsCacheTTL     = 5 * time.Minute
	officialCacheTTL = 15 * time.Minute
)

var (
	// ErrInvalidRepo reports an invalid Docker Hub repository reference.
	ErrInvalidRepo = errors.New("Docker Hub 仓库名格式不合法")
	// ErrRepoNotFound reports a missing Docker Hub repository.
	ErrRepoNotFound = errors.New("未找到对应的 Docker Hub 镜像仓库")
	// ErrRateLimited reports upstream HTTP 429 throttling from Docker Hub.
	ErrRateLimited = errors.New("Docker Hub 请求过于频繁，请稍后再试")
	// ErrPaginationLimit reports Docker Hub's anonymous pagination offset cap (HTTP 403).
	ErrPaginationLimit = errors.New("Docker Hub 匿名接口翻页已达上限，请输入更精确的关键词筛选")
	// ErrForbidden reports an unexpected HTTP 403 from Docker Hub.
	ErrForbidden = errors.New("Docker Hub 拒绝访问（HTTP 403）")

	reRepoSegment = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$`)
)

// Repo describes one repository item returned by Docker Hub search or catalog listing.
type Repo struct {
	Name        string `json:"name"`
	Namespace   string `json:"namespace"`
	Repository  string `json:"repository"`
	Description string `json:"description"`
	StarCount   int64  `json:"star_count"`
	PullCount   int64  `json:"pull_count"`
	IsOfficial  bool   `json:"is_official"`
	IsAutomated bool   `json:"is_automated"`
}

// SearchOptions controls a Docker Hub repository search or official catalog page.
type SearchOptions struct {
	Query        string
	OfficialOnly bool
	Page         int
	PageSize     int
}

// SearchResult is a paginated repository search response.
type SearchResult struct {
	Query        string `json:"query"`
	OfficialOnly bool   `json:"official_only"`
	Page         int    `json:"page"`
	PageSize     int    `json:"page_size"`
	TotalCount   int    `json:"total_count"`
	HasMore      bool   `json:"has_more"`
	Items        []Repo `json:"items"`
	Cached       bool   `json:"cached"`
}

// TagImage describes one OS/architecture manifest attached to a tag.
type TagImage struct {
	OS           string `json:"os"`
	Architecture string `json:"architecture"`
	Variant      string `json:"variant,omitempty"`
	Size         int64  `json:"size"`
}

// Tag describes one Docker Hub image tag.
type Tag struct {
	Name        string     `json:"name"`
	FullSize    int64      `json:"full_size"`
	LastUpdated string     `json:"last_updated,omitempty"`
	Images      []TagImage `json:"images,omitempty"`
}

// TagsOptions controls listing tags for a Docker Hub repository.
type TagsOptions struct {
	Repository string
	Filter     string
	Page       int
	PageSize   int
}

// TagsResult is a paginated tag listing response.
type TagsResult struct {
	Repository string `json:"repository"`
	Namespace  string `json:"namespace"`
	RepoName   string `json:"repo_name"`
	Filter     string `json:"filter,omitempty"`
	Page       int    `json:"page"`
	PageSize   int    `json:"page_size"`
	TotalCount int    `json:"total_count"`
	HasMore    bool   `json:"has_more"`
	Items      []Tag  `json:"items"`
	Cached     bool   `json:"cached"`
}

type cacheEntry struct {
	expiresAt time.Time
	value     any
}

// Client queries Docker Hub public metadata endpoints and caches results in memory.
type Client struct {
	BaseURL string
	Now     func() time.Time

	mu    sync.Mutex
	cache map[string]cacheEntry
}

// NewClient returns a Docker Hub metadata client using the public origin.
func NewClient() *Client {
	return &Client{
		BaseURL: DefaultBaseURL,
		Now:     time.Now,
		cache:   make(map[string]cacheEntry),
	}
}

func (c *Client) now() time.Time {
	if c != nil && c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Client) baseURL() string {
	if c != nil && strings.TrimSpace(c.BaseURL) != "" {
		return strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	}
	return DefaultBaseURL
}

// ParseRepoRef normalizes a Docker Hub repository name (such as "nginx",
// "library/nginx", or "owner/repo") into (namespace, repo, displayName).
func ParseRepoRef(raw string) (namespace, repo, displayName string, err error) {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, " \t\r\n?#@:") {
		return "", "", "", ErrInvalidRepo
	}
	for _, prefix := range []string{"docker.io/", "index.docker.io/"} {
		if strings.HasPrefix(s, prefix) {
			s = strings.TrimPrefix(s, prefix)
			break
		}
	}
	s = strings.Trim(s, "/")
	if s == "" {
		return "", "", "", ErrInvalidRepo
	}
	parts := strings.Split(s, "/")
	switch len(parts) {
	case 1:
		namespace = "library"
		repo = parts[0]
	case 2:
		namespace = parts[0]
		repo = parts[1]
	default:
		return "", "", "", ErrInvalidRepo
	}
	if !validSegment(namespace) || !validSegment(repo) {
		return "", "", "", ErrInvalidRepo
	}
	if namespace == "library" {
		displayName = repo
	} else {
		displayName = namespace + "/" + repo
	}
	return namespace, repo, displayName, nil
}

func validSegment(seg string) bool {
	return !strings.Contains(seg, "..") && reRepoSegment.MatchString(seg)
}

func clampPage(page, pageSize, defSize int) (int, int) {
	if page < 1 {
		page = 1
	} else if page > maxPage {
		page = maxPage
	}
	if pageSize < 1 {
		pageSize = defSize
	} else if pageSize > maxPageSize {
		pageSize = maxPageSize
	}
	return page, pageSize
}

// Search searches public Docker Hub repositories, or returns the official
// library catalog sorted by pull count when Query is empty.
func (c *Client) Search(ctx context.Context, httpClient *http.Client, opts SearchOptions) (*SearchResult, error) {
	query := strings.TrimSpace(opts.Query)
	page, pageSize := clampPage(opts.Page, opts.PageSize, defaultSearchPageSize)
	cacheKey := fmt.Sprintf("search:%q:%t:%d:%d", query, opts.OfficialOnly, page, pageSize)
	if v, ok := c.getCache(cacheKey); ok {
		res := *(v.(*SearchResult))
		res.Cached = true
		res.Items = append([]Repo(nil), res.Items...)
		return &res, nil
	}

	if query == "" {
		catalog, err := c.officialLibrary(ctx, httpClient)
		if err != nil {
			return nil, err
		}
		start := (page - 1) * pageSize
		var items []Repo
		if start < len(catalog) {
			end := start + pageSize
			if end > len(catalog) {
				end = len(catalog)
			}
			items = append([]Repo(nil), catalog[start:end]...)
		} else {
			items = []Repo{}
		}
		out := &SearchResult{
			Query:        "",
			OfficialOnly: true,
			Page:         page,
			PageSize:     pageSize,
			TotalCount:   len(catalog),
			HasMore:      start+len(items) < len(catalog),
			Items:        items,
		}
		c.putCache(cacheKey, out, searchCacheTTL)
		return out, nil
	}

	params := url.Values{}
	params.Set("query", query)
	params.Set("page", strconv.Itoa(page))
	params.Set("page_size", strconv.Itoa(pageSize))
	if opts.OfficialOnly {
		params.Set("is_official", "true")
	}

	var raw struct {
		Count   int    `json:"count"`
		Next    string `json:"next"`
		Results []struct {
			RepoName         string `json:"repo_name"`
			ShortDescription string `json:"short_description"`
			StarCount        int64  `json:"star_count"`
			PullCount        int64  `json:"pull_count"`
			RepoOwner        string `json:"repo_owner"`
			IsAutomated      bool   `json:"is_automated"`
			IsOfficial       bool   `json:"is_official"`
		} `json:"results"`
	}
	endpoint := c.baseURL() + "/v2/search/repositories/?" + params.Encode()
	if err := c.fetchJSON(ctx, httpClient, endpoint, &raw); err != nil {
		return nil, err
	}

	items := make([]Repo, 0, len(raw.Results))
	for _, r := range raw.Results {
		name := strings.TrimSpace(r.RepoName)
		if name == "" {
			continue
		}
		ns, repo, display, parseErr := ParseRepoRef(name)
		if parseErr != nil {
			continue
		}
		items = append(items, Repo{
			Name:        display,
			Namespace:   ns,
			Repository:  repo,
			Description: strings.TrimSpace(r.ShortDescription),
			StarCount:   r.StarCount,
			PullCount:   r.PullCount,
			IsOfficial:  r.IsOfficial,
			IsAutomated: r.IsAutomated,
		})
	}
	out := &SearchResult{
		Query:        query,
		OfficialOnly: opts.OfficialOnly,
		Page:         page,
		PageSize:     pageSize,
		TotalCount:   raw.Count,
		HasMore:      raw.Next != "",
		Items:        items,
	}
	c.putCache(cacheKey, out, searchCacheTTL)
	return out, nil
}

// ListTags returns tags for a public Docker Hub repository.
func (c *Client) ListTags(ctx context.Context, httpClient *http.Client, opts TagsOptions) (*TagsResult, error) {
	ns, repo, display, err := ParseRepoRef(opts.Repository)
	if err != nil {
		return nil, err
	}
	filter := strings.TrimSpace(opts.Filter)
	page, pageSize := clampPage(opts.Page, opts.PageSize, defaultTagsPageSize)

	cacheKey := fmt.Sprintf("tags:%s/%s:%q:%d:%d", ns, repo, filter, page, pageSize)
	if v, ok := c.getCache(cacheKey); ok {
		res := *(v.(*TagsResult))
		res.Cached = true
		res.Items = append([]Tag(nil), res.Items...)
		return &res, nil
	}

	params := url.Values{}
	params.Set("page", strconv.Itoa(page))
	params.Set("page_size", strconv.Itoa(pageSize))
	if filter != "" {
		params.Set("name", filter)
	}
	endpoint := fmt.Sprintf("%s/v2/repositories/%s/%s/tags/?%s",
		c.baseURL(), url.PathEscape(ns), url.PathEscape(repo), params.Encode())

	var raw struct {
		Count   int    `json:"count"`
		Next    string `json:"next"`
		Results []struct {
			Name          string `json:"name"`
			FullSize      int64  `json:"full_size"`
			LastUpdated   string `json:"last_updated"`
			TagLastPushed string `json:"tag_last_pushed"`
			Images        []struct {
				OS           string `json:"os"`
				Architecture string `json:"architecture"`
				Variant      string `json:"variant"`
				Size         int64  `json:"size"`
			} `json:"images"`
		} `json:"results"`
	}
	if err := c.fetchJSON(ctx, httpClient, endpoint, &raw); err != nil {
		return nil, err
	}

	items := make([]Tag, 0, len(raw.Results))
	for _, t := range raw.Results {
		name := strings.TrimSpace(t.Name)
		if name == "" {
			continue
		}
		lastUpd := t.TagLastPushed
		if lastUpd == "" {
			lastUpd = t.LastUpdated
		}
		imgs := make([]TagImage, 0, len(t.Images))
		seenArch := make(map[string]bool, len(t.Images))
		for _, img := range t.Images {
			arch := strings.TrimSpace(img.Architecture)
			osName := strings.TrimSpace(img.OS)
			if arch == "" || arch == "unknown" || osName == "" || osName == "unknown" {
				continue
			}
			variant := strings.TrimSpace(img.Variant)
			key := osName + "/" + arch + "/" + variant
			if seenArch[key] {
				continue
			}
			seenArch[key] = true
			imgs = append(imgs, TagImage{
				OS:           osName,
				Architecture: arch,
				Variant:      variant,
				Size:         img.Size,
			})
		}
		items = append(items, Tag{
			Name:        name,
			FullSize:    t.FullSize,
			LastUpdated: lastUpd,
			Images:      imgs,
		})
	}
	out := &TagsResult{
		Repository: display,
		Namespace:  ns,
		RepoName:   repo,
		Filter:     filter,
		Page:       page,
		PageSize:   pageSize,
		TotalCount: raw.Count,
		HasMore:    raw.Next != "",
		Items:      items,
	}
	c.putCache(cacheKey, out, tagsCacheTTL)
	return out, nil
}

func (c *Client) officialLibrary(ctx context.Context, httpClient *http.Client) ([]Repo, error) {
	const key = "official:library"
	if v, ok := c.getCache(key); ok {
		return v.([]Repo), nil
	}

	type libraryPage struct {
		Next    string `json:"next"`
		Results []struct {
			Name        string `json:"name"`
			Namespace   string `json:"namespace"`
			Description string `json:"description"`
			StarCount   int64  `json:"star_count"`
			PullCount   int64  `json:"pull_count"`
		} `json:"results"`
	}

	// Docker Hub anonymous requests cap /v2/repositories/library/ at offset < 100
	// (page 2+ returns HTTP 403). Fetch page 1 (100 items) in a single request.
	endpoint := c.baseURL() + "/v2/repositories/library/?page=1&page_size=100"
	var raw libraryPage
	if err := c.fetchJSON(ctx, httpClient, endpoint, &raw); err != nil {
		return nil, err
	}
	all := make([]Repo, 0, len(raw.Results))
	for _, r := range raw.Results {
		name := strings.TrimSpace(r.Name)
		if name == "" {
			continue
		}
		all = append(all, Repo{
			Name:        name,
			Namespace:   "library",
			Repository:  name,
			Description: strings.TrimSpace(r.Description),
			StarCount:   r.StarCount,
			PullCount:   r.PullCount,
			IsOfficial:  true,
		})
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].PullCount != all[j].PullCount {
			return all[i].PullCount > all[j].PullCount
		}
		if all[i].StarCount != all[j].StarCount {
			return all[i].StarCount > all[j].StarCount
		}
		return all[i].Name < all[j].Name
	})
	c.putCache(key, all, officialCacheTTL)
	return all, nil
}

func (c *Client) fetchJSON(ctx context.Context, httpClient *http.Client, endpoint string, dst any) error {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "nomad-deck/dockerhub")

	resp, err := httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("请求 Docker Hub 失败：%w", err)
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusForbidden:
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		lower := strings.ToLower(string(snippet))
		if strings.Contains(lower, "pagination") || strings.Contains(lower, "offset") {
			return ErrPaginationLimit
		}
		return ErrForbidden
	case http.StatusNotFound:
		return ErrRepoNotFound
	case http.StatusTooManyRequests:
		return ErrRateLimited
	default:
		return fmt.Errorf("Docker Hub 返回 HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return fmt.Errorf("读取 Docker Hub 响应失败：%w", err)
	}
	if len(body) > maxResponseBytes {
		return fmt.Errorf("Docker Hub 响应体过大")
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("解析 Docker Hub 响应失败：%w", err)
	}
	return nil
}

func (c *Client) getCache(key string) (any, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cache == nil {
		return nil, false
	}
	entry, ok := c.cache[key]
	if !ok {
		return nil, false
	}
	if c.now().After(entry.expiresAt) {
		delete(c.cache, key)
		return nil, false
	}
	return entry.value, true
}

func (c *Client) putCache(key string, value any, ttl time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cache == nil {
		c.cache = make(map[string]cacheEntry)
	}
	now := c.now()
	if len(c.cache) >= maxCacheEntries {
		for k, e := range c.cache {
			if now.After(e.expiresAt) {
				delete(c.cache, k)
			}
		}
		for len(c.cache) >= maxCacheEntries {
			for k := range c.cache {
				delete(c.cache, k)
				break
			}
		}
	}
	c.cache[key] = cacheEntry{
		expiresAt: now.Add(ttl),
		value:     value,
	}
}
