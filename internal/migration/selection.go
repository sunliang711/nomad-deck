package migration

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"slices"
	"strings"

	"nomad-deck/internal/db"
)

const (
	SelectJobs     = "nomad_jobs"
	SelectKV       = "vault_kv"
	SelectConsulKV = "consul_kv"
	SelectRoles    = "vault_jwt_roles"
	SelectSafeKeep = "safekeep_config"
	SelectSMTP     = "smtp_config"
	workloadsEntry = "workloads.json"
)

// Selection describes the exact data to include in a portable bundle.
type Selection struct {
	Items []string `json:"items"`
	// Older scheduled jobs may still send source filters. Full exports use Items only.
	WorkloadScope
	Paths []string `json:"paths,omitempty"`
}

var selectableTables = map[string][]string{
	"system_settings": {"system_settings"},
	SelectSafeKeep:    {"system_settings"},
	SelectSMTP:        {"system_settings"},
	"infrastructure":  {"ssh_keys", "nodes", "clusters", "cluster_nodes", "vault_secrets_custody", "vault_unseal_key_generations", "consul_cluster_secrets", "consul_node_tokens", "cluster_integrations", "integration_roles", "job_dependencies"},
	"job_templates":   {"job_templates"},
	"job_revisions":   {"job_revisions"},
	"cron_jobs":       {"cron_jobs"},
	"admins":          {"admins"},
	"audit_logs":      {"audit_logs"},
	"operation_tasks": {"operation_tasks", "operation_task_steps"},
	"cron_job_runs":   {"cron_job_runs"},
}

// hasFullSystemSettings reports whether all non-local system_settings rows are included.
func hasFullSystemSettings(items []string) bool {
	return items == nil || slices.Contains(items, "system_settings")
}

// settingAllowed reports whether a system_settings key may be exported/imported for items.
func settingAllowed(items []string, key string) bool {
	if localSetting(key) {
		return false
	}
	if hasFullSystemSettings(items) {
		return true
	}
	if safeKeepSetting(key) && slices.Contains(items, SelectSafeKeep) {
		return true
	}
	if smtpSetting(key) && slices.Contains(items, SelectSMTP) {
		return true
	}
	return false
}

// settingSQLFilter returns the WHERE clause matching allowed system_settings rows.
func settingSQLFilter(items []string) string {
	if hasFullSystemSettings(items) {
		return localSettingFilter
	}
	var subs []string
	if slices.Contains(items, SelectSafeKeep) {
		subs = append(subs, safeKeepSettingFilter)
	}
	if slices.Contains(items, SelectSMTP) {
		subs = append(subs, smtpSettingFilter)
	}
	if len(subs) == 0 {
		return localSettingFilter + ` AND 1 = 0`
	}
	return localSettingFilter + ` AND (` + strings.Join(subs, ` OR `) + `)`
}

// has reports whether the requested category is selected.
func (s Selection) has(item string) bool { return slices.Contains(s.Items, item) }

// HasWorkloads reports whether live Nomad, Vault or Consul data is included.
func (s Selection) HasWorkloads() bool {
	return s.has(SelectJobs) || s.has(SelectKV) || s.has(SelectConsulKV) || s.has(SelectRoles)
}

// selectedTables resolves explicit selections without implicitly adding tables.
func selectedTables(items []string) ([]string, error) {
	if len(items) == 0 {
		return nil, badRequest("至少选择一项导出数据")
	}
	want := map[string]bool{}
	for _, item := range items {
		switch item {
		case SelectJobs, SelectKV, SelectConsulKV, SelectRoles:
			continue
		}
		tables, ok := selectableTables[item]
		if !ok {
			return nil, badRequest("不支持的导出数据选项：%s", item)
		}
		for _, table := range tables {
			want[table] = true
		}
	}
	out := []string{}
	for _, table := range insertOrder {
		if want[table] {
			out = append(out, table)
		}
	}
	return out, nil
}

// ValidateSelection checks selection and scope without reading external data.
func (s *Service) ValidateSelection(ctx context.Context, selection *Selection) error {
	if selection == nil {
		return badRequest("至少选择一项导出数据")
	}
	if _, err := selectedTables(selection.Items); err != nil {
		return err
	}
	if selection.HasWorkloads() && s.Workloads == nil {
		return badRequest("工作负载迁移服务不可用")
	}
	return nil
}

// resolveWorkloadScope allows a standalone cluster when only its data is selected.
func (s *Workloads) resolveWorkloadScope(ctx context.Context, scope WorkloadScope, withJobs, withKV, withRoles bool) (*db.Integration, error) {
	if scope.IntegrationID != "" || withRoles || withJobs && withKV {
		return s.workloadIntegration(ctx, scope.IntegrationID)
	}
	if withJobs {
		cluster, err := db.GetCluster(ctx, s.DB.Reader, scope.NomadClusterID)
		if err != nil || cluster.Type != "nomad" {
			return nil, badRequest("请选择 Nomad 集群")
		}
		return &db.Integration{SourceClusterID: cluster.ID}, nil
	}
	if scope.ConsulClusterID != "" {
		cluster, err := db.GetCluster(ctx, s.DB.Reader, scope.ConsulClusterID)
		if err != nil || cluster.Type != "consul" {
			return nil, badRequest("请选择 Consul 集群")
		}
		return &db.Integration{TargetClusterID: cluster.ID}, nil
	}
	if withKV {
		cluster, err := db.GetCluster(ctx, s.DB.Reader, scope.VaultClusterID)
		if err != nil || cluster.Type != "vault" {
			return nil, badRequest("请选择 Vault 集群")
		}
		return &db.Integration{TargetClusterID: cluster.ID}, nil
	}
	return nil, badRequest("请选择迁移目标")
}

// ReadWorkloadBundle extracts the workload payload from the uploaded bundle.
func ReadWorkloadBundle(src io.ReadCloser, passphrase string) ([]byte, error) {
	var data []byte
	var selection Selection
	_, err := read(src, passphrase, Visitor{
		Manifest: func(m *Manifest) error { selection.Items = m.SelectedItems; return nil },
		Workloads: func(r io.Reader) error {
			var err error
			data, err = io.ReadAll(r)
			if err != nil {
				return err
			}
			_, err = decodeWorkloadEntry(bytes.NewReader(data), selection)
			return err
		},
	})
	if err != nil {
		return nil, badRequest("无法读取迁移包：%v", err)
	}
	if data == nil {
		return nil, badRequest("迁移包未包含工作负载数据")
	}
	return data, nil
}

// decodeWorkloadEntry checks that an entry contains only its declared categories.
func decodeWorkloadEntry(r io.Reader, selection Selection) (*workloadArchive, error) {
	a, err := decodeWorkload(r)
	if err != nil {
		return nil, err
	}
	entries := []*workloadArchive{a}
	for i := range a.Sources {
		entries = append(entries, &a.Sources[i].Workload)
	}
	for _, entry := range entries {
		if !selection.has(SelectJobs) && len(entry.Jobs) > 0 ||
			!selection.has(SelectKV) && len(entry.Secrets) > 0 ||
			!selection.has(SelectConsulKV) && len(entry.ConsulSecrets) > 0 ||
			!selection.has(SelectRoles) && (len(entry.AuthMounts) > 0 || len(entry.Roles) > 0 || len(entry.Policies) > 0) ||
			len(entry.Records.Accounts) > 0 || entry.Records.History != nil {
			return nil, badRequest("迁移包包含未声明的工作负载数据")
		}
	}
	return a, nil
}

// marshalSelectedWorkloads prepares the live-resource entry before streaming.
func (s *Service) marshalSelectedWorkloads(ctx context.Context, selection Selection) ([]byte, error) {
	a, err := s.Workloads.collectAllWorkloads(ctx, selection)
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(a)
	if len(data) > MaxWorkloadBundle-(1<<20) {
		return nil, badRequest("工作负载数据超过迁移包大小上限")
	}
	return data, err
}
