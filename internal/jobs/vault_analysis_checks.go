package jobs

import (
	"fmt"
	"strings"
)

// emitChecks adds the structured integration, role, KV mount and secret
// checks from what the task scan aggregated.
func (a *vaultAnalysis) emitChecks() {
	a.emitIntegrationCheck()
	for _, rName := range a.roleOrder {
		a.emitRoleCheck(a.roles[rName])
	}
	for _, mnt := range mapKeysSorted(a.missingMounts) {
		a.emitMissingMountCheck(mnt)
	}
	for _, full := range a.secretOrder {
		a.emitSecretCheck(a.secrets[full])
	}
}

func (a *vaultAnalysis) emitIntegrationCheck() {
	ig := a.applied
	switch {
	case len(a.igs) == 0:
		a.addCheck(PreflightCheck{
			ID:        "vault_integration",
			Kind:      "vault_integration",
			Status:    "error",
			Title:     "尚未建立 Nomad-Vault 集群联动",
			TitleEn:   "Nomad-Vault integration not configured",
			Detail:    "当前模板依赖 Vault 密钥，请先前往「集群联动」创建并应用 Nomad-Vault 联动。",
			DetailEn:  "This template requires Vault secrets. Create and apply a Nomad-Vault integration first.",
			FixAction: linkFix("/integrations", "前往集群联动", "Open Integrations"),
		})
	case !a.appliedReady():
		a.addCheck(PreflightCheck{
			ID:       "vault_integration",
			Kind:     "vault_integration",
			Status:   "error",
			Title:    fmt.Sprintf("联动「%s」尚未应用生效", ig.Name),
			TitleEn:  fmt.Sprintf("Integration %q not applied yet", ig.Name),
			Detail:   fmt.Sprintf("联动当前状态为 %s，需先应用联动后任务才能向 Vault 换取密钥。", orDefault(ig.Status, "draft")),
			DetailEn: fmt.Sprintf("Integration status is %s. Apply it before tasks can fetch secrets from Vault.", orDefault(ig.Status, "draft")),
			FixAction: &PreflightFixAction{
				Type:            "vault_role",
				Label:           "应用联动",
				LabelEn:         "Apply Integration",
				IntegrationID:   ig.ID,
				IntegrationName: ig.Name,
				NeedsApplyOnly:  true,
			},
		})
	case ig.ConfigDrifted:
		detail := a.driftDetail()
		a.addCheck(PreflightCheck{
			ID:       "vault_integration",
			Kind:     "vault_integration",
			Status:   "error",
			Title:    fmt.Sprintf("联动「%s」存在配置漂移", ig.Name),
			TitleEn:  fmt.Sprintf("Integration %q configuration drifted", ig.Name),
			Detail:   fmt.Sprintf("检测到配置漂移（%s），请重新应用联动同步最新 CA 与配置。", detail),
			DetailEn: fmt.Sprintf("Configuration drift detected (%s). Re-apply the integration to sync CA and config.", detail),
			FixAction: &PreflightFixAction{
				Type:            "vault_role",
				Label:           "重新应用联动",
				LabelEn:         "Re-apply Integration",
				IntegrationID:   ig.ID,
				IntegrationName: ig.Name,
				NeedsApplyOnly:  true,
			},
		})
	default:
		target := orDefault(ig.TargetClusterName, ig.TargetClusterID)
		a.addCheck(PreflightCheck{
			ID:       "vault_integration",
			Kind:     "vault_integration",
			Status:   "ok",
			Title:    fmt.Sprintf("Nomad-Vault 联动已就绪（%s）", ig.Name),
			TitleEn:  fmt.Sprintf("Nomad-Vault integration ready (%s)", ig.Name),
			Detail:   fmt.Sprintf("已连接到 Vault 集群「%s」。", target),
			DetailEn: fmt.Sprintf("Connected to Vault cluster %q.", target),
		})
	}
}

// roleProblems lists why a role does not yet serve the tasks bound to it,
// and the custom policy a fix should carry.
type roleProblems struct {
	zh, en       []string
	needsEdit    bool // the role itself must change, not only be applied
	customPolicy string
}

func (a *vaultAnalysis) diagnoseRole(ru *vaultRoleUse, roleRef *VaultRoleRef, readPaths, writeDataPaths []string) roleProblems {
	var p roleProblems
	if roleRef == nil {
		p.needsEdit = true
		p.zh = append(p.zh, fmt.Sprintf("联动「%s」中尚不存在 Role %q", a.applied.Name, ru.roleName))
		p.en = append(p.en, fmt.Sprintf("Role %q does not exist in integration %q", ru.roleName, a.applied.Name))
		if ru.writesToVault {
			p.customPolicy = buildWriteRolePolicyHCL(readPaths, writeDataPaths)
		}
		return p
	}
	p.customPolicy = strings.TrimSpace(roleRef.CustomPolicyHCL)
	if roleRef.Status != "applied" {
		p.zh = append(p.zh, fmt.Sprintf("当前状态为 %s，尚未应用生效", orDefault(roleRef.Status, "draft")))
		p.en = append(p.en, fmt.Sprintf("Status is %s (not applied yet)", orDefault(roleRef.Status, "draft")))
	}
	if roleRef.BoundNamespace != "" && roleRef.BoundNamespace != a.jobNS {
		p.needsEdit = true
		p.zh = append(p.zh, fmt.Sprintf("当前绑定 Namespace 为 %q，与任务 Namespace %q 不匹配", roleRef.BoundNamespace, a.jobNS))
		p.en = append(p.en, fmt.Sprintf("Bound namespace %q does not match job namespace %q", roleRef.BoundNamespace, a.jobNS))
	}
	if p.customPolicy == "" && (roleRef.PolicyMode == "" || roleRef.PolicyMode == "explicit") && len(readPaths) > 0 {
		var uncovered []string
		for _, lp := range readPaths {
			if !roleCoversLogicalPath(roleRef.SecretPaths, lp) {
				uncovered = append(uncovered, lp)
			}
		}
		if len(uncovered) > 0 {
			p.needsEdit = true
			p.zh = append(p.zh, fmt.Sprintf("授权路径未覆盖 %s", strings.Join(uncovered, "、")))
			p.en = append(p.en, fmt.Sprintf("Authorized paths do not cover %s", strings.Join(uncovered, ", ")))
		}
	}
	if ru.writesToVault && !grantsWrite(p.customPolicy) {
		p.needsEdit = true
		p.zh = append(p.zh, "缺少写权限自定义 Policy（create / update）")
		p.en = append(p.en, "Missing custom Policy with create/update capabilities")
		p.customPolicy = buildWriteRolePolicyHCL(readPaths, writeDataPaths)
	}
	return p
}

func (a *vaultAnalysis) emitRoleCheck(ru *vaultRoleUse) {
	rName := ru.roleName
	readPaths := mapKeysSorted(ru.readPaths)
	writeDataPaths := mapKeysSorted(ru.writeDataPaths)

	if a.applied == nil {
		a.addCheck(PreflightCheck{
			ID:        "vault_role:" + rName,
			Kind:      "vault_role",
			Status:    "error",
			Title:     fmt.Sprintf("需要 Vault Role %q", rName),
			TitleEn:   fmt.Sprintf("Vault Role %q required", rName),
			Detail:    fmt.Sprintf("建立联动后需创建 Role %q 并授权路径：%s。", rName, orDefault(strings.Join(readPaths, ", "), "默认路径")),
			DetailEn:  fmt.Sprintf("Create Role %q after setting up the integration (paths: %s).", rName, orDefault(strings.Join(readPaths, ", "), "default")),
			FixAction: linkFix("/integrations", "前往集群联动", "Open Integrations"),
		})
		return
	}

	roleRef := a.findRole(rName)
	p := a.diagnoseRole(ru, roleRef, readPaths, writeDataPaths)
	if len(p.zh) == 0 {
		a.addCheck(PreflightCheck{
			ID:       "vault_role:" + rName,
			Kind:     "vault_role",
			Status:   "ok",
			Title:    fmt.Sprintf("Vault Role %q 已生效", rName),
			TitleEn:  fmt.Sprintf("Vault Role %q active", rName),
			Detail:   fmt.Sprintf("联动「%s」中的 Role %q 已覆盖所需权限与命名空间（%s）。", a.applied.Name, rName, a.jobNS),
			DetailEn: fmt.Sprintf("Role %q in integration %q covers required paths and namespace (%s).", rName, a.applied.Name, a.jobNS),
		})
		return
	}

	fix := &PreflightFixAction{
		Type:            "vault_role",
		Label:           "一键创建并应用 Role",
		LabelEn:         "Create & Apply Role",
		IntegrationID:   a.applied.ID,
		IntegrationName: a.applied.Name,
		RoleName:        rName,
		Namespace:       a.jobNS,
		PolicyMode:      "explicit",
		SecretPaths:     readPaths,
		CustomPolicyHCL: p.customPolicy,
	}
	if roleRef != nil {
		fix.RoleID, fix.PolicyName, fix.TokenPeriod = roleRef.ID, roleRef.PolicyName, roleRef.TokenPeriod
		fix.SecretPaths = mergeSortedUnique(roleRef.SecretPaths, readPaths)
		fix.NeedsApplyOnly = !p.needsEdit
		if p.needsEdit {
			fix.Label, fix.LabelEn = "一键修复 Role", "Fix & Apply Role"
		} else {
			fix.Label, fix.LabelEn = "立即应用联动", "Apply Integration"
		}
	}
	a.addCheck(PreflightCheck{
		ID:        "vault_role:" + rName,
		Kind:      "vault_role",
		Status:    "error",
		Title:     fmt.Sprintf("Vault Role %q 未就绪", rName),
		TitleEn:   fmt.Sprintf("Vault Role %q not ready", rName),
		Detail:    strings.Join(p.zh, "；") + "。",
		DetailEn:  strings.Join(p.en, "; ") + ".",
		FixAction: fix,
	})
}

func (a *vaultAnalysis) emitMissingMountCheck(mnt string) {
	vaultPath := "/vault"
	if a.applied != nil && a.applied.TargetClusterID != "" {
		vaultPath = "/vault?id=" + a.applied.TargetClusterID
	}
	a.addCheck(PreflightCheck{
		ID:        "vault_kv_mount:" + mnt,
		Kind:      "vault_kv_mount",
		Status:    "error",
		Title:     fmt.Sprintf("Vault KV v2 挂载点 %q 未启用", mnt),
		TitleEn:   fmt.Sprintf("Vault KV v2 mount %q not enabled", mnt),
		Detail:    fmt.Sprintf("目标 Vault 集群尚未启用 KV v2 引擎 %q，请先前往 Vault 集群页面启用。", mnt),
		DetailEn:  fmt.Sprintf("KV v2 engine %q is not enabled on the target Vault cluster.", mnt),
		FixAction: linkFix(vaultPath, "前往 Vault 集群", "Open Vault Cluster"),
	})
}

// emitSecretCheck reports one secret read by any template, aggregated
// across templates: a key some template requires is not optional.
func (a *vaultAnalysis) emitSecretCheck(su *vaultSecretUse) {
	if a.missingMounts[su.mount] {
		return
	}
	for k := range su.requiredKeys {
		delete(su.optionalKeys, k)
	}
	reqKeys := mapKeysSorted(su.requiredKeys)
	optKeys := mapKeysSorted(su.optionalKeys)
	full := su.logicalFull

	if a.applied == nil || a.applied.TargetClusterID == "" {
		a.emitSecretReminder(full, reqKeys)
		return
	}
	if a.applied.KVMountsQueried && !a.mounted[su.mount] {
		return
	}
	kvFix := func(label, labelEn string, missing, existing []string) *PreflightFixAction {
		return &PreflightFixAction{
			Type:           "vault_kv",
			Label:          label,
			LabelEn:        labelEn,
			VaultClusterID: a.applied.TargetClusterID,
			VaultCluster:   a.applied.TargetClusterName,
			Mount:          su.mount,
			SecretPath:     su.logicalSub,
			RequiredKeys:   reqKeys,
			OptionalKeys:   optKeys,
			ExistingKeys:   existing,
			MissingKeys:    missing,
		}
	}

	keys, exists, err := a.queryKV(a.applied.TargetClusterID, su.mount, su.logicalSub)
	if err != nil {
		// Could not inspect live KV (e.g. Vault sealed or checker absent); emit non-blocking reminder with quick write action.
		a.addCheck(PreflightCheck{
			ID:        "vault_kv_secret:" + full,
			Kind:      "vault_kv_secret",
			Status:    "warning",
			Title:     fmt.Sprintf("Vault 密钥 %s 待核对", full),
			TitleEn:   fmt.Sprintf("Vault secret %s needs verification", full),
			Detail:    fmt.Sprintf("暂时无法在线核对 %s（请确保 Vault 已解封）；必需字段：%s。", full, orDefault(strings.Join(reqKeys, "、"), "无固定字段")),
			DetailEn:  fmt.Sprintf("Could not inspect %s live (ensure Vault is unsealed); required keys: %s.", full, orDefault(strings.Join(reqKeys, ", "), "none")),
			FixAction: kvFix("写入密钥", "Write Secret", reqKeys, nil),
		})
		return
	}

	if !exists {
		fieldDescZh := "请写入所需密钥数据"
		fieldDescEn := "Write the required secret data"
		if len(reqKeys) > 0 {
			fieldDescZh = fmt.Sprintf("必需字段：%s", strings.Join(reqKeys, "、"))
			fieldDescEn = fmt.Sprintf("Required keys: %s", strings.Join(reqKeys, ", "))
		}
		a.addCheck(PreflightCheck{
			ID:        "vault_kv_secret:" + full,
			Kind:      "vault_kv_secret",
			Status:    "error",
			Title:     fmt.Sprintf("缺少 Vault 密钥 %s", full),
			TitleEn:   fmt.Sprintf("Missing Vault secret %s", full),
			Detail:    fmt.Sprintf("Vault 路径 %s 尚不存在（%s）。", full, fieldDescZh),
			DetailEn:  fmt.Sprintf("Vault path %s does not exist yet (%s).", full, fieldDescEn),
			FixAction: kvFix("一键写入密钥", "Write Secret", reqKeys, nil),
		})
		return
	}

	var missing []string
	for _, k := range reqKeys {
		if !keys[k] {
			missing = append(missing, k)
		}
	}
	if len(missing) > 0 {
		a.addCheck(PreflightCheck{
			ID:        "vault_kv_secret:" + full,
			Kind:      "vault_kv_secret",
			Status:    "error",
			Title:     fmt.Sprintf("Vault 密钥 %s 缺少字段", full),
			TitleEn:   fmt.Sprintf("Vault secret %s missing fields", full),
			Detail:    fmt.Sprintf("路径 %s 已存在，但缺少必需字段：%s。", full, strings.Join(missing, "、")),
			DetailEn:  fmt.Sprintf("Path %s exists, but is missing required keys: %s.", full, strings.Join(missing, ", ")),
			FixAction: kvFix("补全缺失字段", "Fill Missing Keys", missing, mapKeysSorted(keys)),
		})
		return
	}
	a.addCheck(PreflightCheck{
		ID:       "vault_kv_secret:" + full,
		Kind:     "vault_kv_secret",
		Status:   "ok",
		Title:    fmt.Sprintf("Vault 密钥 %s 已就绪", full),
		TitleEn:  fmt.Sprintf("Vault secret %s ready", full),
		Detail:   fmt.Sprintf("已包含全部必需字段（%s）。", orDefault(strings.Join(reqKeys, "、"), "已存在")),
		DetailEn: fmt.Sprintf("All required keys present (%s).", orDefault(strings.Join(reqKeys, ", "), "exists")),
	})
}

// emitSecretReminder is the advisory shown before any integration can be
// used to inspect the secret.
func (a *vaultAnalysis) emitSecretReminder(full string, reqKeys []string) {
	keyHint := strings.Join(reqKeys, "、")
	keyHintEn := strings.Join(reqKeys, ", ")
	if keyHint == "" {
		keyHint = "密钥数据"
		keyHintEn = "secret fields"
	}
	a.addCheck(PreflightCheck{
		ID:        "vault_kv_secret:" + full,
		Kind:      "vault_kv_secret",
		Status:    "warning",
		Title:     fmt.Sprintf("需要 Vault 密钥 %s", full),
		TitleEn:   fmt.Sprintf("Vault secret %s required", full),
		Detail:    fmt.Sprintf("建立联动后需在 Vault 路径 %s 写入字段：%s。", full, keyHint),
		DetailEn:  fmt.Sprintf("Write required fields (%s) at Vault path %s after setting up integration.", keyHintEn, full),
		FixAction: linkFix("/vault", "前往 Vault 密钥", "Open Vault KV"),
	})
}
