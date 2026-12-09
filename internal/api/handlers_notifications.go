package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/db"
)

type notificationView struct {
	ID             string   `json:"id"`
	EventKey       string   `json:"event_key"`
	Severity       string   `json:"severity"`
	Title          string   `json:"title"`
	Body           string   `json:"body"`
	ResourceType   string   `json:"resource_type"`
	ResourceID     string   `json:"resource_id"`
	ResourceName   string   `json:"resource_name"`
	DeliveryStatus string   `json:"delivery_status"`
	DeliveryError  string   `json:"delivery_error,omitempty"`
	Recipients     []string `json:"recipients"`
	ReadAt         any      `json:"read_at,omitempty"`
	CreatedAt      any      `json:"created_at"`
}

func notificationOf(n *db.SystemNotification) notificationView {
	var recipients []string
	if n.RecipientsJSON != "" {
		_ = json.Unmarshal([]byte(n.RecipientsJSON), &recipients)
	}
	if recipients == nil {
		recipients = []string{}
	}
	return notificationView{
		ID:             n.ID,
		EventKey:       n.EventKey,
		Severity:       n.Severity,
		Title:          n.Title,
		Body:           n.Body,
		ResourceType:   n.ResourceType,
		ResourceID:     n.ResourceID,
		ResourceName:   n.ResourceName,
		DeliveryStatus: n.DeliveryStatus,
		DeliveryError:  n.DeliveryError,
		Recipients:     recipients,
		ReadAt:         fmtTime(n.ReadAt),
		CreatedAt:      fmtTime(n.CreatedAt),
	}
}

func (a *API) listNotifications(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f := db.NotificationFilter{
		UnreadOnly: q.Get("unread") == "1" || strings.EqualFold(q.Get("unread"), "true"),
		Keyword:    strings.TrimSpace(q.Get("q")),
		Before:     strings.TrimSpace(q.Get("before")),
		Limit:      50,
	}
	switch sev := strings.ToLower(strings.TrimSpace(q.Get("severity"))); sev {
	case "":
	case "alerts":
		f.Severities = []string{"critical", "warning"}
	case "critical", "warning", "recovery", "info":
		f.Severity = sev
	default:
		writeError(w, http.StatusBadRequest, "invalid_argument", "severity 无效")
		return
	}
	if v := strings.TrimSpace(q.Get("limit")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 || n > 200 {
			writeError(w, http.StatusBadRequest, "invalid_argument", "limit 需为 1～200")
			return
		}
		f.Limit = n
	}

	items, err := db.ListNotifications(r.Context(), a.DB.Reader, f)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	unreadTotal, unreadAlerts, err := db.NotificationUnreadCounts(r.Context(), a.DB.Reader)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	views := make([]notificationView, 0, len(items))
	for _, item := range items {
		views = append(views, notificationOf(item))
	}
	resp := map[string]any{
		"notifications":      views,
		"unread_count":       unreadTotal,
		"unread_alert_count": unreadAlerts,
	}
	if len(items) == f.Limit {
		resp["next_before"] = items[len(items)-1].ID
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *API) markNotificationRead(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := db.MarkNotificationRead(r.Context(), a.DB.Writer, id, a.DB.Now()); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "通知记录不存在")
			return
		}
		a.writeErr(w, r, err)
		return
	}
	unreadTotal, unreadAlerts, _ := db.NotificationUnreadCounts(r.Context(), a.DB.Reader)
	writeJSON(w, http.StatusOK, map[string]any{
		"unread_count":       unreadTotal,
		"unread_alert_count": unreadAlerts,
	})
}

func (a *API) markAllNotificationsRead(w http.ResponseWriter, r *http.Request) {
	updated, err := db.MarkAllNotificationsRead(r.Context(), a.DB.Writer, a.DB.Now())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"updated":            updated,
		"unread_count":       0,
		"unread_alert_count": 0,
	})
}

// mountNotifications registers the notifications routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountNotifications(session, admin chi.Router) {
	session.Get("/notifications", a.listNotifications)
	admin.Post("/notifications/read", a.markAllNotificationsRead)
	admin.Post("/notifications/{id}/read", a.markNotificationRead)
}
