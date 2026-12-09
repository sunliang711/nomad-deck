package notify

import (
	"fmt"
	"strings"

	"nomad-deck/internal/audit"
)

type auditMapping struct {
	eventKey string
	labelZH  string
}

var auditEventMap = map[string]auditMapping{
	// Migration
	"migration.export":          {EventMigrationOps, "导出环境迁移包"},
	"migration.import":          {EventMigrationOps, "导入环境迁移包"},
	"migration.activate":        {EventMigrationOps, "激活控制面"},
	"migration.workload_export": {EventMigrationOps, "导出工作负载迁移包"},
	"migration.workload_import": {EventMigrationOps, "导入工作负载迁移包"},

	// Destructive actions
	"cluster.delete":          {EventDestructiveAction, "删除集群配置"},
	"cluster.uninstall":       {EventDestructiveAction, "卸载集群"},
	"node.delete":             {EventDestructiveAction, "删除主机节点"},
	"ssh_key.delete":          {EventDestructiveAction, "删除 SSH 密钥"},
	"integration.delete":      {EventDestructiveAction, "删除集群联动"},
	"nomad.job_purge":         {EventDestructiveAction, "清除 Nomad Job"},
	"cluster.snapshot_delete": {EventDestructiveAction, "删除 Raft 快照"},

	// Secret access
	"nomad.management_token_reveal":  {EventSecretAccess, "查看 Nomad 管理密钥"},
	"nomad.acl_token_reveal":         {EventSecretAccess, "查看 Nomad ACL Token"},
	"vault.root_token":               {EventSecretAccess, "查看或操作 Vault 根密钥"},
	"backup.secret_reveal":           {EventSecretAccess, "查看 SafeKeep 备份凭据"},
	"settings.proxy_password_reveal": {EventSecretAccess, "查看系统代理密码"},
	"settings.smtp_password_reveal":  {EventSecretAccess, "查看 SMTP 邮件密码"},

	// Admin & core security
	"auth.password_change":       {EventAdminSecurity, "修改管理员登录密码"},
	"admin.create":               {EventAdminSecurity, "新增控制台账号"},
	"admin.role_change":          {EventAdminSecurity, "变更账号角色"},
	"admin.reset_password":       {EventAdminSecurity, "重置账号密码"},
	"admin.reset_password_local": {EventAdminSecurity, "本地 CLI 重置密码"},
	"admin.disable":              {EventAdminSecurity, "停用控制台账号"},
	"system.master_key_rotate":   {EventAdminSecurity, "轮换控制面主密钥"},
	"settings.master_key_rotate": {EventAdminSecurity, "轮换控制面主密钥"},

	// Self-update
	"system.self_update":                 {EventSelfUpdate, "执行控制面自更新"},
	"system.self_update_confirmed":       {EventSelfUpdate, "控制面自更新启动确认"},
	"system.self_update_rollback":        {EventSelfUpdate, "控制面版本回退"},
	"system.self_update_schedule_create": {EventSelfUpdate, "创建定时自更新计划"},
}

// AuditHook returns an audit callback that translates security, migration,
// destructive, and self-update audit events into notification dispatches.
func AuditHook(d *Dispatcher) func(audit.Event) {
	return func(ev audit.Event) {
		if d == nil {
			return
		}
		m, ok := auditEventMap[ev.Action]
		if !ok {
			return
		}
		succeeded := ev.Err == nil
		resultLabel := "成功"
		if !succeeded {
			resultLabel = "失败"
		}
		subject := fmt.Sprintf("安全与运维审计：%s（%s）", m.labelZH, resultLabel)
		var b strings.Builder
		fmt.Fprintf(&b, "动作：%s (%s)\n结果：%s\n", m.labelZH, ev.Action, resultLabel)
		if ev.Actor.Name != "" {
			fmt.Fprintf(&b, "操作人：%s", ev.Actor.Name)
			if ev.Actor.ClientIP != "" {
				fmt.Fprintf(&b, " (%s)", ev.Actor.ClientIP)
			}
			b.WriteByte('\n')
		}
		if ev.ResourceType != "" || ev.ResourceName != "" || ev.ResourceID != "" {
			target := strings.TrimSpace(fmt.Sprintf("%s %s %s", ev.ResourceType, ev.ResourceName, ev.ResourceID))
			fmt.Fprintf(&b, "目标资源：%s\n", target)
		}
		if ev.Err != nil {
			fmt.Fprintf(&b, "错误：%s\n", audit.RedactString(ev.Err.Error()))
		}
		d.Dispatch(Event{
			Key:          m.eventKey,
			Succeeded:    succeeded,
			Subject:      subject,
			Body:         b.String(),
			ResourceType: ev.ResourceType,
			ResourceID:   ev.ResourceID,
			ResourceName: ev.ResourceName,
		})
	}
}
