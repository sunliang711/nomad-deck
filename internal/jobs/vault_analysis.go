package jobs

import (
	"errors"
	"fmt"
	"strings"
)

// vaultAnalysis is one AnalyzeJobRequirements run. The task scan reports
// per-task blockers as it goes and aggregates role and secret usage across
// tasks; the check items for the integration, roles, KV mounts and secrets
// are emitted from those aggregates once every task has been read.
type vaultAnalysis struct {
	rep      JobValidationReport
	jobNS    string
	igs      []VaultIntegrationRef
	applied  *VaultIntegrationRef // the applied integration, else the first one
	nomadACL bool

	knownMounts map[string]bool // KV mounts the integrations know of, plus "secret"
	mounted     map[string]bool // KV mounts live on the applied integration's Vault
	checkKV     KVSecretChecker
	kvCache     map[string]kvResult

	seenBlock map[string]bool
	seenWarn  map[string]bool
	seenCheck map[string]bool

	usesVault     bool
	roleOrder     []string
	roles         map[string]*vaultRoleUse
	secretOrder   []string
	secrets       map[string]*vaultSecretUse // by logical path "mount/sub"
	missingMounts map[string]bool
}

type kvResult struct {
	keys   map[string]bool
	exists bool
	err    error
}

// vaultRoleUse aggregates what the tasks bound to one Vault role read and write.
type vaultRoleUse struct {
	roleName       string
	tasks          []string
	readPaths      map[string]bool
	writeDataPaths map[string]bool
	writesToVault  bool
}

// vaultSecretUse aggregates the keys templates read from one KV v2 secret.
type vaultSecretUse struct {
	mount        string
	logicalSub   string
	logicalFull  string
	templateRef  string
	requiredKeys map[string]bool
	optionalKeys map[string]bool
}

var errNoKVChecker = errors.New("no kv checker")

func newVaultAnalysis(integrations []VaultIntegrationRef, jobNS string, checkKV KVSecretChecker, nomadACL bool) *vaultAnalysis {
	a := &vaultAnalysis{jobNS: jobNS, igs: integrations, nomadACL: nomadACL, checkKV: checkKV,
		knownMounts: map[string]bool{"secret": true}, mounted: map[string]bool{}, kvCache: map[string]kvResult{},
		seenBlock: map[string]bool{}, seenWarn: map[string]bool{}, seenCheck: map[string]bool{},
		roles: map[string]*vaultRoleUse{}, secrets: map[string]*vaultSecretUse{}, missingMounts: map[string]bool{}}
	for i := range integrations {
		ig := &integrations[i]
		for _, m := range ig.KVMounts {
			if m = strings.Trim(m, "/"); m != "" {
				a.knownMounts[m] = true
			}
		}
		for _, r := range ig.Roles {
			for _, p := range r.SecretPaths {
				if mnt, _, _ := strings.Cut(strings.Trim(p, "/"), "/"); mnt != "" {
					a.knownMounts[mnt] = true
				}
			}
		}
		if a.applied == nil && ig.Status == "applied" && ig.NomadSideEnabled {
			a.applied = ig
		}
	}
	if a.applied == nil && len(integrations) > 0 {
		a.applied = &integrations[0]
	}
	if a.applied != nil {
		for _, m := range a.applied.KVMounts {
			if m = strings.Trim(m, "/"); m != "" {
				a.mounted[m] = true
			}
		}
	}
	return a
}

func (a *vaultAnalysis) addBlock(msg string) {
	if msg == "" || a.seenBlock[msg] {
		return
	}
	a.seenBlock[msg] = true
	a.rep.Blocking = append(a.rep.Blocking, msg)
}

func (a *vaultAnalysis) addWarn(msg string) {
	if msg == "" || a.seenWarn[msg] {
		return
	}
	a.seenWarn[msg] = true
	a.rep.Warnings = append(a.rep.Warnings, msg)
}

func (a *vaultAnalysis) addCheck(chk PreflightCheck) {
	if chk.ID == "" || a.seenCheck[chk.ID] {
		return
	}
	a.seenCheck[chk.ID] = true
	a.rep.Checks = append(a.rep.Checks, chk)
}

// queryKV reads a KV v2 secret once per run.
func (a *vaultAnalysis) queryKV(vaultID, mount, path string) (map[string]bool, bool, error) {
	if a.checkKV == nil {
		return nil, false, errNoKVChecker
	}
	k := vaultID + "\x00" + mount + "\x00" + path
	if res, ok := a.kvCache[k]; ok {
		return res.keys, res.exists, res.err
	}
	keys, exists, err := a.checkKV(vaultID, mount, path)
	a.kvCache[k] = kvResult{keys: keys, exists: exists, err: err}
	return keys, exists, err
}

// appliedReady reports whether the chosen integration is applied on the Nomad side.
func (a *vaultAnalysis) appliedReady() bool {
	return a.applied.Status == "applied" && a.applied.NomadSideEnabled
}

func (a *vaultAnalysis) roleUse(roleName string) *vaultRoleUse {
	if existing, ok := a.roles[roleName]; ok {
		return existing
	}
	ru := &vaultRoleUse{roleName: roleName, readPaths: map[string]bool{}, writeDataPaths: map[string]bool{}}
	a.roles[roleName] = ru
	a.roleOrder = append(a.roleOrder, roleName)
	return ru
}

func (a *vaultAnalysis) secretUse(mnt, logicalSub, templateRef string) *vaultSecretUse {
	full := mnt + "/" + logicalSub
	if existing, ok := a.secrets[full]; ok {
		return existing
	}
	su := &vaultSecretUse{mount: mnt, logicalSub: logicalSub, logicalFull: full, templateRef: templateRef,
		requiredKeys: map[string]bool{}, optionalKeys: map[string]bool{}}
	a.secrets[full] = su
	a.secretOrder = append(a.secretOrder, full)
	return su
}

func (a *vaultAnalysis) findRole(roleName string) *VaultRoleRef {
	for i := range a.applied.Roles {
		if a.applied.Roles[i].RoleName == roleName {
			return &a.applied.Roles[i]
		}
	}
	return nil
}

// vaultTaskScan is the state of one task while its templates are read.
type vaultTaskScan struct {
	task          map[string]any
	name          string
	vault         map[string]any
	roleName      string
	roleRef       *VaultRoleRef // set only when the applied integration has the role
	roleUse       *vaultRoleUse
	destinations  map[string]bool
	needsCertPair bool
	writesToVault bool
}

func (a *vaultAnalysis) scanTask(task map[string]any) {
	ts := &vaultTaskScan{task: task, name: orDefault(str(task["Name"]), "task"), vault: obj(task["Vault"]),
		destinations: map[string]bool{}}
	if ts.vault != nil {
		a.scanVaultBlock(ts)
	}
	templates := list(task["Templates"])
	for _, tplRaw := range templates {
		if tpl := obj(tplRaw); tpl != nil {
			a.scanTemplate(ts, tpl)
		}
	}
	if ts.writesToVault {
		a.checkTaskWrites(ts, templates)
	}
	if ts.needsCertPair {
		a.checkCertPair(ts)
	}
}

// scanVaultBlock checks the task's vault block against the integration and its role.
func (a *vaultAnalysis) scanVaultBlock(ts *vaultTaskScan) {
	a.usesVault = true
	ts.roleName = str(ts.vault["Role"])
	if ts.roleName != "" {
		ts.roleUse = a.roleUse(ts.roleName)
		ts.roleUse.tasks = append(ts.roleUse.tasks, ts.name)
	}
	switch {
	case len(a.igs) == 0:
		a.addBlock(fmt.Sprintf(
			"Task %q 配置了 vault 块（role=%q），但当前 Nomad 集群尚未建立 Nomad-Vault 联动，请先前往「集群联动」创建并应用。",
			ts.name, orDefault(ts.roleName, "default"),
		))
		return
	case !a.appliedReady():
		a.addBlock(fmt.Sprintf(
			"Task %q 使用了 Vault 联动，但联动配置「%s」尚未应用生效（当前状态：%s），请先在「集群联动」点击「应用联动」。",
			ts.name, a.applied.Name, orDefault(a.applied.Status, "draft"),
		))
		return
	}
	if a.applied.ConfigDrifted {
		a.addBlock(fmt.Sprintf(
			"Task %q 使用的联动「%s」存在配置漂移（%s），请先前往「集群联动」点击「重新应用联动」同步最新 CA 与配置。",
			ts.name, a.applied.Name, a.driftDetail(),
		))
	}
	if ts.roleName == "" {
		return
	}
	ts.roleRef = a.findRole(ts.roleName)
	if ts.roleRef == nil {
		a.addBlock(fmt.Sprintf(
			"Task %q 引用的 Vault Role %q 在联动「%s」中不存在，请先在「集群联动」添加该 Role 并点击「应用联动」。",
			ts.name, ts.roleName, a.applied.Name,
		))
		return
	}
	if ts.roleRef.Status != "applied" {
		a.addBlock(fmt.Sprintf(
			"Task %q 引用的 Vault Role %q 尚未应用生效（当前状态：%s），请先在「集群联动」点击「应用联动」。",
			ts.name, ts.roleName, orDefault(ts.roleRef.Status, "draft"),
		))
	}
	if ts.roleRef.BoundNamespace != "" && ts.roleRef.BoundNamespace != a.jobNS {
		a.addBlock(fmt.Sprintf(
			"Task %q 引用的 Role %q 仅允许 Nomad Namespace %q，而当前 Job 的 Namespace 为 %q，运行时会被 Vault 拒绝。",
			ts.name, ts.roleName, ts.roleRef.BoundNamespace, a.jobNS,
		))
	}
}

func (a *vaultAnalysis) driftDetail() string {
	if detail := strings.Join(a.applied.DriftReasons, "；"); detail != "" {
		return detail
	}
	return "Vault/Nomad CA 或联动地址已变更"
}

// writesVault detects a template that pushes data to Vault with the task token.
func writesVault(tmpl string) bool {
	return strings.Contains(tmpl, "$VAULT_TOKEN") &&
		(strings.Contains(tmpl, "/v1/") || strings.Contains(tmpl, "VAULT_KV_PATH")) &&
		(strings.Contains(tmpl, "-X POST") || strings.Contains(tmpl, "-X PUT"))
}

func (a *vaultAnalysis) scanTemplate(ts *vaultTaskScan, tpl map[string]any) {
	dest := strings.TrimSpace(str(tpl["DestPath"]))
	if dest != "" {
		ts.destinations[dest] = true
	}
	tmpl := str(tpl["EmbeddedTmpl"])
	if tmpl == "" {
		return
	}
	if writesVault(tmpl) {
		ts.writesToVault = true
	}

	// Inspect all secret "..." references (skipping pure comment lines).
	activeTmpl := stripShellOrConfigComments(tmpl)
	if ts.vault == nil && reTemplateSecret.MatchString(activeTmpl) {
		a.usesVault = true
		msg := fmt.Sprintf(
			"Task %q 的 template 使用了 Vault secret，但未配置 vault 块（请先绑定 Vault Role 或添加 vault { role = \"...\" }）。",
			ts.name,
		)
		a.addBlock(msg)
		a.addCheck(PreflightCheck{
			ID:       "vault_block_missing:" + ts.name,
			Kind:     "vault_config",
			Status:   "error",
			Title:    fmt.Sprintf("Task %q 缺少 vault 块", ts.name),
			TitleEn:  fmt.Sprintf("Task %q missing vault block", ts.name),
			Detail:   msg,
			DetailEn: fmt.Sprintf("Task %q reads a Vault secret in template without configuring a vault { role = \"...\" } block.", ts.name),
		})
	}
	for _, match := range reTemplateSecret.FindAllStringSubmatch(activeTmpl, -1) {
		a.usesVault = true
		a.scanSecretRef(ts, activeTmpl, match[1])
	}

	if strings.HasSuffix(dest, "nginx.conf") || strings.HasSuffix(dest, "Caddyfile") {
		if strings.Contains(activeTmpl, "/secrets/cert.pem") || strings.Contains(activeTmpl, "/secrets/cert.key") {
			ts.needsCertPair = true
		}
	}
	if strings.HasSuffix(dest, "traefik.yml") {
		a.scanTraefik(ts, activeTmpl)
	}
}

// scanSecretRef checks one secret "<ref>" read by a template: the KV v2
// path shape, the role's path coverage, and the live mount, secret and keys.
func (a *vaultAnalysis) scanSecretRef(ts *vaultTaskScan, activeTmpl, ref string) {
	mnt, rest, ok := strings.Cut(strings.Trim(ref, "/"), "/")
	if !ok || mnt == "" || rest == "" {
		return
	}
	if a.knownMounts[mnt] && rest != "data" && !strings.HasPrefix(rest, "data/") &&
		rest != "metadata" && !strings.HasPrefix(rest, "metadata/") {
		msg := fmt.Sprintf(
			"Task %q 的 template 中读取 %q 缺少 \"/data/\"：Vault KV v2 模板路径应写成 \"%s/data/%s\"（Role 权限配置中才省略 data/）。",
			ts.name, ref, mnt, rest,
		)
		a.addBlock(msg)
		a.addCheck(PreflightCheck{
			ID:       "vault_kv_path:" + ts.name + ":" + ref,
			Kind:     "vault_config",
			Status:   "error",
			Title:    fmt.Sprintf("KV v2 模板路径缺少 /data/（%s）", ref),
			TitleEn:  fmt.Sprintf("KV v2 template path missing /data/ (%s)", ref),
			Detail:   msg,
			DetailEn: fmt.Sprintf("Vault KV v2 template path %q must include /data/ (write \"%s/data/%s\").", ref, mnt, rest),
		})
		return
	}
	if !strings.HasPrefix(rest, "data/") {
		return
	}
	logicalSub := strings.TrimPrefix(rest, "data/")
	logicalFull := mnt + "/" + logicalSub
	if ts.roleUse != nil {
		ts.roleUse.readPaths[logicalFull] = true
	}
	su := a.secretUse(mnt, logicalSub, ref)
	reqKeys, optKeys := keysForSecret(activeTmpl, ref)
	for _, k := range reqKeys {
		su.requiredKeys[k] = true
	}
	for _, k := range optKeys {
		su.optionalKeys[k] = true
	}

	// Role path coverage applies to explicit paths without a custom policy.
	if r := ts.roleRef; r != nil && r.Status == "applied" &&
		strings.TrimSpace(r.CustomPolicyHCL) == "" &&
		(r.PolicyMode == "" || r.PolicyMode == "explicit") &&
		len(r.SecretPaths) > 0 && !roleCoversLogicalPath(r.SecretPaths, logicalFull) {
		a.addBlock(fmt.Sprintf(
			"Task %q 读取路径 %q，但 Role %q 的授权路径（%s）未覆盖该路径（精确授权不包含子路径），请修改 Role 路径并重新应用。",
			ts.name, logicalFull, ts.roleName, strings.Join(r.SecretPaths, ", "),
		))
	}
	a.checkLiveSecret(ts, ref, mnt, logicalSub, logicalFull, reqKeys)
}

// checkLiveSecret checks the live KV v2 mount, secret and required keys
// when the applied integration's mounts could be listed.
func (a *vaultAnalysis) checkLiveSecret(ts *vaultTaskScan, ref, mnt, logicalSub, logicalFull string, reqKeys []string) {
	if a.applied == nil || a.applied.Status != "applied" || !a.applied.KVMountsQueried {
		return
	}
	if !a.mounted[mnt] {
		a.missingMounts[mnt] = true
		a.addBlock(fmt.Sprintf(
			"Task %q 的 template 读取了 Vault 挂载点 %q，但目标 Vault 集群尚未启用该 KV v2 引擎（请先前往「Vault 集群 → Auth / Policy / KV」启用 %q）。",
			ts.name, mnt, mnt,
		))
		return
	}
	keys, exists, err := a.queryKV(a.applied.TargetClusterID, mnt, logicalSub)
	if err != nil {
		return
	}
	if !exists {
		a.addBlock(fmt.Sprintf(
			"Task %q 引用的 Vault Secret %q（逻辑路径 %s）在 Vault 中尚不存在，请先前往「Vault 集群 → Auth / Policy / KV」写入该密钥后再运行。",
			ts.name, ref, logicalFull,
		))
		return
	}
	for _, key := range reqKeys {
		if !keys[key] {
			a.addBlock(fmt.Sprintf(
				"Task %q 从 %q 读取必需字段 %q，但该 Secret 中尚未包含此字段（请在 Vault 中补全 %q）。",
				ts.name, ref, key, key,
			))
		}
	}
}

func (a *vaultAnalysis) scanTraefik(ts *vaultTaskScan, activeTmpl string) {
	inspectTraefikConfig(ts.task, ts.name, activeTmpl, a.nomadACL, func(msg string) {
		a.addBlock(msg)
		a.addCheck(PreflightCheck{
			ID:       "traefik_block:" + ts.name + ":" + msg,
			Kind:     "gateway_config",
			Status:   "error",
			Title:    fmt.Sprintf("Traefik 配置缺失前置项（%s）", ts.name),
			TitleEn:  fmt.Sprintf("Traefik config prerequisite missing (%s)", ts.name),
			Detail:   msg,
			DetailEn: msg,
		})
	}, func(msg string) {
		a.addWarn(msg)
		a.addCheck(PreflightCheck{
			ID:       "traefik_warn:" + ts.name + ":" + msg,
			Kind:     "gateway_config",
			Status:   "warning",
			Title:    fmt.Sprintf("Traefik ACL 提示（%s）", ts.name),
			TitleEn:  fmt.Sprintf("Traefik ACL reminder (%s)", ts.name),
			Detail:   msg,
			DetailEn: msg,
		})
	})
}

// checkTaskWrites records the task's Vault writes on its role and requires
// a custom policy with create/update on the bound role.
func (a *vaultAnalysis) checkTaskWrites(ts *vaultTaskScan, templates []any) {
	if ts.roleUse != nil {
		ts.roleUse.writesToVault = true
		for _, wp := range detectVaultWritePaths(templates) {
			ts.roleUse.writeDataPaths[wp] = true
		}
	}
	if ts.roleRef == nil {
		return
	}
	if !grantsWrite(ts.roleRef.CustomPolicyHCL) {
		a.addBlock(fmt.Sprintf(
			"Task %q 在运行时需使用 $VAULT_TOKEN 向 Vault 写入数据（如推送证书），但 Role %q 当前不是包含 create/update 权限的自定义 Policy，请在「集群联动」编辑该 Role → 展开高级选项填入写权限 Policy（可点「填入 acme-cert-sync 读写证书策略」）并重新应用。",
			ts.name, ts.roleName,
		))
	}
}

// grantsWrite reports whether a custom policy mentions create or update.
func grantsWrite(customHCL string) bool {
	customHCL = strings.TrimSpace(customHCL)
	return customHCL != "" && (strings.Contains(customHCL, "create") || strings.Contains(customHCL, "update"))
}

// checkCertPair requires the vault block and both certificate templates
// when a gateway config references /secrets/cert.pem or cert.key.
func (a *vaultAnalysis) checkCertPair(ts *vaultTaskScan) {
	if ts.vault != nil && ts.destinations["secrets/cert.pem"] && ts.destinations["secrets/cert.key"] {
		return
	}
	msg := fmt.Sprintf(
		"Task %q 的网关配置启用了 /secrets/cert.pem 或 /secrets/cert.key，但未同时启用 vault 块与证书 template（secrets/cert.pem、secrets/cert.key），启动时会因缺少证书文件失败。",
		ts.name,
	)
	a.addBlock(msg)
	a.addCheck(PreflightCheck{
		ID:       "gateway_certs:" + ts.name,
		Kind:     "gateway_config",
		Status:   "error",
		Title:    fmt.Sprintf("Task %q 缺少 Vault 证书模板", ts.name),
		TitleEn:  fmt.Sprintf("Task %q missing Vault cert templates", ts.name),
		Detail:   msg,
		DetailEn: fmt.Sprintf("Task %q references /secrets/cert.pem or /secrets/cert.key without enabling vault and cert templates.", ts.name),
	})
}
