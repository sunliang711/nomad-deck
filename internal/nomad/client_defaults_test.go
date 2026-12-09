package nomad

import (
	"reflect"
	"strings"
	"testing"
)

func TestEffectiveClientInheritance(t *testing.T) {
	d := ClientSettings{RawExec: true, CNI: true, NodePool: "pool-a", Meta: map[string]string{"env": "prod", "rack": "r1"},
		HostVolumes: []HostVolume{{Name: "data", Path: "/opt/nomad-deck/volumes/data", Create: true}},
		Docker:      DockerDriver{Volumes: true, ImageGCDelay: "3m"}}
	st := Settings{ClientDefaults: &d}

	// A member without overrides inherits everything.
	eff := EffectiveClient(st, MemberConfig{})
	if !eff.RawExec || !eff.CNI || eff.NodePool != "pool-a" || eff.Meta["env"] != "prod" || len(eff.HostVolumes) != 1 {
		t.Fatalf("inherit: %+v", eff)
	}

	// Overrides apply per group; lists and meta merge with the member winning.
	mc := MemberConfig{Overrides: []string{OverrideRawExec, OverrideNodePool}, ClientSettings: ClientSettings{
		RawExec: false, NodePool: "edge", CNI: false, // CNI is not overridden: ignored
		Meta:             map[string]string{"env": "staging", "zone": "z1"},
		HostVolumes:      []HostVolume{{Name: "data", Path: "/opt/nomad-deck/volumes/other"}, {Name: "logs", Path: "/srv/logs"}},
		NetworkInterface: "eth1",
	}}
	eff = EffectiveClient(st, mc)
	if eff.RawExec || eff.NodePool != "edge" || !eff.CNI {
		t.Fatalf("overrides: %+v", eff)
	}
	if !reflect.DeepEqual(eff.Meta, map[string]string{"env": "staging", "rack": "r1", "zone": "z1"}) {
		t.Fatalf("meta merge: %v", eff.Meta)
	}
	if len(eff.HostVolumes) != 2 || eff.HostVolumes[0].Path != "/opt/nomad-deck/volumes/other" || eff.HostVolumes[1].Name != "logs" {
		t.Fatalf("volume merge: %+v", eff.HostVolumes)
	}
	if eff.NetworkInterface != "eth1" {
		t.Fatalf("network: %q", eff.NetworkInterface)
	}
	// The defaults are not mutated by merging.
	if d.Meta["env"] != "prod" || len(d.HostVolumes) != 1 {
		t.Fatalf("defaults mutated: %+v", d)
	}
}

func TestEffectiveClientLegacy(t *testing.T) {
	mc := MemberConfig{ClientSettings: ClientSettings{RawExec: true}}
	if !EffectiveClient(Settings{}, mc).RawExec {
		t.Fatal("legacy clusters must use member settings")
	}
}

func TestOwnClientSettingsDropsInheritedEntries(t *testing.T) {
	d := ClientSettings{Meta: map[string]string{"env": "prod"}, HostVolumes: []HostVolume{{Name: "data", Path: "/data1"}}}
	in := ClientSettings{RawExec: true, CNI: true, Meta: map[string]string{"env": "prod", "zone": "z"},
		HostVolumes: []HostVolume{{Name: "data", Path: "/data1"}, {Name: "x", Path: "/x"}}}
	own := ownClientSettings(d, in, []string{OverrideCNI})
	if own.RawExec || !own.CNI {
		t.Fatalf("groups: %+v", own)
	}
	if !reflect.DeepEqual(own.Meta, map[string]string{"zone": "z"}) || len(own.HostVolumes) != 1 || own.HostVolumes[0].Name != "x" {
		t.Fatalf("lists: %+v", own)
	}
}

func TestMigrationKeepsEffectiveSettings(t *testing.T) {
	a := ClientSettings{RawExec: true, CNI: true, Meta: map[string]string{"env": "ovtest", "only": "a"},
		HostVolumes: []HostVolume{{Name: "shared", Path: "/s"}}, Docker: DockerDriver{Volumes: true}}
	b := ClientSettings{RawExec: false, CNI: true, Meta: map[string]string{"env": "ovtest"},
		HostVolumes: []HostVolume{{Name: "shared", Path: "/s"}, {Name: "b", Path: "/b"}}, Docker: DockerDriver{Volumes: true}, NodePool: "x"}
	d := commonDefaults([]ClientSettings{a, b})
	if !reflect.DeepEqual(d.Meta, map[string]string{"env": "ovtest"}) || len(d.HostVolumes) != 1 {
		t.Fatalf("common: %+v", d)
	}
	st := Settings{ClientDefaults: &d}
	for _, c := range []ClientSettings{a, b} {
		own, ov := convertMember(d, c)
		got := EffectiveClient(st, MemberConfig{ClientSettings: own, Overrides: ov})
		got.Meta, c.Meta = normMeta(got.Meta), normMeta(c.Meta)
		if !reflect.DeepEqual(got, c) {
			t.Fatalf("effective changed:\n got %+v\nwant %+v (overrides %v)", got, c, ov)
		}
	}
	if _, ov := convertMember(d, b); !reflect.DeepEqual(ov, []string{OverrideNodePool, OverrideRawExec}) && !reflect.DeepEqual(ov, []string{OverrideRawExec, OverrideNodePool}) {
		t.Fatalf("overrides for b: %v", ov)
	}
}

func normMeta(m map[string]string) map[string]string {
	if len(m) == 0 {
		return nil
	}
	return m
}

func TestNormalizeOverrides(t *testing.T) {
	got, err := normalizeOverrides([]string{"raw_exec", "cni", "raw_exec"})
	if err != nil || !reflect.DeepEqual(got, []string{"cni", "raw_exec"}) {
		t.Fatalf("%v %v", got, err)
	}
	if _, err := normalizeOverrides([]string{"bogus"}); err == nil {
		t.Fatal("unknown group accepted")
	}
}

func TestValidateClusterCustomHCLRefusesFormKeys(t *testing.T) {
	for _, src := range []string{
		"client {\n  meta {\n    env = \"x\"\n  }\n}",
		"client {\n  meta = { env = \"x\" }\n}",
		"plugin \"raw_exec\" {\n  config {\n    enabled = true\n  }\n}",
		"client {\n  preferred_address_family = \"ipv6\"\n}",
	} {
		if err := ValidateClusterCustomHCL(src); err == nil || !strings.Contains(err.Error(), "Client 默认配置") {
			t.Fatalf("accepted %q: %v", src, err)
		}
	}
	if err := ValidateClusterCustomHCL("client {\n  reserved {\n    memory = 256\n  }\n}"); err != nil {
		t.Fatalf("reserved refused: %v", err)
	}
	if err := ValidateCustomHCL("95-node-custom.hcl", "client {\n  meta {\n    env = \"x\"\n  }\n}"); err != nil {
		t.Fatalf("node custom HCL may set meta: %v", err)
	}
}
