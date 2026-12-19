package notify

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
)

func TestNotifyRulesLegacySystemProxyCheckDecode(t *testing.T) {
	var r NotifyRules
	if err := json.Unmarshal([]byte(`{"system_proxy_check":"off"}`), &r); err != nil {
		t.Fatal(err)
	}
	if r.SystemProxyCheck {
		t.Fatalf("expected legacy 'off' to decode as false")
	}
	if err := json.Unmarshal([]byte(`{"system_proxy_check":"failure"}`), &r); err != nil {
		t.Fatal(err)
	}
	if !r.SystemProxyCheck {
		t.Fatalf("expected legacy 'failure' to decode as true")
	}
	if err := json.Unmarshal([]byte(`{"system_proxy_check":false}`), &r); err != nil {
		t.Fatal(err)
	}
	if r.SystemProxyCheck {
		t.Fatalf("expected bool false to decode as false")
	}
}

func TestDispatcherFailureModeEmitsRecoveryOnce(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "notify.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	keys, err := crypto.LoadKeyring(crypto.LoadOptions{DataDir: dir, AllowGenerate: true})
	if err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{DB: d, Keys: keys}
	cfg := DefaultSMTPConfig()
	cfg.Enabled = true
	cfg.Host = "smtp.example.com"
	cfg.From = "nd@example.com"
	cfg.To = []string{"ops@example.com"}
	cfg.Rules.CronFirewallSync = NotifyFailure
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		return mgr.Save(ctx, tx, cfg, nil, false)
	}); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var sent []string
	disp := NewDispatcher(ctx, mgr, nil, nil)
	disp.Send = func(_ context.Context, _ SMTPConfig, subject, _ string) error {
		mu.Lock()
		sent = append(sent, subject)
		mu.Unlock()
		return nil
	}

	// Steady success must stay quiet in failure-and-recovery mode.
	disp.Dispatch(Event{Key: EventCronFirewallSync, Succeeded: true, Subject: "主机防火墙域名同步执行成功", RecoveryKey: "cron:job:host_firewall_sync"})
	disp.Wait()
	if len(sent) != 0 {
		t.Fatalf("expected 0 emails on steady success, got %v", sent)
	}

	// Failure notifies.
	disp.Dispatch(Event{Key: EventCronFirewallSync, Succeeded: false, Subject: "主机防火墙域名同步执行失败", RecoveryKey: "cron:job:host_firewall_sync"})
	disp.Wait()
	if len(sent) != 1 || !strings.Contains(sent[0], "执行失败") {
		t.Fatalf("expected failure email, got %v", sent)
	}

	// First success after failure emits recovery email.
	disp.Dispatch(Event{Key: EventCronFirewallSync, Succeeded: true, Subject: "主机防火墙域名同步执行成功", RecoveryKey: "cron:job:host_firewall_sync"})
	disp.Wait()
	if len(sent) != 2 || !strings.Contains(sent[1], "已恢复") {
		t.Fatalf("expected recovery email, got %v", sent)
	}

	// Next success stays quiet again.
	disp.Dispatch(Event{Key: EventCronFirewallSync, Succeeded: true, Subject: "主机防火墙域名同步执行成功", RecoveryKey: "cron:job:host_firewall_sync"})
	disp.Wait()
	if len(sent) != 2 {
		t.Fatalf("expected no duplicate recovery email, got %v", sent)
	}

	items, err := db.ListNotifications(ctx, d.Reader, db.NotificationFilter{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) == 0 || items[0].Severity != "recovery" {
		t.Fatalf("expected latest persisted notification severity=recovery, got %+v", items)
	}
}
