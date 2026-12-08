package cron

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/jobs"
	"nomad-deck/internal/migration"
)

// customType is an administrator-definable job kind.
type customType struct {
	// validate checks and normalizes a payload.
	validate func(ctx context.Context, raw json.RawMessage) (any, error)
	run      Handler
}

// CustomPayload is the union of custom job payload fields.
type CustomPayload struct {
	Selection     *migration.Selection `json:"selection,omitempty"`
	Type          string               `json:"type"`
	ClusterID     string               `json:"cluster_id,omitempty"`
	NodeID        string               `json:"node_id,omitempty"`
	IntegrationID string               `json:"integration_id,omitempty"`
	TargetID      string               `json:"target_id,omitempty"`
	Namespace     string               `json:"namespace,omitempty"`
	Keep          int                  `json:"keep,omitempty"`
}

func decodePayload(raw json.RawMessage) (*CustomPayload, error) {
	var p CustomPayload
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return nil, badRequest("payload 格式错误：%v", err)
	}
	return &p, nil
}

func (p *Platform) installCustom(s *Scheduler) {
	clusterOf := func(ctx context.Context, id string, types ...string) (*db.Cluster, error) {
		c, err := db.GetCluster(ctx, s.DB.Reader, id)
		if err != nil {
			return nil, badRequest("集群不存在")
		}
		for _, t := range types {
			if c.Type == t {
				return c, nil
			}
		}
		return nil, badRequest("集群类型不支持该任务")
	}
	s.mu.Lock()
	s.init()
	s.customs["cluster_snapshot"] = customType{
		validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if _, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault"); err != nil {
				return nil, err
			}
			return CustomPayload{Type: pl.Type, ClusterID: pl.ClusterID}, nil
		},
		run: func(ctx context.Context, r *Run) (string, error) {
			var pl CustomPayload
			_ = r.Payload(&pl)
			c, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault")
			if err != nil {
				return "", err
			}
			if c.InitState != db.InitInitialized || c.MaintenanceMode {
				return "", Skip("集群 %s 未初始化或处于维护态", c.Name)
			}
			return p.snapshotTask(ctx, s, r, []*db.Cluster{c}, "cluster.snapshot", c.ID, "scheduled")
		},
	}
	s.customs["doctor"] = customType{
		validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			switch {
			case pl.ClusterID != "" && pl.NodeID == "":
				if _, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault"); err != nil {
					return nil, err
				}
			case pl.NodeID != "" && pl.ClusterID == "":
				if _, err := db.GetNode(ctx, s.DB.Reader, pl.NodeID); err != nil {
					return nil, badRequest("主机不存在")
				}
			default:
				return nil, badRequest("cluster_id 与 node_id 需且仅需指定一个")
			}
			return CustomPayload{Type: pl.Type, ClusterID: pl.ClusterID, NodeID: pl.NodeID}, nil
		},
		run: func(ctx context.Context, r *Run) (string, error) {
			var pl CustomPayload
			_ = r.Payload(&pl)
			if pl.NodeID != "" {
				res, err := p.Hosts.Test(ctx, audit.ActorCron, pl.NodeID)
				if err != nil {
					return "", err
				}
				for _, w := range res.Warnings {
					r.Logf("警告：%s", w)
				}
				return fmt.Sprintf("主机 %s 体检完成，%d 条警告", res.Node.Name, len(res.Warnings)), nil
			}
			c, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault")
			if err != nil {
				return "", err
			}
			rep, err := p.Drivers[c.Type].Doctor(ctx, c.ID)
			if err != nil {
				return "", err
			}
			fails, warns := 0, 0
			for _, ck := range rep.Checks {
				switch ck.Status {
				case "FAIL":
					fails++
				case "WARN":
					warns++
				}
				if ck.Status != "OK" {
					r.Logf("[%s] %s %s：%s", ck.Status, ck.Node, ck.Name, ck.Message)
				}
			}
			sum := fmt.Sprintf("集群 %s 体检：%d 项失败，%d 项警告", c.Name, fails, warns)
			if fails > 0 {
				return sum, errors.New("体检存在失败项")
			}
			return sum, nil
		},
	}
	s.customs["nomad_job_export"] = customType{
		validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if _, err := clusterOf(ctx, pl.ClusterID, "nomad"); err != nil {
				return nil, err
			}
			if pl.Keep <= 0 {
				pl.Keep = DefaultExportRetention
			}
			if pl.Keep > 365 {
				return nil, badRequest("keep 不能超过 365")
			}
			if pl.Namespace == "" {
				pl.Namespace = "*"
			}
			return CustomPayload{Type: pl.Type, ClusterID: pl.ClusterID, Namespace: pl.Namespace, Keep: pl.Keep}, nil
		},
		run: func(ctx context.Context, r *Run) (string, error) {
			var pl CustomPayload
			_ = r.Payload(&pl)
			if p.Jobs == nil {
				return "", Skip("Job 中心不可用")
			}
			dir := filepath.Join(p.DataDir, "exports", pl.ClusterID)
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return "", err
			}
			name := "jobs-" + time.Now().UTC().Format("20060102T150405Z") + ".zip"
			tmp := filepath.Join(dir, "."+name+".tmp")
			f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
			if err != nil {
				return "", err
			}
			err = p.Jobs.Export(ctx, audit.ActorCron, pl.ClusterID, jobs.ExportInput{Namespace: pl.Namespace}, f)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				_ = os.Remove(tmp)
				return "", err
			}
			if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
				return "", err
			}
			removed := rotateFiles(dir, "jobs-", pl.Keep)
			r.Logf("导出文件 %s，轮转删除 %d 份旧导出", name, removed)
			return "Job 定义已导出为 " + name, nil
		},
	}
	s.customs["static_jwks_sync"] = customType{
		validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if _, err := db.GetIntegration(ctx, s.DB.Reader, pl.IntegrationID); err != nil {
				return nil, badRequest("联动配置不存在")
			}
			return CustomPayload{Type: pl.Type, IntegrationID: pl.IntegrationID}, nil
		},
		run: func(ctx context.Context, r *Run) (string, error) {
			var pl CustomPayload
			_ = r.Payload(&pl)
			if p.Integrations == nil {
				return "", Skip("联动模块不可用")
			}
			if err := p.Integrations.SyncStaticKeys(ctx, pl.IntegrationID, r.Logf); err != nil {
				return "", err
			}
			return "静态 JWKS 公钥已同步", nil
		},
	}
	s.customs["safekeep_backup"] = customType{
		validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if pl.ClusterID != "" {
				if _, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault"); err != nil {
					return nil, err
				}
			}
			if pl.TargetID != "" && p.ValidateBackupTarget != nil {
				if err := p.ValidateBackupTarget(ctx, pl.TargetID); err != nil {
					return nil, badRequest("备份目标不存在")
				}
			}
			if pl.Selection != nil {
				if pl.ClusterID != "" {
					return nil, badRequest("Raft 快照不接受迁移包数据选项")
				}
				if p.ValidateBackupSelection != nil {
					if err := p.ValidateBackupSelection(ctx, pl.Selection); err != nil {
						return nil, err
					}
				}
			}
			return CustomPayload{Type: pl.Type, TargetID: pl.TargetID, ClusterID: pl.ClusterID, Selection: pl.Selection}, nil
		},
		run: func(ctx context.Context, r *Run) (string, error) {
			var pl CustomPayload
			_ = r.Payload(&pl)
			if p.BackupTarget == nil {
				return "", Skip("灾备服务不可用")
			}
			return p.BackupTarget(ctx, r, pl.TargetID, pl.ClusterID, pl.Selection)
		},
	}
	s.mu.Unlock()
}

// JobInput creates or edits a job. Built-in jobs accept only schedule,
// policies, timeout, config and enabled.
type JobInput struct {
	Name           string          `json:"name"`
	ScheduleType   string          `json:"schedule_type"`
	CronExpr       string          `json:"cron_expr"`
	CronExpression string          `json:"cron_expression"`
	Timezone       *string         `json:"timezone"`
	TimeoutSeconds *int            `json:"timeout_seconds"`
	OverlapPolicy  string          `json:"overlap_policy"`
	MisfirePolicy  string          `json:"misfire_policy"`
	Enabled        *bool           `json:"enabled"`
	Payload        json.RawMessage `json:"payload"`
	Config         json.RawMessage `json:"config"`
}

func (in *JobInput) apply(s *Scheduler, ctx context.Context, j *db.CronJob) error {
	if in.Name != "" {
		if len([]rune(in.Name)) > 64 {
			return badRequest("名称不能超过 64 个字符")
		}
		j.Name = in.Name
	}
	expr := strings.TrimSpace(in.CronExpr)
	if expr == "" {
		expr = strings.TrimSpace(in.CronExpression)
	}
	tz := j.Timezone
	if in.Timezone != nil {
		tz = strings.TrimSpace(*in.Timezone)
		if tz == "Local" {
			return badRequest("请填写有效的 IANA 时区，例如 Asia/Singapore、Asia/Shanghai 或 UTC")
		}
	}
	kind := strings.TrimSpace(in.ScheduleType)
	if expr != "" || kind != "" || in.Timezone != nil {
		if expr == "" {
			expr = j.CronExpr
		}
		if kind == "" {
			if j.ScheduleType != "" {
				kind = j.ScheduleType
			} else {
				kind = "cron"
			}
		}
		effTZ := tz
		if effTZ == "" {
			effTZ = s.Timezone(ctx)
		}
		_, normKind, _, err := ValidateSchedule(kind, expr, effTZ)
		if err != nil {
			return badRequest("%v", err)
		}
		j.ScheduleType = normKind
		j.CronExpr = expr
		j.Timezone = tz
	}
	if in.TimeoutSeconds != nil {
		if *in.TimeoutSeconds < MinTimeoutSeconds || *in.TimeoutSeconds > MaxTimeoutSeconds {
			return badRequest("超时时间需在 %d～%d 秒之间", MinTimeoutSeconds, MaxTimeoutSeconds)
		}
		j.TimeoutSeconds = *in.TimeoutSeconds
	}
	if in.OverlapPolicy != "" {
		if in.OverlapPolicy != "skip_if_running" && in.OverlapPolicy != "queue_one" {
			return badRequest("overlap_policy 需为 skip_if_running 或 queue_one")
		}
		j.OverlapPolicy = in.OverlapPolicy
	}
	if in.MisfirePolicy != "" {
		if in.MisfirePolicy != "skip" && in.MisfirePolicy != "run_once" {
			return badRequest("misfire_policy 需为 skip 或 run_once")
		}
		j.MisfirePolicy = in.MisfirePolicy
	}
	if in.Enabled != nil {
		j.Enabled = *in.Enabled
	}
	if len(in.Config) > 0 && string(in.Config) != "null" {
		var cfg map[string]any
		if err := json.Unmarshal(in.Config, &cfg); err != nil {
			return badRequest("任务参数 config 格式不合法")
		}
		if rawRet, ok := cfg["retention"]; ok {
			retStr, _ := rawRet.(string)
			retStr = strings.TrimSpace(retStr)
			if retStr != "" {
				dur, err := ParseDuration(retStr)
				if err != nil || dur < time.Minute {
					return badRequest("保留时长需为合法时长且不小于 1m（例如 7d、30d、720h）")
				}
				cfg["retention"] = retStr
			} else {
				delete(cfg, "retention")
			}
		}
		for _, listKey := range []string{"ignore_namespaces", "ignore_job_prefixes"} {
			rawVal, ok := cfg[listKey]
			if !ok {
				continue
			}
			vals, err := parseConfigStringList(rawVal, listKey)
			if err != nil {
				return err
			}
			if len(vals) == 0 {
				delete(cfg, listKey)
			} else {
				cfg[listKey] = vals
			}
		}
		if rawRem, ok := cfg["reminder_interval"]; ok {
			remStr, ok := rawRem.(string)
			if !ok {
				return badRequest("持续异常提醒频率 reminder_interval 需为字符串（none、hourly 或 daily）")
			}
			switch strings.ToLower(strings.TrimSpace(remStr)) {
			case "", "none":
				delete(cfg, "reminder_interval")
			case "hourly":
				cfg["reminder_interval"] = "hourly"
			case "daily":
				cfg["reminder_interval"] = "daily"
			default:
				return badRequest("持续异常提醒频率仅支持 none（不重复）、hourly（每小时）或 daily（每天）")
			}
		}
		b, _ := json.Marshal(cfg)
		j.ConfigJSON = string(b)
	}
	if len(in.Payload) > 0 && string(in.Payload) != "null" {
		if j.IsBuiltin {
			return badRequest("内置任务不支持修改 payload")
		}
		var head struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal(in.Payload, &head)
		s.mu.Lock()
		ct, ok := s.customs[head.Type]
		s.mu.Unlock()
		if !ok {
			return badRequest("不支持的任务类型 %q（可选 cluster_snapshot、doctor、nomad_job_export、static_jwks_sync、safekeep_backup）", head.Type)
		}
		norm, err := ct.validate(ctx, in.Payload)
		if err != nil {
			return err
		}
		b, _ := json.Marshal(norm)
		j.PayloadJSON = string(b)
	}
	return nil
}

// Create adds a custom job.
func (s *Scheduler) Create(ctx context.Context, actor audit.Actor, in JobInput) (*db.CronJob, error) {
	if in.Name == "" || (in.CronExpr == "" && in.CronExpression == "") || len(in.Payload) == 0 {
		return nil, badRequest("name、cron_expr 与 payload 必填")
	}
	j := &db.CronJob{
		ID: db.NewID(), ScheduleType: "cron", TimeoutSeconds: DefaultTimeoutSeconds,
		OverlapPolicy: "skip_if_running", MisfirePolicy: "skip", Enabled: true, ConfigJSON: "{}",
	}
	j.JobKey = "custom-" + strings.ToLower(j.ID)
	if err := in.apply(s, ctx, j); err != nil {
		return nil, err
	}
	j.UpdatedAt = s.DB.Now()
	if j.Enabled {
		j.NextRunAt = s.next(ctx, j, s.now())
	}
	if err := db.InsertCronJob(ctx, s.DB.Writer, j); err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cron.create", ResourceType: "cron_job", ResourceID: j.ID,
		ResourceName: j.Name, Summary: map[string]any{"cron_expr": j.CronExpr, "timezone": j.Timezone, "timeout_seconds": j.TimeoutSeconds, "payload": json.RawMessage(j.PayloadJSON)}})
	s.poke()
	return j, nil
}

// Update edits a job.
func (s *Scheduler) Update(ctx context.Context, actor audit.Actor, id string, in JobInput) (*db.CronJob, error) {
	j, err := db.GetCronJob(ctx, s.DB.Reader, id)
	if err != nil {
		return nil, notFound()
	}
	if j.IsBuiltin && in.Name != "" && in.Name != j.Name {
		return nil, badRequest("内置任务不支持改名")
	}
	if err := in.apply(s, ctx, j); err != nil {
		return nil, err
	}
	j.UpdatedAt = s.DB.Now()
	j.NextRunAt = time.Time{}
	if j.Enabled {
		j.NextRunAt = s.next(ctx, j, s.now())
	}
	if err := db.UpdateCronJob(ctx, s.DB.Writer, j); err != nil {
		return nil, err
	}
	if j.JobKey == "job_health_check" && !j.Enabled {
		s.clearJobAlerts()
		if s.onJobHealthToggle != nil {
			s.onJobHealthToggle(false)
		}
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cron.update", ResourceType: "cron_job", ResourceID: j.ID,
		ResourceName: j.JobKey, Summary: map[string]any{
			"schedule_type": j.ScheduleType, "cron_expr": j.CronExpr, "timezone": j.Timezone,
			"timeout_seconds": j.TimeoutSeconds, "enabled": j.Enabled,
			"overlap_policy": j.OverlapPolicy, "misfire_policy": j.MisfirePolicy,
		}})
	s.poke()
	return j, nil
}

// Delete removes a custom job.
func (s *Scheduler) Delete(ctx context.Context, actor audit.Actor, id string) error {
	j, err := db.GetCronJob(ctx, s.DB.Reader, id)
	if err != nil {
		return notFound()
	}
	if j.IsBuiltin {
		return &auth.Error{Status: 409, Code: "builtin_job", Message: "内置任务不能删除，可将其停用"}
	}
	if s.Running(id) {
		return ErrAlreadyRunning
	}
	if err := db.DeleteCronJob(ctx, s.DB.Writer, id); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cron.delete", ResourceType: "cron_job", ResourceID: id,
		ResourceName: j.Name})
}

// JobView is a job with its running state and display metadata.
type JobView struct {
	*db.CronJob
	EffectiveTimezone string          `json:"effective_timezone"`
	Description       string          `json:"description"`
	Payload           json.RawMessage `json:"payload"`
	Config            json.RawMessage `json:"config"`
	Running           bool            `json:"running"`
}

// List returns all jobs.
func (s *Scheduler) List(ctx context.Context) ([]JobView, error) {
	js, err := db.ListCronJobs(ctx, s.DB.Reader)
	if err != nil {
		return nil, err
	}
	fallbackTZ := s.Timezone(ctx)
	out := []JobView{}
	for _, j := range js {
		effTZ := j.Timezone
		if effTZ == "" {
			effTZ = fallbackTZ
		}
		cfg := j.ConfigJSON
		if cfg == "" {
			cfg = "{}"
		}
		payload := j.PayloadJSON
		if payload == "" {
			payload = "{}"
		}
		out = append(out, JobView{
			CronJob:           j,
			EffectiveTimezone: effTZ,
			Description:       builtinDescription(j.JobKey),
			Payload:           json.RawMessage(payload),
			Config:            json.RawMessage(cfg),
			Running:           s.Running(j.ID),
		})
	}
	return out, nil
}

// Runs returns a job's history.
func (s *Scheduler) Runs(ctx context.Context, id string, limit int) ([]*db.CronRun, error) {
	if _, err := db.GetCronJob(ctx, s.DB.Reader, id); err != nil {
		return nil, notFound()
	}
	runs, err := db.ListCronRuns(ctx, s.DB.Reader, id, limit)
	if runs == nil {
		runs = []*db.CronRun{}
	}
	return runs, err
}

// RunsPage returns paginated run history and total count for one job.
func (s *Scheduler) RunsPage(ctx context.Context, id string, failedOnly bool, page, pageSize int) ([]*db.CronRun, int, error) {
	if _, err := db.GetCronJob(ctx, s.DB.Reader, id); err != nil {
		return nil, 0, notFound()
	}
	return db.ListCronRunsPage(ctx, s.DB.Reader, id, failedOnly, page, pageSize)
}

func parseConfigStringList(raw any, field string) ([]string, error) {
	if raw == nil {
		return nil, nil
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil, badRequest("任务参数 %s 需为字符串列表", field)
	}
	if len(arr) > 100 {
		return nil, badRequest("任务参数 %s 最多允许 100 项", field)
	}
	seen := make(map[string]bool, len(arr))
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		s, ok := item.(string)
		if !ok {
			return nil, badRequest("任务参数 %s 中的每一项都需为字符串", field)
		}
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		if len([]rune(s)) > 128 {
			return nil, badRequest("任务参数 %s 单项长度不能超过 128 个字符", field)
		}
		seen[s] = true
		out = append(out, s)
	}
	return out, nil
}
