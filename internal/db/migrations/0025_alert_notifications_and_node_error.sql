-- Persist last probe/ping error on managed hosts for dashboard and UI diagnostics.
ALTER TABLE nodes ADD COLUMN last_error TEXT NOT NULL DEFAULT '';

-- Server-side history of control-plane alerts and outbound email notifications.
CREATE TABLE system_notifications (
    id              TEXT PRIMARY KEY,
    event_key       TEXT NOT NULL,
    severity        TEXT NOT NULL CHECK (severity IN ('critical', 'warning', 'recovery', 'info')),
    title           TEXT NOT NULL,
    body            TEXT NOT NULL DEFAULT '',
    resource_type   TEXT NOT NULL DEFAULT '',
    resource_id     TEXT NOT NULL DEFAULT '',
    resource_name   TEXT NOT NULL DEFAULT '',
    delivery_status TEXT NOT NULL CHECK (delivery_status IN ('sent', 'failed', 'disabled', 'filtered')),
    delivery_error  TEXT NOT NULL DEFAULT '',
    recipients_json TEXT NOT NULL DEFAULT '[]',
    read_at         TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL
);
CREATE INDEX idx_system_notifications_created ON system_notifications(created_at, id);
CREATE INDEX idx_system_notifications_unread ON system_notifications(read_at, id) WHERE read_at = '';
