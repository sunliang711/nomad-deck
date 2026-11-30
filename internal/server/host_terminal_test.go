package server

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"golang.org/x/crypto/ssh"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

const hostTerminalTestInput = "fixture-private-input\x03\x1b"

// TestHostTerminalPasswordWindow covers verification, per-session scope, expiry, and configuration.
func TestHostTerminalPasswordWindow(t *testing.T) {
	e := newEnv(t)
	var offset atomic.Int64
	started := time.Now().UTC().Truncate(time.Second)
	e.app.DB.Now = func() time.Time { return started.Add(time.Duration(offset.Load())) }
	advance := func(by time.Duration) { offset.Add(int64(by)) }
	admin := e.setup(t)
	code, settings := admin.do("GET", "/api/v1/settings", nil, nil)
	if code != http.StatusOK || settings["settings"].(map[string]any)[auth.SettingHostTerminalVerifyMinutes] != float64(10) {
		t.Fatalf("terminal verification default: %d %v", code, settings)
	}
	createHost := func(name string) string {
		t.Helper()
		status, body := admin.do("POST", "/api/v1/nodes", map[string]any{
			"name": name, "host": "127.0.0.1", "ssh_user": "ops", "use_sudo": true,
		}, nil)
		if status != http.StatusCreated {
			t.Fatalf("create host: %d %v", status, body)
		}
		return "/api/v1/nodes/" + body["node"].(map[string]any)["id"].(string) + "/terminal"
	}
	base := createHost("primary")
	issue := func(c *client, endpoint, password string, wantStatus int, wantCode string) string {
		t.Helper()
		var req any
		if password != "" {
			req = map[string]any{"current_password": password}
		}
		status, body := c.do("POST", endpoint+"-ticket", req, nil)
		if status != wantStatus || errCode(body) != wantCode {
			t.Fatalf("terminal ticket status=%d code=%q, want %d %q", status, errCode(body), wantStatus, wantCode)
		}
		ticket, _ := body["ticket"].(string)
		if (status == http.StatusOK) != (ticket != "") {
			t.Fatalf("unexpected ticket presence for status %d", status)
		}
		return ticket
	}
	const required = "terminal_password_required"
	// Use chunked framing so the server reads an empty body from a non-sentinel reader.
	issueChunked := func(t *testing.T, payload string, wantStatus int, wantCode string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, e.srv.URL+base+"-ticket", io.NopCloser(strings.NewReader(payload)))
		if err != nil {
			t.Fatal(err)
		}
		req.TransferEncoding = []string{"chunked"}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		req.Header.Set("X-CSRF-Token", admin.csrf)
		resp, err := admin.http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var body map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != wantStatus || errCode(body) != wantCode {
			t.Fatalf("terminal ticket status=%d body=%v, want %d %q", resp.StatusCode, body, wantStatus, wantCode)
		}
		ticket, _ := body["ticket"].(string)
		if (resp.StatusCode == http.StatusOK) != (ticket != "") {
			t.Fatalf("unexpected ticket presence for status %d", resp.StatusCode)
		}
	}
	t.Run("chunked empty body requires password", func(t *testing.T) {
		issueChunked(t, "", http.StatusForbidden, required)
	})
	t.Run("empty object requires password", func(t *testing.T) {
		issueChunked(t, "{}", http.StatusForbidden, required)
	})
	issue(admin, base, "", http.StatusForbidden, required)
	issue(admin, base, "wrong-fixture-password", http.StatusForbidden, "wrong_current_password")
	issue(admin, base, adminPass, http.StatusTooManyRequests, "terminal_password_rate_limited")
	advance(2 * time.Second)
	issue(admin, base, adminPass, http.StatusOK, "")
	t.Run("chunked empty body issues ticket after verification", func(t *testing.T) {
		issueChunked(t, "", http.StatusOK, "")
	})
	t.Run("empty object issues ticket after verification", func(t *testing.T) {
		issueChunked(t, "{}", http.StatusOK, "")
	})
	for _, tt := range []struct {
		name    string
		payload string
	}{
		{"truncated JSON", `{"current_password":`},
		{"unknown field", `{"unexpected":true}`},
		{"multiple JSON values", `{} {}`},
		{"oversized body", strings.Repeat(" ", (1<<20)+1)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			issueChunked(t, tt.payload, http.StatusBadRequest, "invalid_json")
		})
	}
	other := e.client()
	if other.login("root", adminPass) != http.StatusOK {
		t.Fatal("second admin login failed")
	}
	issue(other, base, "", http.StatusForbidden, required)
	advance(10*time.Minute - time.Second)
	ticket := issue(admin, base, "", http.StatusOK, "")
	advance(time.Second)
	issue(admin, base, "", http.StatusForbidden, required)
	if conn, status, err := dialHostTerminalTest(t, admin, base, ticket, origin); err == nil || status != http.StatusForbidden {
		if conn != nil {
			_ = conn.Close()
		}
		t.Fatalf("expired verification at handshake: %d %v", status, err)
	}
	if code, _ := admin.do("PUT", "/api/v1/settings", map[string]any{auth.SettingHostTerminalVerifyMinutes: 0}, nil); code != http.StatusBadRequest {
		t.Fatalf("invalid verification setting: %d", code)
	}
	if code, body := admin.do("PUT", "/api/v1/settings", map[string]any{auth.SettingHostTerminalVerifyMinutes: 1}, nil); code != http.StatusOK {
		t.Fatalf("update verification setting: %d %v", code, body)
	}
	issue(admin, base, adminPass, http.StatusOK, "")
	advance(time.Minute - time.Second)
	issue(admin, base, "", http.StatusOK, "")
	advance(time.Second)
	issue(admin, base, "", http.StatusForbidden, required)
	issue(admin, base, adminPass, http.StatusOK, "")
	if code, body := admin.do("PUT", "/api/v1/auth/password", map[string]any{
		"current_password": adminPass, "new_password": "different-fixture-password",
	}, nil); code != http.StatusNoContent {
		t.Fatalf("change password: %d %v", code, body)
	}
	issue(admin, base, "", http.StatusForbidden, required)
}

// TestHostTerminalOverSSH exercises the authenticated browser-to-SSH relay.
func TestHostTerminalOverSSH(t *testing.T) {
	e := newEnv(t)
	admin := e.setup(t)
	viewer := e.makeViewer(t, admin)
	_, keys := admin.do("GET", "/api/v1/ssh-keys", nil, nil)
	key := keys["ssh_keys"].([]any)[0].(map[string]any)
	publicKey, _, _, _, err := ssh.ParseAuthorizedKey([]byte(key["public_key"].(string)))
	if err != nil {
		t.Fatal(err)
	}
	port, fingerprint, sizes, input, disconnected := testHostTerminalSSH(t, publicKey)
	code, created := admin.do("POST", "/api/v1/nodes", map[string]any{
		"name": "terminal-test-host", "host": "127.0.0.1", "ssh_port": port, "ssh_user": "ops", "use_sudo": true,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create host: %d %v", code, created)
	}
	id := created["node"].(map[string]any)["id"].(string)
	base := "/api/v1/nodes/" + id + "/terminal"
	if code, _ := viewer.do("POST", base+"-ticket", nil, nil); code != http.StatusForbidden {
		t.Fatalf("viewer ticket: %d", code)
	}
	if code, _ := admin.do("POST", base+"-ticket", nil, map[string]string{"X-CSRF-Token": ""}); code != http.StatusForbidden {
		t.Fatalf("ticket without CSRF: %d", code)
	}
	code, issued := admin.do("POST", base+"-ticket", map[string]any{"current_password": adminPass}, nil)
	if code != http.StatusOK {
		t.Fatalf("verify and issue terminal ticket: %d %v", code, issued)
	}
	if code, _ := admin.do("POST", "/api/v1/nodes/nonexistent/terminal-ticket", nil, nil); code != http.StatusNotFound {
		t.Fatalf("missing node ticket: %d", code)
	}
	issue := func() string {
		code, issued := admin.do("POST", base+"-ticket", nil, nil)
		if code != http.StatusOK {
			t.Fatalf("ticket: %d %v", code, issued)
		}
		return issued["ticket"].(string)
	}
	ticket := issued["ticket"].(string)
	for _, denied := range []struct {
		name   string
		client *client
		origin string
	}{
		{"viewer", viewer, origin},
		{"foreign origin", admin, "https://untrusted.test"},
	} {
		_, status, err := dialHostTerminalTest(t, denied.client, base, ticket, denied.origin)
		if err == nil || status != http.StatusForbidden {
			t.Fatalf("%s handshake: %d %v", denied.name, status, err)
		}
	}
	otherSession := e.client()
	if otherSession.login("root", adminPass) != http.StatusOK {
		t.Fatal("second admin login failed")
	}
	if code, b := otherSession.do("POST", base+"-ticket", map[string]any{"current_password": adminPass}, nil); code != http.StatusOK {
		t.Fatalf("verify second session: %d %v", code, b)
	}
	_, status, err := dialHostTerminalTest(t, otherSession, base, issue(), origin)
	if err == nil || status != http.StatusForbidden {
		t.Fatalf("ticket reused by another session: %d %v", status, err)
	}

	browser, _, err := dialHostTerminalTest(t, admin, base, ticket, origin)
	if err != nil {
		t.Fatal(err)
	}
	if err := sendHostTerminalSize(browser, 90, 32); err != nil {
		t.Fatal(err)
	}
	for haveReady, havePrompt := false, false; !haveReady || !havePrompt; {
		var frame struct {
			Ready  bool
			Stdout struct{ Data []byte }
			Error  string
		}
		if err := browser.ReadJSON(&frame); err != nil || frame.Error != "" {
			t.Fatalf("terminal setup frame: %+v, %v", frame, err)
		}
		haveReady = haveReady || frame.Ready
		havePrompt = havePrompt || bytes.Contains(frame.Stdout.Data, []byte("ops-fixture> "))
	}
	if n, err := db.GetNode(t.Context(), e.app.DB.Reader, id); err != nil || n.HostKeyFingerprint != fingerprint {
		t.Fatalf("first SSH fingerprint was not pinned: %v", err)
	}
	select {
	case size := <-sizes:
		if size != [2]uint32{90, 32} {
			t.Fatalf("initial PTY dimensions: %v", size)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("missing PTY request")
	}
	if err := sendHostTerminalSize(browser, 110, 40); err != nil {
		t.Fatal(err)
	}
	select {
	case size := <-sizes:
		if size != [2]uint32{110, 40} {
			t.Fatalf("resized PTY dimensions: %v", size)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("missing resize request")
	}
	if err := browser.WriteJSON(map[string]any{"stdin": map[string][]byte{"data": []byte(hostTerminalTestInput)}}); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-input:
		if string(got) != hostTerminalTestInput {
			t.Fatalf("SSH input: %q", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("input was not forwarded to SSH")
	}
	if _, status, err := dialHostTerminalTest(t, admin, base, ticket, origin); err == nil || status != http.StatusForbidden {
		t.Fatalf("ticket replay: %d %v", status, err)
	}
	if code, _ := admin.do("POST", "/api/v1/auth/logout", nil, nil); code != http.StatusNoContent {
		t.Fatalf("logout: %d", code)
	}
	if _, _, err := browser.ReadMessage(); !websocket.IsCloseError(err, websocket.CloseNormalClosure) {
		t.Fatalf("expected revoked WebSocket to close: %v", err)
	}
	select {
	case <-disconnected:
	case <-time.After(3 * time.Second):
		t.Fatal("SSH connection survived logout")
	}

	deadline := time.Now().Add(3 * time.Second)
	for {
		var events, transcripts int
		err := e.app.DB.Reader.QueryRowContext(t.Context(), `SELECT count(*), coalesce(sum(
			CASE WHEN request_summary_json LIKE '%fixture-private-input%' OR request_summary_json LIKE '%ops-fixture>%' THEN 1 ELSE 0 END
		), 0) FROM audit_logs WHERE resource_id = ? AND action IN ('node.terminal_start', 'node.terminal_end')`, id).
			Scan(&events, &transcripts)
		if err != nil || transcripts != 0 {
			t.Fatalf("terminal audit: %d transcript entries, %v", transcripts, err)
		}
		if events == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("terminal audit entries: %d", events)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// TestHostTerminalRejectsChangedFingerprint verifies that SSH host identity is checked before starting a shell.
func TestHostTerminalRejectsChangedFingerprint(t *testing.T) {
	e := newEnv(t)
	admin := e.setup(t)
	port, _, _, _, disconnected := testHostTerminalSSH(t, nil)
	code, created := admin.do("POST", "/api/v1/nodes", map[string]any{
		"name": "changed-fingerprint-host", "host": "127.0.0.1", "ssh_port": port, "ssh_user": "ops", "use_sudo": true,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create host: %d %v", code, created)
	}
	id := created["node"].(map[string]any)["id"].(string)
	if err := db.UpdateNodeHostKey(t.Context(), e.app.DB.Writer, id, "SHA256:previous-fixture-key", e.app.DB.Now()); err != nil {
		t.Fatal(err)
	}
	base := "/api/v1/nodes/" + id + "/terminal"
	code, issued := admin.do("POST", base+"-ticket", map[string]any{"current_password": adminPass}, nil)
	if code != http.StatusOK {
		t.Fatalf("issue terminal ticket: %d %v", code, issued)
	}
	browser, _, err := dialHostTerminalTest(t, admin, base, issued["ticket"].(string), origin)
	if err != nil {
		t.Fatal(err)
	}
	if err := sendHostTerminalSize(browser, 90, 32); err != nil {
		t.Fatal(err)
	}
	var frame map[string]any
	if err := browser.ReadJSON(&frame); err != nil || frame["ready"] != nil || !strings.Contains(fmt.Sprint(frame["error"]), "主机指纹") {
		t.Fatalf("expected sanitized fingerprint error: %+v, %v", frame, err)
	}
	select {
	case <-disconnected:
	case <-time.After(3 * time.Second):
		t.Fatal("SSH transport should be closed on fingerprint mismatch")
	}
}

// dialHostTerminalTest opens the same TLS WebSocket used by the terminal UI.
func dialHostTerminalTest(t *testing.T, c *client, path, ticket, source string) (*websocket.Conn, int, error) {
	t.Helper()
	dialer := websocket.Dialer{
		Jar: c.http.Jar, HandshakeTimeout: 3 * time.Second,
		TLSClientConfig: c.http.Transport.(*http.Transport).TLSClientConfig.Clone(),
	}
	wsURL := "wss" + strings.TrimPrefix(c.e.srv.URL, "https") + path + "?ticket=" + url.QueryEscape(ticket)
	conn, resp, err := dialer.Dial(wsURL, http.Header{"Origin": {source}})
	if err != nil {
		if resp != nil {
			defer resp.Body.Close()
			return nil, resp.StatusCode, err
		}
		return nil, 0, err
	}
	t.Cleanup(func() { _ = conn.Close() })
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	return conn, resp.StatusCode, nil
}

// sendHostTerminalSize uses the browser's terminal frame format for dimensions.
func sendHostTerminalSize(conn *websocket.Conn, width, height int) error {
	return conn.WriteJSON(map[string]any{"tty_size": map[string]int{"width": width, "height": height}})
}

// testHostTerminalSSH starts an isolated SSH peer that records PTY traffic and
// echoes a prompt without running any commands on the test machine.
func testHostTerminalSSH(t *testing.T, userKey ssh.PublicKey) (int, string, <-chan [2]uint32, <-chan []byte, <-chan struct{}) {
	t.Helper()
	_, privateKey, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(privateKey)
	if err != nil {
		t.Fatal(err)
	}
	sshConfig := &ssh.ServerConfig{PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
		if userKey == nil || meta.User() != "ops" || !bytes.Equal(userKey.Marshal(), key.Marshal()) {
			return nil, fmt.Errorf("unexpected SSH identity")
		}
		return nil, nil
	}}
	sshConfig.AddHostKey(signer)
	listener, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	sizes := make(chan [2]uint32, 2)
	input := make(chan []byte, 1)
	disconnected := make(chan struct{})
	go func() {
		defer close(disconnected)
		raw, err := listener.Accept()
		if err != nil {
			return
		}
		defer raw.Close()
		_ = raw.SetDeadline(time.Now().Add(12 * time.Second))
		conn, channels, requests, err := ssh.NewServerConn(raw, sshConfig)
		if err != nil {
			return
		}
		defer conn.Close()
		go ssh.DiscardRequests(requests)
		for next := range channels {
			if next.ChannelType() != "session" {
				_ = next.Reject(ssh.UnknownChannelType, "session channels only")
				continue
			}
			channel, reqs, err := next.Accept()
			if err != nil {
				return
			}
			for req := range reqs {
				switch req.Type {
				case "pty-req":
					var pty struct {
						Term                            string
						Width, Height, PixelsX, PixelsY uint32
						Modes                           string
					}
					ok := ssh.Unmarshal(req.Payload, &pty) == nil && pty.Term == "xterm-256color"
					_ = req.Reply(ok, nil)
					if ok {
						sizes <- [2]uint32{pty.Width, pty.Height}
					}
				case "shell":
					_ = req.Reply(true, nil)
					_, _ = io.WriteString(channel, "ops-fixture> ")
					go func() {
						buf := make([]byte, len(hostTerminalTestInput))
						n, _ := io.ReadFull(channel, buf)
						input <- buf[:n]
					}()
				case "window-change":
					var size struct{ Width, Height, PixelsX, PixelsY uint32 }
					if ssh.Unmarshal(req.Payload, &size) == nil {
						sizes <- [2]uint32{size.Width, size.Height}
					}
				default:
					_ = req.Reply(false, nil)
				}
			}
			_ = channel.Close()
		}
	}()
	return listener.Addr().(*net.TCPAddr).Port, ssh.FingerprintSHA256(signer.PublicKey()), sizes, input, disconnected
}
