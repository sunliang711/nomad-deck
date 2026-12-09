package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/release"
)

// ---- Release cache ----

func (a *API) getReleaseCache(w http.ResponseWriter, r *http.Request) {
	rep, err := a.Releases.CacheReport(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rep)
}

func (a *API) deleteReleaseCacheEntry(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID string `json:"id"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	e, err := a.Releases.DeleteCacheEntry(r.Context(), in.ID)
	switch {
	case errors.Is(err, release.ErrCacheEntryNotFound):
		writeError(w, http.StatusNotFound, "cache_entry_not_found", err.Error())
		return
	case errors.Is(err, release.ErrCacheEntryKept):
		writeError(w, http.StatusConflict, "cache_entry_kept", "该安装包仍被集群、主机或默认版本使用，或 24 小时内刚用过，不能删除")
		return
	case err != nil:
		a.writeErr(w, r, err)
		return
	}
	_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{
		Actor: a.actor(r), Action: "release_cache.delete", ResourceType: "release_cache", ResourceName: e.ID,
		Summary: map[string]any{"product": e.Product, "version": e.Version, "platform": e.Platform, "size_bytes": e.SizeBytes},
	})
	writeJSON(w, http.StatusOK, map[string]any{"removed": e})
}

func (a *API) cleanReleaseCache(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	cutoff := time.Now().AddDate(0, 0, -a.Releases.CacheRetentionDays(r.Context()))
	res, err := a.Releases.CleanCache(r.Context(), cutoff, nil)
	if res == nil {
		a.writeErr(w, r, err)
		return
	}
	_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{
		Actor: a.actor(r), Action: "release_cache.cleanup", ResourceType: "release_cache", ResourceName: "releases",
		Summary: map[string]any{"removed": len(res.Removed), "freed_bytes": res.FreedBytes, "kept": res.Kept, "failed": len(res.Failed)},
		Err:     err, Started: started,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cache_cleanup_partial", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// mountReleaseCache registers the release cache routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountReleaseCache(session, admin chi.Router) {
	session.Get("/release-cache", a.getReleaseCache)
	admin.Post("/release-cache/delete", a.deleteReleaseCacheEntry)
	admin.Post("/release-cache/cleanup", a.cleanReleaseCache)
}
