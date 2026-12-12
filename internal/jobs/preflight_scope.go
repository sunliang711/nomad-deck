package jobs

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"nomad-deck/internal/nomad"
)

// preflightRun holds one preflight evaluation: the job, the cluster it
// targets, the integration state read up front, and the deduplicated
// blocking messages and check items collected so far.
type preflightRun struct {
	s          *Service
	c          *nomad.Client
	clusterID  string
	j          Job
	jobNS      string
	jobPool    string
	igs        []VaultIntegrationRef
	consulRef  *ConsulIntegrationRef
	clusterURL string // the Nomad cluster page
	configURL  string // the Nomad cluster config tab

	issues    []string
	checks    []PreflightCheck
	seen      map[string]bool
	seenCheck map[string]bool
}

func (s *Service) newPreflightRun(c *nomad.Client, clusterID string, j Job) *preflightRun {
	r := &preflightRun{s: s, c: c, clusterID: clusterID, j: j,
		jobNS:      orDefault(str(j["Namespace"]), "default"),
		jobPool:    orDefault(str(j["NodePool"]), "default"),
		clusterURL: "/nomad", configURL: "/nomad?tab=ops&sub=config",
		seen: map[string]bool{}, seenCheck: map[string]bool{}}
	if clusterID != "" {
		r.clusterURL = "/nomad?id=" + url.QueryEscape(clusterID)
		r.configURL = r.clusterURL + "&tab=ops&sub=config"
	}
	return r
}

// add records a blocking message once and returns it.
func (r *preflightRun) add(format string, args ...any) string {
	msg := fmt.Sprintf(format, args...)
	if !r.seen[msg] {
		r.seen[msg] = true
		r.issues = append(r.issues, msg)
	}
	return msg
}

// addCheck records a check item once per ID.
func (r *preflightRun) addCheck(chk PreflightCheck) {
	if chk.ID == "" || r.seenCheck[chk.ID] {
		return
	}
	r.seenCheck[chk.ID] = true
	r.checks = append(r.checks, chk)
}

func linkFix(path, label, labelEn string) *PreflightFixAction {
	return &PreflightFixAction{Type: "link", Path: path, Label: label, LabelEn: labelEn}
}

// connectActive reports whether the integration enforces Consul Connect
// on the Nomad side.
func (ref *ConsulIntegrationRef) connectActive() bool {
	return ref != nil && ref.Status == "applied" && ref.NomadSideEnabled && ref.ConnectEnabled
}

func (r *preflightRun) checkNamespace(ctx context.Context) {
	var nss []struct {
		Name string `json:"Name"`
	}
	if err := r.c.Request(ctx, http.MethodGet, "namespaces", nil, &nss); err != nil || len(nss) == 0 {
		return
	}
	for _, n := range nss {
		if n.Name == r.jobNS {
			return
		}
	}
	msg := r.add("命名空间 %q 在当前 Nomad 集群中不存在（请先前往「Nomad 集群 → 治理」创建）", r.jobNS)
	r.addCheck(PreflightCheck{
		ID:        "namespace:" + r.jobNS,
		Kind:      "namespace",
		Status:    "error",
		Title:     fmt.Sprintf("命名空间 %q 不存在", r.jobNS),
		TitleEn:   fmt.Sprintf("Namespace %q missing", r.jobNS),
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Namespace %q does not exist in this Nomad cluster.", r.jobNS),
		FixAction: linkFix(r.clusterURL, "前往集群治理", "Open Governance"),
	})
}

func (r *preflightRun) checkNodePool(ctx context.Context) {
	if r.jobPool == "default" || r.jobPool == "all" {
		return
	}
	var pools []struct {
		Name string `json:"Name"`
	}
	if err := r.c.Request(ctx, http.MethodGet, "node/pools", nil, &pools); err != nil || len(pools) == 0 {
		return
	}
	for _, p := range pools {
		if p.Name == r.jobPool {
			return
		}
	}
	msg := r.add("Node Pool %q 在当前 Nomad 集群中不存在（请先前往「Nomad 集群 → 治理」创建）", r.jobPool)
	r.addCheck(PreflightCheck{
		ID:        "node_pool:" + r.jobPool,
		Kind:      "node_pool",
		Status:    "error",
		Title:     fmt.Sprintf("Node Pool %q 不存在", r.jobPool),
		TitleEn:   fmt.Sprintf("Node Pool %q missing", r.jobPool),
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Node Pool %q does not exist in this Nomad cluster.", r.jobPool),
		FixAction: linkFix(r.clusterURL, "前往集群治理", "Open Governance"),
	})
}

// scopedClientNodes returns the ready, eligible Client nodes in the job's
// datacenters and node pool. ok is false when the node list cannot be read
// or no node qualifies; the latter is recorded as a blocking check.
func (r *preflightRun) scopedClientNodes(ctx context.Context) (scoped []nomad.NodeStub, ok bool) {
	nodes, err := r.c.Nodes(ctx)
	if err != nil {
		return nil, false
	}
	if len(nodes) == 0 {
		msg := r.add("当前 Nomad 集群没有 Client 节点（纯 Server 集群无法运行任务，请先扩容 Client 或 Server+Client 节点）")
		r.addClientNodesCheck("没有可用的 Client 节点", "No Nomad Client nodes", msg,
			"This Nomad cluster has no Client nodes to run workloads.")
		return nil, false
	}

	var eligible []nomad.NodeStub
	for _, n := range nodes {
		if n.Status == "ready" && n.SchedulingEligibility == "eligible" && !n.Drain {
			eligible = append(eligible, n)
		}
	}
	if len(eligible) == 0 {
		msg := r.add("当前集群共有 %d 个 Client 节点，但均处于下线、维护排空或不可调度状态，任务无法调度", len(nodes))
		r.addClientNodesCheck("所有 Client 节点当前不可调度", "No eligible Client nodes", msg,
			fmt.Sprintf("All %d Client node(s) are down, draining, or ineligible.", len(nodes)))
		return nil, false
	}

	dcs := jobStringList(r.j["Datacenters"])
	for _, n := range eligible {
		if !matchDatacenter(n.Datacenter, dcs) {
			continue
		}
		if nPool := orDefault(n.NodePool, "default"); r.jobPool != "all" && nPool != r.jobPool {
			continue
		}
		scoped = append(scoped, n)
	}
	if len(scoped) == 0 {
		dcLabel := "*"
		if len(dcs) > 0 {
			dcLabel = strings.Join(dcs, ", ")
		}
		msg := r.add("在目标 Datacenter（%s）和 Node Pool（%s）范围内没有就绪且可调度的 Client 节点", dcLabel, r.jobPool)
		r.addClientNodesCheck("目标范围无可用 Client 节点", "No matching Client nodes in scope", msg,
			fmt.Sprintf("No ready, eligible Client nodes match Datacenter (%s) and Node Pool (%s).", dcLabel, r.jobPool))
		return nil, false
	}
	return scoped, true
}

func (r *preflightRun) addClientNodesCheck(title, titleEn, detail, detailEn string) {
	r.addCheck(PreflightCheck{
		ID:        "client_nodes",
		Kind:      "client_nodes",
		Status:    "error",
		Title:     title,
		TitleEn:   titleEn,
		Detail:    detail,
		DetailEn:  detailEn,
		FixAction: linkFix(r.clusterURL, "前往集群节点", "Open Cluster Nodes"),
	})
}
