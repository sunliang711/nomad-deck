package db

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Node is a managed Linux host.
type Node struct {
	ID               string
	Name             string
	Host             string
	SSHPort          int
	SSHUser          string
	SSHKeyID         string
	UseSudo          bool
	SudoReady        bool
	SELinuxMode      string
	SwapEnabled      bool
	OSFamily         string
	OSCodename       string
	PackageManager   string
	DockerMode       string
	DockerStatus     string
	DockerVersion    string
	DockerConfigJSON string
	// DockerAppliedHash fingerprints the daemon configuration last applied.
	DockerAppliedHash  string
	OutboundProxyJSON  string
	PkgProxyJSON       string
	MachineID          string
	AddressAliasesJSON string
	TimeSync           string
	ClockSkewMS        int64
	HostKeyFingerprint string
	OSInfo             string
	Arch               string
	CPUCores           int
	CPUPercent         float64
	MemTotalBytes      int64
	MemUsedBytes       int64
	MemPercent         float64
	DiskMount          string
	DiskTotalBytes     int64
	DiskUsedBytes      int64
	DiskAvailBytes     int64
	DiskPercent        float64
	DiskMountsJSON     string
	ProbeJSON          string
	Status             string
	LastError          string
	LastCheckedAt      time.Time
	LabelsJSON         string
	Notes              string
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

const nodeCols = `id, name, host, ssh_port, ssh_user, ssh_key_id, use_sudo, sudo_ready, selinux_mode, swap_enabled,
	os_family, os_codename, package_manager, docker_mode, docker_status, docker_version, docker_config_json,
	COALESCE(machine_id, ''), address_aliases_json, time_sync, clock_skew_ms, host_key_fingerprint, os_info, arch,
	cpu_cores, cpu_percent, mem_total_bytes, mem_used_bytes, mem_percent,
	disk_mount, disk_total_bytes, disk_used_bytes, disk_avail_bytes, disk_percent, disk_mounts_json,
	probe_json, status, last_error, COALESCE(last_checked_at, ''), labels_json, notes, created_at, updated_at, docker_applied_hash, outbound_proxy_json, pkg_proxy_json`

func scanNode(row interface{ Scan(...any) error }) (*Node, error) {
	var n Node
	var useSudo, sudoReady, swap int
	var checked, created, updated string
	err := row.Scan(&n.ID, &n.Name, &n.Host, &n.SSHPort, &n.SSHUser, &n.SSHKeyID, &useSudo, &sudoReady, &n.SELinuxMode, &swap,
		&n.OSFamily, &n.OSCodename, &n.PackageManager, &n.DockerMode, &n.DockerStatus, &n.DockerVersion, &n.DockerConfigJSON,
		&n.MachineID, &n.AddressAliasesJSON, &n.TimeSync, &n.ClockSkewMS, &n.HostKeyFingerprint, &n.OSInfo, &n.Arch,
		&n.CPUCores, &n.CPUPercent, &n.MemTotalBytes, &n.MemUsedBytes, &n.MemPercent,
		&n.DiskMount, &n.DiskTotalBytes, &n.DiskUsedBytes, &n.DiskAvailBytes, &n.DiskPercent, &n.DiskMountsJSON,
		&n.ProbeJSON, &n.Status, &n.LastError, &checked, &n.LabelsJSON, &n.Notes, &created, &updated, &n.DockerAppliedHash, &n.OutboundProxyJSON, &n.PkgProxyJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	n.UseSudo, n.SudoReady, n.SwapEnabled = useSudo != 0, sudoReady != 0, swap != 0
	n.LastCheckedAt, n.CreatedAt, n.UpdatedAt = ParseTime(checked), ParseTime(created), ParseTime(updated)
	return &n, nil
}

// InsertNode creates a host record.
func InsertNode(ctx context.Context, q Querier, n *Node) error {
	now := FormatTime(n.CreatedAt)
	_, err := q.ExecContext(ctx, `INSERT INTO nodes(id, name, host, ssh_port, ssh_user, ssh_key_id, use_sudo,
		labels_json, notes, outbound_proxy_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		n.ID, n.Name, n.Host, n.SSHPort, n.SSHUser, n.SSHKeyID, boolInt(n.UseSudo), orDefault(n.LabelsJSON, "{}"), n.Notes, orDefault(n.OutboundProxyJSON, "{}"), now, now)
	return mapUnique(err)
}

// GetNode loads a host by ID.
func GetNode(ctx context.Context, q Querier, id string) (*Node, error) {
	return scanNode(q.QueryRowContext(ctx, `SELECT `+nodeCols+` FROM nodes WHERE id = ?`, id))
}

// GetNodeByMachineID loads a host by machine ID.
func GetNodeByMachineID(ctx context.Context, q Querier, machineID string) (*Node, error) {
	return scanNode(q.QueryRowContext(ctx, `SELECT `+nodeCols+` FROM nodes WHERE machine_id = ? LIMIT 1`, machineID))
}

// ListNodesByMachineID returns all hosts sharing the given machine ID.
func ListNodesByMachineID(ctx context.Context, q Querier, machineID string) ([]*Node, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+nodeCols+` FROM nodes WHERE machine_id = ? ORDER BY name`, machineID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Node
	for rows.Next() {
		n, err := scanNode(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// ListNodes returns all hosts ordered by name.
func ListNodes(ctx context.Context, q Querier) ([]*Node, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+nodeCols+` FROM nodes ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Node
	for rows.Next() {
		n, err := scanNode(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// UpdateNodeConnection updates editable connection fields.
func UpdateNodeConnection(ctx context.Context, q Querier, n *Node, now time.Time) error {
	res, err := q.ExecContext(ctx, `UPDATE nodes SET name = ?, host = ?, ssh_port = ?, ssh_user = ?, ssh_key_id = ?,
		use_sudo = ?, labels_json = ?, notes = ?, outbound_proxy_json = ?, updated_at = ? WHERE id = ?`,
		n.Name, n.Host, n.SSHPort, n.SSHUser, n.SSHKeyID, boolInt(n.UseSudo), orDefault(n.LabelsJSON, "{}"), n.Notes,
		orDefault(n.OutboundProxyJSON, "{}"), FormatTime(now), n.ID)
	if err != nil {
		return mapUnique(err)
	}
	return affectedOne(res, nil)
}

// UpdateNodeHostKey stores (or clears) the trusted host key fingerprint.
func UpdateNodeHostKey(ctx context.Context, q Querier, id, fingerprint string, now time.Time) error {
	res, err := q.ExecContext(ctx, `UPDATE nodes SET host_key_fingerprint = ?, updated_at = ? WHERE id = ?`, fingerprint, FormatTime(now), id)
	return affectedOne(res, err)
}

// UpdateNodeProbe stores probe results.
func UpdateNodeProbe(ctx context.Context, q Querier, n *Node, now time.Time) error {
	var mid any
	if n.MachineID != "" {
		mid = n.MachineID
	}
	res, err := q.ExecContext(ctx, `UPDATE nodes SET sudo_ready = ?, selinux_mode = ?, swap_enabled = ?, os_family = ?,
		os_codename = ?, package_manager = ?, docker_mode = ?, docker_status = ?, docker_version = ?, machine_id = ?,
		time_sync = ?, clock_skew_ms = ?, os_info = ?, arch = ?, cpu_cores = ?, cpu_percent = ?, mem_total_bytes = ?,
		mem_used_bytes = ?, mem_percent = ?, disk_mount = ?, disk_total_bytes = ?, disk_used_bytes = ?,
		disk_avail_bytes = ?, disk_percent = ?, disk_mounts_json = ?, probe_json = ?, status = ?, last_error = '', last_checked_at = ?,
		updated_at = ? WHERE id = ?`,
		boolInt(n.SudoReady), n.SELinuxMode, boolInt(n.SwapEnabled), n.OSFamily, n.OSCodename, n.PackageManager,
		n.DockerMode, n.DockerStatus, n.DockerVersion, mid, n.TimeSync, n.ClockSkewMS, n.OSInfo, n.Arch,
		n.CPUCores, n.CPUPercent, n.MemTotalBytes, n.MemUsedBytes, n.MemPercent,
		orDefault(n.DiskMount, "/"), n.DiskTotalBytes, n.DiskUsedBytes, n.DiskAvailBytes, n.DiskPercent, orDefault(n.DiskMountsJSON, "[]"),
		n.ProbeJSON, n.Status, FormatTime(now), FormatTime(now), n.ID)
	if err != nil {
		return mapUnique(err)
	}
	return affectedOne(res, nil)
}

// UpdateNodeStatus records reachability.
func UpdateNodeStatus(ctx context.Context, q Querier, id, status string, now time.Time) error {
	return UpdateNodeStatusWithError(ctx, q, id, status, "", now)
}

// UpdateNodeStatusWithError records reachability and optional probe error detail.
func UpdateNodeStatusWithError(ctx context.Context, q Querier, id, status, lastError string, now time.Time) error {
	if status == "online" {
		lastError = ""
	}
	_, err := q.ExecContext(ctx, `UPDATE nodes SET status = ?, last_error = ?, last_checked_at = ?, updated_at = ? WHERE id = ?`,
		status, lastError, FormatTime(now), FormatTime(now), id)
	return err
}

// NodeMetricsUpdate holds live CPU, memory, and disk utilization metrics to persist.
type NodeMetricsUpdate struct {
	CPUCores       int
	CPUPercent     float64
	MemTotalBytes  int64
	MemUsedBytes   int64
	MemPercent     float64
	DiskMount      string
	DiskTotalBytes int64
	DiskUsedBytes  int64
	DiskAvailBytes int64
	DiskPercent    float64
	DiskMountsJSON string
}

// UpdateNodeMetrics records reachability and latest CPU, memory, and disk utilization.
func UpdateNodeMetrics(ctx context.Context, q Querier, id, status string, m NodeMetricsUpdate, now time.Time) error {
	_, err := q.ExecContext(ctx, `UPDATE nodes SET status = ?, last_error = CASE WHEN ? = 'online' THEN '' ELSE last_error END, cpu_cores = ?, cpu_percent = ?, mem_total_bytes = ?, mem_used_bytes = ?, mem_percent = ?,
		disk_mount = ?, disk_total_bytes = ?, disk_used_bytes = ?, disk_avail_bytes = ?, disk_percent = ?, disk_mounts_json = ?,
		last_checked_at = ?, updated_at = ? WHERE id = ?`,
		status, status, m.CPUCores, m.CPUPercent, m.MemTotalBytes, m.MemUsedBytes, m.MemPercent,
		orDefault(m.DiskMount, "/"), m.DiskTotalBytes, m.DiskUsedBytes, m.DiskAvailBytes, m.DiskPercent, orDefault(m.DiskMountsJSON, "[]"),
		FormatTime(now), FormatTime(now), id)
	return err
}

// UpdateNodeAliases replaces the address alias list.
func UpdateNodeAliases(ctx context.Context, q Querier, id, aliasesJSON string, now time.Time) error {
	res, err := q.ExecContext(ctx, `UPDATE nodes SET address_aliases_json = ?, updated_at = ? WHERE id = ?`, aliasesJSON, FormatTime(now), id)
	return affectedOne(res, err)
}

// DeleteNode removes a host record.
func DeleteNode(ctx context.Context, q Querier, id string) error {
	res, err := q.ExecContext(ctx, `DELETE FROM nodes WHERE id = ?`, id)
	return affectedOne(res, err)
}

// CountNodesUsingKey returns hosts referencing an SSH key.
func CountNodesUsingKey(ctx context.Context, q Querier, keyID string) (int, error) {
	var n int
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM nodes WHERE ssh_key_id = ?`, keyID).Scan(&n)
	return n, err
}

// ErrUnique is returned when a UNIQUE constraint fails.
var ErrUnique = errors.New("unique constraint violated")

func mapUnique(err error) error {
	if err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed") {
		return errors.Join(ErrUnique, err)
	}
	return err
}

func orDefault(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// UpdateNodeProxies stores a host's default outbound proxy and package
// manager proxy.
func UpdateNodeProxies(ctx context.Context, q Querier, id, outboundJSON, pkgJSON string, now time.Time) error {
	res, err := q.ExecContext(ctx, `UPDATE nodes SET outbound_proxy_json = ?, pkg_proxy_json = ?, updated_at = ? WHERE id = ?`,
		orDefault(outboundJSON, "{}"), orDefault(pkgJSON, "{}"), FormatTime(now), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// UpdateNodeDocker stores the Docker Engine state and host-level settings.
func UpdateNodeDocker(ctx context.Context, q Querier, id, mode, status, version, configJSON string, now time.Time) error {
	_, err := q.ExecContext(ctx, `UPDATE nodes SET docker_mode = ?, docker_status = ?, docker_version = ?, docker_config_json = ?,
		updated_at = ? WHERE id = ?`, mode, status, version, orDefault(configJSON, "{}"), FormatTime(now), id)
	return err
}

// NomadClusterOfNode returns the Nomad cluster a host belongs to ("" if none).
func NomadClusterOfNode(ctx context.Context, q Querier, nodeID string) (string, error) {
	var id string
	err := q.QueryRowContext(ctx, `SELECT cluster_id FROM cluster_nodes WHERE node_id = ? AND cluster_type = 'nomad'`, nodeID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// SetNodeDockerApplied records the fingerprint of the Docker daemon
// configuration that was just applied to a host.
func SetNodeDockerApplied(ctx context.Context, q Querier, id, hash string) error {
	_, err := q.ExecContext(ctx, `UPDATE nodes SET docker_applied_hash = ? WHERE id = ?`, hash, id)
	return err
}
