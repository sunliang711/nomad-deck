package notify

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/audit"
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

	wg      sync.WaitGroup
	dedupMu sync.Mutex
	sentAt  map[string]time.Time
	nowFn   func() time.Time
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
		Send:    Send,
		Timeout: 20 * time.Second,
		sentAt:  map[string]time.Time{},
		nowFn:   time.Now,
	}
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
	if !cfg.Enabled || len(cfg.To) == 0 {
		return
	}
	if !cfg.Rules.Allows(ev.Key, ev.Succeeded) {
		return
	}
	if !d.reserveDedupSlot(ev) {
		return
	}

	sendFn := d.Send
	if sendFn == nil {
		sendFn = Send
	}
	sendErr := sendFn(ctx, cfg, ev.Subject, ev.Body)
	if sendErr != nil {
		d.ClearCooldown(ev.DedupKey)
		if d.Log != nil {
			d.Log.Warn("smtp notification failed", "event", ev.Key, "err", sendErr)
		}
	}
	if d.Audit != nil {
		rType := ev.ResourceType
		if rType == "" {
			rType = "settings"
		}
		rName := ev.ResourceName
		if rName == "" {
			rName = cfg.Host
		}
		_ = d.Audit.Record(context.Background(), nil, audit.Event{
			Actor:        audit.ActorCron,
			Action:       "notify.email",
			ResourceType: rType,
			ResourceID:   ev.ResourceID,
			ResourceName: rName,
			Summary: map[string]any{
				"event":   ev.Key,
				"subject": ev.Subject,
				"to":      cfg.To,
			},
			Err: sendErr,
		})
	}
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
