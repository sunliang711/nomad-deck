package consul

import (
	"context"
	"errors"
	"fmt"
	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"strings"
)

// ---- Join & Remove ----

// NodeJoin adds and deploys a new Server or Client node to a running cluster.
func (s *Service) NodeJoin(ctx context.Context, actor audit.Actor, clusterID, nodeID string, in cluster.JoinInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	if cl.Mode == "single" {
		return nil, conflict("single_mode", "单机模式集群不支持扩容")
	}
	if !validRole(in.Role) {
		return nil, badRequest("Consul 节点角色需为 server 或 client")
	}
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机不存在")
	}
	if err != nil {
		return nil, err
	}
	adv := strings.TrimSpace(in.AdvertiseAddr)
	if adv == "" {
		adv = n.Host
	}
	if !validAddr(adv) {
		return nil, badRequest("管理地址不合法")
	}
	internal := strings.TrimSpace(in.ClusterAddr)
	if internal != "" && !validAddr(internal) {
		return nil, badRequest("集群通信地址不合法")
	}
	issues, err := s.preflight(ctx, cl, []*db.ClusterNode{{NodeID: n.ID}})
	if err != nil {
		return nil, err
	}
	if err := cluster.Blocking(issues); err != nil {
		return nil, err
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForConsul, in.UseProxy)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	version := cl.Settings.Version
	if version == "" {
		return nil, conflict("no_version", "集群尚未记录当前版本")
	}
	now := s.DB.Now()
	m := &db.ClusterNode{
		ID:            db.NewID(),
		ClusterID:     cl.ID,
		ClusterType:   "consul",
		NodeID:        n.ID,
		Role:          in.Role,
		AdvertiseAddr: adv,
		APIAddr:       APIAddr(adv, cl.Settings.ActiveAPIPort(cl.TLSEnabled), cl.TLSEnabled),
		InternalAddr:  internal,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	setMemberConfig(m, MemberConfig{NodeName: nodeName(n.Name)})
	if err := db.InsertClusterNode(ctx, s.DB.Writer, m); err != nil {
		if errors.Is(err, db.ErrUnique) {
			return nil, conflict("node_in_cluster", "主机已属于一个 Consul 集群")
		}
		return nil, err
	}
	allMembers := append(members, m)
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.node_join", TargetType: "cluster", TargetID: clusterID,
		Locks:       append(memberLocks(clusterID, allMembers), ops.LockReq{Key: ops.HostLock(nodeID, "consul"), Mode: ops.Exclusive}),
		TriggeredBy: actor.Name, Params: map[string]any{"node_id": nodeID, "role": in.Role},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runJoin(ctx, t, cl.ID, nodeID, version, hc)
		},
	})
	if err != nil {
		_ = db.DeleteClusterNode(ctx, s.DB.Writer, m.ID)
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.node_join", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": n.Name, "role": in.Role},
	})
	return task, nil
}

func (s *Service) runJoin(ctx context.Context, t *ops.Task, clusterID, nodeID, version string, hc *cluster.HTTPClient) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return err
	}
	if err := s.resolveJoinHost(ctx, t, members, m); err != nil {
		return err
	}
	api, _, err := s.apiClient(ctx, cl, m.ID)
	if err != nil {
		return err
	}
	if _, err := s.ensureDNSToken(ctx, cl, api); err != nil {
		return err
	}
	if _, err := s.ensureMemberToken(ctx, cl, api, m); err != nil {
		return err
	}
	arts, err := s.fetchArtifacts(ctx, t, hc, version, []*db.ClusterNode{m})
	if err != nil {
		return err
	}
	gi, err := s.genInput(ctx, cl, members)
	if err != nil {
		return err
	}
	if err := s.installNode(ctx, t, gi, m, arts); err != nil {
		return err
	}
	mgmtTok, err := s.managementToken(cl)
	if err != nil {
		return err
	}
	nc, err := s.Remote().Open(ctx, t, m.NodeID, "启动新节点并等待入群")
	if err != nil {
		return err
	}
	err = func() error {
		if err := s.service(ctx, nc, "start"); err != nil {
			return err
		}
		if err := s.waitAgent(ctx, cl, m, mgmtTok); err != nil {
			return err
		}
		if err := s.pushAgentTokens(ctx, cl, m, mgmtTok, gi.nodeTokens[m.NodeID], gi.dnsToken); err != nil {
			return err
		}
		if IsServer(m.Role) {
			return s.waitHealthyMember(ctx, cl, m, nc.Step.Logf)
		}
		return s.waitClientAlive(ctx, cl, m, nc.Step.Logf)
	}()
	nc.Done(ctx, err)
	if err != nil {
		return err
	}
	// If a Server joined, update existing members' retry_join & bootstrap_expect.
	if IsServer(m.Role) {
		gi.reuseLeaf = true
		for _, other := range members {
			if other.ID == m.ID || other.InstallState != "installed" {
				continue
			}
			onc, err := s.Remote().Open(ctx, t, other.NodeID, "更新成员 retry_join 配置")
			if err != nil {
				return err
			}
			uerr := func() error {
				if err := s.applyGeneration(ctx, onc, gi, other); err != nil {
					return err
				}
				return s.service(ctx, onc, "reload")
			}()
			onc.Done(ctx, uerr)
			if uerr != nil {
				return uerr
			}
		}
	}
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

// NodeRemove gracefully leaves and removes one member behind the quorum gate.
func (s *Service) NodeRemove(ctx context.Context, actor audit.Actor, clusterID, nodeID string, force bool) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return nil, err
	}
	if IsServer(m.Role) && len(servers(members)) <= 1 {
		return nil, conflict("last_server", "不能移除最后一个 Server 节点，请使用卸载集群")
	}
	if IsServer(m.Role) && !force {
		if err := s.gateFor(ctx, cl, m, false, func(string, ...any) {}); err != nil {
			return nil, err
		}
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.node_remove", TargetType: "cluster", TargetID: clusterID,
		Locks:       memberLocks(clusterID, members),
		TriggeredBy: actor.Name, Params: map[string]any{"node_id": nodeID, "force": force},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runRemove(ctx, t, cl.ID, nodeID, force)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.node_remove", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": m.NodeName, "force": force},
	})
	return task, nil
}

func (s *Service) runRemove(ctx context.Context, t *ops.Task, clusterID, nodeID string, force bool) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return err
	}
	step, err := t.Step("优雅退出 Consul 集群 "+m.NodeName, m.NodeID)
	if err != nil {
		return err
	}
	if IsServer(m.Role) && !force {
		if err := s.gateFor(ctx, cl, m, false, step.Logf); err != nil {
			step.Finish(err, nil)
			return err
		}
	}
	tok, _ := s.managementToken(cl)
	left := false
	if c, err := s.client(cl, m, tok); err == nil {
		if err := c.AgentLeave(ctx); err == nil {
			left = true
			step.Logf("节点 %s 已执行 agent/leave", m.NodeName)
		}
	}
	if !left && IsServer(m.Role) {
		if api, _, err := s.apiClient(ctx, cl, m.ID); err == nil {
			rpcAddr := fmt.Sprintf("%s:%d", m.ClusterHost(), cl.Settings.ServerPort)
			if err := api.RaftRemovePeer(ctx, rpcAddr); err != nil && !force {
				step.Finish(err, nil)
				return err
			}
			step.Logf("已从 Raft 移除 Peer %s", rpcAddr)
		}
	}
	step.Finish(nil, nil)

	nc, sshErr := s.Remote().Open(ctx, t, m.NodeID, "清理主机 Consul 目录与 DNS 配置")
	if sshErr == nil {
		uerr := nc.Remote(ctx, "uninstall", UninstallScript())
		nc.Done(ctx, uerr)
		if uerr != nil && !force {
			return uerr
		}
	} else if !force {
		return sshErr
	}

	s.revokeMemberToken(ctx, cl, m)
	if err := db.DeleteClusterNode(ctx, s.DB.Writer, m.ID); err != nil {
		return err
	}
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}
