package vault

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	ccl "nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/pki"
)

// setClusterHost records a member's intra-cluster host and the derived
// cluster_addr.
func (s *Service) setClusterHost(ctx context.Context, cl *cluster, m *db.ClusterNode, host string) error {
	m.InternalAddr = host
	m.ClusterAddr = ClusterAddr(m.ClusterHost(), cl.Settings.ClusterPort, cl.TLSEnabled)
	return db.UpdateClusterNodeAddrs(ctx, s.DB.Writer, m, s.DB.Now())
}

// resolveClusterHosts chooses and records the intra-cluster address of
// members that have none yet (a new deployment).
func (s *Service) resolveClusterHosts(ctx context.Context, t *ops.Task, cl *cluster, members []*db.ClusterNode) error {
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
		chosen, err := ccl.ResolveClusterHosts(ctx, s.Hosts, s.DB.Reader, members, step.Logf)
		if err != nil {
			return err
		}
		for _, m := range members {
			if a, ok := chosen[m.ID]; ok {
				if err := s.setClusterHost(ctx, cl, m, a); err != nil {
					return err
				}
			}
		}
		return nil
	}()
	step.Finish(err, nil)
	return err
}

// resolveJoinHost chooses and records the intra-cluster address of a
// joining member from the other Raft nodes.
func (s *Service) resolveJoinHost(ctx context.Context, t *ops.Task, cl *cluster, members []*db.ClusterNode, m *db.ClusterNode) error {
	if m.InternalAddr != "" {
		return nil
	}
	step, err := t.Step("确定 "+m.NodeName+" 的集群通信地址", m.NodeID)
	if err != nil {
		return err
	}
	err = func() error {
		var peers []*db.ClusterNode
		for _, x := range members {
			if x.ID != m.ID {
				peers = append(peers, x)
			}
		}
		a, err := ccl.ResolveJoinHost(ctx, s.Hosts, s.DB.Reader, peers, m, step.Logf)
		if err != nil {
			return err
		}
		return s.setClusterHost(ctx, cl, m, a)
	}()
	step.Finish(err, nil)
	return err
}

// CheckClusterAddr checks whether a single-node Vault cluster can move its
// cluster_addr to target ("" picks the host's local address). It changes
// nothing.
func (s *Service) CheckClusterAddr(ctx context.Context, clusterID, target string) (*ccl.AddrCheckResult, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	res := &ccl.AddrCheckResult{Candidates: []string{}, Checks: []ccl.AddrCheck{}}
	switch {
	case cl.InitState != db.InitInitialized:
		res.Reason = "集群尚未完成初始化"
		return res, nil
	case len(members) != 1:
		res.Reason = "迁移集群通信地址目前只支持单节点集群"
		return res, nil
	case members[0].InstallState != "installed":
		res.Reason = "集群节点未处于已安装状态"
		return res, nil
	}
	m := members[0]
	if cl.MaintenanceMode {
		res.Add("集群未处于维护模式", false, "维护模式：%s", cl.MaintenanceReason)
	}
	ok, err := ccl.CheckSingleTarget(ctx, s.Hosts, s.DB.Reader, m, target, []int{cl.Settings.ClusterPort}, validAddr, res)
	if err != nil || !ok {
		res.Finish()
		return res, err
	}
	if c, err := s.client(cl, m, ""); err != nil {
		res.Add("Vault 已解封", false, "%v", err)
	} else if st, err := c.SealStatus(ctx); err != nil {
		res.Add("Vault 已解封", false, "无法读取封存状态：%v", err)
	} else {
		res.Add("Vault 已解封", !st.Sealed, "%s", map[bool]string{true: "当前处于封存状态", false: "已解封"}[st.Sealed])
	}
	if _, gen, err := s.activeKeys(ctx, clusterID); err != nil {
		res.Add("解封密钥托管可用", false, "重启后需要解封，但控制面没有可用的解封密钥：%v", err)
	} else {
		res.Add("解封密钥托管可用", true, "重启后使用第 %d 代托管密钥自动解封", gen)
	}
	res.Finish()
	return res, nil
}

// MigrateClusterAddr moves a single-node Vault cluster to a new
// cluster_addr: new config generation, stop, rewrite the Raft peer address
// (peers.json), start, unseal and verify; any failure restores the old
// address.
func (s *Service) MigrateClusterAddr(ctx context.Context, actor audit.Actor, clusterID string, in ccl.AddrMigrateInput) (*db.OperationTask, error) {
	res, err := s.CheckClusterAddr(ctx, clusterID, in.Target)
	if err != nil {
		return nil, err
	}
	if !res.Eligible {
		return nil, conflict("not_eligible", "%s", res.Reason)
	}
	if !res.OK {
		return nil, conflict("check_failed", "检测未通过：%s", res.Failed())
	}
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	target := res.Target
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "cluster.cluster_addr_migrate", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"node_id": res.NodeID, "from": res.Current, "to": target},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runAddrMigrate(ctx, t, clusterID, target)
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.cluster_addr_migrate", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": res.Node, "from": res.Current, "to": target}})
	return task, nil
}

func (s *Service) runAddrMigrate(ctx context.Context, t *ops.Task, clusterID, target string) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if len(members) != 1 {
		return conflict("not_single", "迁移集群通信地址目前只支持单节点集群")
	}
	m := members[0]
	oldInternal, oldHost := m.InternalAddr, m.ClusterHost()
	nc, err := s.openNode(ctx, t, m, "迁移集群通信地址")
	if err != nil {
		return err
	}
	err = func() error {
		nc.step.Logf("集群通信地址：%s → %s", oldHost, target)
		if err := s.switchClusterHost(ctx, t, nc, cl, members, target); err == nil {
			return s.setClusterHost(ctx, cl, m, target)
		} else {
			nc.step.Logf("迁移失败：%v；开始恢复原集群通信地址 %s", err, oldHost)
			if rerr := s.switchClusterHost(ctx, t, nc, cl, members, oldInternal); rerr != nil {
				return fmt.Errorf("迁移失败：%v；恢复原地址也失败：%v", err, rerr)
			}
			if rerr := s.setClusterHost(ctx, cl, m, oldInternal); rerr != nil {
				return rerr
			}
			return fmt.Errorf("迁移失败，已恢复原集群通信地址 %s：%w", oldHost, err)
		}
	}()
	nc.done(ctx, err)
	if err == nil {
		_, _, _ = s.SyncStatus(ctx, clusterID)
	}
	return err
}

// switchClusterHost renders and activates a config generation whose
// cluster_addr uses host ("" = advertise address), stops Vault, points the
// Raft peer entry at it with peers.json, starts Vault, unseals it and waits
// until it is active with the expected Raft address.
func (s *Service) switchClusterHost(ctx context.Context, t *ops.Task, nc *nodeCtx, cl *cluster, members []*db.ClusterNode, host string) error {
	m := nc.m
	m.InternalAddr = host
	m.ClusterAddr = ClusterAddr(m.ClusterHost(), cl.Settings.ClusterPort, cl.TLSEnabled)
	want := net.JoinHostPort(m.ClusterHost(), strconv.Itoa(cl.Settings.ClusterPort))
	var ca *pki.CA
	if cl.TLSEnabled {
		c, err := s.caSigner(cl)
		if err != nil {
			return err
		}
		ca = c
	}
	if err := s.applyGeneration(ctx, nc, cl, members, ca, cl.CACertPEM); err != nil {
		return err
	}
	if err := s.service(ctx, t, nc, "stop"); err != nil {
		return err
	}
	if _, err := s.run(ctx, nc, ccl.PeersJSONScript(DataDir+"/raft", memberConfig(m).RaftNodeID, want, "vault:vault")); err != nil {
		return fmt.Errorf("写入 peers.json 失败：%w", err)
	}
	nc.step.Logf("已写入 peers.json：Raft 成员 %s 地址改为 %s", memberConfig(m).RaftNodeID, want)
	if err := s.service(ctx, t, nc, "start"); err != nil {
		return err
	}
	if err := s.recoverNode(ctx, cl, members, nc, ""); err != nil {
		return err
	}
	return s.waitRaftAddress(ctx, cl, want, nc.step.Logf)
}

// waitRaftAddress waits until the only Raft member uses address want.
func (s *Service) waitRaftAddress(ctx context.Context, cl *cluster, want string, log func(string, ...any)) error {
	deadline := time.Now().Add(2 * time.Minute)
	var last string
	for time.Now().Before(deadline) {
		if admin, _, err := s.adminClient(ctx, cl); err == nil {
			if raft, err := admin.RaftConfiguration(ctx); err == nil {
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
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(s.poll()):
		}
	}
	return fmt.Errorf("Raft 成员地址未变为 %s（当前 %s）", want, last)
}
