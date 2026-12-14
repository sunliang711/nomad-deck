package jobs

import (
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

type traefikNomadProvider struct {
	Enabled          bool
	ExposedByDefault bool
	Namespaces       []string
}

type nomadServiceMeta struct {
	Name          string
	Provider      string
	TraefikEnable string // "", "true", "false"
}

func cloneJobMeta(m jobMeta) jobMeta {
	var tp *traefikNomadProvider
	if m.TraefikNomad != nil {
		cp := *m.TraefikNomad
		cp.Namespaces = append([]string(nil), m.TraefikNomad.Namespaces...)
		tp = &cp
	}
	return jobMeta{
		Drivers:          append([]string(nil), m.Drivers...),
		ProvidedServices: append([]string(nil), m.ProvidedServices...),
		ConsumedServices: append([]jobServiceRef(nil), m.ConsumedServices...),
		NomadServices:    append([]nomadServiceMeta(nil), m.NomadServices...),
		TraefikNomad:     tp,
		Vault:            cloneJobVaultRefs(m.Vault),
	}
}

func extractNomadServiceMeta(svc map[string]any) (nomadServiceMeta, bool) {
	name := strings.TrimSpace(str(svc["Name"]))
	if isDynamicLiteral(name) {
		return nomadServiceMeta{}, false
	}
	return nomadServiceMeta{
		Name:          name,
		Provider:      strings.ToLower(strings.TrimSpace(str(svc["Provider"]))),
		TraefikEnable: parseTraefikEnableTag(list(svc["Tags"])),
	}, true
}

func parseTraefikEnableTag(tags []any) string {
	result := ""
	for _, raw := range tags {
		k, v, ok := strings.Cut(str(raw), "=")
		if !ok || !strings.EqualFold(strings.TrimSpace(k), "traefik.enable") {
			continue
		}
		val := strings.ToLower(strings.TrimSpace(v))
		if val == "true" || val == "false" {
			result = val
		}
	}
	return result
}

func extractTaskTraefikNomadProvider(task map[string]any) *traefikNomadProvider {
	if task == nil {
		return nil
	}
	mountedConfigs := map[string]bool{}
	var cliArgs []string
	if cfg := obj(task["Config"]); cfg != nil {
		for _, raw := range list(cfg["volumes"]) {
			parts := strings.Split(str(raw), ":")
			if len(parts) < 2 {
				continue
			}
			src := strings.TrimSpace(parts[0])
			dst := strings.ToLower(strings.TrimSpace(parts[1]))
			if dst == "/etc/traefik/traefik.yml" || dst == "/etc/traefik/traefik.yaml" {
				mountedConfigs[src] = true
			}
		}
		for _, raw := range list(cfg["command"]) {
			if s := strings.TrimSpace(str(raw)); s != "" {
				cliArgs = append(cliArgs, s)
			}
		}
		for _, raw := range list(cfg["args"]) {
			if s := strings.TrimSpace(str(raw)); s != "" {
				cliArgs = append(cliArgs, s)
			}
		}
	}

	var tp *traefikNomadProvider
	for _, tplRaw := range list(task["Templates"]) {
		tpl := obj(tplRaw)
		if tpl == nil {
			continue
		}
		dest := strings.TrimSpace(str(tpl["DestPath"]))
		lowerDest := strings.ToLower(dest)
		if !strings.HasSuffix(lowerDest, "traefik.yml") && !strings.HasSuffix(lowerDest, "traefik.yaml") && !mountedConfigs[dest] {
			continue
		}
		if parsed := parseTraefikNomadYAML(str(tpl["EmbeddedTmpl"])); parsed != nil {
			tp = parsed
		}
	}

	if fromArgs := applyTraefikNomadCLIArgs(tp, cliArgs); fromArgs != nil {
		tp = fromArgs
	}
	if tp == nil || !tp.Enabled {
		return nil
	}
	return tp
}

func parseTraefikNomadYAML(tmpl string) *traefikNomadProvider {
	cleaned := reGoTemplateComment.ReplaceAllString(tmpl, "")
	if strings.TrimSpace(cleaned) == "" {
		return nil
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(cleaned), &doc); err != nil {
		sanitized := reGoTemplateAction.ReplaceAllString(cleaned, `"__nomad_tmpl__"`)
		if err2 := yaml.Unmarshal([]byte(sanitized), &doc); err2 != nil {
			return nil
		}
	}
	if len(doc.Content) == 0 {
		return nil
	}
	providers := yamlMapLookup(doc.Content[0], "providers")
	nomadNode := yamlMapLookup(providers, "nomad")
	if nomadNode == nil {
		return nil
	}
	if nomadNode.Kind == yaml.ScalarNode && strings.EqualFold(strings.TrimSpace(nomadNode.Value), "false") {
		return nil
	}

	tp := &traefikNomadProvider{
		Enabled:          true,
		ExposedByDefault: true,
	}
	if nomadNode.Kind != yaml.MappingNode {
		return tp
	}
	if expNode := yamlMapLookup(nomadNode, "exposedByDefault"); expNode != nil && expNode.Kind == yaml.ScalarNode {
		if strings.EqualFold(strings.TrimSpace(expNode.Value), "false") {
			tp.ExposedByDefault = false
		}
	}
	if nsNode := yamlMapLookup(nomadNode, "namespaces"); nsNode != nil && nsNode.Kind == yaml.SequenceNode {
		for _, item := range nsNode.Content {
			if item.Kind != yaml.ScalarNode {
				continue
			}
			ns := strings.TrimSpace(item.Value)
			if isDynamicLiteral(ns) || ns == "__nomad_tmpl__" {
				continue
			}
			if !slices.Contains(tp.Namespaces, ns) {
				tp.Namespaces = append(tp.Namespaces, ns)
			}
		}
	}
	return tp
}

func yamlMapLookup(node *yaml.Node, key string) *yaml.Node {
	if node == nil || node.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(node.Content); i += 2 {
		if strings.EqualFold(strings.TrimSpace(node.Content[i].Value), key) {
			return node.Content[i+1]
		}
	}
	return nil
}

func applyTraefikNomadCLIArgs(base *traefikNomadProvider, args []string) *traefikNomadProvider {
	tp := base
	ensure := func() *traefikNomadProvider {
		if tp == nil {
			tp = &traefikNomadProvider{Enabled: true, ExposedByDefault: true}
		}
		return tp
	}
	for i := 0; i < len(args); i++ {
		raw := strings.TrimSpace(args[i])
		if !strings.HasPrefix(raw, "-") {
			continue
		}
		trimmed := strings.TrimLeft(raw, "-")
		name, val, hasEq := strings.Cut(trimmed, "=")
		lowerName := strings.ToLower(name)
		switch lowerName {
		case "providers.nomad":
			if !hasEq || strings.EqualFold(strings.TrimSpace(val), "true") {
				ensure().Enabled = true
			} else if strings.EqualFold(strings.TrimSpace(val), "false") {
				if tp != nil {
					tp.Enabled = false
				}
			}
		case "providers.nomad.exposedbydefault":
			if !hasEq && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				val = args[i+1]
				i++
				hasEq = true
			}
			cur := ensure()
			if !hasEq || strings.EqualFold(strings.TrimSpace(val), "true") {
				cur.ExposedByDefault = true
			} else if strings.EqualFold(strings.TrimSpace(val), "false") {
				cur.ExposedByDefault = false
			}
		case "providers.nomad.namespaces":
			if !hasEq && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				val = args[i+1]
				i++
			}
			cur := ensure()
			cur.Namespaces = nil
			for _, part := range strings.Split(val, ",") {
				ns := strings.TrimSpace(part)
				if !isDynamicLiteral(ns) && !slices.Contains(cur.Namespaces, ns) {
					cur.Namespaces = append(cur.Namespaces, ns)
				}
			}
		}
	}
	return tp
}

func traefikExposesService(tp *traefikNomadProvider, svc nomadServiceMeta) bool {
	if tp == nil || !tp.Enabled || svc.Provider != "nomad" {
		return false
	}
	if tp.ExposedByDefault {
		return svc.TraefikEnable != "false"
	}
	return svc.TraefikEnable == "true"
}
