package consul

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

// CheckClusterAddr checks whether a single-node Consul cluster can move its
// intra-cluster traffic (Server RPC and Serf LAN) to target.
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
	ok, err := cluster.CheckSingleTarget(ctx, s.Hosts, s.DB.Reader, m, target, []int{cl.Settings.ServerPort, cl.Settings.SerfLANPort}, validAddr, res)
	if err != nil || !ok {
		res.Finish()
		return res, err
	}
	if api, _, err := s.apiClient(ctx, cl, ""); err != nil {
		res.Add("集群 Leader", false, "无法连接 Consul API：%v", err)
	} else if leader, err := api.Leader(ctx); err != nil || leader == "" {
		res.Add("集群 Leader", false, "当前没有 Leader（%v）", err)
	} else {
		res.Add("集群 Leader", true, "Leader %s", leader)
	}
	res.Finish()
	return res, nil
}

// MigrateClusterAddr moves a single-node Consul cluster to a new intra-cluster
// address using peers.json recovery and config generation switch.
func (s *Service) MigrateClusterAddr(ctx context.Context, actor audit.Actor, clusterID string, in cluster.AddrMigrateInput) (*db.OperationTask, error) {
	res, err := s.CheckClusterAddr(ctx, clusterID, in.Target)
	if err != nil {
		return nil, err
	}
	if err := res.Ready(); err != nil {
		return nil, err
	}
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	return cluster.SubmitAddrMigrate(ctx, s.Ops, s.Audit, actor, clusterID, cl.Name, memberLocks(clusterID, members), res,
		func(ctx context.Context, t *ops.Task, target string) error {
			return s.runAddrMigrate(ctx, t, clusterID, target)
		})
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

	nc, err := s.Remote().Open(ctx, t, m.NodeID, "迁移 Consul 集群通信地址")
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
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

func (s *Service) switchClusterHost(ctx context.Context, nc *cluster.NodeCtx, cl *Cluster, members []*db.ClusterNode, m *db.ClusterNode) error {
	host := m.ClusterHost()
	if net.ParseIP(host) == nil {
		out, err := nc.Run(ctx, "getent ahostsv4 "+sshx.Quote(host)+" | awk 'NR==1{print $1}'")
		ip := strings.TrimSpace(out)
		if err != nil || net.ParseIP(ip) == nil {
			return fmt.Errorf("在节点上解析 %s 失败：%v", host, err)
		}
		host = ip
	}
	want := net.JoinHostPort(host, strconv.Itoa(cl.Settings.ServerPort))
	gi, err := s.genInput(ctx, cl, members)
	if err != nil {
		return err
	}
	api, _, err := s.apiClient(ctx, cl, "")
	if err != nil {
		return err
	}
	raft, err := api.RaftConfiguration(ctx)
	if err != nil || len(raft) != 1 {
		return fmt.Errorf("读取当前 Raft Peer ID 失败（peers=%d）：%v", len(raft), err)
	}
	peerID := raft[0].ID

	if err := s.applyGeneration(ctx, nc, gi, m); err != nil {
		return err
	}
	if err := s.service(ctx, nc, "stop"); err != nil {
		return err
	}
	if _, err := nc.Run(ctx, cluster.PeersJSONScript(DataDir+"/raft", peerID, want, RunUser+":"+RunUser)); err != nil {
		return fmt.Errorf("写入 peers.json 失败：%w", err)
	}
	if err := s.service(ctx, nc, "start"); err != nil {
		return err
	}
	tok, _ := s.managementToken(cl)
	if err := s.waitAgent(ctx, cl, m, tok); err != nil {
		return err
	}
	c, err := s.client(cl, m, tok)
	if err != nil {
		return err
	}
	return cluster.WaitRaftAddress(ctx, want, 90*time.Second, s.poll(), func(ctx context.Context) ([]cluster.RaftPeer, error) {
		rs, err := c.RaftConfiguration(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]cluster.RaftPeer, len(rs))
		for i, r := range rs {
			out[i] = cluster.RaftPeer{Address: r.Address, Voter: r.Voter}
		}
		return out, nil
	}, nc.Step.Logf)
}
