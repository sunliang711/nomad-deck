package jobs

import (
	"path"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

const (
	// traefikDefaultPrefix is the tag prefix Traefik reads when providers.nomad.prefix is unset.
	traefikDefaultPrefix = "traefik"
	// nomadDefaultNamespace is the namespace Nomad serves when a client sends none.
	nomadDefaultNamespace = "default"
	// traefikSelfNamespace stands for the namespace of the Traefik job itself
	// (`${NOMAD_NAMESPACE}` in task args, `{{ env "NOMAD_NAMESPACE" }}` in templates).
	traefikSelfNamespace = "${NOMAD_NAMESPACE}"
	// nomadTmplPlaceholder replaces template actions that cannot be evaluated statically.
	nomadTmplPlaceholder = "__nomad_tmpl__"
)

var (
	reTemplateActionMultiline = regexp.MustCompile(`(?s)\{\{.*?\}\}`)
	reSelfNamespaceAction     = regexp.MustCompile(`\{\{-?\s*env\s+"NOMAD_NAMESPACE"\s*-?\}\}`)
)

// traefikNomadProvider is the statically detectable part of a Traefik
// providers.nomad configuration.
type traefikNomadProvider struct {
	Enabled          bool
	ExposedByDefault bool
	// Prefix is the tag prefix (providers.nomad.prefix); empty means "traefik".
	Prefix string
	// Namespaces is providers.nomad.namespaces (Traefik v3).
	Namespaces []string
	// Namespace is the single providers.nomad.namespace option (Traefik v2).
	Namespace string
}

type nomadServiceMeta struct {
	Name     string
	Provider string
	Tags     []string
}

func cloneJobMeta(m jobMeta) jobMeta {
	var tp *traefikNomadProvider
	if m.TraefikNomad != nil {
		cp := *m.TraefikNomad
		cp.Namespaces = append([]string(nil), m.TraefikNomad.Namespaces...)
		tp = &cp
	}
	var services []nomadServiceMeta
	if m.NomadServices != nil {
		services = make([]nomadServiceMeta, len(m.NomadServices))
		for i, svc := range m.NomadServices {
			svc.Tags = append([]string(nil), svc.Tags...)
			services[i] = svc
		}
	}
	return jobMeta{
		Drivers:          append([]string(nil), m.Drivers...),
		ProvidedServices: append([]string(nil), m.ProvidedServices...),
		ConsumedServices: append([]jobServiceRef(nil), m.ConsumedServices...),
		NomadServices:    services,
		TraefikNomad:     tp,
		Vault:            cloneJobVaultRefs(m.Vault),
	}
}

func extractNomadServiceMeta(svc map[string]any) (nomadServiceMeta, bool) {
	name := strings.TrimSpace(str(svc["Name"]))
	if isDynamicLiteral(name) {
		return nomadServiceMeta{}, false
	}
	var tags []string
	for _, raw := range list(svc["Tags"]) {
		if tag := strings.TrimSpace(str(raw)); tag != "" {
			tags = append(tags, tag)
		}
	}
	return nomadServiceMeta{
		Name:     name,
		Provider: strings.ToLower(strings.TrimSpace(str(svc["Provider"]))),
		Tags:     tags,
	}, true
}

// traefikEnableTag returns the last "<prefix>.enable" tag value ("true" or
// "false"), or "" when the service carries no such tag.
func traefikEnableTag(tags []string, prefix string) string {
	key := prefix + ".enable"
	result := ""
	for _, tag := range tags {
		k, v, ok := strings.Cut(tag, "=")
		if !ok || !strings.EqualFold(strings.TrimSpace(k), key) {
			continue
		}
		val := strings.ToLower(strings.TrimSpace(v))
		if val == "true" || val == "false" {
			result = val
		}
	}
	return result
}

// normalizeTaskPath maps a path seen by a task (template destination, volume
// source or --configFile value) to a comparable task-relative form.
func normalizeTaskPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	p = strings.NewReplacer(
		"${NOMAD_TASK_DIR}", "local",
		"${NOMAD_SECRETS_DIR}", "secrets",
		"${NOMAD_ALLOC_DIR}", "alloc",
	).Replace(p)
	return strings.TrimPrefix(path.Clean("/"+p), "/")
}

// cliFlagValue splits a "--name=value" / "--name value" argument at args[i].
// It returns the lower-cased flag name, its value, whether a value was given,
// and the index of the last consumed argument. consumeNext controls whether a
// following non-flag argument is taken as the value.
func cliFlagValue(args []string, i int, consumeNext bool) (name, val string, hasVal bool, last int) {
	raw := strings.TrimSpace(args[i])
	if !strings.HasPrefix(raw, "-") {
		return "", "", false, i
	}
	name, val, hasVal = strings.Cut(strings.TrimLeft(raw, "-"), "=")
	name = strings.ToLower(name)
	if !hasVal && consumeNext && i+1 < len(args) && !strings.HasPrefix(strings.TrimSpace(args[i+1]), "-") {
		return name, strings.TrimSpace(args[i+1]), true, i + 1
	}
	return name, strings.TrimSpace(val), hasVal, i
}

func traefikConfigFileArg(args []string) string {
	file := ""
	for i := 0; i < len(args); i++ {
		name, val, hasVal, last := cliFlagValue(args, i, true)
		if name == "configfile" && hasVal && !isDynamicLiteral(normalizeTaskPath(val)) {
			file = val
			i = last
		}
	}
	return file
}

func extractTaskTraefikNomadProvider(task map[string]any) *traefikNomadProvider {
	if task == nil {
		return nil
	}
	// Container path (lower-cased) -> task-relative host path, from docker volumes.
	volumeSrcByDst := map[string]string{}
	var cliArgs []string
	if cfg := obj(task["Config"]); cfg != nil {
		for _, raw := range list(cfg["volumes"]) {
			parts := strings.Split(str(raw), ":")
			if len(parts) < 2 {
				continue
			}
			dst := strings.ToLower(path.Clean(strings.TrimSpace(parts[1])))
			volumeSrcByDst[dst] = normalizeTaskPath(parts[0])
		}
		for _, key := range []string{"command", "args"} {
			for _, raw := range list(cfg[key]) {
				if s := strings.TrimSpace(str(raw)); s != "" {
					cliArgs = append(cliArgs, s)
				}
			}
		}
	}

	// Task-relative paths Traefik reads as its static configuration file.
	configPaths := map[string]bool{}
	for _, dst := range []string{"/etc/traefik/traefik.yml", "/etc/traefik/traefik.yaml"} {
		if src, ok := volumeSrcByDst[dst]; ok {
			configPaths[src] = true
		}
	}
	if file := traefikConfigFileArg(cliArgs); file != "" {
		if src, ok := volumeSrcByDst[strings.ToLower(path.Clean(file))]; ok {
			configPaths[src] = true
		} else {
			configPaths[normalizeTaskPath(file)] = true
		}
	}

	var tp *traefikNomadProvider
	for _, tplRaw := range list(task["Templates"]) {
		tpl := obj(tplRaw)
		if tpl == nil {
			continue
		}
		dest := normalizeTaskPath(str(tpl["DestPath"]))
		lowerDest := strings.ToLower(dest)
		if !strings.HasSuffix(lowerDest, "traefik.yml") && !strings.HasSuffix(lowerDest, "traefik.yaml") && !configPaths[dest] {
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

// sanitizeTemplatedYAML turns a Nomad template into parseable YAML: lines
// holding only template actions (with/range/end blocks) are dropped and inline
// actions become a bare placeholder, which stays valid inside quoted and plain
// scalars alike.
func sanitizeTemplatedYAML(tmpl string) string {
	const marker = "\x00"
	marked := reTemplateActionMultiline.ReplaceAllString(tmpl, marker)
	lines := strings.Split(marked, "\n")
	kept := lines[:0]
	for _, line := range lines {
		if strings.Contains(line, marker) && strings.TrimSpace(strings.ReplaceAll(line, marker, "")) == "" {
			continue
		}
		kept = append(kept, strings.ReplaceAll(line, marker, nomadTmplPlaceholder))
	}
	return strings.Join(kept, "\n")
}

func isStaticValue(v string) bool {
	return !isDynamicLiteral(v) && !strings.Contains(v, nomadTmplPlaceholder)
}

// traefikNamespaceValue keeps a static namespace or the self-namespace
// reference; it returns "" for anything else.
func traefikNamespaceValue(v string) string {
	v = strings.TrimSpace(v)
	if v == traefikSelfNamespace || isStaticValue(v) {
		return v
	}
	return ""
}

func parseTraefikNomadYAML(tmpl string) *traefikNomadProvider {
	cleaned := reGoTemplateComment.ReplaceAllString(tmpl, "")
	cleaned = reSelfNamespaceAction.ReplaceAllLiteralString(cleaned, traefikSelfNamespace)
	if strings.TrimSpace(cleaned) == "" {
		return nil
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(cleaned), &doc); err != nil {
		doc = yaml.Node{}
		if err2 := yaml.Unmarshal([]byte(sanitizeTemplatedYAML(cleaned)), &doc); err2 != nil {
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
	if prefixNode := yamlMapLookup(nomadNode, "prefix"); prefixNode != nil && prefixNode.Kind == yaml.ScalarNode {
		if p := strings.TrimSpace(prefixNode.Value); isStaticValue(p) {
			tp.Prefix = p
		}
	}
	if nsNode := yamlMapLookup(nomadNode, "namespace"); nsNode != nil && nsNode.Kind == yaml.ScalarNode {
		tp.Namespace = traefikNamespaceValue(nsNode.Value)
	}
	if nsNode := yamlMapLookup(nomadNode, "namespaces"); nsNode != nil && nsNode.Kind == yaml.SequenceNode {
		for _, item := range nsNode.Content {
			if item.Kind != yaml.ScalarNode {
				continue
			}
			if ns := traefikNamespaceValue(item.Value); ns != "" && !slices.Contains(tp.Namespaces, ns) {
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

// applyTraefikNomadCLIArgs layers providers.nomad CLI flags over base. As in
// Traefik, setting any providers.nomad.* option enables the provider.
func applyTraefikNomadCLIArgs(base *traefikNomadProvider, args []string) *traefikNomadProvider {
	tp := base
	ensure := func() *traefikNomadProvider {
		if tp == nil {
			tp = &traefikNomadProvider{Enabled: true, ExposedByDefault: true}
		}
		return tp
	}
	for i := 0; i < len(args); i++ {
		name, _, _, _ := cliFlagValue(args, i, false)
		if name != "providers.nomad" && !strings.HasPrefix(name, "providers.nomad.") {
			continue
		}
		// The bare enable flag never takes the next argument as its value.
		name, val, hasVal, last := cliFlagValue(args, i, name != "providers.nomad")
		i = last
		switch name {
		case "providers.nomad":
			if !hasVal || strings.EqualFold(val, "true") {
				ensure().Enabled = true
			} else if strings.EqualFold(val, "false") && tp != nil {
				tp.Enabled = false
			}
		case "providers.nomad.exposedbydefault":
			cur := ensure()
			if !hasVal || strings.EqualFold(val, "true") {
				cur.ExposedByDefault = true
			} else if strings.EqualFold(val, "false") {
				cur.ExposedByDefault = false
			}
		case "providers.nomad.prefix":
			cur := ensure()
			if isStaticValue(val) {
				cur.Prefix = val
			}
		case "providers.nomad.namespace":
			ensure().Namespace = traefikNamespaceValue(val)
		case "providers.nomad.namespaces":
			cur := ensure()
			cur.Namespaces = nil
			for _, part := range strings.Split(val, ",") {
				if ns := traefikNamespaceValue(part); ns != "" && !slices.Contains(cur.Namespaces, ns) {
					cur.Namespaces = append(cur.Namespaces, ns)
				}
			}
		default:
			ensure()
		}
	}
	return tp
}

// traefikWatchesNamespace reports whether the provider of a Traefik job in
// traefikNS discovers services in targetNS. Without namespaces Traefik's Nomad
// client sends no namespace, so Nomad answers from its default namespace.
func traefikWatchesNamespace(tp *traefikNomadProvider, traefikNS, targetNS string) bool {
	if traefikNS == "" {
		traefikNS = nomadDefaultNamespace
	}
	if targetNS == "" {
		targetNS = nomadDefaultNamespace
	}
	watched := tp.Namespaces
	if len(watched) == 0 && tp.Namespace != "" {
		watched = []string{tp.Namespace}
	}
	if len(watched) == 0 {
		return targetNS == nomadDefaultNamespace
	}
	for _, ns := range watched {
		if ns == traefikSelfNamespace {
			ns = traefikNS
		}
		if ns == targetNS {
			return true
		}
	}
	return false
}

func traefikExposesService(tp *traefikNomadProvider, svc nomadServiceMeta) bool {
	if tp == nil || !tp.Enabled || svc.Provider != "nomad" {
		return false
	}
	prefix := tp.Prefix
	if prefix == "" {
		prefix = traefikDefaultPrefix
	}
	enable := traefikEnableTag(svc.Tags, prefix)
	if tp.ExposedByDefault {
		return enable != "false"
	}
	return enable == "true"
}
