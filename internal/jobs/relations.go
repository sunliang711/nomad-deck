package jobs

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

// JobRelation describes a resolved service-call edge attached to a JobStub.
type JobRelation struct {
	Namespace string   `json:"namespace"`
	JobID     string   `json:"job_id"`
	Service   string   `json:"service,omitempty"`
	Sources   []string `json:"sources"`
	ManualID  string   `json:"manual_id,omitempty"`
	Note      string   `json:"note,omitempty"`
}

// ManualDependency represents a user-declared call edge between two jobs in the same cluster.
type ManualDependency struct {
	ID              string `json:"id"`
	ClusterID       string `json:"cluster_id"`
	SourceNamespace string `json:"source_namespace"`
	SourceJobID     string `json:"source_job_id"`
	TargetNamespace string `json:"target_namespace"`
	TargetJobID     string `json:"target_job_id"`
	ServiceName     string `json:"service_name,omitempty"`
	Note            string `json:"note,omitempty"`
	CreatedBy       string `json:"created_by,omitempty"`
	CreatedAt       string `json:"created_at"`
}

// ManualDependencyInput is the payload to create a manual job dependency.
type ManualDependencyInput struct {
	SourceNamespace string `json:"source_namespace"`
	SourceJobID     string `json:"source_job_id"`
	TargetNamespace string `json:"target_namespace"`
	TargetJobID     string `json:"target_job_id"`
	ServiceName     string `json:"service_name"`
	Note            string `json:"note"`
}

type jobServiceRef struct {
	Name      string
	Namespace string
	Source    string
}

type jobMeta struct {
	Drivers          []string
	ProvidedServices []string
	ConsumedServices []jobServiceRef
	NomadServices    []nomadServiceMeta
	TraefikNomad     *traefikNomadProvider
	Vault            *JobVaultRefs
}

var (
	reGoTemplateComment = regexp.MustCompile(`(?s)\{\{/\*.*?\*/\}\}`)
	reGoTemplateAction  = regexp.MustCompile(`\{\{-?(.*?)-?\}\}`)
	reNomadServiceCall  = regexp.MustCompile(`\bnomadService\b([^|]*)`)
	reConsulServiceCall = regexp.MustCompile(`\bservice\s+("(?:\\.|[^"\\])*")`)
	reQuotedLiteral     = regexp.MustCompile(`"(?:\\.|[^"\\])*"`)
)

func isDynamicLiteral(v string) bool {
	return v == "" || strings.Contains(v, "${") || strings.Contains(v, "[[") || strings.Contains(v, "{{")
}

func extractJobMeta(j Job) jobMeta {
	meta := jobMeta{
		Drivers:          extractDrivers(j),
		ProvidedServices: []string{},
		ConsumedServices: []jobServiceRef{},
	}
	providedSeen := map[string]struct{}{}
	consumedSeen := map[string]struct{}{}

	addProvided := func(name string) {
		name = strings.TrimSpace(name)
		if isDynamicLiteral(name) {
			return
		}
		if _, ok := providedSeen[name]; ok {
			return
		}
		providedSeen[name] = struct{}{}
		meta.ProvidedServices = append(meta.ProvidedServices, name)
	}

	addConsumed := func(ref jobServiceRef) {
		ref.Name = strings.TrimSpace(ref.Name)
		ref.Namespace = strings.TrimSpace(ref.Namespace)
		if isDynamicLiteral(ref.Name) {
			return
		}
		key := ref.Source + "\x00" + ref.Namespace + "\x00" + ref.Name
		if _, ok := consumedSeen[key]; ok {
			return
		}
		consumedSeen[key] = struct{}{}
		meta.ConsumedServices = append(meta.ConsumedServices, ref)
	}

	inspectServices := func(svcs []any) {
		for _, raw := range svcs {
			svc := obj(raw)
			if svc == nil {
				continue
			}
			addProvided(str(svc["Name"]))
			if sm, ok := extractNomadServiceMeta(svc); ok {
				meta.NomadServices = append(meta.NomadServices, sm)
			}
			connectObj := obj(svc["Connect"])
			if connectObj == nil {
				continue
			}
			sidecar := obj(connectObj["SidecarService"])
			if sidecar == nil {
				continue
			}
			proxy := obj(sidecar["Proxy"])
			if proxy == nil {
				continue
			}
			for _, upRaw := range list(proxy["Upstreams"]) {
				up := obj(upRaw)
				if up == nil {
					continue
				}
				addConsumed(jobServiceRef{
					Name:      str(up["DestinationName"]),
					Namespace: str(up["DestinationNamespace"]),
					Source:    "consul_connect",
				})
			}
		}
	}

	for _, tgRaw := range list(j["TaskGroups"]) {
		tg := obj(tgRaw)
		if tg == nil {
			continue
		}
		inspectServices(list(tg["Services"]))
		for _, tRaw := range list(tg["Tasks"]) {
			t := obj(tRaw)
			if t == nil {
				continue
			}
			inspectServices(list(t["Services"]))
			if tp := extractTaskTraefikNomadProvider(t); tp != nil && meta.TraefikNomad == nil {
				meta.TraefikNomad = tp
			}
			for _, tplRaw := range list(t["Templates"]) {
				tpl := obj(tplRaw)
				if tpl == nil {
					continue
				}
				for _, ref := range extractTemplateServiceRefs(str(tpl["EmbeddedTmpl"])) {
					addConsumed(ref)
				}
			}
		}
	}

	sort.Strings(meta.ProvidedServices)
	meta.Vault = extractJobVaultRefs(j)
	return meta
}

func extractTemplateServiceRefs(tmpl string) []jobServiceRef {
	if strings.TrimSpace(tmpl) == "" {
		return nil
	}
	cleaned := reGoTemplateComment.ReplaceAllString(tmpl, "")
	var refs []jobServiceRef
	for _, line := range strings.Split(cleaned, "\n") {
		trimmed := strings.TrimSpace(line)
		// Skip commented-out config lines (e.g. Nginx/Caddy blueprint example comments).
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "//") {
			continue
		}
		for _, actionMatch := range reGoTemplateAction.FindAllStringSubmatch(trimmed, -1) {
			action := actionMatch[1]
			for _, nomadMatch := range reNomadServiceCall.FindAllStringSubmatch(action, -1) {
				lits := reQuotedLiteral.FindAllString(nomadMatch[1], -1)
				if len(lits) == 0 {
					continue
				}
				rawVal, err := strconv.Unquote(lits[len(lits)-1])
				if err != nil {
					continue
				}
				name, ns := parseNomadServiceSpec(rawVal)
				if name != "" {
					refs = append(refs, jobServiceRef{Name: name, Namespace: ns, Source: "nomad_template"})
				}
			}
			for _, consulMatch := range reConsulServiceCall.FindAllStringSubmatch(action, -1) {
				rawVal, err := strconv.Unquote(consulMatch[1])
				if err != nil {
					continue
				}
				name := parseConsulServiceSpec(rawVal)
				if name != "" {
					refs = append(refs, jobServiceRef{Name: name, Source: "consul_template"})
				}
			}
		}
	}
	return refs
}

func parseNomadServiceSpec(spec string) (name, namespace string) {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return "", ""
	}
	if idx := strings.IndexByte(spec, '@'); idx >= 0 {
		return strings.TrimSpace(spec[:idx]), strings.TrimSpace(spec[idx+1:])
	}
	return spec, ""
}

func parseConsulServiceSpec(spec string) string {
	spec = strings.TrimSpace(spec)
	if idx := strings.IndexByte(spec, '@'); idx >= 0 {
		spec = strings.TrimSpace(spec[:idx])
	}
	return spec
}

// resolveJobRelations populates Services, Calls and CalledBy on every JobStub
// using extracted service metadata and manual dependency edges.
func resolveJobRelations(out []JobStub, metas []jobMeta, manual []ManualDependency) {
	if len(out) == 0 {
		return
	}
	type jobKey struct {
		ns string
		id string
	}
	jobIndex := make(map[jobKey]int, len(out))
	providersByService := make(map[string][]int)
	for i := range out {
		ns := out[i].Namespace
		if ns == "" {
			ns = "default"
		}
		jobIndex[jobKey{ns: ns, id: out[i].ID}] = i
		out[i].Services = append([]string(nil), metas[i].ProvidedServices...)
		if out[i].Services == nil {
			out[i].Services = []string{}
		}
		out[i].Calls = []JobRelation{}
		out[i].CalledBy = []JobRelation{}
		out[i].Vault = cloneJobVaultRefs(metas[i].Vault)
		for _, svc := range metas[i].ProvidedServices {
			providersByService[svc] = append(providersByService[svc], i)
		}
	}

	matchProviders := func(callerIdx int, ref jobServiceRef) []int {
		candidates := providersByService[ref.Name]
		if len(candidates) == 0 && ref.Source == "consul_template" {
			if dot := strings.IndexByte(ref.Name, '.'); dot > 0 && dot+1 < len(ref.Name) {
				candidates = providersByService[ref.Name[dot+1:]]
			}
		}
		if len(candidates) == 0 {
			return nil
		}
		callerNS := out[callerIdx].Namespace
		if callerNS == "" {
			callerNS = "default"
		}
		var exact []int
		var sameNS []int
		var otherNS []int
		for _, idx := range candidates {
			if idx == callerIdx {
				continue
			}
			tgtNS := out[idx].Namespace
			if tgtNS == "" {
				tgtNS = "default"
			}
			if ref.Namespace != "" {
				if tgtNS == ref.Namespace {
					exact = append(exact, idx)
				}
				continue
			}
			if tgtNS == callerNS {
				sameNS = append(sameNS, idx)
			} else {
				otherNS = append(otherNS, idx)
			}
		}
		if ref.Namespace != "" {
			return exact
		}
		if len(sameNS) > 0 {
			return sameNS
		}
		return otherNS
	}

	type edgeKey struct {
		srcNS   string
		srcID   string
		tgtNS   string
		tgtID   string
		service string
	}
	type edgeAgg struct {
		sources  map[string]struct{}
		manualID string
		note     string
	}
	edges := map[edgeKey]*edgeAgg{}
	addEdge := func(srcNS, srcID, tgtNS, tgtID, svc, source, manualID, note string) {
		if srcNS == "" {
			srcNS = "default"
		}
		if tgtNS == "" {
			tgtNS = "default"
		}
		k := edgeKey{srcNS: srcNS, srcID: srcID, tgtNS: tgtNS, tgtID: tgtID, service: svc}
		agg := edges[k]
		if agg == nil {
			agg = &edgeAgg{sources: map[string]struct{}{}}
			edges[k] = agg
		}
		if source != "" {
			agg.sources[source] = struct{}{}
		}
		if manualID != "" {
			agg.manualID = manualID
		}
		if note != "" && agg.note == "" {
			agg.note = note
		}
	}

	for i := range out {
		for _, ref := range metas[i].ConsumedServices {
			for _, tgtIdx := range matchProviders(i, ref) {
				svcName := ref.Name
				if ref.Source == "consul_template" {
					if dot := strings.IndexByte(ref.Name, '.'); dot > 0 && len(providersByService[ref.Name]) == 0 {
						svcName = ref.Name[dot+1:]
					}
				}
				addEdge(out[i].Namespace, out[i].ID, out[tgtIdx].Namespace, out[tgtIdx].ID, svcName, ref.Source, "", "")
			}
		}
		tp := metas[i].TraefikNomad
		if tp == nil || !tp.Enabled {
			continue
		}
		for tgtIdx := range out {
			if tgtIdx == i {
				continue
			}
			tgtNS := out[tgtIdx].Namespace
			if tgtNS == "" {
				tgtNS = "default"
			}
			if len(tp.Namespaces) > 0 && !slices.Contains(tp.Namespaces, tgtNS) {
				continue
			}
			for _, svc := range metas[tgtIdx].NomadServices {
				if traefikExposesService(tp, svc) {
					addEdge(out[i].Namespace, out[i].ID, out[tgtIdx].Namespace, out[tgtIdx].ID, svc.Name, "traefik_nomad", "", "")
				}
			}
		}
	}

	for _, dep := range manual {
		addEdge(dep.SourceNamespace, dep.SourceJobID, dep.TargetNamespace, dep.TargetJobID, dep.ServiceName, "manual", dep.ID, dep.Note)
	}

	toRelation := func(ns, jobID, svc string, agg *edgeAgg) JobRelation {
		srcs := make([]string, 0, len(agg.sources))
		for s := range agg.sources {
			srcs = append(srcs, s)
		}
		sort.Strings(srcs)
		return JobRelation{
			Namespace: ns,
			JobID:     jobID,
			Service:   svc,
			Sources:   srcs,
			ManualID:  agg.manualID,
			Note:      agg.note,
		}
	}

	for k, agg := range edges {
		if srcIdx, ok := jobIndex[jobKey{ns: k.srcNS, id: k.srcID}]; ok {
			out[srcIdx].Calls = append(out[srcIdx].Calls, toRelation(k.tgtNS, k.tgtID, k.service, agg))
		}
		if tgtIdx, ok := jobIndex[jobKey{ns: k.tgtNS, id: k.tgtID}]; ok {
			out[tgtIdx].CalledBy = append(out[tgtIdx].CalledBy, toRelation(k.srcNS, k.srcID, k.service, agg))
		}
	}

	sortRelations := func(rels []JobRelation) {
		sort.Slice(rels, func(i, j int) bool {
			if rels[i].Namespace != rels[j].Namespace {
				return rels[i].Namespace < rels[j].Namespace
			}
			if rels[i].JobID != rels[j].JobID {
				return rels[i].JobID < rels[j].JobID
			}
			return rels[i].Service < rels[j].Service
		})
	}
	for i := range out {
		sortRelations(out[i].Calls)
		sortRelations(out[i].CalledBy)
	}
}

// ListDependencies lists all manual job dependencies for a Nomad cluster.
func (s *Service) ListDependencies(ctx context.Context, clusterID string) ([]ManualDependency, error) {
	if s.DB == nil || s.DB.Reader == nil {
		return []ManualDependency{}, nil
	}
	rows, err := s.DB.Reader.QueryContext(ctx,
		`SELECT id, cluster_id, source_namespace, source_job_id, target_namespace, target_job_id, service_name, note, created_by, created_at
		 FROM job_dependencies WHERE cluster_id = ?
		 ORDER BY source_namespace, source_job_id, target_namespace, target_job_id, service_name`, clusterID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ManualDependency{}
	for rows.Next() {
		var d ManualDependency
		if err := rows.Scan(&d.ID, &d.ClusterID, &d.SourceNamespace, &d.SourceJobID, &d.TargetNamespace, &d.TargetJobID,
			&d.ServiceName, &d.Note, &d.CreatedBy, &d.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// AddDependency persists a manual job-to-job call relationship in the same cluster.
func (s *Service) AddDependency(ctx context.Context, actor audit.Actor, clusterID string, in ManualDependencyInput) (*ManualDependency, error) {
	srcNS := strings.TrimSpace(in.SourceNamespace)
	if srcNS == "" {
		srcNS = "default"
	}
	tgtNS := strings.TrimSpace(in.TargetNamespace)
	if tgtNS == "" {
		tgtNS = "default"
	}
	srcJob := strings.TrimSpace(in.SourceJobID)
	tgtJob := strings.TrimSpace(in.TargetJobID)
	svc := strings.TrimSpace(in.ServiceName)
	note := strings.TrimSpace(in.Note)

	if err := validRef(srcNS, srcJob); err != nil {
		return nil, err
	}
	if err := validRef(tgtNS, tgtJob); err != nil {
		return nil, err
	}
	if srcNS == tgtNS && srcJob == tgtJob {
		return nil, badRequest("不能将 Job 关联到自身")
	}
	if len(svc) > 128 {
		return nil, badRequest("服务名过长（最多 128 字符）")
	}
	if len(note) > 200 {
		return nil, badRequest("备注过长（最多 200 字符）")
	}
	if s.DB == nil || s.DB.Writer == nil {
		return nil, errors.New("database is not configured")
	}
	c, err := db.GetCluster(ctx, s.DB.Reader, clusterID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: "集群不存在"}
	}
	if err != nil {
		return nil, err
	}
	if c.Type != "nomad" {
		return nil, badRequest("仅支持为 Nomad 集群配置 Job 调用关系")
	}

	dep := &ManualDependency{
		ID:              db.NewID(),
		ClusterID:       clusterID,
		SourceNamespace: srcNS,
		SourceJobID:     srcJob,
		TargetNamespace: tgtNS,
		TargetJobID:     tgtJob,
		ServiceName:     svc,
		Note:            note,
		CreatedBy:       actor.Name,
		CreatedAt:       s.DB.NowString(),
	}
	_, err = s.DB.Writer.ExecContext(ctx,
		`INSERT INTO job_dependencies (id, cluster_id, source_namespace, source_job_id, target_namespace, target_job_id, service_name, note, created_by, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		dep.ID, dep.ClusterID, dep.SourceNamespace, dep.SourceJobID, dep.TargetNamespace, dep.TargetJobID,
		dep.ServiceName, dep.Note, dep.CreatedBy, dep.CreatedAt)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint failed") {
			return nil, conflict("conflict", "该服务调用关系已存在")
		}
		return nil, err
	}
	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "nomad.job_dependency_add",
			ResourceType: "nomad_job",
			ResourceID:   clusterID + "/" + srcNS + "/" + srcJob,
			ResourceName: srcJob,
			Summary: map[string]any{
				"source":       srcNS + "/" + srcJob,
				"target":       tgtNS + "/" + tgtJob,
				"service_name": svc,
			},
		})
	}
	return dep, nil
}

// DeleteDependency removes a manual job dependency by ID within the cluster.
func (s *Service) DeleteDependency(ctx context.Context, actor audit.Actor, clusterID, depID string) error {
	if strings.TrimSpace(depID) == "" {
		return badRequest("缺少调用关系 ID")
	}
	if s.DB == nil || s.DB.Writer == nil {
		return errors.New("database is not configured")
	}
	var srcNS, srcJob, tgtNS, tgtJob, svc string
	err := s.DB.Reader.QueryRowContext(ctx,
		`SELECT source_namespace, source_job_id, target_namespace, target_job_id, service_name
		 FROM job_dependencies WHERE id = ? AND cluster_id = ?`, depID, clusterID).
		Scan(&srcNS, &srcJob, &tgtNS, &tgtJob, &svc)
	if errors.Is(err, sql.ErrNoRows) {
		return &auth.Error{Status: 404, Code: "not_found", Message: "调用关系不存在"}
	}
	if err != nil {
		return err
	}
	res, err := s.DB.Writer.ExecContext(ctx, `DELETE FROM job_dependencies WHERE id = ? AND cluster_id = ?`, depID, clusterID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return &auth.Error{Status: 404, Code: "not_found", Message: "调用关系不存在"}
	}
	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "nomad.job_dependency_delete",
			ResourceType: "nomad_job",
			ResourceID:   clusterID + "/" + srcNS + "/" + srcJob,
			ResourceName: srcJob,
			Summary: map[string]any{
				"source":       srcNS + "/" + srcJob,
				"target":       tgtNS + "/" + tgtJob,
				"service_name": svc,
			},
		})
	}
	return nil
}

func (s *Service) deleteJobDependencies(ctx context.Context, clusterID, ns, jobID string) {
	if s.DB == nil || s.DB.Writer == nil {
		return
	}
	_, _ = s.DB.Writer.ExecContext(ctx,
		`DELETE FROM job_dependencies
		 WHERE cluster_id = ?
		   AND ((source_namespace = ? AND source_job_id = ?) OR (target_namespace = ? AND target_job_id = ?))`,
		clusterID, ns, jobID, ns, jobID)
}
