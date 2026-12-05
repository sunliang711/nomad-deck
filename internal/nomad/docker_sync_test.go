package nomad

import "testing"

func TestMergeDockerHostRemovals(t *testing.T) {
	d := DockerConfig{RegistryMirrors: []string{"https://m.example"}, ExtraDaemonJSON: map[string]any{"ipv6": true, "mtu": 1400.0}}
	h := DockerConfig{ClearRegistryMirrors: true, ExtraDaemonJSON: map[string]any{"ipv6": nil}}
	out := mergeDocker(d, h)
	if len(out.RegistryMirrors) != 0 {
		t.Fatalf("mirrors not cleared: %v", out.RegistryMirrors)
	}
	if _, ok := out.ExtraDaemonJSON["ipv6"]; ok || out.ExtraDaemonJSON["mtu"] != 1400.0 {
		t.Fatalf("extra: %v", out.ExtraDaemonJSON)
	}
	if err := (&DockerConfig{ExtraDaemonJSON: map[string]any{"ipv6": nil}}).validate(); err == nil {
		t.Fatal("cluster defaults accepted null key")
	}
	if err := (&DockerConfig{ExtraDaemonJSON: map[string]any{"ipv6": nil}}).validateFor(true); err != nil {
		t.Fatalf("host null key refused: %v", err)
	}
	c := DockerConfig{Version: "latest"}
	if err := c.validate(); err != nil || c.Version != "" {
		t.Fatalf("latest: %v %q", err, c.Version)
	}
}
