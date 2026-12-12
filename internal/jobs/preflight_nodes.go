package jobs

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"

	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

// groupNeeds summarizes what the job's groups require, so node facts are
// only fetched when some group needs them.
type groupNeeds struct {
	hostVolumes   bool
	bridge        bool
	connect       bool
	dockerBinds   bool
	dockerVolumes bool
	staticPorts   bool
}

func summarizeNeeds(groups []groupRequirements) groupNeeds {
	var n groupNeeds
	for _, g := range groups {
		n.hostVolumes = n.hostVolumes || len(g.hostVolumes) > 0
		n.bridge = n.bridge || g.needsBridge
		n.connect = n.connect || g.needsConnect
		n.dockerBinds = n.dockerBinds || len(g.dockerHostBinds) > 0
		n.dockerVolumes = n.dockerVolumes || len(g.dockerHostBinds) > 0 || len(g.dockerNamedVolumes) > 0
		n.staticPorts = n.staticPorts || len(g.staticPorts) > 0
	}
	return n
}

// nodeFacts is what the preflight knows about the scoped Client nodes:
// live details from Nomad, the effective configuration NomadDeck rendered
// on managed members, and the host ports other jobs hold.
type nodeFacts struct {
	consulRef *ConsulIntegrationRef

	details     map[string]*nomad.NodeDetail // by Nomad node ID
	hostVolumes map[string]map[string]bool   // Nomad node ID -> host volume names

	// managed is true when the cluster has NomadDeck-managed members; the
	// maps below are then keyed by Nomad node ID and by node name.
	managed           bool
	cniByID           map[string]bool
	cniByName         map[string]bool
	colocatedByID     map[string]bool
	colocatedByName   map[string]bool
	dockerVolsByID    map[string]bool
	dockerVolsByName  map[string]bool
	usedPortsByNodeID map[string]map[int]string // port -> owning job ID
}

func (r *preflightRun) loadNodeFacts(ctx context.Context, scoped []nomad.NodeStub, needs groupNeeds) *nodeFacts {
	f := &nodeFacts{consulRef: r.consulRef,
		details: map[string]*nomad.NodeDetail{}, hostVolumes: map[string]map[string]bool{},
		dockerVolsByID: map[string]bool{}, dockerVolsByName: map[string]bool{},
		usedPortsByNodeID: map[string]map[int]string{}}
	if needs.hostVolumes || needs.dockerVolumes {
		f.loadDetails(ctx, r.c, scoped)
	}
	if (needs.bridge || needs.connect || needs.dockerVolumes) && r.s.DB != nil {
		f.loadManagedMembers(ctx, r.s.DB, r.clusterID)
	}
	if needs.staticPorts {
		f.loadUsedPorts(ctx, r.c, scoped, r.jobNS, str(r.j["ID"]))
	}
	return f
}

func (f *nodeFacts) loadDetails(ctx context.Context, c *nomad.Client, scoped []nomad.NodeStub) {
	for _, n := range scoped {
		nd, err := c.Node(ctx, n.ID)
		if err != nil || nd == nil {
			continue
		}
		f.details[n.ID] = nd
		vols := map[string]bool{}
		for vname := range nd.HostVolumes {
			vols[vname] = true
		}
		f.hostVolumes[n.ID] = vols
	}
}

// loadManagedMembers judges each Client member by its effective
// configuration: client settings are inherited from the cluster client
// defaults unless the node overrides them, the same one rendered on it.
func (f *nodeFacts) loadManagedMembers(ctx context.Context, d *db.DB, clusterID string) {
	members, err := db.ListClusterNodes(ctx, d.Reader, clusterID)
	if err != nil || len(members) == 0 {
		return
	}
	f.managed = true
	f.cniByID, f.cniByName = map[string]bool{}, map[string]bool{}
	f.colocatedByID, f.colocatedByName = map[string]bool{}, map[string]bool{}
	var settings nomad.Settings
	if c, err := db.GetCluster(ctx, d.Reader, clusterID); err == nil {
		_ = json.Unmarshal([]byte(c.ConfigJSON), &settings)
	}
	for _, m := range members {
		if !nomad.IsClient(m.Role) {
			continue
		}
		var mc nomad.MemberConfig
		if m.NodeConfigJSON != "" {
			_ = json.Unmarshal([]byte(m.NodeConfigJSON), &mc)
		}
		eff := nomad.EffectiveClient(settings, mc)
		colocated := f.consulRef != nil && f.consulRef.ColocatedHostIDs[m.NodeID]
		if mc.ClientNodeID != "" {
			f.cniByID[mc.ClientNodeID] = eff.CNI
			f.dockerVolsByID[mc.ClientNodeID] = eff.Docker.Volumes
			f.colocatedByID[mc.ClientNodeID] = colocated
		}
		for _, name := range []string{mc.NodeName, m.NodeName} {
			if name != "" {
				f.cniByName[name] = eff.CNI
				f.dockerVolsByName[name] = eff.Docker.Volumes
				f.colocatedByName[name] = colocated
			}
		}
	}
}

// loadUsedPorts records the host ports held by running or pending
// allocations of other jobs on each scoped node.
func (f *nodeFacts) loadUsedPorts(ctx context.Context, c *nomad.Client, scoped []nomad.NodeStub, jobNS, jobID string) {
	for _, n := range scoped {
		var allocs []struct {
			JobID              string `json:"JobID"`
			Namespace          string `json:"Namespace"`
			ClientStatus       string `json:"ClientStatus"`
			DesiredStatus      string `json:"DesiredStatus"`
			AllocatedResources struct {
				Shared struct {
					Ports []struct {
						Value int `json:"Value"`
					} `json:"Ports"`
				} `json:"Shared"`
			} `json:"AllocatedResources"`
		}
		if err := c.Request(ctx, http.MethodGet, "node/"+url.PathEscape(n.ID)+"/allocations", nil, &allocs); err != nil {
			continue
		}
		used := map[int]string{}
		for _, al := range allocs {
			if al.ClientStatus != "running" && al.ClientStatus != "pending" || al.DesiredStatus == "stop" {
				continue
			}
			if orDefault(al.Namespace, "default") == jobNS && al.JobID == jobID {
				continue
			}
			for _, pt := range al.AllocatedResources.Shared.Ports {
				if pt.Value > 0 && used[pt.Value] == "" {
					used[pt.Value] = al.JobID
				}
			}
		}
		f.usedPortsByNodeID[n.ID] = used
	}
}

// lookup reads a per-node fact by Nomad node ID, then by node name.
func lookup(byID, byName map[string]bool, n nomad.NodeStub) (v, ok bool) {
	if v, ok := byID[n.ID]; ok {
		return v, true
	}
	if v, ok := byName[n.Name]; ok {
		return v, true
	}
	return false, false
}

func (f *nodeFacts) hasColocatedConsul(n nomad.NodeStub) bool {
	if !f.managed || f.consulRef == nil {
		return false
	}
	v, _ := lookup(f.colocatedByID, f.colocatedByName, n)
	return v
}

// hasCNI assumes CNI is present on clusters NomadDeck does not manage.
func (f *nodeFacts) hasCNI(n nomad.NodeStub) bool {
	if !f.managed {
		return true
	}
	v, _ := lookup(f.cniByID, f.cniByName, n)
	return v
}

// allowsDockerVolumes prefers the docker driver attribute Nomad reports,
// then the managed configuration, and assumes yes on unmanaged clusters.
func (f *nodeFacts) allowsDockerVolumes(n nomad.NodeStub) bool {
	if nd := f.details[n.ID]; nd != nil {
		if drv, ok := nd.Drivers["docker"]; ok && drv.Attributes != nil {
			if raw, ok := drv.Attributes["driver.docker.volumes.enabled"]; ok {
				return raw == "true" || raw == "1"
			}
		}
		if nd.Attributes != nil {
			if raw, ok := nd.Attributes["driver.docker.volumes.enabled"]; ok {
				return raw == "true" || raw == "1"
			}
		}
	}
	if f.managed {
		v, _ := lookup(f.dockerVolsByID, f.dockerVolsByName, n)
		return v
	}
	return true
}

func (f *nodeFacts) hasHostVolume(n nomad.NodeStub, vol string) bool {
	return f.hostVolumes[n.ID][vol]
}

// portsFree reports whether none of ports is held on n; a node whose
// allocations could not be read counts as free.
func (f *nodeFacts) portsFree(n nomad.NodeStub, ports []int) bool {
	used, known := f.usedPortsByNodeID[n.ID]
	if !known {
		return true
	}
	for _, p := range ports {
		if used[p] != "" {
			return false
		}
	}
	return true
}
