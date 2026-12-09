package docker

import (
	"testing"
)

func TestMergeDockerHostRemovals(t *testing.T) {
	d := Config{RegistryMirrors: []string{"https://m.example"}, ExtraDaemonJSON: map[string]any{"ipv6": true, "mtu": 1400.0}}
	h := Config{ClearRegistryMirrors: true, ExtraDaemonJSON: map[string]any{"ipv6": nil}}
	out := Merge(d, h)
	if len(out.RegistryMirrors) != 0 {
		t.Fatalf("mirrors not cleared: %v", out.RegistryMirrors)
	}
	if _, ok := out.ExtraDaemonJSON["ipv6"]; ok || out.ExtraDaemonJSON["mtu"] != 1400.0 {
		t.Fatalf("extra: %v", out.ExtraDaemonJSON)
	}
	if err := (&Config{ExtraDaemonJSON: map[string]any{"ipv6": nil}}).Validate(); err == nil {
		t.Fatal("cluster defaults accepted null key")
	}
	if err := (&Config{ExtraDaemonJSON: map[string]any{"ipv6": nil}}).ValidateFor(true); err != nil {
		t.Fatalf("host null key refused: %v", err)
	}
	c := Config{Version: "latest"}
	if err := c.Validate(); err != nil || c.Version != "" {
		t.Fatalf("latest: %v %q", err, c.Version)
	}
}
