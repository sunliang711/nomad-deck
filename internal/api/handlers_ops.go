package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/oklog/ulid/v2"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

type taskView struct {
	ID           string          `json:"id"`
	Action       string          `json:"action"`
	TargetType   string          `json:"target_type"`
	TargetID     string          `json:"target_id"`
	TargetName   string          `json:"target_name,omitempty"`
	LockMode     string          `json:"lock_mode"`
	Status       string          `json:"status"`
	Params       json.RawMessage `json:"params"`
	Intent       json.RawMessage `json:"intent"`
	TriggeredBy  string          `json:"triggered_by"`
	CreatedAt    any             `json:"created_at"`
	ScheduledAt  any             `json:"scheduled_at,omitempty"`
	StartedAt    any             `json:"started_at"`
	FinishedAt   any             `json:"finished_at"`
	ErrorMessage string          `json:"error_message"`
}

func rawOr(s string) json.RawMessage {
	if json.Valid([]byte(s)) {
		return json.RawMessage(s)
	}
	return json.RawMessage("{}")
}

// scheduledUpgradeTime returns the booking time stored on an upgrade task.
func scheduledUpgradeTime(t *db.OperationTask) time.Time {
	if t.Action != "system.self_update" {
		return time.Time{}
	}
	var params struct {
		ScheduleID  string `json:"schedule_id"`
		ScheduledAt string `json:"scheduled_at"`
	}
	if err := json.Unmarshal([]byte(t.ParamsRedactedJSON), &params); err != nil || params.ScheduleID == "" {
		return time.Time{}
	}
	if bookedAt := db.ParseTime(params.ScheduledAt); !bookedAt.IsZero() {
		return bookedAt
	}
	// Older scheduled upgrades only persist the ID generated when the schedule was created.
	if id, err := ulid.ParseStrict(params.ScheduleID); err == nil {
		return ulid.Time(id.Time())
	}
	return time.Time{}
}

// taskOf converts a task into the list and detail API representation.
func taskOf(t *db.OperationTask) taskView {
	return taskView{ID: t.ID, Action: t.Action, TargetType: t.TargetType, TargetID: t.TargetID, LockMode: t.LockMode,
		Status: t.Status, Params: rawOr(t.ParamsRedactedJSON), Intent: rawOr(t.IntentJSON), TriggeredBy: t.TriggeredBy,
		CreatedAt: fmtTime(t.CreatedAt), ScheduledAt: fmtTime(scheduledUpgradeTime(t)), StartedAt: fmtTime(t.StartedAt), FinishedAt: fmtTime(t.FinishedAt),
		ErrorMessage: t.ErrorMessage}
}

// operationTargetNames 批量查询资源名称；已删除的资源回退显示 ID。
func (a *API) operationTargetNames(ctx context.Context) map[string]string {
	names := map[string]string{}
	if nodes, err := db.ListNodes(ctx, a.DB.Reader); err == nil {
		for _, node := range nodes {
			names["node:"+node.ID] = node.Name
		}
	}
	if clusters, err := db.ListClusters(ctx, a.DB.Reader, ""); err == nil {
		for _, cluster := range clusters {
			names["cluster:"+cluster.ID] = cluster.Name
		}
	}
	if integrations, err := db.ListIntegrations(ctx, a.DB.Reader, ""); err == nil {
		for _, integration := range integrations {
			names["integration:"+integration.ID] = integration.Name
		}
	}
	return names
}

type stepView struct {
	ID           string `json:"id"`
	Order        int    `json:"order"`
	NodeID       string `json:"node_id"`
	Name         string `json:"name"`
	Status       string `json:"status"`
	RemoteUnit   string `json:"remote_unit"`
	ExitCode     *int   `json:"exit_code"`
	StartedAt    any    `json:"started_at"`
	FinishedAt   any    `json:"finished_at"`
	ErrorMessage string `json:"error_message"`
}

func (a *API) listOperations(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f := db.TaskFilter{Status: q.Get("status"), Action: q.Get("action"), TargetType: q.Get("target_type"),
		TargetID: q.Get("target_id"), Before: q.Get("before")}
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 || n > 500 {
			writeError(w, http.StatusBadRequest, "invalid_argument", "limit 需为 1～500")
			return
		}
		f.Limit = n
	}
	tasks, err := db.ListTasks(r.Context(), a.DB.Reader, f)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	names := a.operationTargetNames(r.Context())
	out := make([]taskView, 0, len(tasks))
	for _, t := range tasks {
		view := taskOf(t)
		view.TargetName = names[t.TargetType+":"+t.TargetID]
		out = append(out, view)
	}
	writeJSON(w, http.StatusOK, map[string]any{"operations": out})
}

func (a *API) getOperation(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	t, err := db.GetTask(r.Context(), a.DB.Reader, id)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "运维任务不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	steps, err := db.ListSteps(r.Context(), a.DB.Reader, id)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	sv := make([]stepView, 0, len(steps))
	for _, s := range steps {
		sv = append(sv, stepView{ID: s.ID, Order: s.StepOrder, NodeID: s.NodeID, Name: s.Name, Status: s.Status,
			RemoteUnit: s.RemoteUnit, ExitCode: s.ExitCode, StartedAt: fmtTime(s.StartedAt), FinishedAt: fmtTime(s.FinishedAt),
			ErrorMessage: s.ErrorMessage})
	}
	var prog *ops.Progress
	if a.Ops != nil && a.Ops.Hub != nil {
		prog = a.Ops.Hub.LatestProgress(id)
	}
	var rt *ops.TaskRuntime
	if a.Ops != nil {
		rt = a.Ops.Runtime(id)
	}
	view := taskOf(t)
	view.TargetName = a.operationTargetNames(r.Context())[t.TargetType+":"+t.TargetID]
	writeJSON(w, http.StatusOK, map[string]any{"operation": view, "steps": sv, "progress": prog, "runtime": rt})
}

// streamOperation replays the task's step logs and then streams live events
// over SSE until the task finishes or the session is revoked.
func (a *API) streamOperation(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	t, err := db.GetTask(r.Context(), a.DB.Reader, id)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "运维任务不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "no_stream", "当前连接不支持流式输出")
		return
	}
	// Subscribe before replaying so no event is lost; duplicates are skipped by offset.
	events, unsubscribe := a.Ops.Hub.Subscribe(id)
	defer unsubscribe()
	revoked, cancelRevoke := a.Auth.Revocations.Subscribe(principalFrom(r.Context()).Session.ID)
	defer cancelRevoke()

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	send := func(ev ops.Event) bool {
		b, _ := json.Marshal(ev)
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, b); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}
	sent := map[string]int64{}
	names := a.operationTargetNames(r.Context())
	steps, _ := db.ListSteps(r.Context(), a.DB.Reader, id)
	for _, s := range steps {
		send(ops.Event{Type: "step", StepID: s.ID, NodeID: s.NodeID, NodeName: names["node:"+s.NodeID], Name: s.Name, Status: s.Status, Error: s.ErrorMessage})
		if s.LogPath == "" {
			continue
		}
		f, err := os.Open(filepath.Join(a.Ops.DataDir, s.LogPath))
		if err != nil {
			continue
		}
		buf := make([]byte, 32<<10)
		var off int64
		for {
			n, err := f.Read(buf)
			if n > 0 {
				if !send(ops.Event{Type: "log", StepID: s.ID, NodeID: s.NodeID, NodeName: names["node:"+s.NodeID], Name: s.Name, Offset: off, Data: string(buf[:n])}) {
					f.Close()
					return
				}
				off += int64(n)
			}
			if err == io.EOF || err != nil {
				break
			}
		}
		f.Close()
		sent[s.ID] = off
	}
	switch t.Status {
	case db.TaskPending, db.TaskRunning:
		if p := a.Ops.Hub.LatestProgress(id); p != nil {
			if !send(ops.Event{Type: "progress", Progress: p}) {
				return
			}
		}
	default:
		send(ops.Event{Type: "done", Status: t.Status, Error: t.ErrorMessage})
		return
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-revoked:
			return
		case <-heartbeat.C:
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case ev, ok := <-events:
			if !ok {
				// Finished (or we were too slow): report the final state.
				if cur, err := db.GetTask(r.Context(), a.DB.Reader, id); err == nil {
					send(ops.Event{Type: "done", Status: cur.Status, Error: cur.ErrorMessage})
				}
				return
			}
			if ev.Type == "log" {
				end := ev.Offset + int64(len(ev.Data))
				if end <= sent[ev.StepID] {
					continue
				}
				if ev.Offset < sent[ev.StepID] {
					ev.Data = ev.Data[sent[ev.StepID]-ev.Offset:]
					ev.Offset = sent[ev.StepID]
				}
				sent[ev.StepID] = end
			}
			if !send(ev) {
				return
			}
			if ev.Type == "done" {
				return
			}
		}
	}
}

// cancelOperation cancels a queued task, or a running task while it is in
// an interruptible step (such as a download).
func (a *API) cancelOperation(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	t, err := db.GetTask(r.Context(), a.DB.Reader, id)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "运维任务不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	found, err := a.Ops.CancelSafely(id)
	if !found {
		writeError(w, http.StatusConflict, "not_running", "任务已结束，无需取消")
		return
	}
	if err != nil {
		writeError(w, http.StatusConflict, "not_cancelable", err.Error())
		return
	}
	_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{Actor: a.actor(r), Action: "operation.cancel", ResourceType: "operation",
		ResourceID: id, ResourceName: t.Action, OperationTaskID: id, Summary: map[string]any{"action": t.Action}})
	w.WriteHeader(http.StatusAccepted)
}

// mountOps registers the ops routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountOps(session, admin chi.Router) {
	session.Get("/operations", a.listOperations)
	session.Get("/operations/{id}", a.getOperation)
	session.Get("/operations/{id}/stream", a.streamOperation)
	admin.Post("/operations/{id}/cancel", a.cancelOperation)
}
