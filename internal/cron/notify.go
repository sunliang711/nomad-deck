package cron

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"nomad-deck/internal/db"
	"nomad-deck/internal/notify"
)

func (s *Scheduler) notifyRunOutcome(j *db.CronJob, rec *db.CronRun, status, summary, detail string) {
	if s == nil || s.Notify == nil || j == nil || status == db.RunSkipped {
		return
	}
	succeeded := status == db.RunSuccess
	outcomeLabel := "执行成功"
	if status == db.RunTimeout {
		outcomeLabel = "执行超时"
	} else if !succeeded {
		outcomeLabel = "执行失败"
	}

	buildBody := func() string {
		var b strings.Builder
		fmt.Fprintf(&b, "定时任务：%s (%s)\n状态：%s\n", j.Name, j.JobKey, outcomeLabel)
		if summary != "" {
			fmt.Fprintf(&b, "摘要：%s\n", summary)
		}
		if rec != nil {
			fmt.Fprintf(&b, "运行记录 ID：%s\n", rec.ID)
		}
		if detail = strings.TrimSpace(detail); detail != "" {
			if len(detail) > 2000 {
				detail = detail[:2000] + "\n...（已截断）"
			}
			fmt.Fprintf(&b, "\n日志详情：\n%s\n", detail)
		}
		return b.String()
	}

	switch j.JobKey {
	case "control_plane_backup":
		// backup.Service dispatches EventBackupControlPlane for actual runs; only
		// notify here if it failed before entering backup.Service.
		if !succeeded && strings.Contains(summary, "不可用") {
			s.Notify.Dispatch(notify.Event{
				Key:          notify.EventBackupControlPlane,
				Succeeded:    false,
				Subject:      "控制面定时灾备" + outcomeLabel,
				Body:         buildBody(),
				ResourceType: "cron_job",
				ResourceID:   j.ID,
				ResourceName: j.Name,
			})
		}
	case "raft_snapshot_backup":
		s.Notify.Dispatch(notify.Event{
			Key:          notify.EventBackupRaftSnapshot,
			Succeeded:    succeeded,
			Subject:      "Raft 快照定时备份" + outcomeLabel,
			Body:         buildBody(),
			ResourceType: "cron_job",
			ResourceID:   j.ID,
			ResourceName: j.Name,
		})
	case "host_firewall_sync":
		s.Notify.Dispatch(notify.Event{
			Key:          notify.EventCronFirewallSync,
			Succeeded:    succeeded,
			Subject:      "主机防火墙域名同步" + outcomeLabel,
			Body:         buildBody(),
			ResourceType: "cron_job",
			ResourceID:   j.ID,
			ResourceName: j.Name,
		})
	case "vault_token_renew", "vault_auto_unseal_watch":
		if j.JobKey == "vault_auto_unseal_watch" && succeeded && strings.Contains(summary, "未发现需要解封") {
			return
		}
		s.Notify.Dispatch(notify.Event{
			Key:          notify.EventCronVaultOps,
			Succeeded:    succeeded,
			Subject:      fmt.Sprintf("%s%s", j.Name, outcomeLabel),
			Body:         buildBody(),
			ResourceType: "cron_job",
			ResourceID:   j.ID,
			ResourceName: j.Name,
		})
	case "system_proxy_check":
		if succeeded {
			s.Notify.ClearCooldown("cron:proxy_check")
		}
		s.Notify.Dispatch(notify.Event{
			Key:          notify.EventSystemProxyCheck,
			Succeeded:    succeeded,
			Subject:      "系统代理定时巡检" + outcomeLabel,
			Body:         buildBody(),
			ResourceType: "cron_job",
			ResourceID:   j.ID,
			ResourceName: j.Name,
			DedupKey:     dedupIfFailed(succeeded, "cron:proxy_check"),
			Cooldown:     time.Hour,
		})
	case "self_update_check":
		if !succeeded {
			s.Notify.Dispatch(notify.Event{
				Key:          notify.EventSelfUpdate,
				Succeeded:    false,
				Subject:      "控制面版本检查" + outcomeLabel,
				Body:         buildBody(),
				ResourceType: "cron_job",
				ResourceID:   j.ID,
				ResourceName: j.Name,
				DedupKey:     "cron:self_update_check_err",
				Cooldown:     6 * time.Hour,
			})
			return
		}
		if strings.Contains(summary, "发现新版本") {
			s.Notify.Dispatch(notify.Event{
				Key:          notify.EventSelfUpdate,
				Succeeded:    true,
				Subject:      "控制面" + summary,
				Body:         buildBody(),
				ResourceType: "cron_job",
				ResourceID:   j.ID,
				ResourceName: j.Name,
				DedupKey:     "cron:self_update:" + summary,
				Cooldown:     24 * time.Hour,
			})
		}
	default:
		if j.JobKey == "" {
			var pl CustomPayload
			_ = jsonUnmarshalPayload(j.PayloadJSON, &pl)
			if pl.Type == "backup_target" {
				return // already notified cleanly by backup.Service
			}
		}
		if !succeeded {
			s.Notify.Dispatch(notify.Event{
				Key:          notify.EventCronHealthAlert,
				Succeeded:    false,
				Subject:      fmt.Sprintf("定时任务异常：%s（%s）", j.Name, outcomeLabel),
				Body:         buildBody(),
				ResourceType: "cron_job",
				ResourceID:   j.ID,
				ResourceName: j.Name,
				DedupKey:     "cron:fail:" + j.ID,
				Cooldown:     time.Hour,
			})
		}
	}
}

func dedupIfFailed(succeeded bool, key string) string {
	if succeeded {
		return ""
	}
	return key
}

func jsonUnmarshalPayload(raw string, dst *CustomPayload) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	return json.Unmarshal([]byte(raw), dst)
}
