package notify

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"net/smtp"
	"strconv"
	"strings"
	"time"
)

const (
	TLSModeNone     = "none"
	TLSModeSTARTTLS = "starttls"
	TLSModeTLS      = "tls"
)

// SMTPConfig configures outbound SMTP email notifications.
// Password is never serialized into smtp.config JSON; it is stored separately
// in system_settings with is_secret = 1.
type SMTPConfig struct {
	Enabled       bool        `json:"enabled"`
	Host          string      `json:"host"`
	Port          int         `json:"port"`
	TLSMode       string      `json:"tls_mode"` // none | starttls | tls
	Username      string      `json:"username"`
	Password      string      `json:"-"`
	From          string      `json:"from"`
	To            []string    `json:"to"`
	SubjectPrefix string      `json:"subject_prefix"`
	SkipTLSVerify bool        `json:"skip_tls_verify"`
	Rules         NotifyRules `json:"rules"`
}

// DefaultSMTPConfig returns initial SMTP configuration values.
func DefaultSMTPConfig() SMTPConfig {
	return SMTPConfig{
		Port:          587,
		TLSMode:       TLSModeSTARTTLS,
		SubjectPrefix: "[NomadDeck]",
		To:            []string{},
		Rules:         DefaultNotifyRules(),
	}
}

// Clone returns a deep copy safe for mutation by callers.
func (c SMTPConfig) Clone() SMTPConfig {
	out := c
	if c.To != nil {
		out.To = make([]string, len(c.To))
		copy(out.To, c.To)
	}
	return out
}

// WithDefaults fills default values for omitted fields and trims strings.
func (c SMTPConfig) WithDefaults() SMTPConfig {
	out := c.Clone()
	out.Host = strings.TrimSpace(out.Host)
	out.Username = strings.TrimSpace(out.Username)
	out.From = strings.TrimSpace(out.From)
	out.SubjectPrefix = strings.TrimSpace(out.SubjectPrefix)
	if out.Port <= 0 {
		out.Port = 587
	}
	out.TLSMode = strings.ToLower(strings.TrimSpace(out.TLSMode))
	if out.TLSMode == "" {
		out.TLSMode = TLSModeSTARTTLS
	}
	cleanedTo := make([]string, 0, len(out.To))
	seen := make(map[string]struct{}, len(out.To))
	for _, item := range out.To {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		key := strings.ToLower(item)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		cleanedTo = append(cleanedTo, item)
	}
	out.To = cleanedTo
	out.Rules = out.Rules.Normalize()
	return out
}

// Validate checks SMTP server fields and notification rules.
func (c SMTPConfig) Validate() error {
	norm := c.WithDefaults()
	if err := norm.Rules.Validate(); err != nil {
		return err
	}
	if !norm.Enabled {
		return nil
	}
	if norm.Host == "" {
		return errors.New("启用邮件通知后必须填写 SMTP 服务器地址")
	}
	if norm.Port < 1 || norm.Port > 65535 {
		return errors.New("SMTP 端口必须在 1 到 65535 之间")
	}
	switch norm.TLSMode {
	case TLSModeNone, TLSModeSTARTTLS, TLSModeTLS:
	default:
		return fmt.Errorf("不支持的 SMTP 加密方式：%s", norm.TLSMode)
	}
	if _, err := parseMailbox(norm.From); err != nil {
		return fmt.Errorf("发件人地址格式无效：%w", err)
	}
	if len(norm.To) == 0 {
		return errors.New("至少填写一个收件人邮箱")
	}
	for _, rcpt := range norm.To {
		if _, err := parseMailbox(rcpt); err != nil {
			return fmt.Errorf("收件人地址 %q 格式无效：%w", rcpt, err)
		}
	}
	return nil
}

func parseMailbox(raw string) (*mail.Address, error) {
	raw = sanitizeHeaderValue(raw)
	addr, err := mail.ParseAddress(raw)
	if err != nil {
		return nil, err
	}
	if addr.Address == "" || !strings.Contains(addr.Address, "@") {
		return nil, errors.New("缺少域名")
	}
	return addr, nil
}

func sanitizeHeaderValue(v string) string {
	return strings.TrimSpace(strings.NewReplacer("\r", "", "\n", "").Replace(v))
}

func formatSubject(prefix, subject string) string {
	prefix = sanitizeHeaderValue(prefix)
	subject = sanitizeHeaderValue(subject)
	if prefix == "" {
		return subject
	}
	if subject == "" {
		return prefix
	}
	return prefix + " " + subject
}

// Send delivers a plain-text UTF-8 email using the supplied SMTP configuration.
func Send(ctx context.Context, rawCfg SMTPConfig, subject, body string) error {
	cfg := rawCfg.WithDefaults()
	cfgForCheck := cfg
	cfgForCheck.Enabled = true
	if err := cfgForCheck.Validate(); err != nil {
		return err
	}
	fromAddr, err := parseMailbox(cfg.From)
	if err != nil {
		return err
	}
	rcptEmails := make([]string, 0, len(cfg.To))
	rcptHeaders := make([]string, 0, len(cfg.To))
	for _, r := range cfg.To {
		addr, err := parseMailbox(r)
		if err != nil {
			return err
		}
		rcptEmails = append(rcptEmails, addr.Address)
		rcptHeaders = append(rcptHeaders, addr.String())
	}

	addr := net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	tlsCfg := &tls.Config{
		ServerName:         cfg.Host,
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: cfg.SkipTLSVerify, //nolint:gosec // user-controlled option for internal/self-signed mail relays
	}
	dialer := &net.Dialer{Timeout: 15 * time.Second}
	var conn net.Conn
	if cfg.TLSMode == TLSModeTLS {
		conn, err = tlsDialContext(ctx, dialer, addr, tlsCfg)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("连接 SMTP 服务器失败：%w", err)
	}
	defer conn.Close()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	}

	client, err := smtp.NewClient(conn, cfg.Host)
	if err != nil {
		return fmt.Errorf("创建 SMTP 客户端失败：%w", err)
	}
	defer client.Close()

	if cfg.TLSMode == TLSModeSTARTTLS {
		ok, _ := client.Extension("STARTTLS")
		if !ok {
			return errors.New("SMTP 服务器不支持 STARTTLS")
		}
		if err := client.StartTLS(tlsCfg); err != nil {
			return fmt.Errorf("STARTTLS 握手失败：%w", err)
		}
	}

	if cfg.Username != "" {
		if err := authenticateSMTP(client, cfg.Host, cfg.Username, cfg.Password); err != nil {
			return err
		}
	}

	if err := client.Mail(fromAddr.Address); err != nil {
		return fmt.Errorf("MAIL FROM 失败：%w", err)
	}
	for _, rcpt := range rcptEmails {
		if err := client.Rcpt(rcpt); err != nil {
			return fmt.Errorf("RCPT TO (%s) 失败：%w", rcpt, err)
		}
	}

	w, err := client.Data()
	if err != nil {
		return fmt.Errorf("DATA 命令失败：%w", err)
	}
	msg := buildMIMEMessage(fromAddr.String(), strings.Join(rcptHeaders, ", "), formatSubject(cfg.SubjectPrefix, subject), body)
	if _, err := w.Write(msg); err != nil {
		_ = w.Close()
		return fmt.Errorf("写入邮件内容失败：%w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("发送邮件正文失败：%w", err)
	}
	if err := client.Quit(); err != nil {
		return nil // message was already accepted after DATA close
	}
	return nil
}

func tlsDialContext(ctx context.Context, dialer *net.Dialer, addr string, tlsCfg *tls.Config) (net.Conn, error) {
	d := &tls.Dialer{NetDialer: dialer, Config: tlsCfg}
	return d.DialContext(ctx, "tcp", addr)
}

func authenticateSMTP(client *smtp.Client, host, username, password string) error {
	ok, mechs := client.Extension("AUTH")
	if !ok {
		return errors.New("SMTP 服务器未广告 AUTH 支持")
	}
	if strings.Contains(mechs, "PLAIN") {
		auth := smtp.PlainAuth("", username, password, host)
		if err := client.Auth(auth); err == nil {
			return nil
		} else if !strings.Contains(mechs, "LOGIN") {
			return fmt.Errorf("SMTP 认证失败：%w", err)
		}
	}
	if strings.Contains(mechs, "LOGIN") {
		if err := client.Auth(&loginAuth{username: username, password: password}); err != nil {
			return fmt.Errorf("SMTP LOGIN 认证失败：%w", err)
		}
		return nil
	}
	return fmt.Errorf("SMTP AUTH 机制不受支持：%s", mechs)
}

type loginAuth struct {
	username string
	password string
}

func (a *loginAuth) Start(_ *smtp.ServerInfo) (string, []byte, error) {
	return "LOGIN", nil, nil
}

func (a *loginAuth) Next(fromServer []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	prompt := strings.ToLower(strings.TrimSpace(string(fromServer)))
	if strings.Contains(prompt, "username") || strings.Contains(prompt, "user") {
		return []byte(a.username), nil
	}
	if strings.Contains(prompt, "password") || strings.Contains(prompt, "pass") {
		return []byte(a.password), nil
	}
	return nil, fmt.Errorf("未知的 LOGIN 认证提示：%q", string(fromServer))
}

func buildMIMEMessage(fromHeader, toHeader, subject, body string) []byte {
	encSubject := "=?UTF-8?B?" + base64.StdEncoding.EncodeToString([]byte(sanitizeHeaderValue(subject))) + "?="
	encodedBody := wrapBase64(base64.StdEncoding.EncodeToString([]byte(strings.ReplaceAll(body, "\r\n", "\n"))))
	headers := []string{
		"From: " + sanitizeHeaderValue(fromHeader),
		"To: " + sanitizeHeaderValue(toHeader),
		"Subject: " + encSubject,
		"Date: " + time.Now().UTC().Format(time.RFC1123Z),
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Transfer-Encoding: base64",
		"",
		encodedBody,
	}
	return []byte(strings.Join(headers, "\r\n"))
}

func wrapBase64(s string) string {
	if len(s) <= 76 {
		return s + "\r\n"
	}
	var b strings.Builder
	for i := 0; i < len(s); i += 76 {
		end := i + 76
		if end > len(s) {
			end = len(s)
		}
		b.WriteString(s[i:end])
		b.WriteString("\r\n")
	}
	return b.String()
}
