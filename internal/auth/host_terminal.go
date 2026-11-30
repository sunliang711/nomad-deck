package auth

import (
	"context"
	"errors"
	"net/http"
	"time"

	"nomad-deck/internal/db"
)

const (
	SettingHostTerminalVerifyMinutes = "auth.host_terminal_verify_minutes"
	DefaultHostTerminalVerifyMinutes = 10
	MaxHostTerminalVerifyMinutes     = 1440
	hostTerminalAttemptInterval      = 2 * time.Second
)

var errHostTerminalPasswordRequired = newErr(http.StatusForbidden, "terminal_password_required", "请输入管理端密码以打开主机终端")

// RequireHostTerminalVerification checks the fixed verification window for an authenticated session.
func (s *Service) RequireHostTerminalVerification(ctx context.Context, session *db.Session) error {
	minutes := db.IntSetting(ctx, s.DB.Reader, SettingHostTerminalVerifyMinutes, DefaultHostTerminalVerifyMinutes)
	if minutes < 1 || minutes > MaxHostTerminalVerifyMinutes {
		minutes = DefaultHostTerminalVerifyMinutes
	}
	now := s.now()
	verifiedAt := session.HostTerminalVerifiedAt
	if verifiedAt.IsZero() || verifiedAt.After(now) || !verifiedAt.Add(time.Duration(minutes)*time.Minute).After(now) {
		return errHostTerminalPasswordRequired
	}
	return nil
}

// VerifyHostTerminalPassword checks or renews access for the current admin session.
func (s *Service) VerifyHostTerminalPassword(ctx context.Context, p *Principal, password string) error {
	if !p.IsAdmin() {
		return ErrForbidden
	}
	if password == "" {
		return s.RequireHostTerminalVerification(ctx, p.Session)
	}
	now := s.now()
	reserved, err := db.ReserveHostTerminalAttempt(ctx, s.DB.Writer, p.Session.ID, now, now.Add(-hostTerminalAttemptInterval))
	if err != nil {
		return err
	}
	if !reserved {
		return &Error{Status: http.StatusTooManyRequests, Code: "terminal_password_rate_limited", Message: "密码验证请求过于频繁，请稍后重试", RetryAfter: hostTerminalAttemptInterval}
	}
	if err := s.VerifyPassword(p, password); err != nil {
		return err
	}
	err = db.SetHostTerminalVerified(ctx, s.DB.Writer, p.Session.ID, p.Admin.PasswordHash, s.now())
	if errors.Is(err, db.ErrNotFound) {
		return errHostTerminalPasswordRequired
	}
	return err
}
