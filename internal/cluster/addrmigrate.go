package cluster

import (
	"context"
	"fmt"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/ops"
)

// MemberLocks are the exclusive locks of a cluster and of the product on
// each member host.
func MemberLocks(clusterID, product string, members []*db.ClusterNode) []ops.LockReq {
	locks := []ops.LockReq{{Key: ops.ClusterLock(clusterID), Mode: ops.Exclusive}}
	for _, m := range members {
		locks = append(locks, ops.LockReq{Key: ops.HostLock(m.NodeID, product), Mode: ops.Exclusive})
	}
	return locks
}

// ResolveClusterHostsStep chooses the intra-cluster address of members that
// have none yet (a new deployment) in a task step and records each choice
// with set. It does nothing when every member already has one.
func ResolveClusterHostsStep(ctx context.Context, t *ops.Task, h *hosts.Service, q db.Querier, members []*db.ClusterNode,
	set func(m *db.ClusterNode, host string) error) error {
	pending := false
	for _, m := range members {
		if m.InternalAddr == "" {
			pending = true
		}
	}
	if !pending {
		return nil
	}
	step, err := t.Step("确定集群通信地址", "")
	if err != nil {
		return err
	}
	err = func() error {
		chosen, err := ResolveClusterHosts(ctx, h, q, members, step.Logf)
		if err != nil {
			return err
		}
		for _, m := range members {
			if a, ok := chosen[m.ID]; ok {
				if err := set(m, a); err != nil {
					return err
				}
			}
		}
		return nil
	}()
	step.Finish(err, nil)
	return err
}

// ResolveJoinHostStep chooses the intra-cluster address of a joining member
// m from the candidate peers it must reach (m itself is skipped) in a task
// step and records it with set. It does nothing when m already has one.
func ResolveJoinHostStep(ctx context.Context, t *ops.Task, h *hosts.Service, q db.Querier, candidates []*db.ClusterNode,
	m *db.ClusterNode, set func(host string) error) error {
	if m.InternalAddr != "" {
		return nil
	}
	step, err := t.Step("确定 "+m.NodeName+" 的集群通信地址", m.NodeID)
	if err != nil {
		return err
	}
	err = func() error {
		var peers []*db.ClusterNode
		for _, x := range candidates {
			if x.ID != m.ID {
				peers = append(peers, x)
			}
		}
		a, err := ResolveJoinHost(ctx, h, q, peers, m, step.Logf)
		if err != nil {
			return err
		}
		return set(a)
	}()
	step.Finish(err, nil)
	return err
}

// Ready reports why a checked migration may not start: the cluster is not
// eligible or a check failed.
func (r *AddrCheckResult) Ready() error {
	if !r.Eligible {
		return Conflict("not_eligible", "%s", r.Reason)
	}
	if !r.OK {
		return Conflict("check_failed", "检测未通过：%s", r.Failed())
	}
	return nil
}

// SubmitAddrMigrate submits the task that moves a single-node cluster to the
// checked target address and records the audit event. run performs the
// migration inside the task.
func SubmitAddrMigrate(ctx context.Context, engine *ops.Engine, rec *audit.Recorder, actor audit.Actor, clusterID, clusterName string,
	locks []ops.LockReq, res *AddrCheckResult, run func(ctx context.Context, t *ops.Task, target string) error) (*db.OperationTask, error) {
	target := res.Target
	task, err := engine.Submit(ctx, ops.Spec{Action: "cluster.cluster_addr_migrate", TargetType: "cluster", TargetID: clusterID,
		Locks: locks, TriggeredBy: actor.Name,
		Params: map[string]any{"node_id": res.NodeID, "from": res.Current, "to": target},
		Run: func(ctx context.Context, t *ops.Task) error {
			return run(ctx, t, target)
		}})
	if err != nil {
		return nil, err
	}
	_ = rec.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.cluster_addr_migrate", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: clusterName, OperationTaskID: task.ID,
		Summary: map[string]any{"node": res.Node, "from": res.Current, "to": target}})
	return task, nil
}

// RaftPeer is one Raft configuration entry.
type RaftPeer struct {
	Address string
	Voter   bool
}

// WaitRaftAddress waits until the only Raft member is a voter using address
// want. peers reads the current Raft configuration; read errors are retried
// until the timeout.
func WaitRaftAddress(ctx context.Context, want string, timeout, poll time.Duration,
	peers func(ctx context.Context) ([]RaftPeer, error), log func(string, ...any)) error {
	deadline := time.Now().Add(timeout)
	var last string
	for time.Now().Before(deadline) {
		if raft, err := peers(ctx); err == nil {
			var addrs []string
			for _, sv := range raft {
				addrs = append(addrs, sv.Address)
			}
			last = strings.Join(addrs, "、")
			if len(raft) == 1 && raft[0].Address == want && raft[0].Voter {
				log("Raft 成员地址已是 %s", want)
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(poll):
		}
	}
	return fmt.Errorf("Raft 成员地址未变为 %s（当前 %s）", want, last)
}
