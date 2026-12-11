package jobs

import (
	"fmt"
	"regexp"
	"strings"
)

// ConsulIntegrationRef describes the active Nomad <-> Consul integration for a Nomad cluster.
type ConsulIntegrationRef struct {
	ID                string
	Name              string
	Status            string
	NomadSideEnabled  bool
	TargetClusterID   string
	TargetClusterName string
	ConsulTLSEnabled  bool
	ConnectEnabled    bool
	IntentionsQueried bool
	// ColocatedHostIDs holds nodes.id values that run an active Consul member.
	ColocatedHostIDs map[string]bool
}

type consulConnectUpstream struct {
	source string
	dest   string
}

type consulUsage struct {
	usesConsul       bool
	usesConnect      bool
	usesKVTemplate   bool
	usesIdentity     bool
	connectServices  []string
	connectUpstreams []consulConnectUpstream
}

var (
	reConsulTemplateFn = regexp.MustCompile(`\{\{[^}]*\b(?:key|keyOrDefault|keyExists|ls|tree|service|services|datacenters)\b`)
)

func detectConsulUsage(j Job) consulUsage {
	var u consulUsage
	if j == nil {
		return u
	}
	inspectServices := func(svcs []any) {
		for _, raw := range svcs {
			svc := obj(raw)
			if svc == nil {
				continue
			}
			svcName := str(svc["Name"])
			provider := strings.ToLower(strings.TrimSpace(str(svc["Provider"])))
			connectObj := obj(svc["Connect"])
			if connectObj != nil {
				u.usesConsul = true
				u.usesConnect = true
				if svcName != "" {
					u.connectServices = append(u.connectServices, svcName)
				}
				if sidecar := obj(connectObj["SidecarService"]); sidecar != nil {
					if proxy := obj(sidecar["Proxy"]); proxy != nil {
						for _, upRaw := range list(proxy["Upstreams"]) {
							if up := obj(upRaw); up != nil {
								dst := strings.TrimSpace(str(up["DestinationName"]))
								if dst != "" {
									u.connectUpstreams = append(u.connectUpstreams, consulConnectUpstream{
										source: svcName,
										dest:   dst,
									})
								}
							}
						}
					}
				}
			} else if provider == "consul" {
				u.usesConsul = true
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
			for _, idRaw := range list(t["Identities"]) {
				idObj := obj(idRaw)
				if idObj == nil {
					continue
				}
				for _, aud := range jobStringList(idObj["Aud"]) {
					if aud == "consul.io" || strings.Contains(aud, "consul") {
						u.usesConsul = true
						u.usesIdentity = true
					}
				}
			}
			for _, tplRaw := range list(t["Templates"]) {
				tpl := obj(tplRaw)
				if tpl == nil {
					continue
				}
				body := str(tpl["EmbeddedTmpl"])
				if reConsulTemplateFn.MatchString(body) {
					u.usesConsul = true
					u.usesKVTemplate = true
				}
			}
		}
	}
	return u
}

// AnalyzeConsulJobRequirements validates Consul prerequisites for a Nomad Job.
// Jobs that do not reference Consul features return an empty report with zero checks.
func AnalyzeConsulJobRequirements(j Job, ref *ConsulIntegrationRef, intents map[string]bool) JobValidationReport {
	var rep JobValidationReport
	u := detectConsulUsage(j)
	if !u.usesConsul {
		return rep
	}

	if ref == nil || ref.Status != "applied" || !ref.NomadSideEnabled {
		msg := "该 Job 使用了 Consul 服务/模板或 Connect 能力，但当前 Nomad 集群尚未应用 Nomad-Consul 联动，请先前往「集群联动」创建并应用 Nomad → Consul 联动"
		rep.Blocking = append(rep.Blocking, msg)
		rep.Checks = append(rep.Checks, PreflightCheck{
			ID:       "consul_integration",
			Kind:     "consul_integration",
			Status:   "error",
			Title:    "Nomad-Consul 联动未就绪",
			TitleEn:  "Nomad-Consul integration not active",
			Detail:   msg,
			DetailEn: "This Job uses Consul features, but no Nomad-Consul integration has been applied yet.",
			FixAction: &PreflightFixAction{
				Type:    "link",
				Path:    "/integrations",
				Label:   "前往集群联动",
				LabelEn: "Open Integrations",
			},
		})
		return rep
	}

	rep.Checks = append(rep.Checks, PreflightCheck{
		ID:       "consul_integration",
		Kind:     "consul_integration",
		Status:   "ok",
		Title:    fmt.Sprintf("已关联 Consul 联动「%s」", ref.Name),
		TitleEn:  fmt.Sprintf("Nomad-Consul integration %q active", ref.Name),
		Detail:   fmt.Sprintf("目标 Consul 集群：%s", ref.TargetClusterName),
		DetailEn: fmt.Sprintf("Target Consul cluster: %s", ref.TargetClusterName),
	})

	if u.usesConnect {
		if !ref.ConnectEnabled {
			msg := fmt.Sprintf("该 Job 使用了 Consul Connect Sidecar，但目标 Consul 集群「%s」未开启 Connect 服务网格，请在 Consul 集群配置中开启 enable_connect", ref.TargetClusterName)
			rep.Blocking = append(rep.Blocking, msg)
			rep.Checks = append(rep.Checks, PreflightCheck{
				ID:       "consul_connect_enabled",
				Kind:     "consul_connect",
				Status:   "error",
				Title:    "Consul Connect 未开启",
				TitleEn:  "Consul Connect disabled",
				Detail:   msg,
				DetailEn: fmt.Sprintf("Target Consul cluster %q has Connect disabled.", ref.TargetClusterName),
				FixAction: &PreflightFixAction{
					Type:    "link",
					Path:    "/consul?id=" + ref.TargetClusterID,
					Label:   "前往 Consul 配置",
					LabelEn: "Open Consul Settings",
				},
			})
		} else if ref.IntentionsQueried && len(u.connectUpstreams) > 0 {
			for _, up := range u.connectUpstreams {
				allowed := intents[up.source+"->"+up.dest+":allow"] ||
					intents["*->"+up.dest+":allow"] ||
					intents[up.source+"->*:allow"] ||
					intents["*->*:allow"]
				denied := intents[up.source+"->"+up.dest+":deny"] || intents["*->"+up.dest+":deny"]
				if denied || !allowed {
					rep.Checks = append(rep.Checks, PreflightCheck{
						ID:       "consul_intention:" + up.source + "->" + up.dest,
						Kind:     "consul_intention",
						Status:   "warning",
						Title:    fmt.Sprintf("Connect Intention：%s → %s 未显式放行", up.source, up.dest),
						TitleEn:  fmt.Sprintf("Connect Intention missing: %s -> %s", up.source, up.dest),
						Detail:   fmt.Sprintf("Consul ACL default_policy=deny 下 Connect 流量默认拒绝，建议在 Consul「服务网格 → Intentions」添加允许规则 %s → %s。", up.source, up.dest),
						DetailEn: fmt.Sprintf("Add an allow Connect Intention from %q to %q.", up.source, up.dest),
						FixAction: &PreflightFixAction{
							Type:    "link",
							Path:    "/consul?id=" + ref.TargetClusterID + "&tab=governance",
							Label:   "前往配置 Intentions",
							LabelEn: "Configure Intentions",
						},
					})
				} else {
					rep.Checks = append(rep.Checks, PreflightCheck{
						ID:       "consul_intention:" + up.source + "->" + up.dest,
						Kind:     "consul_intention",
						Status:   "ok",
						Title:    fmt.Sprintf("Connect Intention 已放行：%s → %s", up.source, up.dest),
						TitleEn:  fmt.Sprintf("Connect Intention allows %s -> %s", up.source, up.dest),
						Detail:   "已在 Consul Service Intentions 中匹配到放行策略。",
						DetailEn: "Allowed by Consul Service Intentions.",
					})
				}
			}
		}
	}

	return rep
}
