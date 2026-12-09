package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/db"
)

func TestNotificationHandlersAndOfflineNodeError(t *testing.T) {
	a := newTestSMTPAPI(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)

	if err := db.InsertNotification(ctx, a.DB.Writer, &db.SystemNotification{
		ID:             "01M9C000000000000000000001",
		EventKey:       "cron_health_alert",
		Severity:       "critical",
		Title:          "主机 n1（10.1.1.29）不可达",
		Body:           "context deadline exceeded",
		ResourceType:   "cron_job",
		ResourceName:   "cluster_health_check",
		DeliveryStatus: "sent",
		RecipientsJSON: `["ops@example.com"]`,
		CreatedAt:      now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertNotification(ctx, a.DB.Writer, &db.SystemNotification{
		ID:             "01M9C000000000000000000002",
		EventKey:       "cron_health_alert",
		Severity:       "recovery",
		Title:          "告警恢复（1）",
		Body:           "主机 n1 已恢复在线",
		ResourceType:   "cron_job",
		ResourceName:   "cluster_health_check",
		DeliveryStatus: "sent",
		CreatedAt:      now.Add(time.Minute),
	}); err != nil {
		t.Fatal(err)
	}

	// Filter alerts + keyword search returns matching notification and unread counts.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/notifications?severity=alerts&q=10.1.1.29", nil)
	rec := httptest.NewRecorder()
	a.listNotifications(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("listNotifications status=%d body=%s", rec.Code, rec.Body.String())
	}
	var listResp struct {
		Notifications    []notificationView `json:"notifications"`
		UnreadCount      int                `json:"unread_count"`
		UnreadAlertCount int                `json:"unread_alert_count"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Notifications) != 1 || listResp.Notifications[0].Body != "context deadline exceeded" {
		t.Fatalf("unexpected notifications: %+v", listResp.Notifications)
	}
	if listResp.UnreadCount != 2 || listResp.UnreadAlertCount != 1 {
		t.Fatalf("unexpected unread counts: total=%d alerts=%d", listResp.UnreadCount, listResp.UnreadAlertCount)
	}

	// Mark single notification read.
	req = httptest.NewRequest(http.MethodPost, "/api/v1/notifications/01M9C000000000000000000001/read", nil)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", "01M9C000000000000000000001")
	req = asAdminReq(req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx)))
	rec = httptest.NewRecorder()
	a.markNotificationRead(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("markNotificationRead status=%d body=%s", rec.Code, rec.Body.String())
	}
	unreadTotal, unreadAlerts, err := db.NotificationUnreadCounts(ctx, a.DB.Reader)
	if err != nil || unreadTotal != 1 || unreadAlerts != 0 {
		t.Fatalf("expected 1 unread total / 0 unread alerts, got total=%d alerts=%d err=%v", unreadTotal, unreadAlerts, err)
	}

	// Mark remaining notifications read.
	req = asAdminReq(httptest.NewRequest(http.MethodPost, "/api/v1/notifications/read", nil))
	rec = httptest.NewRecorder()
	a.markAllNotificationsRead(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("markAllNotificationsRead status=%d body=%s", rec.Code, rec.Body.String())
	}
	unreadTotal, unreadAlerts, err = db.NotificationUnreadCounts(ctx, a.DB.Reader)
	if err != nil || unreadTotal != 0 || unreadAlerts != 0 {
		t.Fatalf("expected 0 unread counts after mark all, got total=%d alerts=%d err=%v", unreadTotal, unreadAlerts, err)
	}

	// Node last_error persists across status updates and surfaces in dashboardSummary.
	if _, err := a.DB.Writer.ExecContext(ctx,
		`INSERT INTO ssh_keys(id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)`,
		"key-1", "test-key", "ed25519", "ssh-ed25519 AAAATEST", "enc", "SHA256:test", 1, db.FormatTime(now), db.FormatTime(now)); err != nil {
		t.Fatal(err)
	}
	if err := db.InsertNode(ctx, a.DB.Writer, &db.Node{
		ID: "node-1", Name: "n1", Host: "10.1.1.29", SSHPort: 22, SSHUser: "eagle", SSHKeyID: "key-1",
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateNodeStatusWithError(ctx, a.DB.Writer, "node-1", "offline", "context deadline exceeded", now); err != nil {
		t.Fatal(err)
	}
	req = httptest.NewRequest(http.MethodGet, "/api/v1/dashboard/summary", nil)
	rec = httptest.NewRecorder()
	a.dashboardSummary(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboardSummary status=%d body=%s", rec.Code, rec.Body.String())
	}
	var dash struct {
		Nodes struct {
			Offline      int `json:"offline"`
			OfflineNodes []struct {
				ID        string `json:"id"`
				Name      string `json:"name"`
				Host      string `json:"host"`
				LastError string `json:"last_error"`
			} `json:"offline_nodes"`
		} `json:"nodes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &dash); err != nil {
		t.Fatal(err)
	}
	if dash.Nodes.Offline != 1 || len(dash.Nodes.OfflineNodes) != 1 || dash.Nodes.OfflineNodes[0].LastError != "context deadline exceeded" {
		t.Fatalf("unexpected dashboard offline nodes: %+v", dash.Nodes)
	}
}
