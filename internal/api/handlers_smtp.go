package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/notify"
)

type smtpView struct {
	Enabled       bool               `json:"enabled"`
	Host          string             `json:"host"`
	Port          int                `json:"port"`
	TLSMode       string             `json:"tls_mode"`
	Username      string             `json:"username"`
	PasswordSet   bool               `json:"password_set"`
	From          string             `json:"from"`
	To            []string           `json:"to"`
	SubjectPrefix string             `json:"subject_prefix"`
	SkipTLSVerify bool               `json:"skip_tls_verify"`
	Rules         notify.NotifyRules `json:"rules"`
}

type smtpInput struct {
	Enabled       *bool               `json:"enabled"`
	Host          *string             `json:"host"`
	Port          *int                `json:"port"`
	TLSMode       *string             `json:"tls_mode"`
	Username      *string             `json:"username"`
	Password      *string             `json:"password"`
	ClearPassword bool                `json:"clear_password"`
	From          *string             `json:"from"`
	To            *[]string           `json:"to"`
	SubjectPrefix *string             `json:"subject_prefix"`
	SkipTLSVerify *bool               `json:"skip_tls_verify"`
	Rules         *notify.NotifyRules `json:"rules"`
}

func isPlaceholderPassword(s string) bool {
	return s == "*****" || s == "••••••"
}

func (a *API) ensureNotifyManager(w http.ResponseWriter) bool {
	if a.Notify == nil {
		writeError(w, http.StatusServiceUnavailable, "notify_unavailable", "邮件通知模块未初始化")
		return false
	}
	return true
}

func (a *API) getSMTP(w http.ResponseWriter, r *http.Request) {
	if !a.ensureNotifyManager(w) {
		return
	}
	cfg, pwSet, err := a.Notify.Load(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	view := smtpView{
		Enabled:       cfg.Enabled,
		Host:          cfg.Host,
		Port:          cfg.Port,
		TLSMode:       cfg.TLSMode,
		Username:      cfg.Username,
		PasswordSet:   pwSet,
		From:          cfg.From,
		To:            cfg.To,
		SubjectPrefix: cfg.SubjectPrefix,
		SkipTLSVerify: cfg.SkipTLSVerify,
		Rules:         cfg.Rules,
	}
	if view.To == nil {
		view.To = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"smtp": view})
}

func mergeSMTPInput(base notify.SMTPConfig, pwSet bool, in smtpInput) (notify.SMTPConfig, *string, bool) {
	next := base.Clone()
	if in.Enabled != nil {
		next.Enabled = *in.Enabled
	}
	if in.Host != nil {
		next.Host = *in.Host
	}
	if in.Port != nil {
		next.Port = *in.Port
	}
	if in.TLSMode != nil {
		next.TLSMode = *in.TLSMode
	}
	if in.Username != nil {
		next.Username = *in.Username
	}
	if in.From != nil {
		next.From = *in.From
	}
	if in.To != nil {
		next.To = append([]string(nil), (*in.To)...)
	}
	if in.SubjectPrefix != nil {
		next.SubjectPrefix = *in.SubjectPrefix
	}
	if in.SkipTLSVerify != nil {
		next.SkipTLSVerify = *in.SkipTLSVerify
	}
	if in.Rules != nil {
		next.Rules = in.Rules.Normalize()
	}

	var pwUpdate *string
	clearPW := in.ClearPassword
	if clearPW {
		next.Password = ""
	} else if in.Password != nil && *in.Password != "" && !isPlaceholderPassword(*in.Password) {
		v := *in.Password
		pwUpdate = &v
		next.Password = v
	} else if !pwSet {
		next.Password = ""
	}
	return next.WithDefaults(), pwUpdate, clearPW
}

func (a *API) putSMTP(w http.ResponseWriter, r *http.Request) {
	if !a.ensureNotifyManager(w) {
		return
	}
	var in smtpInput
	if !decodeJSON(w, r, &in) {
		return
	}
	cur, pwSet, err := a.Notify.Load(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	next, pwUpdate, clearPW := mergeSMTPInput(cur, pwSet, in)
	if err := next.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", err.Error())
		return
	}
	err = a.DB.WithTx(r.Context(), func(tx *sql.Tx) error {
		if err := a.Notify.Save(r.Context(), tx, next, pwUpdate, clearPW); err != nil {
			return err
		}
		return a.Auth.Audit.Record(r.Context(), tx, audit.Event{
			Actor:        a.actor(r),
			Action:       "settings.smtp_update",
			ResourceType: "settings",
			ResourceName: "smtp",
			Summary: map[string]any{
				"enabled":          next.Enabled,
				"host":             next.Host,
				"port":             next.Port,
				"tls_mode":         next.TLSMode,
				"to_count":         len(next.To),
				"password_changed": pwUpdate != nil || clearPW,
			},
		})
	})
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	a.getSMTP(w, r)
}

func (a *API) testSMTP(w http.ResponseWriter, r *http.Request) {
	if !a.ensureNotifyManager(w) {
		return
	}
	cur, pwSet, err := a.Notify.Load(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	var in smtpInput
	if r.Body != nil {
		if err := decodeOptionalJSON(w, r, &in); err != nil {
			if !errors.Is(err, io.EOF) {
				return
			}
		}
	}
	cfg, _, clearPW := mergeSMTPInput(cur, pwSet, in)
	if clearPW {
		cfg.Password = ""
	}
	cfg.Enabled = true
	if err := cfg.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_argument", err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	body := fmt.Sprintf("这是来自 NomadDeck 的 SMTP 邮件通知测试邮件。\n\n发送时间：%s\nSMTP 服务器：%s:%d (%s)\n发件人：%s\n",
		time.Now().Format(time.RFC3339), cfg.Host, cfg.Port, strings.ToUpper(cfg.TLSMode), cfg.From)
	sendErr := notify.Send(ctx, cfg, "SMTP 邮件通知测试", body)
	_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{
		Actor:        a.actor(r),
		Action:       "settings.smtp_test",
		ResourceType: "settings",
		ResourceName: "smtp",
		Summary: map[string]any{
			"host": cfg.Host,
			"port": cfg.Port,
			"to":   cfg.To,
		},
		Err: sendErr,
	})
	if sendErr != nil {
		writeError(w, http.StatusBadGateway, "smtp_test_failed", "测试邮件发送失败："+sendErr.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"to":      cfg.To,
		"message": fmt.Sprintf("测试邮件已发送至 %s", strings.Join(cfg.To, ", ")),
	})
}

func (a *API) revealSMTPPassword(w http.ResponseWriter, r *http.Request) {
	if !a.ensureNotifyManager(w) {
		return
	}
	pw, err := a.Notify.RevealPassword(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	_ = a.Auth.Audit.Record(r.Context(), nil, audit.Event{
		Actor:        a.actor(r),
		Action:       "settings.smtp_password_reveal",
		ResourceType: "settings",
		ResourceName: "smtp",
	})
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"password": pw})
}

func decodeOptionalJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	if r.ContentLength == 0 {
		return io.EOF
	}
	if !decodeJSON(w, r, dst) {
		return errors.New("bad json")
	}
	return nil
}

// mountSMTP registers the smtp routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountSMTP(session, admin chi.Router) {
	session.Get("/settings/smtp", a.getSMTP)
	admin.Put("/settings/smtp", a.putSMTP)
	admin.Post("/settings/smtp/test", a.testSMTP)
	admin.Post("/settings/smtp/reveal", a.revealSMTPPassword)
}
