package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/notify"
)

func newTestSMTPAPI(t *testing.T) *API {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "api.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	keys, err := crypto.LoadKeyring(crypto.LoadOptions{DataDir: dir, AllowGenerate: true})
	if err != nil {
		t.Fatal(err)
	}
	rec := &audit.Recorder{DB: d}
	mgr := &notify.Manager{DB: d, Keys: keys}
	return &API{
		DB:     d,
		Auth:   &auth.Service{DB: d, Keys: keys, Audit: rec, Revocations: auth.NewRevocations()},
		Notify: mgr,
		Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
}

func asAdminReq(req *http.Request) *http.Request {
	ctx := context.WithValue(req.Context(), ctxPrincipal, &auth.Principal{
		Admin: &db.Admin{ID: "admin-1", Username: "root", Role: db.RoleAdmin},
	})
	return req.WithContext(ctx)
}

func TestSMTPHandlersSaveRevealAndTest(t *testing.T) {
	a := newTestSMTPAPI(t)

	// Initial GET returns defaults and password_set=false.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/settings/smtp", nil)
	rec := httptest.NewRecorder()
	a.getSMTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("getSMTP status=%d body=%s", rec.Code, rec.Body.String())
	}
	var got struct {
		SMTP smtpView `json:"smtp"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.SMTP.Enabled || got.SMTP.PasswordSet || got.SMTP.Port != 587 || got.SMTP.TLSMode != notify.TLSModeSTARTTLS {
		t.Fatalf("unexpected default smtp view: %+v", got.SMTP)
	}

	// Start local plain mock SMTP listener to verify end-to-end test endpoint.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	delivered := make(chan string, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		rw := bufio.NewReadWriter(bufio.NewReader(conn), bufio.NewWriter(conn))
		send := func(s string) { _, _ = rw.WriteString(s + "\r\n"); _ = rw.Flush() }
		send("220 mock ready")
		for {
			line, err := rw.ReadString('\n')
			if err != nil {
				return
			}
			up := strings.ToUpper(strings.TrimRight(line, "\r\n"))
			switch {
			case strings.HasPrefix(up, "EHLO"):
				send("250 OK")
			case strings.HasPrefix(up, "MAIL FROM:"):
				send("250 OK")
			case strings.HasPrefix(up, "RCPT TO:"):
				send("250 OK")
			case up == "DATA":
				send("354 Data")
				var body strings.Builder
				for {
					dl, _ := rw.ReadString('\n')
					if strings.TrimRight(dl, "\r\n") == "." {
						break
					}
					body.WriteString(dl)
				}
				delivered <- body.String()
				send("250 Queued")
			case up == "QUIT":
				send("221 Bye")
				return
			default:
				send("250 OK")
			}
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port

	// PUT saves SMTP config, encrypted password, and custom rules.
	putBody, _ := json.Marshal(map[string]any{
		"enabled":  true,
		"host":     "127.0.0.1",
		"port":     port,
		"tls_mode": "none",
		"from":     "nd@example.com",
		"to":       []string{"ops@example.com"},
		"password": "smtp-secret-value",
		"rules": map[string]any{
			"backup_control_plane": "always",
			"secret_access":        true,
		},
	})
	reqPut := asAdminReq(httptest.NewRequest(http.MethodPut, "/api/v1/settings/smtp", bytes.NewReader(putBody)))
	recPut := httptest.NewRecorder()
	a.putSMTP(recPut, reqPut)
	if recPut.Code != http.StatusOK {
		t.Fatalf("putSMTP status=%d body=%s", recPut.Code, recPut.Body.String())
	}
	if err := json.Unmarshal(recPut.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.SMTP.Enabled || !got.SMTP.PasswordSet || got.SMTP.Rules.BackupControlPlane != notify.NotifyAlways || !got.SMTP.Rules.SecretAccess {
		t.Fatalf("unexpected saved smtp view: %+v", got.SMTP)
	}
	if strings.Contains(recPut.Body.String(), "smtp-secret-value") {
		t.Fatalf("password leaked in putSMTP response: %s", recPut.Body.String())
	}

	// Reveal returns decrypted password.
	reqRev := asAdminReq(httptest.NewRequest(http.MethodPost, "/api/v1/settings/smtp/reveal", nil))
	recRev := httptest.NewRecorder()
	a.revealSMTPPassword(recRev, reqRev)
	if recRev.Code != http.StatusOK {
		t.Fatalf("revealSMTPPassword status=%d body=%s", recRev.Code, recRev.Body.String())
	}
	var rev struct {
		Password string `json:"password"`
	}
	_ = json.Unmarshal(recRev.Body.Bytes(), &rev)
	if rev.Password != "smtp-secret-value" {
		t.Fatalf("reveal password = %q, want smtp-secret-value", rev.Password)
	}

	// PUT with placeholder preserves password; PUT with clear_password clears it.
	putKeep, _ := json.Marshal(map[string]any{"password": "*****"})
	recKeep := httptest.NewRecorder()
	a.putSMTP(recKeep, asAdminReq(httptest.NewRequest(http.MethodPut, "/api/v1/settings/smtp", bytes.NewReader(putKeep))))
	if recKeep.Code != http.StatusOK {
		t.Fatalf("putSMTP keep status=%d", recKeep.Code)
	}
	if pw, _ := a.Notify.RevealPassword(context.Background()); pw != "smtp-secret-value" {
		t.Fatalf("placeholder overwrote password: %q", pw)
	}

	// POST /test delivers real email to local mock SMTP listener.
	recTest := httptest.NewRecorder()
	a.testSMTP(recTest, asAdminReq(httptest.NewRequest(http.MethodPost, "/api/v1/settings/smtp/test", nil)))
	if recTest.Code != http.StatusOK {
		t.Fatalf("testSMTP status=%d body=%s", recTest.Code, recTest.Body.String())
	}
	rawMsg := <-delivered
	if !strings.Contains(rawMsg, "From: <nd@example.com>") {
		t.Fatalf("expected From header in sent test mail: %q", rawMsg)
	}

	// PUT with clear_password removes stored password.
	putClear, _ := json.Marshal(map[string]any{"clear_password": true})
	recClear := httptest.NewRecorder()
	a.putSMTP(recClear, asAdminReq(httptest.NewRequest(http.MethodPut, "/api/v1/settings/smtp", bytes.NewReader(putClear))))
	if recClear.Code != http.StatusOK {
		t.Fatalf("putSMTP clear status=%d", recClear.Code)
	}
	_ = json.Unmarshal(recClear.Body.Bytes(), &got)
	if got.SMTP.PasswordSet {
		t.Fatalf("expected password_set=false after clear_password")
	}
}
