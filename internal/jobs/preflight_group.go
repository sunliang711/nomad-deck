package jobs

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/nomad"
)

// checkGroup runs every per-requirement check of one task group against
// the scoped nodes. When each requirement is met by some node, it also
// checks that a single node meets all of them at once.
func (r *preflightRun) checkGroup(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) {
	missing := r.checkDrivers(g, scoped)
	missing = r.checkCNI(g, scoped, f) || missing
	missing = r.checkConnectColocation(g, scoped, f) || missing
	missing = r.checkDockerVolumes(g, scoped, f) || missing
	missing = r.checkStaticPorts(g, scoped, f) || missing
	missing = r.checkHostVolumes(g, scoped, f) || missing
	if !missing {
		r.checkSingleNodePlacement(g, scoped, f)
	}
}

// countNodes counts the scoped nodes that satisfy ok.
func countNodes(scoped []nomad.NodeStub, ok func(nomad.NodeStub) bool) int {
	n := 0
	for _, node := range scoped {
		if ok(node) {
			n++
		}
	}
	return n
}

func (r *preflightRun) driverFix(driver string) *PreflightFixAction {
	switch driver {
	case "docker":
		return linkFix("/docker", "前往 Docker 管理", "Open Docker Engine")
	case "raw_exec":
		return linkFix(r.configURL, "前往启用 raw_exec", "Enable raw_exec")
	default:
		return linkFix(r.configURL, "前往集群配置", "Cluster Config")
	}
}

// checkDrivers reports whether some driver of the group is healthy on no node.
func (r *preflightRun) checkDrivers(g groupRequirements, scoped []nomad.NodeStub) (missing bool) {
	for _, dr := range g.drivers {
		healthyCount := 0
		detectedUnhealthy := false
		for _, n := range scoped {
			info, ok := n.Drivers[dr.driver]
			if !ok {
				continue
			}
			if info.Healthy {
				healthyCount++
				continue
			}
			if info.Detected {
				detectedUnhealthy = true
			}
		}
		if healthyCount > 0 {
			r.addCheck(PreflightCheck{
				ID:       "driver:" + dr.driver,
				Kind:     "driver",
				Status:   "ok",
				Title:    fmt.Sprintf("驱动 %s 已就绪", dr.driver),
				TitleEn:  fmt.Sprintf("Driver %s ready", dr.driver),
				Detail:   fmt.Sprintf("%d 个可用 Client 节点的 %s 驱动健康。", healthyCount, dr.driver),
				DetailEn: fmt.Sprintf("%s driver is healthy on %d eligible Client node(s).", dr.driver, healthyCount),
			})
			continue
		}
		missing = true
		msg := r.add("%s", driverMissingMessage(dr.task, dr.driver, detectedUnhealthy))
		r.addCheck(PreflightCheck{
			ID:        "driver:" + dr.driver,
			Kind:      "driver",
			Status:    "error",
			Title:     fmt.Sprintf("驱动 %s 未就绪", dr.driver),
			TitleEn:   fmt.Sprintf("Driver %s not ready", dr.driver),
			Detail:    msg,
			DetailEn:  fmt.Sprintf("Task %q requires driver %q, which is not healthy on any eligible Client node.", dr.task, dr.driver),
			FixAction: r.driverFix(dr.driver),
		})
	}
	return missing
}

// checkCNI applies to bridge networking on clusters NomadDeck manages.
func (r *preflightRun) checkCNI(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) (missing bool) {
	if !g.needsBridge || !f.managed {
		return false
	}
	cniCount := countNodes(scoped, f.hasCNI)
	if cniCount > 0 {
		r.addCheck(PreflightCheck{
			ID:       "cni",
			Kind:     "cni",
			Status:   "ok",
			Title:    "CNI 插件已就绪（bridge 网络）",
			TitleEn:  "CNI plugin ready (bridge network)",
			Detail:   fmt.Sprintf("%d 个可用 Client 节点已启用 CNI。", cniCount),
			DetailEn: fmt.Sprintf("CNI is enabled on %d eligible Client node(s).", cniCount),
		})
		return false
	}
	msg := r.add("任务组 %q 使用了 bridge 网络模式，但目标范围内的 Client 节点尚未启用 CNI 插件（请在「Nomad 集群 → 集群运维 → 集群配置」选择 CNI 版本，并在「Client 默认配置」中启用 CNI；个别节点可在「节点插件/配置」中单独覆盖）", g.name)
	r.addCheck(PreflightCheck{
		ID:        "cni",
		Kind:      "cni",
		Status:    "error",
		Title:     "CNI 插件未启用（bridge 网络）",
		TitleEn:   "CNI plugin not enabled (bridge network)",
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Group %q uses bridge networking, but no eligible Client node has CNI enabled.", g.name),
		FixAction: linkFix(r.configURL, "前往启用 CNI", "Configure CNI"),
	})
	return true
}

// checkConnectColocation requires a co-located Consul agent for the Envoy
// sidecar when the Consul integration enforces Connect.
func (r *preflightRun) checkConnectColocation(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) (missing bool) {
	if !g.needsConnect || !f.managed || !r.consulRef.connectActive() {
		return false
	}
	colocatedCount := countNodes(scoped, f.hasColocatedConsul)
	if colocatedCount > 0 {
		r.addCheck(PreflightCheck{
			ID:       "consul_connect_colocated",
			Kind:     "consul_connect",
			Status:   "ok",
			Title:    "Connect 同机 Consul Client 就绪",
			TitleEn:  "Co-located Consul Client ready for Connect",
			Detail:   fmt.Sprintf("%d 个可用 Nomad Client 节点已同机运行 Consul（gRPC TLS 就绪）。", colocatedCount),
			DetailEn: fmt.Sprintf("%d eligible Nomad Client node(s) have a co-located Consul agent.", colocatedCount),
		})
		return false
	}
	msg := r.add("任务组 %q 使用了 Consul Connect Sidecar，但目标范围内的可用 Nomad Client 节点均未同机部署 Consul Client（仅支持远端直连的节点无法运行 Envoy Sidecar，请先为至少 1 台对应主机加入 Consul Client 节点）", g.name)
	r.addCheck(PreflightCheck{
		ID:        "consul_connect_colocated",
		Kind:      "consul_connect",
		Status:    "error",
		Title:     "缺少同机 Consul Client（Connect Sidecar）",
		TitleEn:   "No co-located Consul Client for Connect",
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Group %q requires Consul Connect, but none of the eligible Nomad Client nodes have a co-located Consul agent.", g.name),
		FixAction: linkFix("/consul?id="+r.consulRef.TargetClusterID, "加入 Consul Client", "Join Consul Client"),
	})
	return true
}

func (r *preflightRun) checkDockerVolumes(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) (missing bool) {
	if len(g.dockerHostBinds) == 0 && len(g.dockerNamedVolumes) == 0 {
		return false
	}
	allowCount := countNodes(scoped, f.allowsDockerVolumes)
	switch {
	case allowCount > 0 && len(g.dockerHostBinds) > 0:
		r.addCheck(PreflightCheck{
			ID:       "docker_volumes",
			Kind:     "docker_volumes",
			Status:   "ok",
			Title:    "Docker 宿主机卷挂载已开启",
			TitleEn:  "Docker host volume mounts enabled",
			Detail:   fmt.Sprintf("%d 个可用 Client 节点允许宿主机路径挂载。", allowCount),
			DetailEn: fmt.Sprintf("Docker host bind mounts enabled on %d eligible Client node(s).", allowCount),
		})
		return false
	case allowCount > 0:
		r.addCheck(PreflightCheck{
			ID:       "docker_volumes",
			Kind:     "docker_volumes",
			Status:   "ok",
			Title:    "Docker 卷挂载已开启",
			TitleEn:  "Docker volume mounts enabled",
			Detail:   fmt.Sprintf("%d 个可用 Client 节点允许挂载 Docker 命名卷。", allowCount),
			DetailEn: fmt.Sprintf("Docker volume mounts enabled on %d eligible Client node(s).", allowCount),
		})
		return false
	}
	fix := linkFix(r.configURL, "前往开启卷挂载", "Enable Docker Volumes")
	if len(g.dockerHostBinds) > 0 {
		b := g.dockerHostBinds[0]
		msg := r.add("Task %q 在 docker volumes 使用了宿主机路径挂载（%s），但可用 Client 节点均未开启「Docker 允许卷挂载」（请在「Nomad 集群 → 集群运维 → 集群配置 → Client 默认配置」开启「Docker 允许卷挂载」；个别节点可在「节点插件/配置」中单独覆盖）", b.task, b.src)
		r.addCheck(PreflightCheck{
			ID:        "docker_volumes",
			Kind:      "docker_volumes",
			Status:    "error",
			Title:     "未开启 Docker 宿主机卷挂载",
			TitleEn:   "Docker host volume mounts disabled",
			Detail:    msg,
			DetailEn:  fmt.Sprintf("Task %q bind-mounts host path %s, but docker.volumes.enabled is false on eligible nodes.", b.task, b.src),
			FixAction: fix,
		})
		return true
	}
	v := g.dockerNamedVolumes[0]
	msg := r.add("Task %q 使用了 Docker 命名卷（%s），但可用 Client 节点均未开启「Docker 允许卷挂载」（请在「Nomad 集群 → 集群运维 → 集群配置 → Client 默认配置」开启「Docker 允许卷挂载」；个别节点可在「节点插件/配置」中单独覆盖）", v.task, v.src)
	r.addCheck(PreflightCheck{
		ID:        "docker_volumes",
		Kind:      "docker_volumes",
		Status:    "error",
		Title:     "未开启 Docker 卷挂载",
		TitleEn:   "Docker volume mounts disabled",
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Task %q mounts Docker volume %s, but docker.volumes.enabled is false on eligible nodes.", v.task, v.src),
		FixAction: fix,
	})
	return true
}

// checkStaticPorts needs a node where every static port of the group is
// free; it is skipped when no node's allocations could be read.
func (r *preflightRun) checkStaticPorts(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) (missing bool) {
	if len(g.staticPorts) == 0 || len(f.usedPortsByNodeID) == 0 {
		return false
	}
	portStrs := make([]string, len(g.staticPorts))
	var privPorts []string
	for i, p := range g.staticPorts {
		portStrs[i] = strconv.Itoa(p)
		if p == 80 || p == 443 {
			privPorts = append(privPorts, strconv.Itoa(p))
		}
	}
	portsLabel := strings.Join(portStrs, " / ")

	conflicts := map[string]bool{}
	freeNodeFound := false
	for _, n := range scoped {
		if f.portsFree(n, g.staticPorts) {
			freeNodeFound = true
			break
		}
		used := f.usedPortsByNodeID[n.ID]
		for _, p := range g.staticPorts {
			if owner := used[p]; owner != "" {
				conflicts[fmt.Sprintf("%d（被 %s 占用）", p, owner)] = true
			}
		}
	}

	switch {
	case !freeNodeFound:
		list := make([]string, 0, len(conflicts))
		for c := range conflicts {
			list = append(list, c)
		}
		sort.Strings(list)
		msg := r.add("任务组 %q 申请的静态端口在所有可用 Client 节点上均已被占用：%s（请先停止冲突任务或更换端口）", g.name, strings.Join(list, "、"))
		r.addCheck(PreflightCheck{
			ID:       "ports:" + g.name,
			Kind:     "port",
			Status:   "error",
			Title:    fmt.Sprintf("静态端口冲突（%s）", portsLabel),
			TitleEn:  fmt.Sprintf("Static port conflict (%s)", portsLabel),
			Detail:   msg,
			DetailEn: fmt.Sprintf("Static ports %s for group %q are occupied on all eligible nodes.", portsLabel, g.name),
		})
		return true
	case len(privPorts) > 0:
		r.addCheck(PreflightCheck{
			ID:       "ports:" + g.name,
			Kind:     "port",
			Status:   "warning",
			Title:    fmt.Sprintf("静态端口 %s（需确认宿主机未占用）", portsLabel),
			TitleEn:  fmt.Sprintf("Static ports %s (verify host availability)", portsLabel),
			Detail:   fmt.Sprintf("Nomad 任务间无冲突，但映射了宿主机端口 %s，请确保宿主机进程（如 systemd Nginx / Caddy）未占用并放行防火墙。", strings.Join(privPorts, "、")),
			DetailEn: fmt.Sprintf("No Nomad port conflict, but privileged host ports %s are bound; ensure no host daemon occupies them.", strings.Join(privPorts, ", ")),
		})
	default:
		r.addCheck(PreflightCheck{
			ID:       "ports:" + g.name,
			Kind:     "port",
			Status:   "ok",
			Title:    fmt.Sprintf("静态端口 %s 可用", portsLabel),
			TitleEn:  fmt.Sprintf("Static ports %s available", portsLabel),
			Detail:   fmt.Sprintf("目标范围存在端口 %s 空闲的可用 Client 节点。", portsLabel),
			DetailEn: fmt.Sprintf("Ports %s are free on at least one eligible Client node.", portsLabel),
		})
	}
	return false
}

func (r *preflightRun) checkHostVolumes(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) (missing bool) {
	for _, vol := range g.hostVolumes {
		volCount := countNodes(scoped, func(n nomad.NodeStub) bool { return f.hasHostVolume(n, vol) })
		if volCount > 0 {
			r.addCheck(PreflightCheck{
				ID:       "host_volume:" + vol,
				Kind:     "host_volume",
				Status:   "ok",
				Title:    fmt.Sprintf("Host Volume %q 已就绪", vol),
				TitleEn:  fmt.Sprintf("Host Volume %q ready", vol),
				Detail:   fmt.Sprintf("%d 个可用 Client 节点已配置该挂载卷。", volCount),
				DetailEn: fmt.Sprintf("Host Volume %q is configured on %d eligible Client node(s).", vol, volCount),
			})
			continue
		}
		missing = true
		msg := r.add("任务组 %q 引用了 Host Volume %q，但目标范围的可用 Client 节点均未配置该挂载卷（所有节点都需要时，在「Nomad 集群 → 集群运维 → 集群配置 → Client 默认配置」添加；只给部分节点时，在这些节点的「节点插件/配置」中添加同名 Host Volume）", g.name, vol)
		r.addCheck(PreflightCheck{
			ID:        "host_volume:" + vol,
			Kind:      "host_volume",
			Status:    "error",
			Title:     fmt.Sprintf("缺少 Host Volume %q", vol),
			TitleEn:   fmt.Sprintf("Missing Host Volume %q", vol),
			Detail:    msg,
			DetailEn:  fmt.Sprintf("Group %q requires Host Volume %q, which is not configured on eligible Client nodes.", g.name, vol),
			FixAction: linkFix(r.configURL, "前往配置挂载卷", "Configure Host Volume"),
		})
	}
	return missing
}

// nodeSatisfies reports whether n alone meets every requirement of g.
func (r *preflightRun) nodeSatisfies(g groupRequirements, n nomad.NodeStub, f *nodeFacts) bool {
	if g.needsBridge && !f.hasCNI(n) {
		return false
	}
	if g.needsConnect && r.consulRef.connectActive() && !f.hasColocatedConsul(n) {
		return false
	}
	if (len(g.dockerHostBinds) > 0 || len(g.dockerNamedVolumes) > 0) && !f.allowsDockerVolumes(n) {
		return false
	}
	for _, dr := range g.drivers {
		if !n.Drivers[dr.driver].Healthy {
			return false
		}
	}
	for _, vol := range g.hostVolumes {
		if !f.hasHostVolume(n, vol) {
			return false
		}
	}
	return len(g.staticPorts) == 0 || f.portsFree(n, g.staticPorts)
}

func (r *preflightRun) checkSingleNodePlacement(g groupRequirements, scoped []nomad.NodeStub, f *nodeFacts) {
	for _, n := range scoped {
		if r.nodeSatisfies(g, n, f) {
			return
		}
	}
	msg := r.add("任务组 %q 所需的驱动、网络、端口或存储卷分布在集群中不同节点上，目标范围内没有单个 Client 节点同时满足全部条件", g.name)
	r.addCheck(PreflightCheck{
		ID:       "placement:" + g.name,
		Kind:     "placement",
		Status:   "error",
		Title:    fmt.Sprintf("任务组 %q 无单节点同时满足全部条件", g.name),
		TitleEn:  fmt.Sprintf("No single node satisfies all requirements for %q", g.name),
		Detail:   msg,
		DetailEn: fmt.Sprintf("Required drivers, network, ports, and volumes for group %q are spread across different nodes.", g.name),
	})
}
