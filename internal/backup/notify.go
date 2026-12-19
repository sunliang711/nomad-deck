package backup

import (
	"fmt"
	"strings"

	"nomad-deck/internal/notify"
)

func (s *Service) notifyBackupResult(eventKey, title, objectName string, sizeBytes int64, targets []TargetResult, err error, trigger string) {
	if s == nil || s.Notify == nil {
		return
	}
	succeeded := err == nil
	statusText := "成功"
	if !succeeded {
		statusText = "失败"
	}
	subject := fmt.Sprintf("%s%s", title, statusText)
	var b strings.Builder
	fmt.Fprintf(&b, "任务：%s\n触发方式：%s\n状态：%s\n", title, trigger, statusText)
	if objectName != "" {
		fmt.Fprintf(&b, "归档对象：%s (%d 字节)\n", objectName, sizeBytes)
	}
	for _, t := range targets {
		if t.Error != "" {
			fmt.Fprintf(&b, "- 目标 %s (%s): 失败 - %s\n", t.TargetName, t.TargetType, t.Error)
		} else {
			fmt.Fprintf(&b, "- 目标 %s (%s): 校验通过 (%s)\n", t.TargetName, t.TargetType, t.Object)
		}
	}
	if err != nil {
		fmt.Fprintf(&b, "错误详情：%s\n", err.Error())
	}
	s.Notify.Dispatch(notify.Event{
		Key:          eventKey,
		Succeeded:    succeeded,
		Subject:      subject,
		Body:         b.String(),
		ResourceType: "backup",
		ResourceName: objectName,
		RecoveryKey:  "backup:" + eventKey + ":" + title,
	})
}
