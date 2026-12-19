// Package notify implements SMTP email delivery, event notification rules,
// and asynchronous dispatching for NomadDeck control-plane events.
package notify

import (
	"encoding/json"
	"fmt"
	"strings"
)

// NotifyMode controls when an outcome-based event triggers an email.
type NotifyMode string

const (
	NotifyOff     NotifyMode = "off"
	NotifyFailure NotifyMode = "failure"
	NotifyAlways  NotifyMode = "always"
)

// Event key constants used across dispatchers and rules.
const (
	EventBackupControlPlane = "backup_control_plane"
	EventBackupRaftSnapshot = "backup_raft_snapshot"
	EventMigrationOps       = "migration_ops"
	EventCronHealthAlert    = "cron_health_alert"
	EventJobHealthAlert     = "job_health_alert"
	EventCertExpiryAlert    = "cert_expiry_alert"
	EventDiskSpaceAlert     = "disk_space_alert"
	EventCronFirewallSync   = "cron_firewall_sync"
	EventCronVaultOps       = "cron_vault_ops"
	EventSystemProxyCheck   = "system_proxy_check"
	EventOpsTask            = "ops_task"
	EventDestructiveAction  = "destructive_action"
	EventSecretAccess       = "secret_access"
	EventAdminSecurity      = "admin_security"
	EventSelfUpdate         = "self_update"
)

// ShouldNotify reports whether an operation with the given outcome matches mode.
func (m NotifyMode) ShouldNotify(succeeded bool) bool {
	switch m {
	case NotifyAlways:
		return true
	case NotifyFailure:
		return !succeeded
	default:
		return false
	}
}

// Valid reports whether m is a recognized notification mode.
func (m NotifyMode) Valid() bool {
	return m == NotifyOff || m == NotifyFailure || m == NotifyAlways
}

// NotifyRules selects which NomadDeck events send email alerts.
type NotifyRules struct {
	// Backups & Migration
	BackupControlPlane NotifyMode `json:"backup_control_plane"`
	BackupRaftSnapshot NotifyMode `json:"backup_raft_snapshot"`
	MigrationOps       bool       `json:"migration_ops"`

	// Scheduled Checks & Maintenance
	CronHealthAlert  bool       `json:"cron_health_alert"`
	JobHealthAlert   bool       `json:"job_health_alert"`
	CertExpiryAlert  bool       `json:"cert_expiry_alert"`
	DiskSpaceAlert   bool       `json:"disk_space_alert"`
	SystemProxyCheck bool       `json:"system_proxy_check"`
	CronFirewallSync NotifyMode `json:"cron_firewall_sync"`
	CronVaultOps     NotifyMode `json:"cron_vault_ops"`

	// Async Operation Tasks
	OpsTask NotifyMode `json:"ops_task"`

	// Security & Sensitive Actions
	DestructiveAction bool `json:"destructive_action"`
	SecretAccess      bool `json:"secret_access"`
	AdminSecurity     bool `json:"admin_security"`
	SelfUpdate        bool `json:"self_update"`
}

// DefaultNotifyRules returns recommended default notification settings.
func DefaultNotifyRules() NotifyRules {
	return NotifyRules{
		BackupControlPlane: NotifyFailure,
		BackupRaftSnapshot: NotifyFailure,
		MigrationOps:       true,
		CronHealthAlert:    true,
		JobHealthAlert:     true,
		CertExpiryAlert:    true,
		DiskSpaceAlert:     true,
		CronFirewallSync:   NotifyFailure,
		CronVaultOps:       NotifyFailure,
		SystemProxyCheck:   true,
		OpsTask:            NotifyFailure,
		DestructiveAction:  true,
		SecretAccess:       false,
		AdminSecurity:      true,
		SelfUpdate:         true,
	}
}

func (r NotifyRules) modeFields() []struct {
	name string
	ptr  *NotifyMode
} {
	return []struct {
		name string
		ptr  *NotifyMode
	}{
		{"backup_control_plane", &r.BackupControlPlane},
		{"backup_raft_snapshot", &r.BackupRaftSnapshot},
		{"cron_firewall_sync", &r.CronFirewallSync},
		{"cron_vault_ops", &r.CronVaultOps},
		{"ops_task", &r.OpsTask},
	}
}

// Normalize lowercases and fills empty modes with their defaults.
func (r NotifyRules) Normalize() NotifyRules {
	for _, f := range []struct {
		ptr *NotifyMode
		def NotifyMode
	}{
		{&r.BackupControlPlane, NotifyFailure},
		{&r.BackupRaftSnapshot, NotifyFailure},
		{&r.CronFirewallSync, NotifyFailure},
		{&r.CronVaultOps, NotifyFailure},
		{&r.OpsTask, NotifyFailure},
	} {
		v := NotifyMode(strings.ToLower(strings.TrimSpace(string(*f.ptr))))
		if v == "" {
			v = f.def
		}
		*f.ptr = v
	}
	return r
}

// Validate checks that every NotifyMode field holds a valid value.
func (r NotifyRules) Validate() error {
	norm := r.Normalize()
	for _, f := range norm.modeFields() {
		if !f.ptr.Valid() {
			return fmt.Errorf("无效的通知规则模式 %s=%q", f.name, *f.ptr)
		}
	}
	return nil
}

// UnmarshalJSON accepts both the current boolean system_proxy_check value and
// legacy NotifyMode strings ("off" / "failure" / "always").
func (r *NotifyRules) UnmarshalJSON(data []byte) error {
	type notifyRulesAlias NotifyRules
	var aux struct {
		notifyRulesAlias
		SystemProxyCheck json.RawMessage `json:"system_proxy_check"`
	}
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	*r = NotifyRules(aux.notifyRulesAlias)
	if len(aux.SystemProxyCheck) > 0 && string(aux.SystemProxyCheck) != "null" {
		var b bool
		if err := json.Unmarshal(aux.SystemProxyCheck, &b); err == nil {
			r.SystemProxyCheck = b
			return nil
		}
		var mode string
		if err := json.Unmarshal(aux.SystemProxyCheck, &mode); err == nil {
			r.SystemProxyCheck = strings.ToLower(strings.TrimSpace(mode)) != string(NotifyOff)
			return nil
		}
		return fmt.Errorf("无效的 system_proxy_check 值：%s", string(aux.SystemProxyCheck))
	}
	return nil
}

// ModeFor returns the NotifyMode for outcome-based rules.
func (r NotifyRules) ModeFor(eventKey string) (NotifyMode, bool) {
	switch eventKey {
	case EventBackupControlPlane:
		return r.BackupControlPlane, true
	case EventBackupRaftSnapshot:
		return r.BackupRaftSnapshot, true
	case EventCronFirewallSync:
		return r.CronFirewallSync, true
	case EventCronVaultOps:
		return r.CronVaultOps, true
	case EventOpsTask:
		return r.OpsTask, true
	default:
		return "", false
	}
}

// Allows reports whether eventKey with the given outcome should emit an email.
func (r NotifyRules) Allows(eventKey string, succeeded bool) bool {
	if mode, ok := r.ModeFor(eventKey); ok {
		return mode.ShouldNotify(succeeded)
	}
	switch eventKey {
	case EventMigrationOps:
		return r.MigrationOps
	case EventCronHealthAlert:
		return r.CronHealthAlert
	case EventJobHealthAlert:
		return r.JobHealthAlert
	case EventCertExpiryAlert:
		return r.CertExpiryAlert
	case EventDiskSpaceAlert:
		return r.DiskSpaceAlert
	case EventSystemProxyCheck:
		return r.SystemProxyCheck
	case EventDestructiveAction:
		return r.DestructiveAction
	case EventSecretAccess:
		return r.SecretAccess
	case EventAdminSecurity:
		return r.AdminSecurity
	case EventSelfUpdate:
		return r.SelfUpdate
	default:
		return false
	}
}
