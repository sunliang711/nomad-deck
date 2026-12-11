package nomad

import (
	"context"
	"database/sql"
	"encoding/json"
	"reflect"
	"sort"

	"nomad-deck/internal/db"
)

// Client setting groups a member may override. A group that is not listed
// in MemberConfig.Overrides takes the cluster default (Settings.ClientDefaults).
const (
	OverrideCNI      = "cni"
	OverrideRawExec  = "raw_exec"
	OverrideDocker   = "docker"
	OverrideDenylist = "driver_denylist"
	OverrideNodePool = "node_pool"
	OverrideCPU      = "cpu_total_compute"
)

// OverrideGroups lists every overridable client setting group.
var OverrideGroups = []string{OverrideCNI, OverrideRawExec, OverrideDocker, OverrideDenylist, OverrideNodePool, OverrideCPU}

func knownOverride(g string) bool {
	for _, x := range OverrideGroups {
		if x == g {
			return true
		}
	}
	return false
}

// normalizeOverrides validates, deduplicates and sorts override groups.
func normalizeOverrides(in []string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, g := range in {
		if !knownOverride(g) {
			return nil, badRequest("未知的节点覆盖项 %q", g)
		}
		if !seen[g] {
			seen[g] = true
			out = append(out, g)
		}
	}
	sort.Strings(out)
	return out, nil
}

// stripClientDefaults keeps only the fields that are cluster defaults:
// network and artifact proxy settings have their own cluster fields.
func stripClientDefaults(c ClientSettings) ClientSettings {
	c.NetworkInterface, c.PreferredAddressFamily, c.ArtifactProxy = "", "", nil
	return c
}

func cloneClient(c ClientSettings) ClientSettings {
	b, _ := json.Marshal(c)
	var out ClientSettings
	_ = json.Unmarshal(b, &out)
	return out
}

func mergeMeta(base, own map[string]string) map[string]string {
	if len(base) == 0 && len(own) == 0 {
		return nil
	}
	out := make(map[string]string, len(base)+len(own))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range own {
		out[k] = v
	}
	return out
}

func mergeVolumes(base, own []HostVolume) []HostVolume {
	var out []HostVolume
	idx := map[string]int{}
	for _, v := range base {
		idx[v.Name] = len(out)
		out = append(out, v)
	}
	for _, v := range own {
		if i, ok := idx[v.Name]; ok {
			out[i] = v
			continue
		}
		idx[v.Name] = len(out)
		out = append(out, v)
	}
	return out
}

func mergeNetworks(base, own []HostNetwork) []HostNetwork {
	var out []HostNetwork
	idx := map[string]int{}
	for _, n := range base {
		idx[n.Name] = len(out)
		out = append(out, n)
	}
	for _, n := range own {
		if i, ok := idx[n.Name]; ok {
			out[i] = n
			continue
		}
		idx[n.Name] = len(out)
		out = append(out, n)
	}
	return out
}

// EffectiveClient returns the client settings a member runs with: the
// cluster defaults, the groups the member overrides, and the member's own
// Meta keys, Host Volumes and Host Networks merged over the cluster ones
// (the member wins on the same key or name). Clusters without defaults
// (before the migration ran) use the member settings as they are.
func EffectiveClient(st Settings, mc MemberConfig) ClientSettings {
	if st.ClientDefaults == nil {
		return mc.ClientSettings
	}
	d := cloneClient(*st.ClientDefaults)
	out := d
	ov := map[string]bool{}
	for _, g := range mc.Overrides {
		ov[g] = true
	}
	if ov[OverrideCNI] {
		out.CNI = mc.CNI
	}
	if ov[OverrideRawExec] {
		out.RawExec = mc.RawExec
	}
	if ov[OverrideDocker] {
		out.Docker = mc.Docker
	}
	if ov[OverrideDenylist] {
		out.Denylist = mc.Denylist
	}
	if ov[OverrideNodePool] {
		out.NodePool = mc.NodePool
	}
	if ov[OverrideCPU] {
		out.CPUTotalCompute = mc.CPUTotalCompute
	}
	out.Meta = mergeMeta(d.Meta, mc.Meta)
	out.HostVolumes = mergeVolumes(d.HostVolumes, mc.HostVolumes)
	out.HostNetworks = mergeNetworks(d.HostNetworks, mc.HostNetworks)
	if mc.ConnectSidecarImage != "" {
		out.ConnectSidecarImage = mc.ConnectSidecarImage
	}
	if mc.ConnectGatewayImage != "" {
		out.ConnectGatewayImage = mc.ConnectGatewayImage
	}
	out.NetworkInterface, out.PreferredAddressFamily, out.ArtifactProxy = mc.NetworkInterface, mc.PreferredAddressFamily, mc.ArtifactProxy
	return out
}

func (cl *Cluster) client(m *db.ClusterNode) ClientSettings {
	return EffectiveClient(cl.Settings, memberConfig(m))
}

// ownClientSettings keeps only what a member really owns: the groups it
// overrides, its own list entries that differ from the cluster entries and
// its network and proxy settings.
func ownClientSettings(defaults ClientSettings, in ClientSettings, overrides []string) ClientSettings {
	ov := map[string]bool{}
	for _, g := range overrides {
		ov[g] = true
	}
	out := ClientSettings{NetworkInterface: in.NetworkInterface, PreferredAddressFamily: in.PreferredAddressFamily, ArtifactProxy: in.ArtifactProxy}
	if ov[OverrideCNI] {
		out.CNI = in.CNI
	}
	if ov[OverrideRawExec] {
		out.RawExec = in.RawExec
	}
	if ov[OverrideDocker] {
		out.Docker = in.Docker
	}
	if ov[OverrideDenylist] {
		out.Denylist = in.Denylist
	}
	if ov[OverrideNodePool] {
		out.NodePool = in.NodePool
	}
	if in.CPUTotalCompute != defaults.CPUTotalCompute && ov[OverrideCPU] {
		out.CPUTotalCompute = in.CPUTotalCompute
	}
	for k, v := range in.Meta {
		if dv, ok := defaults.Meta[k]; ok && dv == v {
			continue
		}
		if out.Meta == nil {
			out.Meta = map[string]string{}
		}
		out.Meta[k] = v
	}
	for _, v := range in.HostVolumes {
		if containsVolume(defaults.HostVolumes, v) {
			continue
		}
		out.HostVolumes = append(out.HostVolumes, v)
	}
	for _, n := range in.HostNetworks {
		if containsNetwork(defaults.HostNetworks, n) {
			continue
		}
		out.HostNetworks = append(out.HostNetworks, n)
	}
	if in.ConnectSidecarImage != "" && in.ConnectSidecarImage != defaults.ConnectSidecarImage {
		out.ConnectSidecarImage = in.ConnectSidecarImage
	}
	if in.ConnectGatewayImage != "" && in.ConnectGatewayImage != defaults.ConnectGatewayImage {
		out.ConnectGatewayImage = in.ConnectGatewayImage
	}
	return out
}

func containsVolume(vs []HostVolume, v HostVolume) bool {
	for _, x := range vs {
		if x == v {
			return true
		}
	}
	return false
}

func containsNetwork(ns []HostNetwork, n HostNetwork) bool {
	for _, x := range ns {
		if x == n {
			return true
		}
	}
	return false
}

// groupDiffers reports whether a member's value of a group differs from
// the defaults.
func groupDiffers(g string, d, c ClientSettings) bool {
	switch g {
	case OverrideCNI:
		return d.CNI != c.CNI
	case OverrideRawExec:
		return d.RawExec != c.RawExec
	case OverrideDocker:
		return !reflect.DeepEqual(d.Docker, c.Docker)
	case OverrideDenylist:
		a, b := append([]string(nil), d.Denylist...), append([]string(nil), c.Denylist...)
		sort.Strings(a)
		sort.Strings(b)
		return !reflect.DeepEqual(a, b) && !(len(a) == 0 && len(b) == 0)
	case OverrideNodePool:
		return d.NodePool != c.NodePool
	case OverrideCPU:
		return d.CPUTotalCompute != c.CPUTotalCompute
	}
	return false
}

// convertMember rewrites a member's stored settings so that its effective
// client settings stay the same under new cluster defaults: every group
// that differs becomes an override, list entries equal to cluster entries
// are dropped from the member.
func convertMember(defaults ClientSettings, effective ClientSettings) (ClientSettings, []string) {
	var ov []string
	for _, g := range OverrideGroups {
		if groupDiffers(g, defaults, effective) {
			ov = append(ov, g)
		}
	}
	own := ownClientSettings(defaults, effective, ov)
	// Cluster list entries the member did not have must not appear on it.
	// Merging only adds, so such members keep the cluster entries; this is
	// acceptable because defaults are derived from entries every client has.
	return own, ov
}

// commonDefaults derives cluster defaults from existing clients: scalar
// groups take the value of the first client, Meta keys, Host Volumes and
// Host Networks that every client has identically become cluster entries.
func commonDefaults(cs []ClientSettings) ClientSettings {
	if len(cs) == 0 {
		return ClientSettings{Docker: DockerDriver{Volumes: true}}
	}
	first := stripClientDefaults(cloneClient(cs[0]))
	d := ClientSettings{CNI: first.CNI, RawExec: first.RawExec, Docker: first.Docker, Denylist: first.Denylist,
		NodePool: first.NodePool, CPUTotalCompute: first.CPUTotalCompute}
	for k, v := range first.Meta {
		all := true
		for _, c := range cs[1:] {
			if c.Meta[k] != v {
				all = false
				break
			}
		}
		if all {
			if d.Meta == nil {
				d.Meta = map[string]string{}
			}
			d.Meta[k] = v
		}
	}
	for _, v := range first.HostVolumes {
		all := true
		for _, c := range cs[1:] {
			if !containsVolume(c.HostVolumes, v) {
				all = false
				break
			}
		}
		if all {
			d.HostVolumes = append(d.HostVolumes, v)
		}
	}
	for _, n := range first.HostNetworks {
		all := true
		for _, c := range cs[1:] {
			if !containsNetwork(c.HostNetworks, n) {
				all = false
				break
			}
		}
		if all {
			d.HostNetworks = append(d.HostNetworks, n)
		}
	}
	return d
}

// MigrateClientDefaults gives every Nomad cluster without cluster-level
// client defaults a set derived from its clients and rewrites the members
// as overrides, so that no node's effective configuration changes. It runs
// at startup and is idempotent.
func (s *Service) MigrateClientDefaults(ctx context.Context) error {
	cls, err := db.ListClusters(ctx, s.DB.Reader, "nomad")
	if err != nil {
		return err
	}
	for _, c := range cls {
		if err := s.DB.WithTx(ctx, func(tx *sql.Tx) error {
			cl, err := s.loadCluster(ctx, tx, c.ID)
			if err != nil {
				return err
			}
			if cl.Settings.ClientDefaults != nil {
				return nil
			}
			members, err := db.ListClusterNodes(ctx, tx, c.ID)
			if err != nil {
				return err
			}
			var cs []ClientSettings
			for _, m := range clients(members) {
				cs = append(cs, memberConfig(m).ClientSettings)
			}
			d := commonDefaults(cs)
			for _, m := range clients(members) {
				mc := memberConfig(m)
				mc.ClientSettings, mc.Overrides = convertMember(d, mc.ClientSettings)
				setMemberConfig(m, mc)
				if err := db.UpdateClusterNodeInstall(ctx, tx, m, s.DB.Now()); err != nil {
					return err
				}
			}
			cl.Settings.ClientDefaults = &d
			b, err := json.Marshal(cl.Settings)
			if err != nil {
				return err
			}
			cl.ConfigJSON = string(b)
			return db.UpdateClusterSettings(ctx, tx, cl.Cluster, s.DB.Now())
		}); err != nil {
			return err
		}
	}
	return nil
}
