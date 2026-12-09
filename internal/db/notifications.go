package db

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// SystemNotification records a control-plane alert or outbound notification event.
type SystemNotification struct {
	ID             string    `json:"id"`
	EventKey       string    `json:"event_key"`
	Severity       string    `json:"severity"`
	Title          string    `json:"title"`
	Body           string    `json:"body"`
	ResourceType   string    `json:"resource_type"`
	ResourceID     string    `json:"resource_id"`
	ResourceName   string    `json:"resource_name"`
	DeliveryStatus string    `json:"delivery_status"`
	DeliveryError  string    `json:"delivery_error"`
	RecipientsJSON string    `json:"recipients_json"`
	ReadAt         time.Time `json:"read_at"`
	CreatedAt      time.Time `json:"created_at"`
}

const notificationCols = `id, event_key, severity, title, body, resource_type, resource_id, resource_name,
	delivery_status, delivery_error, recipients_json, read_at, created_at`

func scanNotification(row interface{ Scan(...any) error }) (*SystemNotification, error) {
	var n SystemNotification
	var readAt, created string
	if err := row.Scan(&n.ID, &n.EventKey, &n.Severity, &n.Title, &n.Body, &n.ResourceType,
		&n.ResourceID, &n.ResourceName, &n.DeliveryStatus, &n.DeliveryError, &n.RecipientsJSON,
		&readAt, &created); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	n.ReadAt = ParseTime(readAt)
	n.CreatedAt = ParseTime(created)
	return &n, nil
}

// InsertNotification stores a server-side alert or email notification record.
func InsertNotification(ctx context.Context, q Querier, n *SystemNotification) error {
	id := n.ID
	if id == "" {
		id = NewID()
		n.ID = id
	}
	readAt := ""
	if !n.ReadAt.IsZero() {
		readAt = FormatTime(n.ReadAt)
	}
	_, err := q.ExecContext(ctx, `INSERT INTO system_notifications(`+notificationCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, n.EventKey, orDefault(n.Severity, "info"), n.Title, n.Body, n.ResourceType, n.ResourceID, n.ResourceName,
		orDefault(n.DeliveryStatus, "disabled"), n.DeliveryError, orDefault(n.RecipientsJSON, "[]"), readAt, FormatTime(n.CreatedAt))
	return err
}

// NotificationFilter narrows a notification query, ordered newest first.
type NotificationFilter struct {
	Severity   string
	Severities []string
	UnreadOnly bool
	Keyword    string
	Before     string
	Limit      int
}

// ListNotifications returns system notifications matching f.
func ListNotifications(ctx context.Context, q Querier, f NotificationFilter) ([]*SystemNotification, error) {
	var where []string
	var args []any
	if f.Severity != "" {
		where = append(where, `severity = ?`)
		args = append(args, f.Severity)
	}
	if len(f.Severities) > 0 {
		placeholders := make([]string, len(f.Severities))
		for i, s := range f.Severities {
			placeholders[i] = "?"
			args = append(args, s)
		}
		where = append(where, `severity IN (`+strings.Join(placeholders, ",")+`)`)
	}
	if f.UnreadOnly {
		where = append(where, `read_at = ''`)
	}
	if f.Before != "" {
		where = append(where, `id < ?`)
		args = append(args, f.Before)
	}
	if f.Keyword != "" {
		kw := "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(f.Keyword) + "%"
		where = append(where, `(title LIKE ? ESCAPE '\' OR body LIKE ? ESCAPE '\' OR resource_name LIKE ? ESCAPE '\' OR delivery_error LIKE ? ESCAPE '\' OR event_key LIKE ? ESCAPE '\')`)
		args = append(args, kw, kw, kw, kw, kw)
	}
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	query := `SELECT ` + notificationCols + ` FROM system_notifications`
	if len(where) > 0 {
		query += ` WHERE ` + strings.Join(where, " AND ")
	}
	query += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*SystemNotification
	for rows.Next() {
		item, err := scanNotification(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// NotificationUnreadCounts returns total unread notifications and unread alert/failure count.
func NotificationUnreadCounts(ctx context.Context, q Querier) (total int, alerts int, err error) {
	err = q.QueryRowContext(ctx, `SELECT
		COUNT(*),
		COALESCE(SUM(CASE WHEN severity IN ('critical', 'warning') OR delivery_status = 'failed' THEN 1 ELSE 0 END), 0)
		FROM system_notifications WHERE read_at = ''`).Scan(&total, &alerts)
	return total, alerts, err
}

// MarkNotificationRead marks one notification as read if still unread.
func MarkNotificationRead(ctx context.Context, q Querier, id string, now time.Time) error {
	res, err := q.ExecContext(ctx, `UPDATE system_notifications SET read_at = ? WHERE id = ? AND read_at = ''`, FormatTime(now), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var exists int
		if qerr := q.QueryRowContext(ctx, `SELECT 1 FROM system_notifications WHERE id = ?`, id).Scan(&exists); errors.Is(qerr, sql.ErrNoRows) {
			return ErrNotFound
		}
	}
	return nil
}

// MarkAllNotificationsRead marks all unread notifications as read.
func MarkAllNotificationsRead(ctx context.Context, q Querier, now time.Time) (int64, error) {
	res, err := q.ExecContext(ctx, `UPDATE system_notifications SET read_at = ? WHERE read_at = ''`, FormatTime(now))
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// DeleteOldNotifications removes notifications created before the cutoff.
func DeleteOldNotifications(ctx context.Context, q Querier, before time.Time) (int64, error) {
	res, err := q.ExecContext(ctx, `DELETE FROM system_notifications WHERE created_at < ?`, FormatTime(before))
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
