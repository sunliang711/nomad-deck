package cluster

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

func TestMemberLocks(t *testing.T) {
	locks := MemberLocks("c1", "vault", []*db.ClusterNode{{NodeID: "n1"}, {NodeID: "n2"}})
	want := []ops.LockReq{
		{Key: ops.ClusterLock("c1"), Mode: ops.Exclusive},
		{Key: ops.HostLock("n1", "vault"), Mode: ops.Exclusive},
		{Key: ops.HostLock("n2", "vault"), Mode: ops.Exclusive},
	}
	if len(locks) != len(want) {
		t.Fatalf("locks: %+v", locks)
	}
	for i := range want {
		if locks[i] != want[i] {
			t.Fatalf("lock %d: %+v want %+v", i, locks[i], want[i])
		}
	}
}

func TestAddrCheckResultReady(t *testing.T) {
	if err := (&AddrCheckResult{Reason: "多节点"}).Ready(); err == nil || !strings.Contains(err.Error(), "多节点") {
		t.Fatalf("not eligible: %v", err)
	}
	r := &AddrCheckResult{Eligible: true}
	r.Add("端口可达", false, "超时")
	r.Finish()
	if err := r.Ready(); err == nil || !strings.Contains(err.Error(), "检测未通过") {
		t.Fatalf("failed check: %v", err)
	}
	ok := &AddrCheckResult{Eligible: true}
	ok.Add("端口可达", true, "")
	ok.Finish()
	if err := ok.Ready(); err != nil {
		t.Fatalf("ready: %v", err)
	}
}

func TestWaitRaftAddress(t *testing.T) {
	ctx := context.Background()
	calls := 0
	peers := func(context.Context) ([]RaftPeer, error) {
		calls++
		switch calls {
		case 1:
			return nil, errors.New("not reachable yet")
		case 2:
			return []RaftPeer{{Address: "10.0.0.1:8201", Voter: true}}, nil
		default:
			return []RaftPeer{{Address: "10.0.0.2:8201", Voter: true}}, nil
		}
	}
	var logged string
	err := WaitRaftAddress(ctx, "10.0.0.2:8201", time.Second, time.Millisecond, peers, func(f string, a ...any) { logged = f })
	if err != nil || calls != 3 || logged == "" {
		t.Fatalf("err=%v calls=%d logged=%q", err, calls, logged)
	}

	stale := func(context.Context) ([]RaftPeer, error) {
		return []RaftPeer{{Address: "10.0.0.1:8201", Voter: true}}, nil
	}
	err = WaitRaftAddress(ctx, "10.0.0.2:8201", 20*time.Millisecond, time.Millisecond, stale, func(string, ...any) {})
	if err == nil || !strings.Contains(err.Error(), "10.0.0.1:8201") {
		t.Fatalf("timeout error must name the current address: %v", err)
	}

	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if err := WaitRaftAddress(cctx, "x", time.Second, time.Second, stale, func(string, ...any) {}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled: %v", err)
	}
}
