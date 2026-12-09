package cron

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/db"
	"nomad-deck/internal/jobs"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/notify"
)

const (
	jobHealthGracePeriod     = 2 * time.Minute
	jobHealthCrashLoopWindow = 15 * time.Minute
	jobHealthBatchWindow     = 24 * time.Hour
	jobHealthCheckWorkers    = 8
)

// JobAlert is one unhealthy Nomad job recorded by the latest job health check,
// surfaced on the dashboard summary.
type JobAlert struct {
	ClusterID   string    `json:"cluster_id"`
	ClusterName string    `json:"cluster_name"`
	Namespace   string    `json:"namespace"`
	JobID       string    `json:"job_id"`
	JobType     string    `json:"job_type"`
	Status      string    `json:"status"`
	Severity    string    `json:"severity"` // "critical" | "warning"
	Summary     string    `json:"summary"`
	Reasons     []string  `json:"reasons"`
	Since       time.Time `json:"since"`
}

type jobHealthConfig struct {
	IgnoreNamespaces  []string `json:"ignore_namespaces,omitempty"`
	IgnoreJobPrefixes []string `json:"ignore_job_prefixes,omitempty"`
}

func parseJobHealthConfig(j *db.CronJob) jobHealthConfig {
	var cfg jobHealthConfig
	if j == nil || strings.TrimSpace(j.ConfigJSON) == "" || j.ConfigJSON == "{}" {
		return cfg
	}
	_ = json.Unmarshal([]byte(j.ConfigJSON), &cfg)
	cfg.IgnoreNamespaces = cleanStringList(cfg.IgnoreNamespaces)
	cfg.IgnoreJobPrefixes = cleanStringList(cfg.IgnoreJobPrefixes)
	return cfg
}

func cleanStringList(xs []string) []string {
	if len(xs) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(xs))
	out := make([]string, 0, len(xs))
	for _, item := range xs {
		s := strings.TrimSpace(item)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func (c jobHealthConfig) isIgnored(namespace, jobID string) bool {
	if namespace == "" {
		namespace = "default"
	}
	for _, ns := range c.IgnoreNamespaces {
		if namespace == ns {
			return true
		}
	}
	for _, prefix := range c.IgnoreJobPrefixes {
		if strings.HasPrefix(jobID, prefix) {
			return true
		}
	}
	return false
}

// ---- Nomad API response projections ----

type nomadTGSummary struct {
	Queued   int `json:"Queued"`
	Complete int `json:"Complete"`
	Failed   int `json:"Failed"`
	Running  int `json:"Running"`
	Starting int `json:"Starting"`
	Lost     int `json:"Lost"`
}

type nomadJobListItem struct {
	ID               string `json:"ID"`
	Name             string `json:"Name"`
	Namespace        string `json:"Namespace"`
	Type             string `json:"Type"`
	Status           string `json:"Status"`
	Stop             bool   `json:"Stop"`
	Periodic         bool   `json:"Periodic"`
	ParameterizedJob bool   `json:"ParameterizedJob"`
	ParentID         string `json:"ParentID"`
	SubmitTime       int64  `json:"SubmitTime"`
	JobModifyIndex   uint64 `json:"JobModifyIndex"`
	JobSummary       *struct {
		Summary  map[string]nomadTGSummary `json:"Summary"`
		Children *struct {
			Pending int `json:"Pending"`
			Running int `json:"Running"`
			Dead    int `json:"Dead"`
		} `json:"Children"`
	} `json:"JobSummary"`
}

func (j nomadJobListItem) ns() string {
	if j.Namespace == "" {
		return "default"
	}
	return j.Namespace
}

func (j nomadJobListItem) allocTotals() (queued, starting, running, complete, failed, lost int) {
	if j.JobSummary == nil {
		return
	}
	for _, tg := range j.JobSummary.Summary {
		queued += tg.Queued
		starting += tg.Starting
		running += tg.Running
		complete += tg.Complete
		failed += tg.Failed
		lost += tg.Lost
	}
	return
}

type nomadTaskEvent struct {
	Type            string `json:"Type"`
	Time            int64  `json:"Time"`
	DisplayMessage  string `json:"DisplayMessage"`
	Message         string `json:"Message"`
	DriverMessage   string `json:"DriverMessage"`
	SetupError      string `json:"SetupError"`
	DownloadError   string `json:"DownloadError"`
	ValidationError string `json:"ValidationError"`
	KillReason      string `json:"KillReason"`
	KillError       string `json:"KillError"`
	ExitCode        int    `json:"ExitCode"`
	Signal          int    `json:"Signal"`
}

type nomadTaskState struct {
	State       string           `json:"State"`
	Failed      bool             `json:"Failed"`
	Restarts    uint64           `json:"Restarts"`
	LastRestart string           `json:"LastRestart"`
	StartedAt   string           `json:"StartedAt"`
	FinishedAt  string           `json:"FinishedAt"`
	Events      []nomadTaskEvent `json:"Events"`
}

type nomadAllocItem struct {
	ID                string                    `json:"ID"`
	Namespace         string                    `json:"Namespace"`
	JobID             string                    `json:"JobID"`
	JobVersion        *uint64                   `json:"JobVersion"`
	JobType           string                    `json:"JobType"`
	TaskGroup         string                    `json:"TaskGroup"`
	NodeName          string                    `json:"NodeName"`
	DesiredStatus     string                    `json:"DesiredStatus"`
	ClientStatus      string                    `json:"ClientStatus"`
	ClientDescription string                    `json:"ClientDescription"`
	NextAllocation    string                    `json:"NextAllocation"`
	DeploymentID      string                    `json:"DeploymentID"`
	CreateTime        int64                     `json:"CreateTime"`
	ModifyTime        int64                     `json:"ModifyTime"`
	TaskStates        map[string]nomadTaskState `json:"TaskStates"`
}

func (a nomadAllocItem) ns() string {
	if a.Namespace == "" {
		return "default"
	}
	return a.Namespace
}

type nomadDeploymentItem struct {
	ID                string  `json:"ID"`
	Namespace         string  `json:"Namespace"`
	JobID             string  `json:"JobID"`
	JobVersion        *uint64 `json:"JobVersion"`
	Status            string  `json:"Status"`
	StatusDescription string  `json:"StatusDescription"`
	CreateIndex       uint64  `json:"CreateIndex"`
	ModifyIndex       uint64  `json:"ModifyIndex"`
	TaskGroups        map[string]struct {
		DesiredTotal    int  `json:"DesiredTotal"`
		HealthyAllocs   int  `json:"HealthyAllocs"`
		UnhealthyAllocs int  `json:"UnhealthyAllocs"`
		DesiredCanaries int  `json:"DesiredCanaries"`
		Promoted        bool `json:"Promoted"`
	} `json:"TaskGroups"`
}

func (d nomadDeploymentItem) ns() string {
	if d.Namespace == "" {
		return "default"
	}
	return d.Namespace
}

type nomadEvalItem struct {
	ID                string `json:"ID"`
	Status            string `json:"Status"`
	StatusDescription string `json:"StatusDescription"`
	BlockedEval       string `json:"BlockedEval"`
	CreateIndex       uint64 `json:"CreateIndex"`
	ModifyIndex       uint64 `json:"ModifyIndex"`
	FailedTGAllocs    any    `json:"FailedTGAllocs"`
}

type nomadCheckResult struct {
	ID        string `json:"ID"`
	Check     string `json:"Check"`
	Mode      string `json:"Mode"`
	Status    string `json:"Status"`
	Output    string `json:"Output"`
	Group     string `json:"Group"`
	Task      string `json:"Task"`
	Service   string `json:"Service"`
	Timestamp int64  `json:"Timestamp"`
}

type jobKey struct {
	namespace string
	jobID     string
}

type jobEvalOutcome struct {
	alert   JobAlert
	problem healthProblem
}

func (p *Platform) nomadClient(ctx context.Context, clusterID string) (*nomad.Client, error) {
	if p.NomadAPI != nil {
		return p.NomadAPI(ctx, clusterID)
	}
	if p.Nomad != nil {
		return p.Nomad.API(ctx, clusterID)
	}
	return nil, fmt.Errorf("Nomad 服务未启用")
}

func (p *Platform) jobHealthCheck(s *Scheduler) Handler {
	return func(ctx context.Context, r *Run) (string, error) {
		if p.Nomad == nil && p.NomadAPI == nil {
			return "", Skip("Nomad 模块未启用")
		}
		clusters, err := db.ListClusters(ctx, s.DB.Reader, "nomad")
		if err != nil {
			return "", err
		}
		cfg := parseJobHealthConfig(r.Job)
		now := s.now()

		p.jobRestartsMu.Lock()
		prevRestarts := make(map[string]uint64, len(p.jobRestarts))
		for k, v := range p.jobRestarts {
			prevRestarts[k] = v
		}
		p.jobRestartsMu.Unlock()
		nextRestarts := map[string]uint64{}

		var (
			checkedClusters   int
			skippedClusters   int
			totalJobs         int
			ignoredJobs       int
			unhealthyCount    int
			problems          []healthProblem
			alerts            []JobAlert
			liveClusters      = map[string]bool{}
			unreachableSet    = map[string]bool{}
			unreachablePrefix []string
		)

		for _, c := range clusters {
			if c.InitState != db.InitInitialized || c.MaintenanceMode {
				skippedClusters++
				continue
			}
			liveClusters[c.ID] = true
			if c.HealthStatus == "unreachable" {
				skippedClusters++
				unreachableSet[c.ID] = true
				unreachablePrefix = append(unreachablePrefix, "job:"+c.ID+":")
				r.Logf("集群 %s 当前不可达，跳过 Job 巡检（由集群健康巡检负责告警）", c.Name)
				continue
			}

			client, err := p.nomadClient(ctx, c.ID)
			if err != nil {
				skippedClusters++
				unreachableSet[c.ID] = true
				unreachablePrefix = append(unreachablePrefix, "job:"+c.ID+":")
				r.Logf("集群 %s 获取 Nomad API 客户端失败，跳过 Job 巡检：%v", c.Name, err)
				continue
			}

			res, err := inspectClusterJobs(ctx, client, c, cfg, now, prevRestarts, nextRestarts, r.Logf)
			if err != nil {
				skippedClusters++
				unreachableSet[c.ID] = true
				unreachablePrefix = append(unreachablePrefix, "job:"+c.ID+":")
				r.Logf("集群 %s 读取 Job 状态失败，跳过本次巡检：%v", c.Name, err)
				continue
			}

			checkedClusters++
			totalJobs += res.checkedJobs
			ignoredJobs += res.ignoredJobs
			unhealthyCount += len(res.outcomes)
			for _, o := range res.outcomes {
				problems = append(problems, o.problem)
				alerts = append(alerts, o.alert)
				r.Logf("异常 %s：%s", o.problem.Title, strings.Join(o.problem.Lines, "；"))
			}
		}

		// Carry forward previous restart baselines for unreachable clusters so
		// transient cluster blips do not reset crash-loop tracking.
		for k, v := range prevRestarts {
			for cid := range unreachableSet {
				if strings.HasPrefix(k, cid+":") {
					nextRestarts[k] = v
					break
				}
			}
		}
		p.jobRestartsMu.Lock()
		p.jobRestarts = nextRestarts
		p.jobRestartsMu.Unlock()

		// Silently forget tracked alerts belonging to clusters that entered
		// maintenance mode, are uninitialized, or were deleted, so we do not
		// send misleading "recovered" emails for them.
		p.jobAlerts.forgetMatching(func(key string) bool {
			cid := clusterIDFromJobKey(key)
			return cid != "" && !liveClusters[cid]
		})

		var skipKey func(string) bool
		if len(unreachablePrefix) > 0 {
			skipKey = func(key string) bool {
				for _, pref := range unreachablePrefix {
					if strings.HasPrefix(key, pref) {
						return true
					}
				}
				return false
			}
		}

		reminder := parseReminderInterval(r.Job)
		mail := p.jobAlerts.observeWithReminder(now, problems, reminder, time.Hour, s.location(ctx), jobHealthMailCopy, skipKey)
		// Populate Since from tracker so Dashboard alerts show accurate first-seen timestamps.
		for i := range alerts {
			key := jobProblemKey(alerts[i].ClusterID, alerts[i].Namespace, alerts[i].JobID)
			if since := p.jobAlerts.sinceOf(key); !since.IsZero() {
				alerts[i].Since = since
			} else {
				alerts[i].Since = now
			}
		}
		s.replaceJobAlerts(unreachableSet, alerts)

		if s.Notify != nil && mail != nil {
			s.Notify.Dispatch(notify.Event{
				Key:          notify.EventJobHealthAlert,
				Succeeded:    mail.Recovery,
				Subject:      mail.Subject,
				Body:         mail.Body,
				ResourceType: "cron_job",
				ResourceName: "job_health_check",
			})
		}

		if checkedClusters == 0 && len(clusters) == 0 {
			return "", Skip("尚无受管 Nomad 集群")
		}
		if checkedClusters == 0 {
			return fmt.Sprintf("跳过 %d 个不可达、未初始化或维护中的 Nomad 集群", skippedClusters), nil
		}

		healthyJobs := totalJobs - unhealthyCount
		if healthyJobs < 0 {
			healthyJobs = 0
		}
		parts := []string{
			fmt.Sprintf("巡检 %d 个集群共 %d 个 Job：正常 %d，异常 %d", checkedClusters, totalJobs, healthyJobs, unhealthyCount),
		}
		if ignoredJobs > 0 {
			parts = append(parts, fmt.Sprintf("忽略 %d", ignoredJobs))
		}
		if skippedClusters > 0 {
			parts = append(parts, fmt.Sprintf("跳过集群 %d", skippedClusters))
		}
		return strings.Join(parts, "，"), nil
	}
}

type clusterInspectResult struct {
	checkedJobs int
	ignoredJobs int
	outcomes    []jobEvalOutcome
}

func inspectClusterJobs(
	ctx context.Context,
	client *nomad.Client,
	c *db.Cluster,
	cfg jobHealthConfig,
	now time.Time,
	prevRestarts map[string]uint64,
	nextRestarts map[string]uint64,
	logf func(string, ...any),
) (*clusterInspectResult, error) {
	var rawJobs []nomadJobListItem
	if err := client.Request(ctx, http.MethodGet, "jobs?namespace=*&meta=false", nil, &rawJobs); err != nil {
		return nil, err
	}
	if len(rawJobs) == 0 {
		return &clusterInspectResult{}, nil
	}

	var rawAllocs []nomadAllocItem
	if err := client.Request(ctx, http.MethodGet, "allocations?namespace=*&task_states=true", nil, &rawAllocs); err != nil {
		return nil, err
	}

	var rawDeps []nomadDeploymentItem
	if err := client.Request(ctx, http.MethodGet, "deployments?namespace=*", nil, &rawDeps); err != nil {
		// Deployments are best-effort; continue with jobs + allocations if unavailable.
		logf("集群 %s 读取部署列表失败（忽略部署状态）：%v", c.Name, err)
	}

	allocsByJob := make(map[jobKey][]nomadAllocItem)
	for _, a := range rawAllocs {
		k := jobKey{namespace: a.ns(), jobID: a.JobID}
		allocsByJob[k] = append(allocsByJob[k], a)
		for taskName, ts := range a.TaskStates {
			if a.DesiredStatus == "run" && a.ClientStatus == "running" {
				nextRestarts[restartKey(c.ID, a.ID, taskName)] = ts.Restarts
			}
		}
	}

	latestDepByJob := make(map[jobKey]nomadDeploymentItem)
	for _, d := range rawDeps {
		k := jobKey{namespace: d.ns(), jobID: d.JobID}
		if prev, ok := latestDepByJob[k]; !ok || d.CreateIndex > prev.CreateIndex || (d.CreateIndex == prev.CreateIndex && d.ModifyIndex > prev.ModifyIndex) {
			latestDepByJob[k] = d
		}
	}

	// Index parent jobs and group children by parent.
	jobByKey := make(map[jobKey]nomadJobListItem, len(rawJobs))
	childrenByParent := make(map[jobKey][]nomadJobListItem)
	for _, j := range rawJobs {
		k := jobKey{namespace: j.ns(), jobID: j.ID}
		jobByKey[k] = j
		if j.ParentID != "" {
			pk := jobKey{namespace: j.ns(), jobID: j.ParentID}
			childrenByParent[pk] = append(childrenByParent[pk], j)
		}
	}

	// Collect running allocations of non-ignored service/system jobs that need
	// Nomad native service health check inspection.
	var checkAllocIDs []string
	allocCheckSet := map[string]bool{}
	for _, j := range rawJobs {
		if j.Stop || j.ParentID != "" || j.Periodic || j.ParameterizedJob {
			continue
		}
		if j.Type != "service" && j.Type != "system" {
			continue
		}
		if cfg.isIgnored(j.ns(), j.ID) {
			continue
		}
		k := jobKey{namespace: j.ns(), jobID: j.ID}
		if dep, ok := latestDepByJob[k]; ok && (dep.Status == "running" || dep.Status == "unblocking") {
			continue
		}
		for _, a := range allocsByJob[k] {
			if a.DesiredStatus != "run" || a.ClientStatus != "running" {
				continue
			}
			if a.CreateTime > 0 && now.Sub(time.Unix(0, a.CreateTime)) < jobHealthGracePeriod {
				continue
			}
			if !allocCheckSet[a.ID] {
				allocCheckSet[a.ID] = true
				checkAllocIDs = append(checkAllocIDs, a.ID)
			}
		}
	}
	checksByAlloc, checkErrAllocs := fetchAllocChecksBatch(ctx, client, checkAllocIDs)

	res := &clusterInspectResult{}
	for _, j := range rawJobs {
		ns := j.ns()
		if cfg.isIgnored(ns, j.ID) {
			// Count top-level or standalone ignored jobs; periodic children are rolled up under parent.
			if j.ParentID == "" {
				res.ignoredJobs++
			}
			continue
		}

		// Periodic and parameterized child jobs are rolled up under their parent
		// job so alerts track cleanly and burst dispatches do not spam.
		if j.ParentID != "" {
			if parent, ok := jobByKey[jobKey{namespace: ns, jobID: j.ParentID}]; ok && (parent.Periodic || parent.ParameterizedJob) {
				continue
			}
			// If parent itself is ignored, skip child too.
			if cfg.isIgnored(ns, j.ParentID) {
				continue
			}
		}

		if j.Stop {
			continue
		}

		res.checkedJobs++

		var outcome *jobEvalOutcome
		switch {
		case j.Periodic:
			outcome = evaluatePeriodicJob(ctx, client, c, j, childrenByParent[jobKey{namespace: ns, jobID: j.ID}], allocsByJob, now, prevRestarts)
		case j.ParameterizedJob:
			outcome = evaluateParameterizedJob(ctx, client, c, j, childrenByParent[jobKey{namespace: ns, jobID: j.ID}], allocsByJob, now, prevRestarts)
		case j.Type == "batch" || j.Type == "sysbatch":
			outcome = evaluateBatchJob(ctx, client, c, j, allocsByJob[jobKey{namespace: ns, jobID: j.ID}], now, prevRestarts)
		default:
			dep, hasDep := latestDepByJob[jobKey{namespace: ns, jobID: j.ID}]
			var depPtr *nomadDeploymentItem
			if hasDep {
				depPtr = &dep
			}
			outcome = evaluateLongRunningJob(ctx, client, c, j, allocsByJob[jobKey{namespace: ns, jobID: j.ID}], depPtr, checksByAlloc, checkErrAllocs, now, prevRestarts)
		}
		if outcome != nil {
			res.outcomes = append(res.outcomes, *outcome)
		}
	}

	sort.Slice(res.outcomes, func(i, j int) bool {
		a, b := res.outcomes[i].alert, res.outcomes[j].alert
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		return a.JobID < b.JobID
	})
	return res, nil
}

func evaluateLongRunningJob(
	ctx context.Context,
	client *nomad.Client,
	c *db.Cluster,
	j nomadJobListItem,
	allocs []nomadAllocItem,
	dep *nomadDeploymentItem,
	checksByAlloc map[string]map[string]nomadCheckResult,
	checkErrAllocs map[string]bool,
	now time.Time,
	prevRestarts map[string]uint64,
) *jobEvalOutcome {
	ns := j.ns()
	queued, starting, running, _, failed, lost := j.allocTotals()
	rolling := dep != nil && (dep.Status == "running" || dep.Status == "unblocking")
	submitAt := unixNS(j.SubmitTime)
	withinGrace := !submitAt.IsZero() && now.Sub(submitAt) < jobHealthGracePeriod

	var reasons []string
	critical := false

	// 1. Unexpected dead status on a non-stopped service/system job.
	if j.Status == "dead" {
		// JobSummary retains historical failed/lost counts until GC, so always
		// verify desired count before flagging a scaled-to-zero service as dead.
		if j.Type == "service" && jobDesiredCountZero(ctx, client, ns, j.ID) {
			return nil
		}
		critical = true
		if failed > 0 || lost > 0 {
			reasons = append(reasons, fmt.Sprintf("Job 已停止运行（状态 dead，失败 %d / 失联 %d）", failed, lost))
		} else {
			reasons = append(reasons, "Job 状态为 dead（未配置 Stop 且存在期望副本）")
		}
		if msg := latestAllocFailureSummary(allocs); msg != "" {
			reasons = append(reasons, msg)
		}
	}

	// 2. Pending / queued / stuck starting beyond grace period.
	needsEvalExplain := false
	stalePending := stalePendingAllocs(allocs, now)
	if !rolling && !withinGrace {
		if j.Status == "pending" {
			needsEvalExplain = true
			if running == 0 {
				critical = true
			}
			reasons = append(reasons, fmt.Sprintf("Job 处于 pending 状态（排队 %d / 启动中 %d / 运行中 %d）", queued, starting, running))
			reasons = append(reasons, stalePendingReasons(stalePending, now)...)
		} else if queued > 0 {
			needsEvalExplain = true
			if running == 0 {
				critical = true
			}
			reasons = append(reasons, fmt.Sprintf("存在 %d 个排队中的副本未能调度（当前运行 %d）", queued, running))
		} else if len(stalePending) > 0 {
			if running == 0 {
				critical = true
			}
			reasons = append(reasons, stalePendingReasons(stalePending, now)...)
		}
	}
	if needsEvalExplain {
		for _, er := range fetchEvalFailureReasons(ctx, client, ns, j.ID) {
			reasons = append(reasons, "调度原因："+er)
		}
	}

	// 3. Active allocations (DesiredStatus == "run" without a rescheduled
	// replacement) that failed, lost, crash-loop, or failed service checks.
	var activeAllocs []nomadAllocItem
	for _, a := range allocs {
		if a.DesiredStatus == "run" && a.NextAllocation == "" {
			activeAllocs = append(activeAllocs, a)
		}
	}
	sort.Slice(activeAllocs, func(i, j int) bool { return activeAllocs[i].ID < activeAllocs[j].ID })

	runningActive := 0
	checkFailedAllocs := 0
	for _, a := range activeAllocs {
		if a.ClientStatus == "running" {
			runningActive++
		}
	}

	for _, a := range activeAllocs {
		shortID := shortAllocID(a.ID)
		nodeTag := nodeLabel(a.NodeName)
		switch a.ClientStatus {
		case "failed", "lost":
			if rolling && dep != nil && hasHealthyReplacement(dep) {
				continue
			}
			if runningActive == 0 {
				critical = true
			}
			detail := allocFailureDetail(a)
			if detail != "" {
				reasons = append(reasons, fmt.Sprintf("副本 %s%s 状态 %s：%s", shortID, nodeTag, a.ClientStatus, detail))
			} else {
				reasons = append(reasons, fmt.Sprintf("副本 %s%s 状态 %s", shortID, nodeTag, a.ClientStatus))
			}
		case "running":
			// Check task crash-loops or dead failed tasks.
			for _, msg := range inspectRunningAllocTasks(c.ID, a, now, prevRestarts) {
				reasons = append(reasons, msg)
			}
			// Check Nomad native service health checks.
			if checks := checksByAlloc[a.ID]; len(checks) > 0 {
				if chkMsgs := failedCheckMessages(shortID, nodeTag, checks); len(chkMsgs) > 0 {
					checkFailedAllocs++
					reasons = append(reasons, chkMsgs...)
				}
			}
		}
	}
	if checkFailedAllocs > 0 && runningActive > 0 && checkFailedAllocs >= runningActive {
		critical = true
	}

	// 4. Latest deployment failed or blocked for the current job revision.
	if dep != nil && (dep.Status == "failed" || dep.Status == "blocked") {
		if j.JobModifyIndex == 0 || dep.ModifyIndex >= j.JobModifyIndex {
			if !(dep.Status == "failed" && len(reasons) == 0 && depHealedInPlace(dep, activeAllocs, checkErrAllocs)) {
				msg := fmt.Sprintf("最近一次部署状态为 %s", dep.Status)
				if d := strings.TrimSpace(dep.StatusDescription); d != "" {
					msg += "：" + trimSingleLine(d, 180)
				}
				reasons = append(reasons, msg)
			}
		}
	}

	if len(reasons) == 0 {
		return nil
	}
	reasons = dedupeLines(reasons)
	severity := "warning"
	if critical {
		severity = "critical"
	}
	return buildJobOutcome(c, ns, j.ID, j.Type, j.Status, severity, reasons)
}

func evaluatePeriodicJob(
	ctx context.Context,
	client *nomad.Client,
	c *db.Cluster,
	parent nomadJobListItem,
	children []nomadJobListItem,
	allocsByJob map[jobKey][]nomadAllocItem,
	now time.Time,
	prevRestarts map[string]uint64,
) *jobEvalOutcome {
	if len(children) == 0 {
		return nil
	}
	sorted := append([]nomadJobListItem(nil), children...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].SubmitTime != sorted[j].SubmitTime {
			return sorted[i].SubmitTime > sorted[j].SubmitTime
		}
		return sorted[i].ID > sorted[j].ID
	})
	latest := sorted[0]
	if latest.Stop {
		return nil
	}
	ns := parent.ns()
	allocs := allocsByJob[jobKey{namespace: ns, jobID: latest.ID}]
	submitAt := unixNS(latest.SubmitTime)
	withinGrace := !submitAt.IsZero() && now.Sub(submitAt) < jobHealthGracePeriod

	var reasons []string
	if latest.Status == "pending" && !withinGrace {
		reasons = append(reasons, fmt.Sprintf("最近一次周期实例 %s 处于 pending 状态无法调度", latest.ID))
		for _, er := range fetchEvalFailureReasons(ctx, client, ns, latest.ID) {
			reasons = append(reasons, "调度原因："+er)
		}
	}

	// Check running tasks crash-looping.
	for _, a := range allocs {
		if a.DesiredStatus == "run" && a.ClientStatus == "running" {
			reasons = append(reasons, inspectRunningAllocTasks(c.ID, a, now, prevRestarts)...)
		}
	}

	// Check latest allocation per task group of the latest periodic child.
	if tgReasons := latestBatchGroupFailures(allocs, now, 0, fmt.Sprintf("最近一次周期实例 %s ", latest.ID)); len(tgReasons) > 0 {
		reasons = append(reasons, tgReasons...)
	} else if latest.Status == "dead" {
		_, _, _, complete, failed, lost := latest.allocTotals()
		if (failed > 0 || lost > 0) && complete == 0 {
			reasons = append(reasons, fmt.Sprintf("最近一次周期实例 %s 执行失败（失败 %d / 失联 %d）", latest.ID, failed, lost))
		}
	}

	if len(reasons) == 0 {
		return nil
	}
	return buildJobOutcome(c, ns, parent.ID, "periodic", latest.Status, "warning", dedupeLines(reasons))
}

func evaluateParameterizedJob(
	ctx context.Context,
	client *nomad.Client,
	c *db.Cluster,
	parent nomadJobListItem,
	children []nomadJobListItem,
	allocsByJob map[jobKey][]nomadAllocItem,
	now time.Time,
	prevRestarts map[string]uint64,
) *jobEvalOutcome {
	if len(children) == 0 {
		return nil
	}
	sorted := append([]nomadJobListItem(nil), children...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].SubmitTime != sorted[j].SubmitTime {
			return sorted[i].SubmitTime > sorted[j].SubmitTime
		}
		return sorted[i].ID > sorted[j].ID
	})
	ns := parent.ns()
	var (
		failedChildren int
		reasons        []string
	)
	for _, child := range sorted {
		if child.Stop {
			continue
		}
		out := evaluateBatchJob(ctx, client, c, child, allocsByJob[jobKey{namespace: ns, jobID: child.ID}], now, prevRestarts)
		if out == nil {
			continue
		}
		failedChildren++
		if len(reasons) < 3 {
			reasons = append(reasons, fmt.Sprintf("派发实例 %s：%s", child.ID, out.alert.Summary))
		}
	}
	if failedChildren == 0 {
		return nil
	}
	if failedChildren > len(reasons) {
		reasons = append(reasons, fmt.Sprintf("其余还有 %d 个异常派发实例未逐条列出", failedChildren-len(reasons)))
	}
	return buildJobOutcome(c, ns, parent.ID, "parameterized", fmt.Sprintf("%d 个派发实例异常", failedChildren), "warning", dedupeLines(reasons))
}

func evaluateBatchJob(
	ctx context.Context,
	client *nomad.Client,
	c *db.Cluster,
	j nomadJobListItem,
	allocs []nomadAllocItem,
	now time.Time,
	prevRestarts map[string]uint64,
) *jobEvalOutcome {
	ns := j.ns()
	submitAt := unixNS(j.SubmitTime)
	withinGrace := !submitAt.IsZero() && now.Sub(submitAt) < jobHealthGracePeriod

	var reasons []string
	if j.Status == "pending" && !withinGrace {
		reasons = append(reasons, "批处理 Job 处于 pending 状态未能调度")
		for _, er := range fetchEvalFailureReasons(ctx, client, ns, j.ID) {
			reasons = append(reasons, "调度原因："+er)
		}
	}

	for _, a := range allocs {
		if a.DesiredStatus == "run" && a.ClientStatus == "running" {
			reasons = append(reasons, inspectRunningAllocTasks(c.ID, a, now, prevRestarts)...)
		}
	}

	if tgReasons := latestBatchGroupFailures(allocs, now, jobHealthBatchWindow, ""); len(tgReasons) > 0 {
		reasons = append(reasons, tgReasons...)
	} else if j.Status == "dead" && len(allocs) == 0 {
		_, _, _, complete, failed, lost := j.allocTotals()
		if (failed > 0 || lost > 0) && complete == 0 && (submitAt.IsZero() || now.Sub(submitAt) <= jobHealthBatchWindow) {
			reasons = append(reasons, fmt.Sprintf("批处理 Job 运行失败（失败 %d / 失联 %d）", failed, lost))
		}
	}

	if len(reasons) == 0 {
		return nil
	}
	return buildJobOutcome(c, ns, j.ID, j.Type, j.Status, "warning", dedupeLines(reasons))
}

func latestBatchGroupFailures(allocs []nomadAllocItem, now time.Time, window time.Duration, prefix string) []string {
	if len(allocs) == 0 {
		return nil
	}
	latestByGroup := map[string]nomadAllocItem{}
	for _, a := range allocs {
		prev, ok := latestByGroup[a.TaskGroup]
		if !ok || isLaterBatchAlloc(a, prev) {
			latestByGroup[a.TaskGroup] = a
		}
	}
	groups := make([]string, 0, len(latestByGroup))
	for g := range latestByGroup {
		groups = append(groups, g)
	}
	sort.Strings(groups)
	var reasons []string
	for _, g := range groups {
		a := latestByGroup[g]
		if a.ClientStatus != "failed" && a.ClientStatus != "lost" {
			continue
		}
		at := allocTime(a)
		if window > 0 && !at.IsZero() && now.Sub(at) > window {
			continue
		}
		detail := allocFailureDetail(a)
		base := fmt.Sprintf("%s任务组 %s 副本 %s%s 执行%s", prefix, g, shortAllocID(a.ID), nodeLabel(a.NodeName), statusWord(a.ClientStatus))
		if detail != "" {
			base += "：" + detail
		}
		reasons = append(reasons, base)
	}
	return reasons
}

func inspectRunningAllocTasks(clusterID string, a nomadAllocItem, now time.Time, prevRestarts map[string]uint64) []string {
	if len(a.TaskStates) == 0 {
		return nil
	}
	names := make([]string, 0, len(a.TaskStates))
	for name := range a.TaskStates {
		names = append(names, name)
	}
	sort.Strings(names)
	shortID := shortAllocID(a.ID)
	nodeTag := nodeLabel(a.NodeName)
	var out []string
	for _, name := range names {
		ts := a.TaskStates[name]
		if ts.State == "dead" && ts.Failed {
			msg := fmt.Sprintf("副本 %s%s 任务 %s 异常退出", shortID, nodeTag, name)
			if detail := latestTaskFailureMessage(ts); detail != "" {
				msg += "：" + detail
			}
			out = append(out, msg)
			continue
		}
		recentRestart := recentRestartEvents(ts.Events, now, jobHealthCrashLoopWindow) >= 2
		if prev, ok := prevRestarts[restartKey(clusterID, a.ID, name)]; ok && ts.Restarts >= prev+2 {
			recentRestart = true
		}
		if recentRestart {
			msg := fmt.Sprintf("副本 %s%s 任务 %s 近期频繁重启（累计 %d 次）", shortID, nodeTag, name, ts.Restarts)
			if detail := latestTaskFailureMessage(ts); detail != "" {
				msg += "：" + detail
			}
			out = append(out, msg)
		}
	}
	return out
}

func failedCheckMessages(shortID, nodeTag string, checks map[string]nomadCheckResult) []string {
	keys := make([]string, 0, len(checks))
	for k := range checks {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var out []string
	for _, k := range keys {
		chk := checks[k]
		st := strings.ToLower(strings.TrimSpace(chk.Status))
		if st != "failure" {
			continue
		}
		svc := chk.Service
		if svc == "" {
			svc = chk.Group
		}
		name := chk.Check
		if name == "" {
			name = k
		}
		msg := fmt.Sprintf("服务 %s 健康检查 %s 失败（副本 %s%s）", svc, name, shortID, nodeTag)
		if output := trimSingleLine(chk.Output, 180); output != "" {
			msg += "：" + output
		}
		out = append(out, msg)
	}
	return out
}

func fetchAllocChecksBatch(ctx context.Context, client *nomad.Client, allocIDs []string) (map[string]map[string]nomadCheckResult, map[string]bool) {
	out := make(map[string]map[string]nomadCheckResult, len(allocIDs))
	failed := make(map[string]bool)
	if len(allocIDs) == 0 {
		return out, failed
	}
	workers := jobHealthCheckWorkers
	if len(allocIDs) < workers {
		workers = len(allocIDs)
	}
	ch := make(chan string, len(allocIDs))
	for _, id := range allocIDs {
		ch <- id
	}
	close(ch)
	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for id := range ch {
				if ctx.Err() != nil {
					return
				}
				var checks map[string]nomadCheckResult
				if err := client.Request(ctx, http.MethodGet, "client/allocation/"+url.PathEscape(id)+"/checks", nil, &checks); err != nil {
					mu.Lock()
					failed[id] = true
					mu.Unlock()
					continue
				}
				if len(checks) > 0 {
					mu.Lock()
					out[id] = checks
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	return out, failed
}

func fetchEvalFailureReasons(ctx context.Context, client *nomad.Client, namespace, jobID string) []string {
	var evals []nomadEvalItem
	path := "job/" + url.PathEscape(jobID) + "/evaluations?namespace=" + url.QueryEscape(namespace)
	if err := client.Request(ctx, http.MethodGet, path, nil, &evals); err != nil || len(evals) == 0 {
		return nil
	}
	sort.Slice(evals, func(i, j int) bool {
		if evals[i].ModifyIndex != evals[j].ModifyIndex {
			return evals[i].ModifyIndex > evals[j].ModifyIndex
		}
		return evals[i].CreateIndex > evals[j].CreateIndex
	})
	for _, ev := range evals {
		if reasons := jobs.ExplainFailedTGAllocs(ev.FailedTGAllocs); len(reasons) > 0 {
			return reasons
		}
		if d := strings.TrimSpace(ev.StatusDescription); d != "" {
			return []string{trimSingleLine(d, 180)}
		}
	}
	return nil
}

func jobDesiredCountZero(ctx context.Context, client *nomad.Client, namespace, jobID string) bool {
	var raw struct {
		TaskGroups []struct {
			Count *int `json:"Count"`
		} `json:"TaskGroups"`
	}
	path := "job/" + url.PathEscape(jobID) + "?namespace=" + url.QueryEscape(namespace)
	if err := client.Request(ctx, http.MethodGet, path, nil, &raw); err != nil || len(raw.TaskGroups) == 0 {
		return false
	}
	total := 0
	for _, tg := range raw.TaskGroups {
		if tg.Count != nil && *tg.Count > 0 {
			total += *tg.Count
		}
	}
	return total == 0
}

func buildJobOutcome(c *db.Cluster, ns, jobID, jobType, status, severity string, reasons []string) *jobEvalOutcome {
	key := jobProblemKey(c.ID, ns, jobID)
	jobRef := jobID
	if ns != "" && ns != "default" {
		jobRef = ns + "/" + jobID
	}
	title := fmt.Sprintf("集群 %s · Job %s（%s）异常", c.Name, jobRef, status)
	summary := reasons[0]
	return &jobEvalOutcome{
		alert: JobAlert{
			ClusterID:   c.ID,
			ClusterName: c.Name,
			Namespace:   ns,
			JobID:       jobID,
			JobType:     jobType,
			Status:      status,
			Severity:    severity,
			Summary:     summary,
			Reasons:     reasons,
		},
		problem: healthProblem{
			Key:   key,
			Title: title,
			Lines: reasons,
		},
	}
}

func jobProblemKey(clusterID, namespace, jobID string) string {
	return "job:" + clusterID + ":" + namespace + ":" + jobID
}

func restartKey(clusterID, allocID, taskName string) string {
	return clusterID + ":" + allocID + ":" + taskName
}

func stalePendingAllocs(allocs []nomadAllocItem, now time.Time) []nomadAllocItem {
	var stale []nomadAllocItem
	for _, a := range allocs {
		if a.DesiredStatus != "run" || a.NextAllocation != "" || a.ClientStatus != "pending" {
			continue
		}
		at := unixNS(a.CreateTime)
		if at.IsZero() || now.Sub(at) >= jobHealthGracePeriod {
			stale = append(stale, a)
		}
	}
	sort.Slice(stale, func(i, j int) bool { return stale[i].ID < stale[j].ID })
	return stale
}

func stalePendingReasons(stale []nomadAllocItem, now time.Time) []string {
	if len(stale) == 0 {
		return nil
	}
	out := make([]string, 0, len(stale))
	for _, a := range stale {
		base := fmt.Sprintf("副本 %s%s 长时间处于启动中状态", shortAllocID(a.ID), nodeLabel(a.NodeName))
		if at := unixNS(a.CreateTime); !at.IsZero() && now.After(at) {
			base += fmt.Sprintf("（已持续%s）", spaced(humanDuration(now.Sub(at))))
		}
		if detail := allocPendingDetail(a); detail != "" {
			base += "：" + detail
		}
		out = append(out, base)
	}
	return out
}

func allocPendingDetail(a nomadAllocItem) string {
	names := make([]string, 0, len(a.TaskStates))
	for name := range a.TaskStates {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		ts := a.TaskStates[name]
		if ts.State != "running" {
			if msg := latestTaskEventMessage(ts); msg != "" {
				return fmt.Sprintf("任务 %s：%s", name, msg)
			}
		}
	}
	for _, name := range names {
		if msg := latestTaskEventMessage(a.TaskStates[name]); msg != "" {
			return fmt.Sprintf("任务 %s：%s", name, msg)
		}
	}
	return trimSingleLine(a.ClientDescription, 180)
}

func latestTaskEventMessage(ts nomadTaskState) string {
	if msg := latestTaskFailureMessage(ts); msg != "" {
		return msg
	}
	for i := len(ts.Events) - 1; i >= 0; i-- {
		ev := ts.Events[i]
		for _, cand := range []string{ev.DisplayMessage, ev.Message, ev.DriverMessage, ev.Type} {
			if s := strings.TrimSpace(cand); s != "" {
				return trimSingleLine(s, 180)
			}
		}
	}
	return ""
}

func hasHealthyReplacement(dep *nomadDeploymentItem) bool {
	if dep == nil || len(dep.TaskGroups) == 0 {
		return false
	}
	for _, tg := range dep.TaskGroups {
		if tg.UnhealthyAllocs > 0 {
			return false
		}
	}
	return true
}

func latestAllocFailureSummary(allocs []nomadAllocItem) string {
	var latest *nomadAllocItem
	for i := range allocs {
		a := &allocs[i]
		if a.ClientStatus != "failed" && a.ClientStatus != "lost" {
			continue
		}
		if latest == nil || allocTime(*a).After(allocTime(*latest)) {
			latest = a
		}
	}
	if latest == nil {
		return ""
	}
	detail := allocFailureDetail(*latest)
	if detail == "" {
		return ""
	}
	return fmt.Sprintf("最近失败副本 %s%s：%s", shortAllocID(latest.ID), nodeLabel(latest.NodeName), detail)
}

func allocFailureDetail(a nomadAllocItem) string {
	names := make([]string, 0, len(a.TaskStates))
	for name := range a.TaskStates {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		ts := a.TaskStates[name]
		if ts.Failed || ts.State == "dead" {
			if msg := latestTaskFailureMessage(ts); msg != "" {
				return fmt.Sprintf("任务 %s：%s", name, msg)
			}
		}
	}
	for _, name := range names {
		if msg := latestTaskFailureMessage(a.TaskStates[name]); msg != "" {
			return fmt.Sprintf("任务 %s：%s", name, msg)
		}
	}
	return trimSingleLine(a.ClientDescription, 180)
}

func latestTaskFailureMessage(ts nomadTaskState) string {
	for i := len(ts.Events) - 1; i >= 0; i-- {
		ev := ts.Events[i]
		if msg := strings.TrimSpace(ev.DisplayMessage); msg != "" && !isBenignEventType(ev.Type) {
			return trimSingleLine(msg, 180)
		}
		for _, cand := range []string{ev.SetupError, ev.DriverMessage, ev.DownloadError, ev.ValidationError, ev.KillReason, ev.KillError, ev.Message} {
			if s := strings.TrimSpace(cand); s != "" && !isBenignEventType(ev.Type) {
				return trimSingleLine(s, 180)
			}
		}
		if ev.ExitCode != 0 {
			return fmt.Sprintf("退出码 %d", ev.ExitCode)
		}
	}
	for i := len(ts.Events) - 1; i >= 0; i-- {
		if msg := strings.TrimSpace(ts.Events[i].DisplayMessage); msg != "" {
			return trimSingleLine(msg, 180)
		}
	}
	return ""
}

func isBenignEventType(typ string) bool {
	switch strings.ToLower(strings.TrimSpace(typ)) {
	case "received", "task setup", "building task directory", "started", "restarting":
		return true
	}
	return false
}

func clusterIDFromJobKey(key string) string {
	rest, ok := strings.CutPrefix(key, "job:")
	if !ok {
		return ""
	}
	cid, _, ok := strings.Cut(rest, ":")
	if !ok {
		return ""
	}
	return cid
}

func depHealedInPlace(dep *nomadDeploymentItem, activeAllocs []nomadAllocItem, checkErrAllocs map[string]bool) bool {
	if dep == nil || len(dep.TaskGroups) == 0 {
		return false
	}
	desiredTotal := 0
	for _, tg := range dep.TaskGroups {
		if tg.DesiredTotal > 0 {
			desiredTotal += tg.DesiredTotal
		}
	}
	if desiredTotal == 0 {
		return false
	}
	runningForDep := 0
	for _, a := range activeAllocs {
		if a.ClientStatus != "running" || checkErrAllocs[a.ID] {
			continue
		}
		sameDep := a.DeploymentID != "" && a.DeploymentID == dep.ID
		sameVer := dep.JobVersion != nil && a.JobVersion != nil && *a.JobVersion == *dep.JobVersion
		if sameDep || sameVer {
			runningForDep++
		}
	}
	return runningForDep >= desiredTotal
}

func isLaterBatchAlloc(a, prev nomadAllocItem) bool {
	if a.NextAllocation == "" && prev.NextAllocation != "" {
		return true
	}
	if a.NextAllocation != "" && prev.NextAllocation == "" {
		return false
	}
	return allocTime(a).After(allocTime(prev))
}

func recentRestartEvents(events []nomadTaskEvent, now time.Time, window time.Duration) int {
	restarting, terminated := 0, 0
	for _, ev := range events {
		at := unixNS(ev.Time)
		if at.IsZero() || now.Sub(at) > window || at.After(now.Add(time.Minute)) {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(ev.Type)) {
		case "restarting":
			restarting++
		case "terminated":
			terminated++
		}
	}
	if restarting > 0 {
		return restarting
	}
	return terminated
}

func unixNS(ns int64) time.Time {
	if ns <= 0 {
		return time.Time{}
	}
	return time.Unix(0, ns)
}

func allocTime(a nomadAllocItem) time.Time {
	if a.ModifyTime > a.CreateTime && a.ModifyTime > 0 {
		return time.Unix(0, a.ModifyTime)
	}
	return unixNS(a.CreateTime)
}

func shortAllocID(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}

func nodeLabel(name string) string {
	if strings.TrimSpace(name) == "" {
		return ""
	}
	return "（节点 " + name + "）"
}

func statusWord(st string) string {
	switch st {
	case "failed":
		return "失败"
	case "lost":
		return "失联"
	default:
		return "异常（" + st + "）"
	}
}

func trimSingleLine(s string, maxRunes int) string {
	s = strings.Join(strings.Fields(s), " ")
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "…"
}

func dedupeLines(xs []string) []string {
	seen := make(map[string]bool, len(xs))
	out := make([]string, 0, len(xs))
	for _, x := range xs {
		if x == "" || seen[x] {
			continue
		}
		seen[x] = true
		out = append(out, x)
	}
	return out
}
