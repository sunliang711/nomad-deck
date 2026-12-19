package notify

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
)

// Event describes a control-plane event eligible for email notification.
type Event struct {
	Key          string
	Succeeded    bool
	Subject      string
	Body         string
	ResourceType string
	ResourceID   string
	ResourceName string
	// DedupKey and Cooldown optionally suppress repeat alerts for periodic
	// background checks within Cooldown while keeping first-seen alerts fast.
	DedupKey string
	Cooldown time.Duration
	// RecoveryKey links failures and subsequent successes so "failure" mode
	// emits both failure alerts and a one-shot recovery notice.
	RecoveryKey string
	// IsRecovery marks an event as a transition back to healthy/success.
	IsRecovery bool
}

// SendFunc delivers an email for an SMTPConfig. Replaced in tests.
type SendFunc func(ctx context.Context, cfg SMTPConfig, subject, body string) error

// Dispatcher asynchronously evaluates notification rules and sends emails.
type Dispatcher struct {
	AppCtx  context.Context
	Manager *Manager
	Audit   *audit.Recorder
	Log     *slog.Logger
	Send    SendFunc
	Timeout time.Duration

	wg             sync.WaitGroup
	dedupMu        sync.Mutex
	sentAt         map[string]time.Time
	failMu         sync.Mutex
	activeFailures map[string]bool
	nowFn          func() time.Time
}

// NewDispatcher constructs a Dispatcher wired to Manager and Audit.
func NewDispatcher(appCtx context.Context, mgr *Manager, auditRec *audit.Recorder, log *slog.Logger) *Dispatcher {
	if appCtx == nil {
		appCtx = context.Background()
	}
	return &Dispatcher{
		AppCtx:  appCtx,
		Manager: mgr,
		Audit:   auditRec,
		Log:     log,
		Send:           Send,
		Timeout:        20 * time.Second,
		sentAt:         map[string]time.Time{},
		activeFailures: map[string]bool{},
		nowFn:          time.Now,
	}
}

// ObserveFailure tracks whether key is currently failing and returns true only
// when it transitions from failing back to healthy.
func (d *Dispatcher) ObserveFailure(key string, failed bool) bool {
	if d == nil || key == "" {
		return false
	}
	d.failMu.Lock()
	defer d.failMu.Unlock()
	if d.activeFailures == nil {
		d.activeFailures = map[string]bool{}
	}
	if failed {
		d.activeFailures[key] = true
		return false
	}
	if d.activeFailures[key] {
		delete(d.activeFailures, key)
		return true
	}
	return false
}

// HasActiveFailure reports whether key is currently recorded as failing.
func (d *Dispatcher) HasActiveFailure(key string) bool {
	if d == nil || key == "" {
		return false
	}
	d.failMu.Lock()
	defer d.failMu.Unlock()
	return d.activeFailures[key]
}

// ClearCooldown drops a dedup key (e.g. when a monitored condition recovers).
func (d *Dispatcher) ClearCooldown(dedupKey string) {
	if d == nil || dedupKey == "" {
		return
	}
	d.dedupMu.Lock()
	delete(d.sentAt, dedupKey)
	d.dedupMu.Unlock()
}

// Dispatch evaluates eventKey asynchronously without blocking callers.
func (d *Dispatcher) Dispatch(ev Event) {
	if d == nil || d.Manager == nil {
		return
	}
	if strings.TrimSpace(ev.Key) == "" || strings.TrimSpace(ev.Subject) == "" {
		return
	}
	d.wg.Add(1)
	go func() {
		defer d.wg.Done()
		d.deliver(ev)
	}()
}

// Wait blocks until all in-flight email dispatches finish.
func (d *Dispatcher) Wait() {
	if d == nil {
		return
	}
	d.wg.Wait()
}

func (d *Dispatcher) deliver(ev Event) {
	baseCtx := d.AppCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	timeout := d.Timeout
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	ctx, cancel := context.WithTimeout(baseCtx, timeout)
	defer cancel()

	cfg, _, err := d.Manager.Load(ctx)
	if err != nil {
		if d.Log != nil {
			d.Log.Warn("load smtp config failed", "event", ev.Key, "err", err)
		}
		return
	}
	smtpReady := cfg.Enabled && len(cfg.To) > 0
	ruleAllowed := cfg.Rules.Allows(ev.Key, ev.Succeeded)
	if mode, isMode := cfg.Rules.ModeFor(ev.Key); isMode && ev.RecoveryKey != "" {
		switch mode {
		case NotifyOff:
			d.ObserveFailure(ev.RecoveryKey, false)
			ruleAllowed = false
		case NotifyFailure:
			if !ev.Succeeded {
				d.ObserveFailure(ev.RecoveryKey, true)
				ruleAllowed = true
			} else if d.ObserveFailure(ev.RecoveryKey, false) {
				ev.IsRecovery = true
				ev.Subject = withRecoveryLabel(ev.Subject)
				ruleAllowed = true
			} else {
				ruleAllowed = false
			}
		case NotifyAlways:
			if !ev.Succeeded {
				d.ObserveFailure(ev.RecoveryKey, true)
			} else if d.ObserveFailure(ev.RecoveryKey, false) {
				ev.IsRecovery = true
				ev.Subject = withRecoveryLabel(ev.Subject)
			}
			ruleAllowed = true
		}
	}
	willSend := smtpReady && ruleAllowed
	if !willSend && !shouldPersistWithoutEmail(ev) {
		return
	}
	if !d.reserveDedupSlot(ev) {
		return
	}

	safeBody := sanitizeNotificationBody(ev.Body)
	rType := ev.ResourceType
	if rType == "" {
		rType = "settings"
	}
	rName := ev.ResourceName
	if rName == "" {
		rName = cfg.Host
	}

	if !willSend {
		deliveryStatus := "filtered"
		if !smtpReady {
			deliveryStatus = "disabled"
		}
		d.recordNotification(ev, cfg.To, rType, rName, safeBody, deliveryStatus, "")
		return
	}

	sendFn := d.Send
	if sendFn == nil {
		sendFn = Send
	}
	sendErr := sendFn(ctx, cfg, ev.Subject, ev.Body)
	deliveryStatus := "sent"
	deliveryErr := ""
	if sendErr != nil {
		d.ClearCooldown(ev.DedupKey)
		deliveryStatus = "failed"
		deliveryErr = audit.RedactString(sendErr.Error())
		if d.Log != nil {
			d.Log.Warn("smtp notification failed", "event", ev.Key, "err", sendErr)
		}
	}
	d.recordNotification(ev, cfg.To, rType, rName, safeBody, deliveryStatus, deliveryErr)
	if d.Audit != nil {
		summary := map[string]any{
			"event":   ev.Key,
			"subject": ev.Subject,
			"to":      cfg.To,
		}
		if safeBody != "" {
			summary["body"] = safeBody
		}
		_ = d.Audit.Record(context.Background(), nil, audit.Event{
			Actor:        audit.ActorCron,
			Action:       "notify.email",
			ResourceType: rType,
			ResourceID:   ev.ResourceID,
			ResourceName: rName,
			Summary:      summary,
			Err:          sendErr,
		})
	}
}

func (d *Dispatcher) database() *db.DB {
	if d.Manager != nil && d.Manager.DB != nil {
		return d.Manager.DB
	}
	if d.Audit != nil && d.Audit.DB != nil {
		return d.Audit.DB
	}
	return nil
}

func (d *Dispatcher) recordNotification(ev Event, recipients []string, rType, rName, body, deliveryStatus, deliveryErr string) {
	database := d.database()
	if database == nil || database.Writer == nil {
		return
	}
	recJSON := "[]"
	if len(recipients) > 0 {
		if raw, err := json.Marshal(recipients); err == nil {
			recJSON = string(raw)
		}
	}
	now := database.Now()
	if d.nowFn != nil {
		now = d.nowFn().UTC()
	}
	_ = db.InsertNotification(context.Background(), database.Writer, &db.SystemNotification{
		EventKey:       ev.Key,
		Severity:       notificationSeverity(ev),
		Title:          strings.TrimSpace(ev.Subject),
		Body:           body,
		ResourceType:   rType,
		ResourceID:     ev.ResourceID,
		ResourceName:   rName,
		DeliveryStatus: deliveryStatus,
		DeliveryError:  deliveryErr,
		RecipientsJSON: recJSON,
		CreatedAt:      now,
	})
}

func withRecoveryLabel(subject string) string {
	if strings.Contains(subject, "恢复") {
		return subject
	}
	return subject + "（已恢复）"
}

func shouldPersistWithoutEmail(ev Event) bool {
	if ev.IsRecovery {
		return true
	}
	switch ev.Key {
	case EventCronHealthAlert, EventJobHealthAlert, EventCertExpiryAlert:
		return true
	case EventDiskSpaceAlert, EventBackupControlPlane, EventBackupRaftSnapshot,
		EventCronFirewallSync, EventCronVaultOps, EventSystemProxyCheck:
		return !ev.Succeeded
	default:
		return false
	}
}

func notificationSeverity(ev Event) string {
	if ev.IsRecovery {
		return "recovery"
	}
	switch ev.Key {
	case EventCronHealthAlert, EventJobHealthAlert:
		if ev.Succeeded {
			return "recovery"
		}
		return "critical"
	case EventCertExpiryAlert, EventDiskSpaceAlert, EventSystemProxyCheck:
		if ev.Succeeded {
			return "recovery"
		}
		return "warning"
	case EventDestructiveAction, EventAdminSecurity:
		if !ev.Succeeded {
			return "critical"
		}
		return "warning"
	default:
		if !ev.Succeeded {
			return "warning"
		}
		return "info"
	}
}

func sanitizeNotificationBody(body string) string {
	cleaned := strings.TrimSpace(audit.RedactString(body))
	const maxBytes = 8192
	if len(cleaned) <= maxBytes {
		return cleaned
	}
	cut := cleaned[:maxBytes]
	for len(cut) > 0 && !utf8.ValidString(cut) {
		cut = cut[:len(cut)-1]
	}
	return strings.TrimRight(cut, "\r\n ") + "\n…（已截断）"
}

func (d *Dispatcher) reserveDedupSlot(ev Event) bool {
	if ev.DedupKey == "" || ev.Cooldown <= 0 {
		return true
	}
	now := d.nowFn()
	d.dedupMu.Lock()
	defer d.dedupMu.Unlock()
	if prev, ok := d.sentAt[ev.DedupKey]; ok && now.Sub(prev) < ev.Cooldown {
		return false
	}
	d.sentAt[ev.DedupKey] = now
	return true
}
