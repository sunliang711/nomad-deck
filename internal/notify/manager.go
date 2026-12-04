package notify

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
)

const (
	// SettingSMTPConfig stores the non-secret SMTP settings and notification rules JSON.
	SettingSMTPConfig = "smtp.config"
	// SettingSMTPPassword stores the master-key encrypted SMTP password in system_settings.
	SettingSMTPPassword = "smtp.password"
)

// Manager loads and persists encrypted SMTP notification settings.
type Manager struct {
	DB   *db.DB
	Keys *crypto.Keyring
}

// Load returns the stored SMTP configuration (decrypted password populated)
// along with whether a non-empty stored password exists.
func (m *Manager) Load(ctx context.Context) (SMTPConfig, bool, error) {
	cfg := DefaultSMTPConfig()
	if m == nil || m.DB == nil {
		return cfg, false, nil
	}
	raw, _, err := db.GetSetting(ctx, m.DB.Reader, SettingSMTPConfig)
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		return cfg, false, err
	}
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
			return cfg, false, err
		}
	}
	cfg = cfg.WithDefaults()

	pw, set, err := m.loadPassword(ctx)
	if err != nil {
		return cfg, set, err
	}
	cfg.Password = pw
	return cfg, set, nil
}

// RevealPassword returns the stored plaintext SMTP password, or empty if unset.
func (m *Manager) RevealPassword(ctx context.Context) (string, error) {
	pw, _, err := m.loadPassword(ctx)
	return pw, err
}

func (m *Manager) loadPassword(ctx context.Context) (string, bool, error) {
	if m == nil || m.DB == nil {
		return "", false, nil
	}
	encPW, _, err := db.GetSetting(ctx, m.DB.Reader, SettingSMTPPassword)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return "", false, nil
		}
		return "", false, err
	}
	if encPW == "" {
		return "", false, nil
	}
	if m.Keys == nil {
		return "", true, errors.New("密钥环未初始化，无法解密 SMTP 密码")
	}
	pt, err := m.Keys.DecryptString(encPW, db.SettingAAD(SettingSMTPPassword))
	if err != nil {
		return "", true, err
	}
	return pt, true, nil
}

// Save stores the SMTP config and updates, clears, or preserves the password
// inside the provided database transaction.
func (m *Manager) Save(ctx context.Context, tx *sql.Tx, cfg SMTPConfig, passwordUpdate *string, clearPassword bool) error {
	if m == nil || m.DB == nil {
		return errors.New("notify manager 未初始化")
	}
	clean := cfg.WithDefaults()
	clean.Password = ""
	now := m.DB.NowString()
	if err := db.PutSettingJSON(ctx, tx, SettingSMTPConfig, clean, now); err != nil {
		return err
	}
	if clearPassword {
		return db.PutSetting(ctx, tx, SettingSMTPPassword, "", false, now)
	}
	if passwordUpdate == nil {
		return nil
	}
	if *passwordUpdate == "" {
		return nil
	}
	if m.Keys == nil {
		return errors.New("密钥环未初始化，无法加密 SMTP 密码")
	}
	ct, err := m.Keys.EncryptString(*passwordUpdate, db.SettingAAD(SettingSMTPPassword))
	if err != nil {
		return err
	}
	return db.PutSetting(ctx, tx, SettingSMTPPassword, ct, true, now)
}
