package workbench

import (
	"context"
	"errors"
	"regexp"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/sshx"
)

const (
	hostTerminalStartup = 20 * time.Second
	hostTerminalWrite   = 5 * time.Second
	hostTerminalPing    = 25 * time.Second
	hostTerminalFrame   = 64 << 10
)

var (
	hostNodeID             = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	errHostTerminalBrowser = errors.New("browser disconnected")
	errHostTerminalRevoked = errors.New("session revoked")
	errHostTerminalStart   = errors.New("terminal startup timeout")
	errHostTerminalFrame   = errors.New("invalid terminal frame")
)

// IssueHostTicket authorizes a terminal only for a managed node and the current session.
func (s *Service) IssueHostTicket(ctx context.Context, sessionID, adminID, nodeID string) (*Ticket, error) {
	if !hostNodeID.MatchString(nodeID) {
		return nil, badRequest("主机节点 ID 不合法")
	}
	if _, err := db.GetNode(ctx, s.DB.Reader, nodeID); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return nil, &auth.Error{Status: 404, Code: "not_found", Message: "主机不存在"}
		}
		return nil, err
	}
	return s.issueTerminalTicket(&Ticket{SessionID: sessionID, AdminID: adminID, NodeID: nodeID})
}

// RedeemHostTicket accepts only a terminal ticket issued for this node.
func (s *Service) RedeemHostTicket(id, sessionID, adminID, nodeID string) (*Ticket, error) {
	return s.redeemTerminalTicket(id, sessionID, adminID, func(t *Ticket) bool {
		return t.NodeID != "" && t.NodeID == nodeID
	})
}

type terminalSize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// valid bounds dimensions before forwarding them to SSH.
func (size *terminalSize) valid() bool {
	return size != nil && size.Width > 0 && size.Width <= 1000 && size.Height > 0 && size.Height <= 1000
}

type hostTerminalFrameIn struct {
	Size  *terminalSize `json:"tty_size"`
	Stdin *struct {
		Data []byte `json:"data"`
	} `json:"stdin"`
}

type hostTerminalOutput struct {
	mu      sync.Mutex
	browser *websocket.Conn
}

// send serializes control frames and SSH stdout/stderr writes to the browser.
func (output *hostTerminalOutput) send(frame any) error {
	output.mu.Lock()
	defer output.mu.Unlock()
	if err := output.browser.SetWriteDeadline(time.Now().Add(hostTerminalWrite)); err != nil {
		return err
	}
	return output.browser.WriteJSON(frame)
}

// Write encodes raw SSH bytes in the existing terminal output format.
func (output *hostTerminalOutput) Write(data []byte) (int, error) {
	if err := output.send(map[string]any{"stdout": map[string][]byte{"data": data}}); err != nil {
		return 0, err
	}
	return len(data), nil
}

// RelayHost connects a browser terminal to an isolated SSH connection. Audit
// events contain session metadata only, never data from terminal frames.
func (s *Service) RelayHost(parent context.Context, actor audit.Actor, t *Ticket, node *db.Node, browser *websocket.Conn,
	revoked <-chan struct{}, dial func(context.Context, *db.Node) (*sshx.Client, error),
) {
	defer s.releaseTerminal(t.SessionID)
	ctx, cancel := context.WithCancelCause(parent)
	go func() {
		select {
		case <-revoked:
			cancel(errHostTerminalRevoked)
		case <-ctx.Done():
		}
	}()

	start := time.Now()
	setup := time.AfterFunc(hostTerminalStartup, func() { cancel(errHostTerminalStart) })
	defer setup.Stop()
	output := &hostTerminalOutput{browser: browser}
	auditEvent := audit.Event{Actor: actor, Action: "node.terminal_start", ResourceType: "node", ResourceID: node.ID, ResourceName: node.Name}
	reason := "setup failed"
	connected := false
	record := func() error {
		auditCtx, done := context.WithTimeout(context.WithoutCancel(parent), hostTerminalWrite)
		defer done()
		return s.Audit.Record(auditCtx, nil, auditEvent)
	}
	defer func() {
		if connected {
			auditEvent.Action = "node.terminal_end"
			auditEvent.Started = start
			auditEvent.Summary = map[string]any{"reason": reason}
		} else {
			auditEvent.Err = errors.New(reason)
		}
		_ = record()
	}()
	defer func() {
		cancel(nil)
		_ = browser.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, reason), time.Now().Add(time.Second))
		_ = browser.Close()
	}()

	browser.SetReadLimit(hostTerminalFrame)
	frames := make(chan hostTerminalFrameIn, 32)
	go readHostTerminal(ctx, browser, frames, cancel)
	var initial hostTerminalFrameIn
	select {
	case <-ctx.Done():
		reason = hostTerminalStopReason(ctx)
		return
	case initial = <-frames:
	}
	if !initial.Size.valid() || initial.Stdin != nil {
		reason = errHostTerminalFrame.Error()
		return
	}

	client, err := dial(ctx, node)
	if err != nil {
		reason = reportHostTerminalSetupError(ctx, output, err)
		return
	}
	defer client.Close()
	stopConnection := context.AfterFunc(ctx, func() { _ = client.Close() })
	defer stopConnection()
	terminal, err := client.StartTerminal(initial.Size.Height, initial.Size.Width, output)
	if err != nil {
		reason = reportHostTerminalSetupError(ctx, output, err)
		return
	}
	if !setup.Stop() {
		cancel(errHostTerminalStart)
	}
	if ctx.Err() != nil {
		reason = reportHostTerminalSetupError(ctx, output, errHostTerminalStart)
		return
	}

	if err := record(); err != nil {
		reason = "terminal audit unavailable"
		_ = output.send(map[string]string{"error": "无法写入终端审计记录，请重试"})
		return
	}
	connected = true
	if ctx.Err() != nil {
		reason = hostTerminalStopReason(ctx)
		return
	}
	if err := output.send(map[string]bool{"ready": true}); err != nil {
		reason = errHostTerminalBrowser.Error()
		return
	}
	activity := make(chan struct{}, 1)
	go writeHostTerminal(ctx, terminal, frames, activity, cancel)
	wait := make(chan error, 1)
	go func() { wait <- terminal.Wait() }()
	idle := time.NewTimer(TerminalIdle)
	defer idle.Stop()
	max := time.NewTimer(TerminalMaxRuntime)
	defer max.Stop()
	ping := time.NewTicker(hostTerminalPing)
	defer ping.Stop()
	for {
		select {
		case err := <-wait:
			reason = "shell exited"
			if ctx.Err() != nil {
				reason = hostTerminalStopReason(ctx)
			} else if err != nil {
				reason = "SSH session ended"
			}
			return
		case <-activity:
			idle.Reset(TerminalIdle)
		case <-idle.C:
			reason = "idle timeout"
			return
		case <-max.C:
			reason = "maximum duration"
			return
		case <-ctx.Done():
			reason = hostTerminalStopReason(ctx)
			return
		case <-ping.C:
			if err := browser.WriteControl(websocket.PingMessage, nil, time.Now().Add(hostTerminalWrite)); err != nil {
				reason = errHostTerminalBrowser.Error()
				return
			}
		}
	}
}

// readHostTerminal is the sole WebSocket reader and can cancel stalled SSH setup.
func readHostTerminal(ctx context.Context, browser *websocket.Conn, frames chan<- hostTerminalFrameIn, cancel context.CancelCauseFunc) {
	for {
		var frame hostTerminalFrameIn
		if err := browser.ReadJSON(&frame); err != nil {
			cancel(errHostTerminalBrowser)
			return
		}
		if (frame.Size != nil && !frame.Size.valid()) || (frame.Size == nil && frame.Stdin == nil) {
			cancel(errHostTerminalFrame)
			return
		}
		select {
		case frames <- frame:
		case <-ctx.Done():
			return
		default:
			cancel(errHostTerminalFrame)
			return
		}
	}
}

// writeHostTerminal applies browser input and resize frames to the remote PTY.
func writeHostTerminal(ctx context.Context, terminal *sshx.Terminal, frames <-chan hostTerminalFrameIn, activity chan<- struct{}, cancel context.CancelCauseFunc) {
	for {
		select {
		case <-ctx.Done():
			return
		case frame := <-frames:
			if frame.Size != nil {
				if err := terminal.Resize(frame.Size.Height, frame.Size.Width); err != nil {
					cancel(errors.New("SSH resize failed"))
					return
				}
			}
			if frame.Stdin != nil && len(frame.Stdin.Data) > 0 {
				if _, err := terminal.Write(frame.Stdin.Data); err != nil {
					cancel(errors.New("SSH input failed"))
					return
				}
				select {
				case activity <- struct{}{}:
				default:
				}
			}
		}
	}
}

// hostTerminalStopReason exposes only controlled cancellation reasons.
func hostTerminalStopReason(ctx context.Context) string {
	cause := context.Cause(ctx)
	if errors.Is(cause, context.DeadlineExceeded) {
		return "session expired"
	}
	return cause.Error()
}

// reportHostTerminalSetupError sends a safe error message and returns an audit reason.
func reportHostTerminalSetupError(ctx context.Context, output *hostTerminalOutput, err error) string {
	if ctx.Err() != nil {
		reason := hostTerminalStopReason(ctx)
		if errors.Is(context.Cause(ctx), errHostTerminalStart) {
			_ = output.send(map[string]string{"error": "建立 SSH 终端超时，请检查节点连接"})
		}
		return reason
	}
	var public *auth.Error
	if errors.As(err, &public) {
		_ = output.send(map[string]string{"error": public.Message})
		return public.Code
	}
	_ = output.send(map[string]string{"error": "无法启动 SSH 终端，请检查节点是否允许交互式 Shell"})
	return "SSH terminal setup failed"
}
