package db

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// NodeFirewall stores a managed host's control-plane firewall policy and sync state.
type NodeFirewall struct {
	NodeID                        string
	InputEnabled                  bool
	ForwardEnabled                bool
	ForwardAllowContainerOutbound bool
	ForwardAllowSameBridge        bool
	Backend                       string
	ActiveBackend                 string
	IPv6Mode                      string
	ICMPv6AcceptRA                bool
	ICMPv6AcceptMLD               bool
	ICMPv6AcceptEcho              bool
	ICMPv6AcceptRedir             bool
	RulesJSON                     string
	ScheduleJSON                  string
	ResolveCacheJSON              string
	AppliedSnapshotJSON           string
	AppliedFingerprint            string
	LastStatus                    string
	LastError                     string
	ConflictDetailsJSON           string
	LastSSHClientIP               string
	LastSyncAt                    time.Time
	LastAppliedAt                 time.Time
	UpdatedAt                     time.Time
}

// Enabled reports whether either INPUT or FORWARD firewall chain is enabled.
func (f *NodeFirewall) Enabled() bool {
	return f != nil && (f.InputEnabled || f.ForwardEnabled)
}

// DefaultNodeFirewall returns an unconfigured disabled firewall record for nodeID.
func DefaultNodeFirewall(nodeID string) *NodeFirewall {
	return &NodeFirewall{
		NodeID:                        nodeID,
		ForwardAllowContainerOutbound: true,
		ForwardAllowSameBridge:        true,
		Backend:                       "auto",
		IPv6Mode:                      "on",
		ICMPv6AcceptRA:                true,
		ICMPv6AcceptMLD:               true,
		ICMPv6AcceptEcho:              false,
		ICMPv6AcceptRedir:             false,
		RulesJSON:                     "[]",
		ScheduleJSON:                  "{}",
		ResolveCacheJSON:              "{}",
		AppliedSnapshotJSON:           "{}",
		LastStatus:                    "disabled",
		ConflictDetailsJSON:           "[]",
	}
}

const nodeFirewallCols = `node_id, input_enabled, forward_enabled, forward_allow_container_outbound, forward_allow_same_bridge, backend, active_backend,
	ipv6_mode, icmpv6_accept_ra, icmpv6_accept_mld, icmpv6_accept_echo, icmpv6_accept_redirect,
	rules_json, schedule_json, resolve_cache_json, applied_snapshot_json, applied_fingerprint,
	last_status, last_error, conflict_details_json, last_ssh_client_ip,
	COALESCE(last_sync_at, ''), COALESCE(last_applied_at, ''), updated_at`

func scanNodeFirewall(row interface{ Scan(...any) error }) (*NodeFirewall, error) {
	var f NodeFirewall
	var inEn, fwdEn, fwdContainerOut, fwdSameBridge, ra, mld, echo, redir int
	var lastSync, lastApplied, updated string
	err := row.Scan(
		&f.NodeID, &inEn, &fwdEn, &fwdContainerOut, &fwdSameBridge, &f.Backend, &f.ActiveBackend,
		&f.IPv6Mode, &ra, &mld, &echo, &redir,
		&f.RulesJSON, &f.ScheduleJSON, &f.ResolveCacheJSON, &f.AppliedSnapshotJSON, &f.AppliedFingerprint,
		&f.LastStatus, &f.LastError, &f.ConflictDetailsJSON, &f.LastSSHClientIP,
		&lastSync, &lastApplied, &updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	f.InputEnabled = inEn != 0
	f.ForwardEnabled = fwdEn != 0
	f.ForwardAllowContainerOutbound = fwdContainerOut != 0
	f.ForwardAllowSameBridge = fwdSameBridge != 0
	f.ICMPv6AcceptRA = ra != 0
	f.ICMPv6AcceptMLD = mld != 0
	f.ICMPv6AcceptEcho = echo != 0
	f.ICMPv6AcceptRedir = redir != 0
	f.LastSyncAt = ParseTime(lastSync)
	f.LastAppliedAt = ParseTime(lastApplied)
	f.UpdatedAt = ParseTime(updated)
	return &f, nil
}

// GetNodeFirewall loads a node's firewall config. Returns ErrNotFound if not configured yet.
func GetNodeFirewall(ctx context.Context, q Querier, nodeID string) (*NodeFirewall, error) {
	return scanNodeFirewall(q.QueryRowContext(ctx, `SELECT `+nodeFirewallCols+` FROM node_firewalls WHERE node_id = ?`, nodeID))
}

// UpsertNodeFirewall inserts or updates a node's firewall record.
func UpsertNodeFirewall(ctx context.Context, q Querier, f *NodeFirewall) error {
	var lastSync, lastApplied any
	if !f.LastSyncAt.IsZero() {
		lastSync = FormatTime(f.LastSyncAt)
	}
	if !f.LastAppliedAt.IsZero() {
		lastApplied = FormatTime(f.LastAppliedAt)
	}
	_, err := q.ExecContext(ctx, `INSERT INTO node_firewalls(
		node_id, input_enabled, forward_enabled, forward_allow_container_outbound, forward_allow_same_bridge, backend, active_backend,
		ipv6_mode, icmpv6_accept_ra, icmpv6_accept_mld, icmpv6_accept_echo, icmpv6_accept_redirect,
		rules_json, schedule_json, resolve_cache_json, applied_snapshot_json, applied_fingerprint,
		last_status, last_error, conflict_details_json, last_ssh_client_ip,
		last_sync_at, last_applied_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	ON CONFLICT(node_id) DO UPDATE SET
		input_enabled = excluded.input_enabled,
		forward_enabled = excluded.forward_enabled,
		forward_allow_container_outbound = excluded.forward_allow_container_outbound,
		forward_allow_same_bridge = excluded.forward_allow_same_bridge,
		backend = excluded.backend,
		active_backend = excluded.active_backend,
		ipv6_mode = excluded.ipv6_mode,
		icmpv6_accept_ra = excluded.icmpv6_accept_ra,
		icmpv6_accept_mld = excluded.icmpv6_accept_mld,
		icmpv6_accept_echo = excluded.icmpv6_accept_echo,
		icmpv6_accept_redirect = excluded.icmpv6_accept_redirect,
		rules_json = excluded.rules_json,
		schedule_json = excluded.schedule_json,
		resolve_cache_json = excluded.resolve_cache_json,
		applied_snapshot_json = excluded.applied_snapshot_json,
		applied_fingerprint = excluded.applied_fingerprint,
		last_status = excluded.last_status,
		last_error = excluded.last_error,
		conflict_details_json = excluded.conflict_details_json,
		last_ssh_client_ip = excluded.last_ssh_client_ip,
		last_sync_at = excluded.last_sync_at,
		last_applied_at = excluded.last_applied_at,
		updated_at = excluded.updated_at`,
		f.NodeID, boolInt(f.InputEnabled), boolInt(f.ForwardEnabled), boolInt(f.ForwardAllowContainerOutbound), boolInt(f.ForwardAllowSameBridge), orDefault(f.Backend, "auto"), f.ActiveBackend,
		orDefault(f.IPv6Mode, "on"), boolInt(f.ICMPv6AcceptRA), boolInt(f.ICMPv6AcceptMLD), boolInt(f.ICMPv6AcceptEcho), boolInt(f.ICMPv6AcceptRedir),
		orDefault(f.RulesJSON, "[]"), orDefault(f.ScheduleJSON, "{}"), orDefault(f.ResolveCacheJSON, "{}"), orDefault(f.AppliedSnapshotJSON, "{}"), f.AppliedFingerprint,
		orDefault(f.LastStatus, "disabled"), f.LastError, orDefault(f.ConflictDetailsJSON, "[]"), f.LastSSHClientIP,
		lastSync, lastApplied, FormatTime(f.UpdatedAt),
	)
	return err
}

// ListEnabledNodeFirewalls returns firewall configs for all nodes with INPUT or FORWARD enabled.
func ListEnabledNodeFirewalls(ctx context.Context, q Querier) ([]*NodeFirewall, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+nodeFirewallCols+` FROM node_firewalls WHERE input_enabled = 1 OR forward_enabled = 1 ORDER BY node_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*NodeFirewall
	for rows.Next() {
		f, err := scanNodeFirewall(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}
