package jobs

import (
	"sort"
	"strings"
)

type taskDriverRef struct {
	task   string
	driver string
}

type dockerBindRef struct {
	task string
	src  string
}

// groupRequirements is what one task group needs from the node it runs on.
type groupRequirements struct {
	name               string
	drivers            []taskDriverRef
	needsBridge        bool
	needsConnect       bool
	hostVolumes        []string
	dockerHostBinds    []dockerBindRef
	dockerNamedVolumes []dockerBindRef
	staticPorts        []int
}

func parseGroupRequirements(j Job) []groupRequirements {
	var out []groupRequirements
	for _, tgRaw := range list(j["TaskGroups"]) {
		tg := obj(tgRaw)
		if tg == nil {
			continue
		}
		g := groupRequirements{name: orDefault(str(tg["Name"]), "group")}
		for _, sRaw := range list(tg["Services"]) {
			if svc := obj(sRaw); svc != nil && obj(svc["Connect"]) != nil {
				g.needsConnect = true
				g.needsBridge = true
			}
		}
		g.parseNetworks(tg)
		g.parseHostVolumes(tg)
		for _, tRaw := range list(tg["Tasks"]) {
			if t := obj(tRaw); t != nil {
				g.parseTask(t)
			}
		}
		out = append(out, g)
	}
	return out
}

// parseNetworks records bridge mode and the sorted, distinct static ports.
func (g *groupRequirements) parseNetworks(tg map[string]any) {
	portSeen := map[int]bool{}
	for _, netRaw := range list(tg["Networks"]) {
		netObj := obj(netRaw)
		if netObj == nil {
			continue
		}
		if strings.EqualFold(str(netObj["Mode"]), "bridge") {
			g.needsBridge = true
		}
		for _, rpRaw := range list(netObj["ReservedPorts"]) {
			rp := obj(rpRaw)
			if rp == nil {
				continue
			}
			if v := int(u64(rp["Value"])); v > 0 && !portSeen[v] {
				portSeen[v] = true
				g.staticPorts = append(g.staticPorts, v)
			}
		}
	}
	sort.Ints(g.staticPorts)
}

// parseHostVolumes records the sorted, distinct sources of host volumes.
func (g *groupRequirements) parseHostVolumes(tg map[string]any) {
	vols := obj(tg["Volumes"])
	if vols == nil {
		return
	}
	volSeen := map[string]bool{}
	for _, vRaw := range vols {
		v := obj(vRaw)
		if v == nil || !strings.EqualFold(str(v["Type"]), "host") {
			continue
		}
		src := str(v["Source"])
		if src != "" && !volSeen[src] {
			volSeen[src] = true
			g.hostVolumes = append(g.hostVolumes, src)
		}
	}
	sort.Strings(g.hostVolumes)
}

func (g *groupRequirements) parseTask(t map[string]any) {
	taskName := orDefault(str(t["Name"]), "task")
	drv := str(t["Driver"])
	if drv != "" {
		g.drivers = append(g.drivers, taskDriverRef{task: taskName, driver: drv})
	}
	if drv != "docker" {
		return
	}
	if cfg := obj(t["Config"]); cfg != nil {
		g.parseDockerVolumes(taskName, cfg)
		g.parseDockerMounts(taskName, cfg)
	}
}

// parseDockerVolumes reads docker "volumes" entries ("src:dst[:opts]"): an
// absolute source is a host bind, anything else a named volume when a
// volume driver is set.
func (g *groupRequirements) parseDockerVolumes(taskName string, cfg map[string]any) {
	volDriver := strings.TrimSpace(str(cfg["volume_driver"]))
	for _, vRaw := range list(cfg["volumes"]) {
		parts := strings.Split(strings.TrimSpace(str(vRaw)), ":")
		if len(parts) < 2 {
			continue
		}
		if strings.HasPrefix(parts[0], "/") {
			g.dockerHostBinds = append(g.dockerHostBinds, dockerBindRef{task: taskName, src: parts[0]})
		} else if volDriver != "" {
			g.dockerNamedVolumes = append(g.dockerNamedVolumes, dockerBindRef{task: taskName, src: parts[0]})
		}
	}
}

// parseDockerMounts reads docker "mounts"/"mount" blocks of type bind or volume.
func (g *groupRequirements) parseDockerMounts(taskName string, cfg map[string]any) {
	for _, key := range []string{"mounts", "mount"} {
		for _, mRaw := range list(cfg[key]) {
			m := obj(mRaw)
			if m == nil {
				continue
			}
			mSrc := strings.TrimSpace(str(m["source"]))
			switch strings.ToLower(strings.TrimSpace(str(m["type"]))) {
			case "bind":
				if strings.HasPrefix(mSrc, "/") {
					g.dockerHostBinds = append(g.dockerHostBinds, dockerBindRef{task: taskName, src: mSrc})
				}
			case "volume", "":
				mTarget := strings.TrimSpace(str(m["target"]))
				g.dockerNamedVolumes = append(g.dockerNamedVolumes, dockerBindRef{
					task: taskName,
					src:  orDefault(mSrc, orDefault(mTarget, "(anonymous)")),
				})
			}
		}
	}
}
