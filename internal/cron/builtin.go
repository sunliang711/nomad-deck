package cron

import (
	"context"
	"errors"
	"fmt"

	"nomad-deck/internal/db"
)

// SkipError marks a run that had nothing to do (recorded as skipped).
type SkipError struct{ Reason string }

func (e *SkipError) Error() string { return e.Reason }

// Skip returns a SkipError.
func Skip(format string, args ...any) error { return &SkipError{Reason: fmt.Sprintf(format, args...)} }

// BuiltinDef is the default definition of a built-in job.
type BuiltinDef struct {
	Key          string
	Name         string
	Description  string
	ScheduleType string
	Expr         string
	TimeoutSec   int
	ConfigJSON   string
}

// Builtins lists the built-in jobs with their default schedules.
var Builtins = []BuiltinDef{
	{"cluster_health_check", "主机与集群健康巡检", "定时探测纳管主机在线状态、时钟偏差以及 Nomad / Vault 集群健康情况。", "cron", "*/5 * * * *", 300, `{"abnormal_interval":"2m"}`},
	{"job_health_check", "Job 中心健康巡检", "定时巡检各 Nomad 集群内运行中的 Job 副本、服务健康检查、频繁重启以及周期/批处理任务失败情况。", "every_10_minutes", "*/10 * * * *", 300, `{"abnormal_interval":"2m"}`},
	{"host_firewall_sync", "主机防火墙域名同步", "定期解析已启用防火墙主机的白名单域名，检测 IP 变动或远端规则缺失时通过 SSH 自动更新。", "cron", "*/5 * * * *", 300, ""},
	{"cert_expiry_check", "证书临期检查", "巡检集群 mTLS CA 与节点证书剩余有效期，触发仪表盘预警。", "cron", "0 8 * * *", 300, ""},
	{"vault_token_renew", "Vault 运维 Token 续租", "自动续租 Vault 运维 Token，防止托管运维权限过期。", "cron", "0 */6 * * *", 300, ""},
	{"vault_auto_unseal_watch", "Vault 自动解封巡检", "巡检已启用自动解封的 Vault 节点并在重启密封后自动解封。", "cron", "*/2 * * * *", 300, ""},
	{"raft_snapshot_backup", "集群 Raft 快照备份", "定期采集 Nomad 与 Vault 集群 Raft 状态快照并按策略清理旧快照。", "cron", "0 3 * * *", 1800, ""},
	{db.SafeKeepBackupJobKey, db.SafeKeepBackupJobName, "将控制面数据库与集群快照打包加密，同步至 SafeKeep 灾备目标。", "weekly", "0 0 * * 1", 1800, ""},
	{"self_update_check", "NomadDeck 新版本检查", "检查 GitHub Release 新版本并更新仪表盘新版本提示状态。", "cron", "0 */6 * * *", 300, ""},
	{"system_proxy_check", "系统代理连通性检测", "定时通过已配置的系统代理探测 HashiCorp、Docker 与 GitHub 目标连通性及出口 IP。", "cron", "*/30 * * * *", 300, `{"abnormal_interval":"2m"}`},
	{"cleanup_audit_logs", "审计日志清理", "按保留时长清理过期的审计日志记录。", "cron", "0 2 * * *", 600, ""},
	{"cleanup_operation_logs", "运维任务日志清理", "按保留时长清理过期的异步运维任务日志与定时执行历史。", "cron", "30 2 * * *", 600, ""},
	{"release_cache_cleanup", "安装包缓存清理", "删除超过保留时长未使用、且没有集群或主机在用的 Nomad / Vault / CNI / Docker 安装包缓存。", "cron", "0 4 1 * *", 600, ""},
}

func builtinDescription(key string) string {
	for _, b := range Builtins {
		if b.Key == key {
			return b.Description
		}
	}
	return ""
}

// Seed inserts missing built-in jobs; existing ones keep their edits.
func (s *Scheduler) Seed(ctx context.Context) error {
	for _, b := range Builtins {
		if _, err := db.GetCronJobByKey(ctx, s.DB.Reader, b.Key); err == nil {
			continue
		}
		cfg := b.ConfigJSON
		if cfg == "" {
			cfg = "{}"
		}
		j := &db.CronJob{
			ID: db.NewID(), JobKey: b.Key, Name: b.Name, ScheduleType: b.ScheduleType, CronExpr: b.Expr,
			TimeoutSeconds: b.TimeoutSec, OverlapPolicy: "skip_if_running", MisfirePolicy: "skip",
			Enabled: true, PayloadJSON: "{}", ConfigJSON: cfg, IsBuiltin: true, UpdatedAt: s.DB.Now(),
		}
		if err := db.InsertCronJob(ctx, s.DB.Writer, j); err != nil && !errors.Is(err, db.ErrUnique) {
			return err
		}
	}
	return nil
}
