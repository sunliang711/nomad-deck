package nomad

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/sshx"
)

// ---- Intra-cluster address selection ----

// resolveClusterHosts chooses and records the intra-cluster address of
// members that have none yet (a new deployment).
func (s *Service) resolveClusterHosts(ctx context.Context, t *ops.Task, members []*db.ClusterNode) error {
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
		chosen, err := cluster.ResolveClusterHosts(ctx, s.Hosts, s.DB.Reader, members, step.Logf)
		if err != nil {
			return err
		}
		for _, m := range members {
			if a, ok := chosen[m.ID]; ok {
				m.InternalAddr = a
				if err := db.UpdateClusterNodeAddrs(ctx, s.DB.Writer, m, s.DB.Now()); err != nil {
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
// joining member from the servers it must reach.
func (s *Service) resolveJoinHost(ctx context.Context, t *ops.Task, members []*db.ClusterNode, m *db.ClusterNode) error {
	if m.InternalAddr != "" {
		return nil
	}
	step, err := t.Step("确定 "+m.NodeName+" 的集群通信地址", m.NodeID)
	if err != nil {
		return err
	}
	err = func() error {
		var peers []*db.ClusterNode
		for _, x := range servers(members) {
			if x.ID != m.ID {
				peers = append(peers, x)
			}
		}
		a, err := cluster.ResolveJoinHost(ctx, s.Hosts, s.DB.Reader, peers, m, step.Logf)
		if err != nil {
			return err
		}
		m.InternalAddr = a
		return db.UpdateClusterNodeAddrs(ctx, s.DB.Writer, m, s.DB.Now())
	}()
	step.Finish(err, nil)
	return err
}

// ---- Single-node migration ----

// CheckClusterAddr checks whether a single-node cluster can move its
// intra-cluster traffic (RPC and Serf) to target ("" picks the host's
// local address). It changes nothing.
func (s *Service) CheckClusterAddr(ctx context.Context, clusterID, target string) (*cluster.AddrCheckResult, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	res := &cluster.AddrCheckResult{Candidates: []string{}, Checks: []cluster.AddrCheck{}}
	switch {
	case cl.InitState != db.InitInitialized:
		res.Reason = "集群尚未完成部署"
		return res, nil
	case len(members) != 1:
		res.Reason = "迁移集群通信地址目前只支持单节点集群"
		return res, nil
	case members[0].InstallState != "installed" || !IsServer(members[0].Role):
		res.Reason = "集群节点未处于已安装的 Server 状态"
		return res, nil
	}
	m := members[0]
	if cl.MaintenanceMode {
		res.Add("集群未处于维护模式", false, "维护模式：%s", cl.MaintenanceReason)
	}
	ok, err := cluster.CheckSingleTarget(ctx, s.Hosts, s.DB.Reader, m, target, []int{cl.Settings.RPCPort, cl.Settings.SerfPort}, validAddr, res)
	if err != nil || !ok {
		res.Finish()
		return res, err
	}
	if api, _, err := s.apiClient(ctx, cl, ""); err != nil {
		res.Add("集群 Leader", false, "无法连接 Nomad API：%v", err)
	} else if leader, err := api.Leader(ctx); err != nil || leader == "" {
		res.Add("集群 Leader", false, "当前没有 Leader（%v）", err)
	} else {
		res.Add("集群 Leader", true, "Leader %s", leader)
	}
	res.Finish()
	return res, nil
}

// MigrateClusterAddr moves a single-node cluster to a new intra-cluster
// address: new config generation, stop, rewrite the Raft peer address
// (peers.json), start and verify; any failure restores the old address.
func (s *Service) MigrateClusterAddr(ctx context.Context, actor audit.Actor, clusterID string, in cluster.AddrMigrateInput) (*db.OperationTask, error) {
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

	before := -1
	step, err := t.Step("记录迁移前状态", m.NodeID)
	if err != nil {
		return err
	}
	if api, _, err := s.apiClient(ctx, cl, ""); err == nil {
		if leader, err := api.Leader(ctx); err == nil {
			step.Logf("Leader：%s", leader)
		}
		if IsClient(m.Role) {
			if before, err = s.runningAllocs(ctx, api, m); err == nil {
				step.Logf("本节点运行中的实例副本：%d 个", before)
			}
		}
	}
	step.Logf("集群通信地址：%s → %s", oldHost, target)
	step.Finish(nil, nil)

	nc, err := s.remote().Open(ctx, t, m.NodeID, "迁移集群通信地址")
	if err != nil {
		return err
	}
	err = func() error {
		m.InternalAddr = target
		if err := s.switchClusterHost(ctx, nc, cl, members, m); err == nil {
			return db.UpdateClusterNodeAddrs(ctx, s.DB.Writer, m, s.DB.Now())
		} else {
			nc.Step.Logf("迁移失败：%v；开始恢复原集群通信地址 %s", err, oldHost)
			m.InternalAddr = oldInternal
			if rerr := s.switchClusterHost(ctx, nc, cl, members, m); rerr != nil {
				return fmt.Errorf("迁移失败：%v；恢复原地址也失败：%v", err, rerr)
			}
			return fmt.Errorf("迁移失败，已恢复原集群通信地址 %s：%w", oldHost, err)
		}
	}()
	nc.Done(ctx, err)
	if err != nil {
		return err
	}

	if before >= 0 {
		step, err := t.Step("核对实例副本", m.NodeID)
		if err != nil {
			return err
		}
		after := s.waitRunningAllocs(ctx, cl, m, before, time.Minute)
		if after >= before {
			step.Logf("运行中的实例副本：迁移前 %d 个，迁移后 %d 个", before, after)
		} else {
			step.Logf("警告：运行中的实例副本迁移前 %d 个，迁移后 %d 个，请到 Jobs 页面确认", before, after)
		}
		step.Finish(nil, nil)
	}
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

// switchClusterHost renders and activates a config generation for the
// member's current intra-cluster host, stops Nomad, points the Raft peer
// entry at that host with peers.json, starts Nomad and waits until the
// leader, Raft address and client are as expected.
func (s *Service) switchClusterHost(ctx context.Context, nc *cluster.NodeCtx, cl *nomadCluster, members []*db.ClusterNode, m *db.ClusterNode) error {
	// Nomad resolves a DNS advertise address to an IP at startup, and Raft
	// records that IP; peers.json must name the same address.
	host := m.ClusterHost()
	if net.ParseIP(host) == nil {
		out, err := nc.Run(ctx, "getent ahostsv4 "+sshx.Quote(host)+" | awk 'NR==1{print $1}'")
		ip := strings.TrimSpace(out)
		if err != nil || net.ParseIP(ip) == nil {
			return fmt.Errorf("在节点上解析 %s 失败：%v", host, err)
		}
		nc.Step.Logf("%s 在节点上解析为 %s", host, ip)
		host = ip
	}
	want := net.JoinHostPort(host, strconv.Itoa(cl.Settings.RPCPort))
	gi, err := s.genInput(ctx, cl, members)
	if err != nil {
		return err
	}
	if err := s.applyGeneration(ctx, nc, gi, m); err != nil {
		return err
	}
	if err := s.service(ctx, nc, "stop"); err != nil {
		return err
	}
	id, err := nc.Run(ctx, "cat "+sshx.Quote(DataDir+"/server/node-id"))
	if err != nil {
		return fmt.Errorf("读取 Server 节点 ID 失败：%w", err)
	}
	id = strings.TrimSpace(id)
	user := RunUser(m.Role)
	if _, err := nc.Run(ctx, cluster.PeersJSONScript(DataDir+"/server/raft", id, want, user+":"+user)); err != nil {
		return fmt.Errorf("写入 peers.json 失败：%w", err)
	}
	nc.Step.Logf("已写入 peers.json：Raft 成员 %s 地址改为 %s", id, want)
	if err := s.service(ctx, nc, "start"); err != nil {
		return err
	}
	if err := s.waitAgent(ctx, cl, m); err != nil {
		return err
	}
	if _, err := s.waitLeader(ctx, cl, members, nc.Step.Logf); err != nil {
		return err
	}
	if err := s.waitRaftAddress(ctx, cl, want, nc.Step.Logf); err != nil {
		return err
	}
	if IsClient(m.Role) {
		if err := s.waitClientReady(ctx, cl, m, nc.Step.Logf); err != nil {
			return err
		}
	}
	return nil
}

// waitRaftAddress waits until the only Raft member uses address want.
func (s *Service) waitRaftAddress(ctx context.Context, cl *nomadCluster, want string, log func(string, ...any)) error {
	deadline := time.Now().Add(s.joinTimeout())
	var last string
	for time.Now().Before(deadline) {
		if api, _, err := s.apiClient(ctx, cl, ""); err == nil {
			if raft, err := api.RaftConfiguration(ctx); err == nil {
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
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
	return fmt.Errorf("Raft 成员地址未变为 %s（当前 %s）", want, last)
}

type allocStub struct {
	ID           string `json:"ID"`
	ClientStatus string `json:"ClientStatus"`
}

func (s *Service) runningAllocs(ctx context.Context, api *Client, m *db.ClusterNode) (int, error) {
	id := memberConfig(m).ClientNodeID
	if id == "" {
		return 0, fmt.Errorf("unknown client node id")
	}
	var allocs []allocStub
	if err := api.Request(ctx, "GET", "node/"+id+"/allocations", nil, &allocs); err != nil {
		return 0, err
	}
	n := 0
	for _, a := range allocs {
		if a.ClientStatus == "running" {
			n++
		}
	}
	return n, nil
}

func (s *Service) waitRunningAllocs(ctx context.Context, cl *nomadCluster, m *db.ClusterNode, want int, timeout time.Duration) int {
	deadline := time.Now().Add(timeout)
	got := -1
	for {
		if api, _, err := s.apiClient(ctx, cl, ""); err == nil {
			if n, err := s.runningAllocs(ctx, api, m); err == nil {
				got = n
				if n >= want {
					return n
				}
			}
		}
		if time.Now().After(deadline) || sleep(ctx, s.poll()) != nil {
			return got
		}
	}
}
