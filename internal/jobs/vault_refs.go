package jobs

import (
	"regexp"
	"sort"
	"strings"
)

// VaultSecretRef summarizes a Vault secret path and field keys read by a job template.
type VaultSecretRef struct {
	Path    string   `json:"path"`
	RawPath string   `json:"raw_path,omitempty"`
	Keys    []string `json:"keys,omitempty"`
	Dynamic bool     `json:"dynamic,omitempty"`
}

// JobVaultRefs summarizes Vault roles, policies, and secret paths referenced by a job.
type JobVaultRefs struct {
	Roles    []string         `json:"roles,omitempty"`
	Policies []string         `json:"policies,omitempty"`
	Secrets  []VaultSecretRef `json:"secrets,omitempty"`
	HasToken bool             `json:"has_token,omitempty"`
}

var reDynamicSecretCall = regexp.MustCompile(`\{\{-?[^}]*\bsecret\s+\(`)

func normalizeVaultSecretPath(raw string) string {
	trimmed := strings.Trim(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return ""
	}
	mnt, rest, ok := strings.Cut(trimmed, "/")
	if !ok || mnt == "" || rest == "" {
		return trimmed
	}
	if strings.HasPrefix(rest, "data/") {
		return mnt + "/" + strings.TrimPrefix(rest, "data/")
	}
	return trimmed
}

func extractJobVaultRefs(j Job) *JobVaultRefs {
	if j == nil {
		return nil
	}
	roleSeen := map[string]struct{}{}
	policySeen := map[string]struct{}{}
	secretMap := map[string]*VaultSecretRef{}
	secretKeys := map[string]map[string]struct{}{}
	var secretOrder []string
	var roles []string
	var policies []string
	hasToken := false
	hasDynamic := false

	addRole := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" {
			return
		}
		if _, ok := roleSeen[name]; ok {
			return
		}
		roleSeen[name] = struct{}{}
		roles = append(roles, name)
	}
	addPolicy := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" {
			return
		}
		if _, ok := policySeen[name]; ok {
			return
		}
		policySeen[name] = struct{}{}
		policies = append(policies, name)
	}

	for _, tgRaw := range list(j["TaskGroups"]) {
		tg := obj(tgRaw)
		if tg == nil {
			continue
		}
		for _, tRaw := range list(tg["Tasks"]) {
			t := obj(tRaw)
			if t == nil {
				continue
			}
			if vb := obj(t["Vault"]); vb != nil {
				hasToken = true
				addRole(str(vb["Role"]))
				for _, pRaw := range list(vb["Policies"]) {
					addPolicy(str(pRaw))
				}
			}
			for _, tplRaw := range list(t["Templates"]) {
				tpl := obj(tplRaw)
				if tpl == nil {
					continue
				}
				rawTmpl := str(tpl["EmbeddedTmpl"])
				if strings.TrimSpace(rawTmpl) == "" {
					continue
				}
				activeTmpl := stripShellOrConfigComments(reGoTemplateComment.ReplaceAllString(rawTmpl, ""))
				if reDynamicSecretCall.MatchString(activeTmpl) {
					hasDynamic = true
				}
				for _, match := range reTemplateSecret.FindAllStringSubmatch(activeTmpl, -1) {
					rawPath := strings.TrimSpace(match[1])
					normPath := normalizeVaultSecretPath(rawPath)
					if normPath == "" {
						continue
					}
					entry, ok := secretMap[normPath]
					if !ok {
						entry = &VaultSecretRef{Path: normPath}
						if rawPath != normPath {
							entry.RawPath = rawPath
						}
						secretMap[normPath] = entry
						secretKeys[normPath] = map[string]struct{}{}
						secretOrder = append(secretOrder, normPath)
					}
					reqKeys, optKeys := keysForSecret(activeTmpl, match[1])
					for _, k := range reqKeys {
						secretKeys[normPath][k] = struct{}{}
					}
					for _, k := range optKeys {
						secretKeys[normPath][k] = struct{}{}
					}
				}
			}
		}
	}

	if !hasToken && len(roles) == 0 && len(policies) == 0 && len(secretOrder) == 0 && !hasDynamic {
		return nil
	}

	sort.Strings(roles)
	sort.Strings(policies)
	secrets := make([]VaultSecretRef, 0, len(secretOrder)+1)
	for _, p := range secretOrder {
		entry := *secretMap[p]
		if ks := secretKeys[p]; len(ks) > 0 {
			entry.Keys = make([]string, 0, len(ks))
			for k := range ks {
				entry.Keys = append(entry.Keys, k)
			}
			sort.Strings(entry.Keys)
		}
		secrets = append(secrets, entry)
	}
	if hasDynamic {
		secrets = append(secrets, VaultSecretRef{Path: "<dynamic>", Dynamic: true})
	}
	return &JobVaultRefs{
		Roles:    roles,
		Policies: policies,
		Secrets:  secrets,
		HasToken: hasToken,
	}
}

func cloneJobVaultRefs(v *JobVaultRefs) *JobVaultRefs {
	if v == nil {
		return nil
	}
	out := &JobVaultRefs{
		Roles:    append([]string(nil), v.Roles...),
		Policies: append([]string(nil), v.Policies...),
		HasToken: v.HasToken,
	}
	if len(v.Secrets) > 0 {
		out.Secrets = make([]VaultSecretRef, len(v.Secrets))
		for i, s := range v.Secrets {
			out.Secrets[i] = VaultSecretRef{
				Path:    s.Path,
				RawPath: s.RawPath,
				Keys:    append([]string(nil), s.Keys...),
				Dynamic: s.Dynamic,
			}
		}
	}
	return out
}
