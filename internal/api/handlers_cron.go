package api

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/cron"
)

func (a *API) listCronJobs(w http.ResponseWriter, r *http.Request) {
	jobs, err := a.Cron.List(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cron_jobs": jobs})
}

func (a *API) createCronJob(w http.ResponseWriter, r *http.Request) {
	var in cron.JobInput
	if !decodeJSON(w, r, &in) {
		return
	}
	j, err := a.Cron.Create(r.Context(), a.actor(r), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"cron_job": j})
}

func (a *API) updateCronJob(w http.ResponseWriter, r *http.Request) {
	var in cron.JobInput
	if !decodeJSON(w, r, &in) {
		return
	}
	j, err := a.Cron.Update(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cron_job": j})
}

func (a *API) deleteCronJob(w http.ResponseWriter, r *http.Request) {
	if err := a.Cron.Delete(r.Context(), a.actor(r), chi.URLParam(r, "id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) runCronJob(w http.ResponseWriter, r *http.Request) {
	run, err := a.Cron.Trigger(r.Context(), a.actor(r), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	if run == nil {
		writeJSON(w, http.StatusAccepted, map[string]any{"queued": true})
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"run": run})
}

func (a *API) listCronRuns(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	id := chi.URLParam(r, "id")
	if q.Get("page") != "" || q.Get("page_size") != "" || q.Get("failed_only") != "" {
		page, _ := strconv.Atoi(q.Get("page"))
		if page < 1 {
			page = 1
		}
		pageSize, _ := strconv.Atoi(q.Get("page_size"))
		if pageSize <= 0 || pageSize > 100 {
			pageSize = 20
		}
		failedOnly := q.Get("failed_only") == "true" || q.Get("failed_only") == "1"
		items, total, err := a.Cron.RunsPage(r.Context(), id, failedOnly, page, pageSize)
		if err != nil {
			a.writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"runs":      items,
			"items":     items,
			"total":     total,
			"page":      page,
			"page_size": pageSize,
		})
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	runs, err := a.Cron.Runs(r.Context(), id, limit)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"runs":      runs,
		"items":     runs,
		"total":     len(runs),
		"page":      1,
		"page_size": len(runs),
	})
}

func (a *API) previewCronSchedule(w http.ResponseWriter, r *http.Request) {
	var req cron.SchedulePreviewRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	times, tz, err := a.Cron.PreviewSchedule(r.Context(), req, 5)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_cron", err.Error())
		return
	}
	out := make([]string, 0, len(times))
	for _, t := range times {
		out = append(out, t.UTC().Format("2006-01-02T15:04:05Z"))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"next_runs": out,
		"timezone":  tz,
	})
}

// mountCron registers the cron routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountCron(session, admin chi.Router) {
	session.Get("/cron-jobs", a.listCronJobs)
	session.Post("/cron-jobs/preview", a.previewCronSchedule)
	session.Get("/cron-jobs/{id}/runs", a.listCronRuns)
	admin.Post("/cron-jobs", a.createCronJob)
	admin.Put("/cron-jobs/{id}", a.updateCronJob)
	admin.Delete("/cron-jobs/{id}", a.deleteCronJob)
	admin.Post("/cron-jobs/{id}/run", a.runCronJob)
}
