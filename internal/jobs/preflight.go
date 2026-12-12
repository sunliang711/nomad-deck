package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

// AllocMetric mirrors the subset of Nomad's AllocationMetric returned in
// FailedTGAllocs during job plan evaluation.
type AllocMetric struct {
	NodesEvaluated     int            `json:"NodesEvaluated"`
	NodesFiltered      int            `json:"NodesFiltered"`
	NodesAvailable     map[string]int `json:"NodesAvailable"`
	ClassFiltered      map[string]int `json:"ClassFiltered"`
	ConstraintFiltered map[string]int `json:"ConstraintFiltered"`
	NodesExhausted     int            `json:"NodesExhausted"`
	ClassExhausted     map[string]int `json:"ClassExhausted"`
	DimensionExhausted map[string]int `json:"DimensionExhausted"`
	QuotaExhausted     []string       `json:"QuotaExhausted"`
}

// ExplainFailedTGAllocs translates Nomad Plan FailedTGAllocs into readable
// Chinese scheduling failure reasons.
func ExplainFailedTGAllocs(raw any) []string {
	if raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil || len(b) == 0 || string(b) == "null" {
		return nil
	}
	var m map[string]AllocMetric
	if err := json.Unmarshal(b, &m); err != nil || len(m) == 0 {
		return nil
	}
	groups := make([]string, 0, len(m))
	for g := range m {
		groups = append(groups, g)
	}
	sort.Strings(groups)

	var out []string
	for _, g := range groups {
		am := m[g]
		added := false
		if am.NodesEvaluated == 0 {
			out = append(out, fmt.Sprintf("任务组 %q 没有匹配的可用节点（请检查 Datacenter、Node Pool 或 Client 在线状态）", g))
			added = true
		}
		if len(am.ConstraintFiltered) > 0 {
			keys := sortedMapKeys(am.ConstraintFiltered)
			for _, k := range keys {
				cnt := am.ConstraintFiltered[k]
				lower := strings.ToLower(k)
				switch {
				case strings.Contains(lower, "missing drivers") || (strings.Contains(lower, "driver") && strings.Contains(lower, "not healthy")):
					out = append(out, fmt.Sprintf("任务组 %q 所需驱动未就绪：%s（%d 个节点不满足）", g, k, cnt))
				case strings.Contains(lower, "host volume"):
					out = append(out, fmt.Sprintf("任务组 %q 缺少 Host Volume：%s（%d 个节点不满足）", g, k, cnt))
				default:
					out = append(out, fmt.Sprintf("任务组 %q 约束条件不满足：%s（%d 个节点被过滤）", g, k, cnt))
				}
				added = true
			}
		}
		if len(am.DimensionExhausted) > 0 {
			parts := make([]string, 0, len(am.DimensionExhausted))
			for _, k := range sortedMapKeys(am.DimensionExhausted) {
				parts = append(parts, fmt.Sprintf("%s（%d 个节点）", k, am.DimensionExhausted[k]))
			}
			out = append(out, fmt.Sprintf("任务组 %q 节点资源或端口不足：%s", g, strings.Join(parts, "、")))
			added = true
		} else if am.NodesExhausted > 0 {
			out = append(out, fmt.Sprintf("任务组 %q 在 %d 个节点上资源耗尽", g, am.NodesExhausted))
			added = true
		}
		if len(am.QuotaExhausted) > 0 {
			out = append(out, fmt.Sprintf("任务组 %q 超出 Namespace Quota 配额：%s", g, strings.Join(am.QuotaExhausted, "、")))
			added = true
		}
		if !added {
			out = append(out, fmt.Sprintf("任务组 %q 当前无法在集群中调度（%d 个节点被过滤）", g, am.NodesFiltered))
		}
	}
	return out
}

func sortedMapKeys(m map[string]int) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// PreflightJob checks whether the target cluster currently satisfies the
// environment requirements of a parsed Nomad Job JSON.
func (s *Service) PreflightJob(ctx context.Context, clusterID string, j Job) []string {
	issues, _ := s.PreflightJobDetailed(ctx, clusterID, j)
	return issues
}

// PreflightJobDetailed checks cluster prerequisites and returns both blocking
// issue messages and structured check items with quick-fix metadata.
func (s *Service) PreflightJobDetailed(ctx context.Context, clusterID string, j Job) ([]string, []PreflightCheck) {
	c, err := s.api(ctx, clusterID)
	if err != nil {
		return nil, nil
	}
	return s.PreflightDetailed(ctx, c, clusterID, j)
}

func (s *Service) vaultInspectJob(ctx context.Context, clusterID string, j Job) (JobValidationReport, []VaultIntegrationRef) {
	if s == nil || s.VaultInspector == nil || j == nil {
		return JobValidationReport{}, nil
	}
	igs, checkKV := s.VaultInspector(ctx, clusterID)
	nomadACL := false
	if s.DB != nil {
		if cl, err := db.GetCluster(ctx, s.DB.Reader, clusterID); err == nil && cl != nil && cl.AdminTokenEncrypted != "" {
			nomadACL = true
		}
	}
	return AnalyzeJobRequirements(j, igs, str(j["Namespace"]), checkKV, nomadACL), igs
}

func (s *Service) consulInspectJob(ctx context.Context, clusterID string, j Job) (JobValidationReport, *ConsulIntegrationRef) {
	if s == nil || s.ConsulInspector == nil || j == nil {
		return JobValidationReport{}, nil
	}
	ref, intents := s.ConsulInspector(ctx, clusterID)
	return AnalyzeConsulJobRequirements(j, ref, intents), ref
}

// InspectJobWarnings returns advisory warnings for Vault/Traefik pairing and
// privileged host static ports (e.g. 80/443).
func (s *Service) InspectJobWarnings(ctx context.Context, clusterID string, j Job) []string {
	if j == nil {
		return nil
	}
	rep, _ := s.vaultInspectJob(ctx, clusterID, j)
	out := append([]string(nil), rep.Warnings...)
	seen := map[string]bool{}
	for _, w := range out {
		seen[w] = true
	}
	for _, g := range parseGroupRequirements(j) {
		var webPorts []string
		for _, p := range g.staticPorts {
			if p == 80 || p == 443 {
				webPorts = append(webPorts, strconv.Itoa(p))
			}
		}
		if len(webPorts) > 0 {
			msg := fmt.Sprintf("任务组 %q 映射了宿主机静态端口 %s，请确保目标节点上没有被宿主机进程（如 systemd Nginx / OpenResty / Caddy）或同端口网关占用。", g.name, strings.Join(webPorts, "、"))
			if !seen[msg] {
				seen[msg] = true
				out = append(out, msg)
			}
		}
	}
	return out
}

// Preflight inspects cluster namespaces, node pools, eligible Client nodes,
// task drivers, CNI configuration, host volumes, Docker host mounts, static
// port collisions, and Vault/template prerequisites against the Job definition.
func (s *Service) Preflight(ctx context.Context, c *nomad.Client, clusterID string, j Job) []string {
	issues, _ := s.PreflightDetailed(ctx, c, clusterID, j)
	return issues
}

// PreflightDetailed runs full cluster & Vault prerequisite checks and returns
// both flat blocking error messages and structured per-requirement check items.
func (s *Service) PreflightDetailed(ctx context.Context, c *nomad.Client, clusterID string, j Job) ([]string, []PreflightCheck) {
	if j == nil {
		return nil, nil
	}
	if stop, _ := j["Stop"].(bool); stop {
		return nil, nil
	}
	r := s.newPreflightRun(c, clusterID, j)

	// Integration blockers (KV, intentions, paired gateway config) come first.
	vaultRep, igs := s.vaultInspectJob(ctx, clusterID, j)
	consulRep, consulRef := s.consulInspectJob(ctx, clusterID, j)
	r.igs, r.consulRef = igs, consulRef
	for _, msg := range vaultRep.Blocking {
		r.add("%s", msg)
	}
	for _, msg := range consulRep.Blocking {
		r.add("%s", msg)
	}

	r.checkCluster(ctx)

	// Integration check items follow the cluster and driver ones, so the
	// list reads top-down from the cluster to the workload.
	for _, chk := range vaultRep.Checks {
		r.addCheck(chk)
	}
	for _, chk := range consulRep.Checks {
		r.addCheck(chk)
	}
	return r.issues, r.checks
}

// checkCluster checks the namespace, node pool and Client nodes, then every
// task group's requirements against the nodes in scope.
func (r *preflightRun) checkCluster(ctx context.Context) {
	r.checkNamespace(ctx)
	r.checkNodePool(ctx)
	scoped, ok := r.scopedClientNodes(ctx)
	if !ok {
		return
	}
	groups := parseGroupRequirements(r.j)
	needs := summarizeNeeds(groups)
	facts := r.loadNodeFacts(ctx, scoped, needs)
	if needs.dockerBinds && r.s.DB != nil {
		r.checkCAMounts(ctx, groups)
	}
	for _, g := range groups {
		r.checkGroup(g, scoped, facts)
	}
}

func driverMissingMessage(taskName, driver string, detectedUnhealthy bool) string {
	switch driver {
	case "docker":
		if detectedUnhealthy {
			return fmt.Sprintf("Task %q 使用了 docker 驱动，但目标节点上的 Docker 当前不健康（请检查节点 Docker 服务是否启动，并在「基础设施 → Docker 管理」确认状态）", taskName)
		}
		return fmt.Sprintf("Task %q 使用了 docker 驱动，但当前可用 Client 节点均未安装或未识别到 Docker（请先前往「基础设施 → Docker 管理」为节点安装 Docker）", taskName)
	case "raw_exec":
		return fmt.Sprintf("Task %q 使用了 raw_exec 驱动，但当前可用 Client 节点均未启用该插件（请在「Nomad 集群 → 集群运维 → 集群配置 → Client 默认配置」启用 raw_exec；只给部分节点时，在这些节点的「节点插件/配置」中覆盖启用）", taskName)
	default:
		if detectedUnhealthy {
			return fmt.Sprintf("Task %q 使用了 %q 驱动，但目标节点上该驱动当前不健康，无法调度", taskName, driver)
		}
		return fmt.Sprintf("Task %q 使用了 %q 驱动，但当前可用 Client 节点均未启用或未就绪该驱动", taskName, driver)
	}
}

func jobStringList(v any) []string {
	var out []string
	for _, x := range list(v) {
		if s := str(x); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func matchDatacenter(nodeDC string, targetDCs []string) bool {
	if len(targetDCs) == 0 {
		return true
	}
	for _, dc := range targetDCs {
		if dc == "*" || dc == nodeDC {
			return true
		}
	}
	return false
}
