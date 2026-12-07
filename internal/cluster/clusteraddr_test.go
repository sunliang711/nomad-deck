package cluster

import (
	"strings"
	"testing"
)

const ipOut = `1: lo    inet 127.0.0.1/8 scope host lo\       valid_lft forever preferred_lft forever
2: eth0    inet 172.26.159.151/20 metric 100 brd 172.26.159.255 scope global dynamic eth0\       valid_lft 1d
3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever
4: veth12@if3    inet 10.99.0.1/24 scope global veth12\       valid_lft forever
5: ens19    inet 192.168.250.1/24 scope global ens19\       valid_lft forever
#route
1.1.1.1 via 172.26.159.253 dev eth0 src 172.26.159.151 uid 0
    cache
`

func TestParseHostAddrs(t *testing.T) {
	addrs, src := ParseHostAddrs(ipOut)
	if src != "172.26.159.151" {
		t.Fatalf("src = %q", src)
	}
	var got []string
	for _, a := range addrs {
		got = append(got, a.Iface+"="+a.IP.String())
	}
	if strings.Join(got, ",") != "eth0=172.26.159.151,ens19=192.168.250.1" {
		t.Fatalf("addrs = %v", got)
	}
}

func host(id, adv, out string) *HostAddrs {
	addrs, src := ParseHostAddrs(out)
	return &HostAddrs{NodeID: id, Name: id, Advertise: adv, Addrs: addrs, DefaultSrc: src}
}

func TestChooseSingle(t *testing.T) {
	// Public NAT address (not on a NIC): use the default route source.
	if got := ChooseSingle(host("a", "aliyun.example.com", ipOut)); got != "172.26.159.151" {
		t.Fatalf("got %q", got)
	}
	// Advertise configured locally: keep it.
	if got := ChooseSingle(host("a", "192.168.250.1", ipOut)); got != "192.168.250.1" {
		t.Fatalf("got %q", got)
	}
	// No usable address.
	if got := ChooseSingle(host("a", "1.2.3.4", "#route\n")); got != "" {
		t.Fatalf("got %q", got)
	}
}

func TestChooseShared(t *testing.T) {
	a := host("a", "47.0.0.1", "2: eth0 inet 10.0.1.5/16 scope global eth0\n5: ens19 inet 192.168.9.1/24 scope global ens19\n#route\nx src 10.0.1.5\n")
	b := host("b", "47.0.0.2", "2: eth0 inet 10.0.7.9/16 scope global eth0\n#route\nx src 10.0.7.9\n")
	got := ChooseShared([]*HostAddrs{a, b})
	if got["a"] != "10.0.1.5" || got["b"] != "10.0.7.9" {
		t.Fatalf("got %v", got)
	}
	// No shared subnet.
	c := host("c", "47.0.0.3", "2: eth0 inet 172.16.0.2/24 scope global eth0\n")
	if got := ChooseShared([]*HostAddrs{a, c}); got != nil {
		t.Fatalf("expected nil, got %v", got)
	}
	// Advertise addresses already local: keep them.
	d := host("d", "10.0.1.5", "2: eth0 inet 10.0.1.5/16 scope global eth0\n")
	e := host("e", "10.0.7.9", "2: eth0 inet 10.0.7.9/16 scope global eth0\n")
	if got := ChooseShared([]*HostAddrs{d, e}); got["d"] != "10.0.1.5" || got["e"] != "10.0.7.9" {
		t.Fatalf("got %v", got)
	}
}

func TestChooseJoin(t *testing.T) {
	h := host("n", "47.0.0.9", "2: eth0 inet 10.0.3.3/16 scope global eth0\n5: ens19 inet 192.168.9.7/24 scope global ens19\n")
	if a, ok := ChooseJoin(h, []string{"192.168.9.1"}); !ok || a != "192.168.9.7" {
		t.Fatalf("got %q %v", a, ok)
	}
	if _, ok := ChooseJoin(h, []string{"172.16.0.2"}); ok {
		t.Fatal("expected no match")
	}
	if _, ok := ChooseJoin(h, []string{"server.example.com"}); ok {
		t.Fatal("hostnames cannot be matched to a subnet")
	}
}

func TestProbeScript(t *testing.T) {
	s := ProbeTCPScript("10.0.0.1", []int{4647, 4648})
	if !strings.Contains(s, "/dev/tcp/10.0.0.1/4647") || !strings.Contains(s, "'4648 ok'") {
		t.Fatalf("script = %s", s)
	}
	got := ParseProbe("4647 ok\n4648 fail\n")
	if !got[4647] || got[4648] {
		t.Fatalf("got %v", got)
	}
}

func TestPeersJSONScript(t *testing.T) {
	s := PeersJSONScript("/opt/x/raft", "3d99", "10.0.0.1:4647", "nomad:nomad")
	for _, want := range []string{`'[{"id":"3d99","address":"10.0.0.1:4647","non_voter":false}]'`, "'/opt/x/raft/peers.json'", "chown nomad:nomad"} {
		if !strings.Contains(s, want) {
			t.Fatalf("missing %s in %s", want, s)
		}
	}
}

func TestAddrCheckResultFinish(t *testing.T) {
	r := &AddrCheckResult{Eligible: true}
	r.Add("a", true, "ok")
	r.Finish()
	if !r.OK {
		t.Fatal("expected OK")
	}
	r.Add("b", false, "bad %d", 1)
	r.Finish()
	if r.OK || r.Failed() != "b（bad 1）" {
		t.Fatalf("got %v %q", r.OK, r.Failed())
	}
}
