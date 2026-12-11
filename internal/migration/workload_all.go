package migration

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode"

	"nomad-deck/internal/db"
	"nomad-deck/internal/vault"
)

// WorkloadOrigin identifies a cluster in a bundle without exposing its connection settings.
type WorkloadOrigin struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
}

type workloadSourceGroup struct {
	WorkloadOrigin
	Workload workloadArchive `json:"workload"`
}

type workloadAuthMount struct {
	Accessor string `json:"accessor"`
	Type     string `json:"type"`
}

// validWorkloadSegment accepts literal Vault names without traversal or control characters.
func validWorkloadSegment(part string) bool {
	return part != "" && part != "." && part != ".." && !strings.ContainsAny(part, "/\\") && strings.IndexFunc(part, unicode.IsControl) < 0
}

// validWorkloadPath checks slash-separated Vault mounts and logical secret paths.
func validWorkloadPath(value string) bool {
	if len(value) > 4096 {
		return false
	}
	for _, part := range strings.Split(value, "/") {
		if !validWorkloadSegment(part) {
			return false
		}
	}
	return true
}

// escapeWorkloadPath encodes segments while preserving nested mounts.
func escapeWorkloadPath(value string) string {
	parts := strings.Split(value, "/")
	for i := range parts {
		parts[i] = url.PathEscape(parts[i])
	}
	return strings.Join(parts, "/")
}

// item identifies the KV entry without relying on an ambiguous delimiter between mount and path.
func (kv workloadKV) item() WorkloadItem {
	if kv.Mount == "" {
		return workloadItem("kv", kv.Path)
	}
	item := workloadItem("kv", kv.Mount+"/"+kv.Path)
	item.Key = "kv:" + url.PathEscape(kv.Mount) + "/" + kv.Path
	return item
}

// location returns either the explicit mount or the original v1 mount/path split.
func (kv workloadKV) location() (string, string) {
	if kv.Mount != "" {
		return kv.Mount, kv.Path
	}
	mount, path, _ := splitWorkloadPath(kv.Path)
	return mount, path
}

// item distinguishes roles of the same name in different auth mounts.
func (role workloadRole) item() WorkloadItem {
	if role.Mount == "" {
		return workloadItem("role", role.Name)
	}
	return workloadItem("role", role.Mount+"/"+role.Name)
}

// validateWorkloadSources checks source identities and validates each cluster's resources in isolation.
func validateWorkloadSources(a *workloadArchive) error {
	if a.Namespace != "" || a.MountAccessor != "" || len(a.Jobs)+len(a.Secrets)+len(a.ConsulSecrets)+len(a.Roles)+len(a.Policies)+len(a.AuthMounts)+len(a.Records.Accounts) != 0 || a.Records.History != nil {
		return badRequest("工作负载迁移包含有无法归属到集群的数据")
	}
	seen := map[string]bool{}
	for _, group := range a.Sources {
		w := &group.Workload
		if group.ID == "" || group.Name == "" || seen[group.ID] || w.Version != allWorkloadsVersion || w.MountAccessor != "" || len(w.Sources)+len(w.Records.Accounts) != 0 || w.Records.History != nil {
			return badRequest("工作负载迁移包含有无效或重复的源集群")
		}
		seen[group.ID] = true
		switch group.Type {
		case "nomad":
			if len(w.Secrets)+len(w.ConsulSecrets)+len(w.Roles)+len(w.Policies)+len(w.AuthMounts) != 0 {
				return badRequest("Nomad 源集群包含 Vault/Consul 数据")
			}
		case "vault":
			if len(w.Jobs)+len(w.ConsulSecrets) != 0 || len(w.Policies) > 0 && len(w.AuthMounts) == 0 {
				return badRequest("Vault 源集群包含无法恢复的数据")
			}
		case "consul":
			if len(w.Jobs)+len(w.Secrets)+len(w.Roles)+len(w.Policies)+len(w.AuthMounts) != 0 {
				return badRequest("Consul 源集群包含无法恢复的数据")
			}
		default:
			return badRequest("工作负载迁移包含有未知的集群类型")
		}
		for path, mount := range w.AuthMounts {
			if !validWorkloadPath(path) || !workloadName.MatchString(mount.Accessor) || mount.Type != "jwt" {
				return badRequest("工作负载迁移包含有无效的 JWT 挂载")
			}
		}
		if err := validateWorkloadResources(w, true); err != nil {
			return err
		}
	}
	return nil
}

// collectAllWorkloads exports selected data from all managed clusters, including standalone clusters.
func (s *Workloads) collectAllWorkloads(ctx context.Context, selection Selection) (*workloadArchive, error) {
	clusters, err := db.ListClusters(ctx, s.DB.Reader, "")
	if err != nil {
		return nil, err
	}
	a := &workloadArchive{Version: allWorkloadsVersion}
	budget := MaxWorkloadBundle - (1 << 20)
	for _, cluster := range clusters {
		group := workloadSourceGroup{
			WorkloadOrigin: WorkloadOrigin{ID: cluster.ID, Name: cluster.Name, Type: cluster.Type},
			Workload:       workloadArchive{Version: allWorkloadsVersion},
		}
		switch {
		case cluster.Type == "nomad" && selection.has(SelectJobs):
			group.Workload.Jobs, err = s.Jobs.MigrationJobs(ctx, cluster.ID, "*")
			if err != nil {
				return nil, badRequest("无法导出 Nomad 集群 %s 的 Job", cluster.Name)
			}
		case cluster.Type == "vault" && (selection.has(SelectKV) || selection.has(SelectRoles)):
			err = s.collectVaultWorkloads(ctx, cluster, &group.Workload, selection, budget)
		case cluster.Type == "consul" && selection.has(SelectConsulKV):
			if s.Consul == nil {
				continue
			}
			err = s.collectConsulWorkloads(ctx, cluster, &group.Workload, &budget)
		default:
			continue
		}
		if err != nil {
			return nil, err
		}
		encoded, err := json.Marshal(group)
		if err != nil {
			return nil, err
		}
		budget -= len(encoded) + 1
		if budget < 0 {
			return nil, badRequest("工作负载数据超过迁移包大小上限")
		}
		a.Sources = append(a.Sources, group)
	}
	return a, validateWorkload(a)
}

// collectVaultWorkloads discovers KV v2 and JWT mounts on the selected Vault cluster.
func (s *Workloads) collectVaultWorkloads(ctx context.Context, cluster *db.Cluster, a *workloadArchive, selection Selection, budget int) error {
	client, err := s.Vault.AdminClient(ctx, cluster.ID)
	if err != nil {
		return badRequest("无法连接源 Vault 集群 %s", cluster.Name)
	}
	if selection.has(SelectKV) {
		mounts, err := client.ListMounts(ctx)
		if err != nil {
			return badRequest("无法列出 Vault 集群 %s 的 KV 挂载", cluster.Name)
		}
		for _, key := range slices.Sorted(maps.Keys(mounts)) {
			mount := mounts[key]
			if mount.Type == "kv" && mount.Options["version"] == "2" {
				if err := collectWorkloadKV(ctx, client, cluster.Name, strings.TrimSuffix(key, "/"), a, &budget); err != nil {
					return err
				}
			}
		}
	}
	if selection.has(SelectRoles) {
		mounts, err := client.ListAuth(ctx)
		if err != nil {
			return badRequest("无法列出 Vault 集群 %s 的认证挂载", cluster.Name)
		}
		a.AuthMounts = map[string]workloadAuthMount{}
		a.Policies = map[string]string{}
		for _, key := range slices.Sorted(maps.Keys(mounts)) {
			mount := mounts[key]
			if mount.Type == "jwt" {
				if err := collectWorkloadRoles(ctx, client, cluster.Name, strings.TrimSuffix(key, "/"), mount, a, &budget); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// collectConsulWorkloads exports all Consul KV entries under one Consul cluster.
func (s *Workloads) collectConsulWorkloads(ctx context.Context, cluster *db.Cluster, a *workloadArchive, budget *int) error {
	client, err := s.Consul.AdminClient(ctx, cluster.ID)
	if err != nil {
		return badRequest("无法连接源 Consul 集群 %s", cluster.Name)
	}
	entries, err := client.KVListRecursive(ctx, "")
	if err != nil {
		return badRequest("无法列出 Consul 集群 %s 的 KV 数据", cluster.Name)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Key, "/") {
			continue
		}
		item := workloadConsulKV{Key: e.Key, Value: e.Value, Flags: e.Flags}
		if err := consumeWorkloadBudget(budget, item); err != nil {
			return err
		}
		a.ConsulSecrets = append(a.ConsulSecrets, item)
	}
	return nil
}

// collectWorkloadKV walks a KV v2 mount and retains each available current value.
func collectWorkloadKV(ctx context.Context, client *vault.Client, cluster, mount string, a *workloadArchive, budget *int) error {
	if !validWorkloadPath(mount) {
		return badRequest("Vault 集群 %s 包含无效的 KV v2 挂载", cluster)
	}
	dirs := []string{""}
	for len(dirs) > 0 {
		dir := dirs[len(dirs)-1]
		dirs = dirs[:len(dirs)-1]
		keys, err := client.KVList(ctx, mount, dir, true)
		if err != nil {
			return badRequest("无法列出 Vault 集群 %s 的 KV v2 目录 %s/%s", cluster, mount, dir)
		}
		slices.Sort(keys)
		for _, key := range keys {
			name := strings.TrimSuffix(key, "/")
			if !validWorkloadSegment(name) {
				return badRequest("Vault 集群 %s 包含无效的 KV v2 路径", cluster)
			}
			path := name
			if dir != "" {
				path = dir + "/" + name
			}
			if len(path) > 4096 {
				return badRequest("Vault 集群 %s 包含过长的 KV v2 路径", cluster)
			}
			if name != key {
				dirs = append(dirs, path)
				continue
			}
			data, err := client.KVReadMigrationData(ctx, mount, path)
			// Deleted or destroyed current versions remain visible in metadata listings.
			if vault.StatusOf(err) == http.StatusNotFound {
				continue
			}
			if err != nil || data == nil {
				return badRequest("无法读取 Vault 集群 %s 的 KV v2 路径 %s/%s", cluster, mount, path)
			}
			entry := workloadKV{Mount: mount, Path: path, Data: data}
			if err := consumeWorkloadBudget(budget, entry); err != nil {
				return err
			}
			a.Secrets = append(a.Secrets, entry)
		}
	}
	return nil
}

// collectWorkloadRoles adds roles and their referenced policies once per Vault cluster.
func collectWorkloadRoles(ctx context.Context, client *vault.Client, cluster, path string, mount vault.Mount, a *workloadArchive, budget *int) error {
	if !validWorkloadPath(path) || !workloadName.MatchString(mount.Accessor) {
		return badRequest("Vault 集群 %s 包含无效的 JWT 挂载", cluster)
	}
	var list struct {
		Data struct {
			Keys []string `json:"keys"`
		} `json:"data"`
	}
	err := client.Request(ctx, "LIST", "auth/"+escapeWorkloadPath(path)+"/role", nil, &list)
	if vault.StatusOf(err) == http.StatusNotFound {
		return nil
	}
	if err != nil {
		return badRequest("无法列出 Vault 集群 %s 的 JWT Role（%s）", cluster, path)
	}
	slices.Sort(list.Data.Keys)
	for _, name := range list.Data.Keys {
		var response struct {
			Data map[string]any `json:"data"`
		}
		if !validWorkloadSegment(name) || client.Request(ctx, http.MethodGet, workloadRolePath(path, name), nil, &response) != nil || response.Data == nil {
			return badRequest("无法读取 Vault 集群 %s 的 JWT Role（%s）", cluster, path)
		}
		for _, policy := range workloadRolePolicies(response.Data) {
			if !validWorkloadSegment(policy) {
				return badRequest("Vault 集群 %s 的 JWT Role 引用了无效的 Policy", cluster)
			}
			if _, exists := a.Policies[policy]; exists {
				continue
			}
			body, err := client.GetPolicy(ctx, policy)
			if err != nil {
				return badRequest("无法读取 Vault 集群 %s 的 Policy %s", cluster, policy)
			}
			if err := consumeWorkloadBudget(budget, map[string]string{policy: body}); err != nil {
				return err
			}
			a.Policies[policy] = body
		}
		role := workloadRole{Mount: path, Name: name, Data: response.Data}
		if err := consumeWorkloadBudget(budget, role); err != nil {
			return err
		}
		a.AuthMounts[path] = workloadAuthMount{Accessor: mount.Accessor, Type: mount.Type}
		a.Roles = append(a.Roles, role)
	}
	return nil
}

// consumeWorkloadBudget limits retained Vault data before the final bundle encoding.
func consumeWorkloadBudget(budget *int, entry any) error {
	data, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	*budget -= len(data) + 1
	if *budget < 0 {
		return badRequest("工作负载数据超过迁移包大小上限")
	}
	return nil
}
