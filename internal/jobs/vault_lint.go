package jobs

import (
	"fmt"
	"regexp"
	"strings"
)

// VaultIntegrationRef summarizes a Nomad-Vault integration for pre-submit checks.
type VaultIntegrationRef struct {
	ID                string
	Name              string
	Status            string
	NomadSideEnabled  bool
	TargetClusterID   string
	TargetClusterName string
	VaultTLSEnabled   bool
	ConfigDrifted     bool
	DriftReasons      []string
	KVMountsQueried   bool
	KVMounts          []string
	Roles             []VaultRoleRef
}

// VaultRoleRef summarizes a workload role within a Nomad-Vault integration.
type VaultRoleRef struct {
	ID              string
	RoleName        string
	PolicyName      string
	Status          string
	BoundNamespace  string
	PolicyMode      string
	SecretPaths     []string
	CustomPolicyHCL string
	TokenPeriod     string
}

// KVSecretChecker queries a Vault KV v2 secret and returns the keys currently
// stored at (mount, logicalPath), whether the secret exists, and any error.
type KVSecretChecker func(vaultClusterID, mount, logicalPath string) (keys map[string]bool, exists bool, err error)

// JobValidationReport separates scheduling/runtime blockers from advisory warnings
// and includes structured preflight check items for UI rendering and quick fixes.
type JobValidationReport struct {
	Blocking []string
	Warnings []string
	Checks   []PreflightCheck
}

var (
	reTemplateSecret = regexp.MustCompile(`secret\s+"([^"]+)"`)
	reWithSecret     = regexp.MustCompile(`\{\{-?\s*with\s+secret\s+"([^"]+)"\s*-?\}\}([\s\S]*?)\{\{-?\s*end\s*-?\}\}`)
	reDataField      = regexp.MustCompile(`\.Data\.data\.([A-Za-z0-9_]+)`)
	reOptionalField  = regexp.MustCompile(`\bor\s+\.Data\.data\.([A-Za-z0-9_]+)`)
)

// LintVaultIntegration preserves the flattened list signature used by existing tests
// while returning both blocking and advisory findings from AnalyzeJobRequirements.
func LintVaultIntegration(j Job, integrations []VaultIntegrationRef, fallbackNamespace string) []string {
	rep := AnalyzeJobRequirements(j, integrations, fallbackNamespace, nil, false)
	out := make([]string, 0, len(rep.Blocking)+len(rep.Warnings))
	out = append(out, rep.Blocking...)
	out = append(out, rep.Warnings...)
	return out
}

// AnalyzeJobRequirements inspects Vault integration readiness, Role bindings,
// KV v2 mounts/secrets/required keys, write permissions, and paired gateway configs.
func AnalyzeJobRequirements(j Job, integrations []VaultIntegrationRef, fallbackNamespace string, checkKV KVSecretChecker, nomadACL bool) JobValidationReport {
	if j == nil {
		return JobValidationReport{}
	}
	jobNS := str(j["Namespace"])
	if jobNS == "" {
		jobNS = orDefault(fallbackNamespace, "default")
	}
	a := newVaultAnalysis(integrations, jobNS, checkKV, nomadACL)
	for _, tgRaw := range list(j["TaskGroups"]) {
		tg := obj(tgRaw)
		if tg == nil {
			continue
		}
		for _, tRaw := range list(tg["Tasks"]) {
			if task := obj(tRaw); task != nil {
				a.scanTask(task)
			}
		}
	}
	if a.usesVault {
		a.emitChecks()
	}
	return a.rep
}

func stripShellOrConfigComments(src string) string {
	lines := strings.Split(src, "\n")
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "#") && !strings.HasPrefix(trimmed, "#!") {
			continue
		}
		kept = append(kept, line)
	}
	return strings.Join(kept, "\n")
}

func roleCoversLogicalPath(secretPaths []string, logicalFull string) bool {
	logicalFull = strings.Trim(logicalFull, "/")
	for _, p := range secretPaths {
		p = strings.Trim(strings.TrimSpace(p), "/")
		if p == "" {
			continue
		}
		if p == logicalFull || p == "*" {
			return true
		}
		if strings.HasSuffix(p, "/*") {
			prefix := strings.TrimSuffix(p, "*")
			if strings.HasPrefix(logicalFull, prefix) {
				return true
			}
		}
	}
	return false
}

func keysForSecret(tmpl, secretRef string) (required []string, optional []string) {
	req := map[string]bool{}
	optAll := map[string]bool{}
	foundBlock := false
	for _, m := range reWithSecret.FindAllStringSubmatch(tmpl, -1) {
		if strings.TrimSpace(m[1]) != strings.TrimSpace(secretRef) {
			continue
		}
		foundBlock = true
		body := m[2]
		opt := map[string]bool{}
		for _, om := range reOptionalField.FindAllStringSubmatch(body, -1) {
			opt[om[1]] = true
			optAll[om[1]] = true
		}
		for _, fm := range reDataField.FindAllStringSubmatch(body, -1) {
			if !opt[fm[1]] {
				req[fm[1]] = true
			}
		}
	}
	if !foundBlock {
		return nil, nil
	}
	for k := range req {
		delete(optAll, k)
	}
	return mapKeysSorted(req), mapKeysSorted(optAll)
}

func inspectTraefikConfig(task map[string]any, taskName, activeYML string, nomadACL bool, addBlock, addWarn func(string)) {
	hasNomadProvider := regexp.MustCompile(`(?m)^\s+nomad:\s*$`).MatchString(activeYML)
	if hasNomadProvider {
		hasCAFile := strings.Contains(activeYML, "/etc/ssl/nomad-ca.pem")
		hasSkipVerify := regexp.MustCompile(`(?m)^\s*insecureSkipVerify:\s*true\b`).MatchString(activeYML)
		if hasCAFile && !hasSkipVerify {
			mounted := false
			if cfg := obj(task["Config"]); cfg != nil {
				for _, v := range list(cfg["volumes"]) {
					if s := str(v); strings.Contains(s, ":/etc/ssl/nomad-ca.pem") {
						mounted = true
						break
					}
				}
			}
			if !mounted {
				addBlock(fmt.Sprintf(
					"Task %q 的 traefik.yml 开启了 providers.nomad 并指定 ca: /etc/ssl/nomad-ca.pem，但未在 docker volumes 中挂载 Nomad CA，启动后将无法连接 Nomad TLS API。",
					taskName,
				))
			}
		}
		if nomadACL && !taskDefinesEnvVar(task, "NOMAD_TOKEN") {
			addWarn(fmt.Sprintf(
				"Task %q 开启了 traefik providers.nomad，但未检测到 NOMAD_TOKEN 注入；在开启 ACL 的 Nomad 集群上需提供只读 NOMAD_TOKEN 才能自动发现服务。",
				taskName,
			))
		}
	}

	hasAlidns := regexp.MustCompile(`(?m)^\s*provider:\s*alidns\b`).MatchString(activeYML)
	if hasAlidns {
		if !taskDefinesEnvVar(task, "ALICLOUD_ACCESS_KEY") || !taskDefinesEnvVar(task, "ALICLOUD_SECRET_KEY") {
			addBlock(fmt.Sprintf(
				"Task %q 的 traefik.yml 开启了阿里云 DNS-01 (alidns) 自动签发证书，但未注入 ALICLOUD_ACCESS_KEY / ALICLOUD_SECRET_KEY（请取消 vault 模板注释并配置阿里云密钥）。",
				taskName,
			))
		}
	}

	hasCloudflare := regexp.MustCompile(`(?m)^\s*provider:\s*cloudflare\b`).MatchString(activeYML)
	if hasCloudflare {
		hasCFToken := taskDefinesEnvVar(task, "CF_DNS_API_TOKEN")
		hasCFGlobalKey := taskDefinesEnvVar(task, "CF_API_KEY") && taskDefinesEnvVar(task, "CF_API_EMAIL")
		if !hasCFToken && !hasCFGlobalKey {
			addBlock(fmt.Sprintf(
				"Task %q 的 traefik.yml 开启了 Cloudflare DNS-01 (cloudflare) 自动签发证书，但未注入 CF_DNS_API_TOKEN（或 CF_API_KEY / CF_API_EMAIL）（请取消 vault 模板与 CF_DNS_API_TOKEN 注释并配置 Cloudflare 密钥）。",
				taskName,
			))
		}
	}
}

func taskDefinesEnvVar(task map[string]any, name string) bool {
	if env := obj(task["Env"]); env != nil {
		if v := str(env[name]); v != "" {
			return true
		}
	}
	for _, tplRaw := range list(task["Templates"]) {
		tpl := obj(tplRaw)
		if tpl == nil {
			continue
		}
		if envFlag, _ := tpl["Envvars"].(bool); !envFlag {
			continue
		}
		active := stripShellOrConfigComments(str(tpl["EmbeddedTmpl"]))
		for _, line := range strings.Split(active, "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), name+"=") {
				return true
			}
		}
	}
	return false
}
