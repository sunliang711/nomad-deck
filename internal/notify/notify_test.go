package notify

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"database/sql"
	"encoding/base64"
	"math/big"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
)

func TestNotifyRulesNormalizeValidateAndAllow(t *testing.T) {
	def := DefaultNotifyRules()
	if err := def.Validate(); err != nil {
		t.Fatalf("default rules invalid: %v", err)
	}
	if def.Allows(EventBackupControlPlane, true) {
		t.Fatal("failure mode should not allow success event")
	}
	if !def.Allows(EventBackupControlPlane, false) {
		t.Fatal("failure mode should allow failure event")
	}
	if def.Allows(EventSecretAccess, true) {
		t.Fatal("secret_access should default to false")
	}
	if !def.Allows(EventDestructiveAction, true) {
		t.Fatal("destructive_action should default to true")
	}

	custom := NotifyRules{BackupControlPlane: " ALWAYS ", OpsTask: "off"}
	norm := custom.Normalize()
	if norm.BackupControlPlane != NotifyAlways {
		t.Fatalf("expected normalized always, got %q", norm.BackupControlPlane)
	}
	if !norm.Allows(EventBackupControlPlane, true) {
		t.Fatal("always mode should allow success event")
	}
	if norm.Allows(EventOpsTask, false) {
		t.Fatal("off mode should not allow failure event")
	}

	bad := NotifyRules{BackupControlPlane: "invalid_mode"}
	if err := bad.Validate(); err == nil {
		t.Fatal("expected error for invalid notify mode")
	}
}

func TestSMTPConfigValidate(t *testing.T) {
	cfg := DefaultSMTPConfig()
	if err := cfg.Validate(); err != nil {
		t.Fatalf("disabled config should be valid: %v", err)
	}
	cfg.Enabled = true
	if err := cfg.Validate(); err == nil {
		t.Fatal("enabled config without host should fail validation")
	}
	cfg.Host = "smtp.example.com"
	cfg.From = "NomadDeck <noreply@example.com>"
	cfg.To = []string{"ops@example.com", "OPS@example.com", "sec@example.com"}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("valid enabled config failed: %v", err)
	}
	norm := cfg.WithDefaults()
	if len(norm.To) != 2 {
		t.Fatalf("expected deduplicated recipients, got %v", norm.To)
	}
	cfg.To = []string{"not-an-email"}
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected invalid recipient to fail validation")
	}
}

func TestManagerPersistenceAndEncryption(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	keys, err := crypto.LoadKeyring(crypto.LoadOptions{DataDir: dir, AllowGenerate: true})
	if err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{DB: d, Keys: keys}

	cfg, set, err := mgr.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if set || cfg.Enabled || cfg.Host != "" {
		t.Fatalf("expected empty default config, got cfg=%+v set=%v", cfg, set)
	}

	pw := "s3cr3t-smtp-pass"
	in := SMTPConfig{
		Enabled:       true,
		Host:          "mail.example.internal",
		Port:          465,
		TLSMode:       TLSModeTLS,
		Username:      "alerts",
		From:          "alerts@example.internal",
		To:            []string{"admin@example.internal"},
		SubjectPrefix: "[ND]",
		Rules: NotifyRules{
			BackupControlPlane: NotifyAlways,
			SecretAccess:       true,
		},
	}
	err = d.WithTx(ctx, func(tx *sql.Tx) error {
		return mgr.Save(ctx, tx, in, &pw, false)
	})
	if err != nil {
		t.Fatal(err)
	}

	// Verify password is not in plaintext config JSON and is stored encrypted in smtp.password.
	rawCfg, _, err := db.GetSetting(ctx, d.Reader, SettingSMTPConfig)
	if err != nil || strings.Contains(rawCfg, pw) {
		t.Fatalf("config setting invalid or leaked password: %q err=%v", rawCfg, err)
	}
	rawPW, sec, err := db.GetSetting(ctx, d.Reader, SettingSMTPPassword)
	if err != nil || !sec || rawPW == pw {
		t.Fatalf("password setting must be encrypted: sec=%v err=%v", sec, err)
	}

	loaded, set, err := mgr.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !set || loaded.Password != pw || loaded.Port != 465 || loaded.Rules.BackupControlPlane != NotifyAlways || !loaded.Rules.SecretAccess {
		t.Fatalf("loaded mismatch: set=%v cfg=%+v", set, loaded)
	}

	// Saving again without passwordUpdate keeps the stored password.
	in.SubjectPrefix = "[ND-2]"
	err = d.WithTx(ctx, func(tx *sql.Tx) error {
		return mgr.Save(ctx, tx, in, nil, false)
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := mgr.RevealPassword(ctx); err != nil || got != pw {
		t.Fatalf("expected preserved password, got %q err=%v", got, err)
	}

	// ClearPassword removes stored password.
	err = d.WithTx(ctx, func(tx *sql.Tx) error {
		return mgr.Save(ctx, tx, in, nil, true)
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, set, err := mgr.Load(ctx); err != nil || set || got.Password != "" {
		t.Fatalf("expected cleared password, set=%v pw=%q err=%v", set, got.Password, err)
	}
}

func TestSendPlainAndSTARTTLS(t *testing.T) {
	cert := selfSignedCert(t, "127.0.0.1")

	for _, tc := range []struct {
		name     string
		mode     string
		useLogin bool
	}{
		{name: "starttls-plain", mode: TLSModeSTARTTLS, useLogin: false},
		{name: "none-login", mode: TLSModeNone, useLogin: true},
		{name: "tls-implicit", mode: TLSModeTLS, useLogin: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port, captured := startMockSMTPServer(t, cert, tc.mode, tc.useLogin)
			cfg := SMTPConfig{
				Enabled:       true,
				Host:          "127.0.0.1",
				Port:          port,
				TLSMode:       tc.mode,
				Username:      "bot@example.com",
				Password:      "topsecret",
				From:          "NomadDeck <bot@example.com>",
				To:            []string{"ops@example.com"},
				SubjectPrefix: "[Test]",
				SkipTLSVerify: true,
			}
			err := Send(context.Background(), cfg, "集群健康告警\r\nInjected: bad", "节点 10.1.1.29 离线")
			if err != nil {
				t.Fatalf("Send failed: %v", err)
			}
			msg := <-captured
			if !strings.Contains(msg.from, "bot@example.com") {
				t.Fatalf("unexpected from: %q", msg.from)
			}
			if !strings.Contains(msg.data, "Subject: =?UTF-8?B?") {
				t.Fatalf("expected UTF-8 encoded subject in DATA: %q", msg.data)
			}
			if strings.Contains(msg.data, "\r\nInjected: bad\r\n") {
				t.Fatalf("CRLF injection leaked into headers: %q", msg.data)
			}
			if msg.authUser != "bot@example.com" || msg.authPass != "topsecret" {
				t.Fatalf("unexpected auth credentials: %+v", msg)
			}
		})
	}
}

func TestDispatcherAsyncDedupAndAudit(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	keys, err := crypto.LoadKeyring(crypto.LoadOptions{DataDir: dir, AllowGenerate: true})
	if err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{DB: d, Keys: keys}
	rec := &audit.Recorder{DB: d}

	err = d.WithTx(ctx, func(tx *sql.Tx) error {
		cfg := DefaultSMTPConfig()
		cfg.Enabled = true
		cfg.Host = "smtp.internal"
		cfg.From = "nd@internal"
		cfg.To = []string{"ops@internal"}
		return mgr.Save(ctx, tx, cfg, nil, false)
	})
	if err != nil {
		t.Fatal(err)
	}

	var sent []string
	now := time.Now()
	disp := NewDispatcher(ctx, mgr, rec, nil)
	disp.nowFn = func() time.Time { return now }
	disp.Send = func(_ context.Context, cfg SMTPConfig, subject, body string) error {
		sent = append(sent, subject)
		return nil
	}

	disp.Dispatch(Event{
		Key:       EventCronHealthAlert,
		Succeeded: false,
		Subject:   "健康异常",
		Body:      "details",
		DedupKey:  "health:unhealthy",
		Cooldown:  time.Hour,
	})
	disp.Wait()
	if len(sent) != 1 {
		t.Fatalf("expected 1 sent email, got %d", len(sent))
	}

	// Same dedup key within cooldown is suppressed.
	disp.Dispatch(Event{
		Key:       EventCronHealthAlert,
		Succeeded: false,
		Subject:   "健康异常",
		Body:      "details",
		DedupKey:  "health:unhealthy",
		Cooldown:  time.Hour,
	})
	disp.Wait()
	if len(sent) != 1 {
		t.Fatalf("expected deduped email to be skipped, got %d", len(sent))
	}

	// Recovery clears cooldown so next alert sends immediately.
	disp.ClearCooldown("health:unhealthy")
	disp.Dispatch(Event{
		Key:       EventCronHealthAlert,
		Succeeded: false,
		Subject:   "再次异常",
		Body:      "details",
		DedupKey:  "health:unhealthy",
		Cooldown:  time.Hour,
	})
	disp.Wait()
	if len(sent) != 2 {
		t.Fatalf("expected cleared cooldown to send second email, got %d", len(sent))
	}

	var count int
	if err := d.Reader.QueryRow(`SELECT COUNT(*) FROM audit_logs WHERE action = 'notify.email' AND result = 'success'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected 2 notify.email audit rows, got %d", count)
	}

	var summaryJSON string
	if err := d.Reader.QueryRow(`SELECT request_summary_json FROM audit_logs WHERE action = 'notify.email' ORDER BY id DESC LIMIT 1`).Scan(&summaryJSON); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(summaryJSON, `"body":"details"`) {
		t.Fatalf("expected notify.email audit summary to include body, got %s", summaryJSON)
	}

	items, err := db.ListNotifications(ctx, d.Reader, db.NotificationFilter{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || items[0].Severity != "critical" || items[0].DeliveryStatus != "sent" || items[0].Body != "details" {
		t.Fatalf("unexpected persisted notifications: %+v", items)
	}

	// Health alerts are still persisted server-side when SMTP is disabled.
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		cfg := DefaultSMTPConfig()
		cfg.Enabled = false
		return mgr.Save(ctx, tx, cfg, nil, false)
	}); err != nil {
		t.Fatal(err)
	}
	disp.ClearCooldown("health:unhealthy")
	disp.Dispatch(Event{
		Key:          EventCronHealthAlert,
		Succeeded:    false,
		Subject:      "主机 n1（10.1.1.29）不可达",
		Body:         "context deadline exceeded",
		ResourceType: "cron_job",
		ResourceName: "cluster_health_check",
	})
	disp.Wait()
	items, err = db.ListNotifications(ctx, d.Reader, db.NotificationFilter{Keyword: "10.1.1.29", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].DeliveryStatus != "disabled" || items[0].Title != "主机 n1（10.1.1.29）不可达" {
		t.Fatalf("expected health alert persisted with disabled status, got %+v", items)
	}
}

type capturedMail struct {
	from     string
	to       []string
	data     string
	authUser string
	authPass string
}

func startMockSMTPServer(t *testing.T, cert tls.Certificate, mode string, useLogin bool) (int, <-chan capturedMail) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	if mode == TLSModeTLS {
		ln = tls.NewListener(ln, &tls.Config{Certificates: []tls.Certificate{cert}})
	}
	ch := make(chan capturedMail, 4)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		rw := bufio.NewReadWriter(bufio.NewReader(conn), bufio.NewWriter(conn))
		writeLine := func(s string) {
			_, _ = rw.WriteString(s + "\r\n")
			_ = rw.Flush()
		}
		writeLine("220 mock-smtp ready")
		var mail capturedMail
		inTLS := mode == TLSModeTLS
		for {
			line, err := rw.ReadString('\n')
			if err != nil {
				return
			}
			line = strings.TrimRight(line, "\r\n")
			upper := strings.ToUpper(line)
			switch {
			case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
				writeLine("250-mock-smtp")
				if mode == TLSModeSTARTTLS && !inTLS {
					writeLine("250-STARTTLS")
				}
				if useLogin {
					writeLine("250 AUTH LOGIN")
				} else {
					writeLine("250 AUTH PLAIN")
				}
			case upper == "STARTTLS":
				writeLine("220 Ready to start TLS")
				tconn := tls.Server(conn, &tls.Config{Certificates: []tls.Certificate{cert}})
				if err := tconn.Handshake(); err != nil {
					return
				}
				conn = tconn
				rw = bufio.NewReadWriter(bufio.NewReader(conn), bufio.NewWriter(conn))
				inTLS = true
			case strings.HasPrefix(upper, "AUTH PLAIN"):
				parts := strings.SplitN(line, " ", 3)
				if len(parts) == 3 {
					dec, _ := base64.StdEncoding.DecodeString(parts[2])
					fields := strings.Split(string(dec), "\x00")
					if len(fields) == 3 {
						mail.authUser, mail.authPass = fields[1], fields[2]
					}
				}
				writeLine("235 Authentication succeeded")
			case upper == "AUTH LOGIN":
				writeLine("334 " + base64.StdEncoding.EncodeToString([]byte("Username:")))
				uLine, _ := rw.ReadString('\n')
				uBytes, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(uLine))
				mail.authUser = string(uBytes)
				writeLine("334 " + base64.StdEncoding.EncodeToString([]byte("Password:")))
				pLine, _ := rw.ReadString('\n')
				pBytes, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(pLine))
				mail.authPass = string(pBytes)
				writeLine("235 Authentication succeeded")
			case strings.HasPrefix(upper, "MAIL FROM:"):
				mail.from = line[10:]
				writeLine("250 OK")
			case strings.HasPrefix(upper, "RCPT TO:"):
				mail.to = append(mail.to, line[8:])
				writeLine("250 OK")
			case upper == "DATA":
				writeLine("354 End data with <CR><LF>.<CR><LF>")
				var b strings.Builder
				for {
					dl, err := rw.ReadString('\n')
					if err != nil {
						return
					}
					if strings.TrimRight(dl, "\r\n") == "." {
						break
					}
					b.WriteString(dl)
				}
				mail.data = b.String()
				writeLine("250 Queued")
			case upper == "QUIT":
				writeLine("221 Bye")
				ch <- mail
				return
			default:
				writeLine("250 OK")
			}
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port, ch
}

func selfSignedCert(t *testing.T, ipStr string) tls.Certificate {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: ipStr},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP(ipStr)},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}
}
