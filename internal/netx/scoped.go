package netx

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"nomad-deck/internal/crypto"
)

// ErrInvalidProxyConfig marks a user-supplied proxy configuration error (HTTP 400).
var ErrInvalidProxyConfig = errors.New("invalid proxy config")

var (
	reNoProxy  = regexp.MustCompile(`^[A-Za-z0-9.*:/\[\]-]{1,253}$`)
	reURLCreds = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)[^/@\s]+@`)
)

// ScopedProxy configures an HTTP(S) proxy override (none, system, or custom)
// at host, cluster, Docker, or Nomad Artifact level.
type ScopedProxy struct {
	Mode              string   `json:"mode"`
	URL               string   `json:"url,omitempty"`
	Username          string   `json:"username,omitempty"`
	NoProxy           []string `json:"no_proxy,omitempty"`
	PasswordEncrypted string   `json:"password_encrypted,omitempty"`
}

// ScopedProxyView is the redacted API view of a ScopedProxy.
type ScopedProxyView struct {
	Mode        string   `json:"mode"`
	URL         string   `json:"url,omitempty"`
	Username    string   `json:"username,omitempty"`
	NoProxy     []string `json:"no_proxy,omitempty"`
	PasswordSet bool     `json:"password_set,omitempty"`
}

// ProxyPatch distinguishes an omitted JSON field from an explicit null or
// proxy object when updating a host.
type ProxyPatch struct {
	Set   bool
	Value *ScopedProxy
}

// UnmarshalJSON records that the field was explicitly present in JSON.
func (p *ProxyPatch) UnmarshalJSON(data []byte) error {
	p.Set = true
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		p.Value = nil
		return nil
	}
	var sp ScopedProxy
	if err := json.Unmarshal(trimmed, &sp); err != nil {
		return err
	}
	p.Value = &sp
	return nil
}

// MarshalJSON serializes the underlying ScopedProxy pointer.
func (p ProxyPatch) MarshalJSON() ([]byte, error) {
	return json.Marshal(p.Value)
}

func invalidProxy(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalidProxyConfig}, args...)...)
}

// ParseScopedProxyJSON parses a stored ScopedProxy JSON blob, returning nil when
// empty, invalid, or inheriting.
func ParseScopedProxyJSON(raw string) *ScopedProxy {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "{}" || raw == "null" {
		return nil
	}
	var p ScopedProxy
	if json.Unmarshal([]byte(raw), &p) != nil {
		return nil
	}
	return NormalizeProxyMode(&p)
}

// ViewOfScopedProxy returns a redacted API view of p (nil when p is nil).
func ViewOfScopedProxy(p *ScopedProxy) *ScopedProxyView {
	if p == nil {
		return nil
	}
	return &ScopedProxyView{
		Mode:        p.Mode,
		URL:         p.URL,
		Username:    p.Username,
		NoProxy:     p.NoProxy,
		PasswordSet: p.PasswordEncrypted != "",
	}
}

// NormalizeProxyMode trims fields and turns empty/"inherit" modes into nil.
func NormalizeProxyMode(p *ScopedProxy) *ScopedProxy {
	if p == nil {
		return nil
	}
	mode := strings.TrimSpace(p.Mode)
	if mode == "" || mode == "inherit" {
		return nil
	}
	cp := *p
	cp.Mode = mode
	cp.URL = strings.TrimSpace(cp.URL)
	cp.Username = strings.TrimSpace(cp.Username)
	return &cp
}

// ValidateProxySetting validates a normalized ScopedProxy.
func ValidateProxySetting(p *ScopedProxy, label string) error {
	if p == nil {
		return nil
	}
	switch p.Mode {
	case "none", "system":
	case "custom":
		u, err := url.Parse(p.URL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.Path != "" && u.Path != "/" {
			return invalidProxy("%s地址需为 http(s)://主机:端口，认证信息单独填写", label)
		}
	default:
		return invalidProxy("%s模式需为 none、system 或 custom", label)
	}
	for _, h := range p.NoProxy {
		if !reNoProxy.MatchString(h) {
			return invalidProxy("no-proxy 条目 %q 不合法", h)
		}
	}
	return nil
}

// ApplyProxyPassword updates or preserves PasswordEncrypted when saving a
// ScopedProxy.
func ApplyProxyPassword(p **ScopedProxy, old *ScopedProxy, pass *string, aad string, keys *crypto.Keyring) error {
	if *p == nil || (*p).Mode != "custom" {
		if *p != nil {
			(*p).PasswordEncrypted = ""
			(*p).Username = ""
		}
		return nil
	}
	(*p).PasswordEncrypted = ""
	if (*p).Username == "" {
		return nil
	}
	if pass != nil {
		if *pass != "" {
			enc, err := keys.EncryptString(*pass, aad)
			if err != nil {
				return err
			}
			(*p).PasswordEncrypted = enc
		}
		return nil
	}
	if old != nil && old.Mode == "custom" {
		(*p).PasswordEncrypted = old.PasswordEncrypted
	}
	return nil
}

// ResolveScopedProxyURL resolves a ScopedProxy to an HTTP(S) proxy URL (empty
// for direct) and any extra no_proxy entries.
func ResolveScopedProxyURL(ctx context.Context, proxyMgr *Manager, keys *crypto.Keyring, p *ScopedProxy, settingKey, aad, label string) (string, []string, error) {
	mode := ""
	var noProxy []string
	if p != nil {
		mode = p.Mode
		noProxy = p.NoProxy
	}
	if mode == "none" {
		return "", nil, nil
	}
	if mode == "" {
		if proxyMgr == nil || settingKey == "" || !proxyMgr.UseByDefault(ctx, settingKey) {
			return "", nil, nil
		}
		mode = "system"
	}
	if mode == "system" {
		if proxyMgr == nil {
			return "", nil, invalidProxy("%s选择了沿用系统代理，但尚未配置系统代理", label)
		}
		cfg, pass, err := proxyMgr.Load(ctx)
		if err != nil {
			return "", nil, err
		}
		if cfg == nil || cfg.Host == "" {
			return "", nil, invalidProxy("%s选择了沿用系统代理，但尚未配置系统代理", label)
		}
		if cfg.Type == "socks5" {
			return "", nil, invalidProxy("系统代理为 SOCKS5，%s需要 HTTP(S) 代理", label)
		}
		merged := make([]string, 0, len(cfg.NoProxy)+len(noProxy))
		merged = append(merged, cfg.NoProxy...)
		merged = append(merged, noProxy...)
		return cfg.URL(pass).String(), merged, nil
	}
	u, err := url.Parse(p.URL)
	if err != nil {
		return "", nil, err
	}
	if p.Username != "" {
		pass := ""
		if p.PasswordEncrypted != "" {
			if pass, err = keys.DecryptString(p.PasswordEncrypted, aad); err != nil {
				return "", nil, err
			}
		}
		u.User = url.UserPassword(p.Username, pass)
	}
	return strings.TrimRight(u.String(), "/"), p.NoProxy, nil
}

// RedactProxyURL removes user credentials from a proxy URL for safe logging.
func RedactProxyURL(raw string) string {
	return reURLCreds.ReplaceAllString(raw, "$1")
}

// ProxyValidationMessage returns the user-facing validation message without the
// sentinel prefix when err wraps ErrInvalidProxyConfig.
func ProxyValidationMessage(err error) (string, bool) {
	if !errors.Is(err, ErrInvalidProxyConfig) {
		return "", false
	}
	msg := strings.TrimPrefix(err.Error(), ErrInvalidProxyConfig.Error()+": ")
	return msg, true
}
