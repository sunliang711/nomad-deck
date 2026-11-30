package migration

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"slices"

	"nomad-deck/internal/db"
)

const (
	SelectJobs     = "nomad_jobs"
	SelectKV       = "vault_kv"
	SelectRoles    = "vault_jwt_roles"
	workloadsEntry = "workloads.json"
)

// Selection describes the exact data to include in a portable bundle.
type Selection struct {
	Items []string `json:"items"`
	WorkloadScope
	Paths []string `json:"paths,omitempty"`
}

var selectableTables = map[string][]string{
	"system_settings": {"system_settings"},
	"infrastructure":  {"ssh_keys", "nodes", "clusters", "cluster_nodes", "vault_secrets_custody", "vault_unseal_key_generations", "cluster_integrations", "integration_roles"},
	"job_templates":   {"job_templates"},
	"job_revisions":   {"job_revisions"},
	"cron_jobs":       {"cron_jobs"},
	"admins":          {"admins"},
	"audit_logs":      {"audit_logs"},
	"operation_tasks": {"operation_tasks", "operation_task_steps"},
	"cron_job_runs":   {"cron_job_runs"},
}

// has reports whether the requested category is selected.
func (s Selection) has(item string) bool { return slices.Contains(s.Items, item) }

// HasWorkloads reports whether live Nomad or Vault data is included.
func (s Selection) HasWorkloads() bool {
	return s.has(SelectJobs) || s.has(SelectKV) || s.has(SelectRoles)
}

// selectedTables resolves explicit selections without implicitly adding tables.
func selectedTables(items []string) ([]string, error) {
	if len(items) == 0 {
		return nil, badRequest("至少选择一项导出数据")
	}
	want := map[string]bool{}
	for _, item := range items {
		switch item {
		case SelectJobs, SelectKV, SelectRoles:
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
	if selection.HasWorkloads() {
		if s.Workloads == nil {
			return badRequest("工作负载迁移服务不可用")
		}
		if _, err := s.Workloads.resolveWorkloadScope(ctx, selection.WorkloadScope, selection.has(SelectJobs), selection.has(SelectKV), selection.has(SelectRoles)); err != nil {
			return err
		}
	}
	if selection.has(SelectKV) {
		if len(selection.Paths) == 0 {
			return badRequest("请填写需要备份的 Vault KV v2 路径")
		}
		for _, path := range selection.Paths {
			if _, _, ok := splitWorkloadPath(path); !ok {
				return badRequest("请填写具体 KV v2 路径（mount/path）")
			}
		}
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
			return decodeWorkloadEntry(bytes.NewReader(data), selection)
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
func decodeWorkloadEntry(r io.Reader, selection Selection) error {
	a, err := decodeWorkload(r)
	if err != nil {
		return err
	}
	if !selection.has(SelectJobs) && len(a.Jobs) > 0 ||
		!selection.has(SelectKV) && len(a.Secrets) > 0 ||
		!selection.has(SelectRoles) && (len(a.Roles) > 0 || len(a.Policies) > 0) ||
		len(a.Records.Accounts) > 0 || a.Records.History != nil {
		return badRequest("迁移包包含未声明的工作负载数据")
	}
	return nil
}

// marshalSelectedWorkloads prepares the live-resource entry before streaming.
func (s *Service) marshalSelectedWorkloads(ctx context.Context, selection Selection, review string) ([]byte, error) {
	a, err := s.Workloads.collectWorkload(ctx, WorkloadExport{WorkloadScope: selection.WorkloadScope, Paths: selection.Paths, Review: review}, &selection)
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(a)
	if len(data) > MaxWorkloadBundle-(1<<20) {
		return nil, badRequest("工作负载数据超过迁移包大小上限")
	}
	return data, err
}
