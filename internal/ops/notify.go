package ops

import (
	"fmt"
	"strings"

	"nomad-deck/internal/db"
	"nomad-deck/internal/notify"
)

func (e *Engine) notifyCompletion(rec *db.OperationTask, status, errMsg string) {
	if e == nil || e.Notify == nil || rec == nil {
		return
	}
	if rec.Action == "cron.raft_snapshot_backup" || rec.Action == "system.self_update" {
		return
	}
	var succeeded bool
	var statusZH string
	switch status {
	case db.TaskSuccess:
		succeeded = true
		statusZH = "执行成功"
	case db.TaskFailed:
		succeeded = false
		statusZH = "执行失败"
	case db.TaskRolledBack:
		succeeded = false
		statusZH = "已回滚"
	default:
		return
	}
	subject := fmt.Sprintf("运维任务 %s：%s", statusZH, rec.Action)
	var b strings.Builder
	fmt.Fprintf(&b, "任务 ID：%s\n动作：%s\n状态：%s\n", rec.ID, rec.Action, statusZH)
	if rec.TargetType != "" || rec.TargetID != "" {
		fmt.Fprintf(&b, "目标：%s %s\n", rec.TargetType, rec.TargetID)
	}
	if rec.TriggeredBy != "" {
		fmt.Fprintf(&b, "触发人：%s\n", rec.TriggeredBy)
	}
	if errMsg != "" {
		fmt.Fprintf(&b, "错误信息：%s\n", errMsg)
	}
	recoveryKey := ""
	if rec.TargetID != "" {
		recoveryKey = "ops:" + rec.TargetType + ":" + rec.TargetID + ":" + rec.Action
	}
	e.Notify.Dispatch(notify.Event{
		Key:          notify.EventOpsTask,
		Succeeded:    succeeded,
		Subject:      subject,
		Body:         b.String(),
		ResourceType: rec.TargetType,
		ResourceID:   rec.TargetID,
		ResourceName: rec.Action,
		RecoveryKey:  recoveryKey,
	})
}
