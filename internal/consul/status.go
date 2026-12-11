package consul

import (
	"context"
	"fmt"
	"nomad-deck/internal/db"
	"strconv"
)

// ---- Live Status ----

func (s *Service) StatusDetail(ctx context.Context, clusterID string) (*StatusReport, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	rep := &StatusReport{HealthStatus: "unknown", Members: []MemberStatus{}}
	if cl.InitState == db.InitUninitialized {
		for _, m := range members {
			rep.Members = append(rep.Members, MemberStatus{
				NodeID: m.NodeID, Name: m.NodeName, NodeName: memberConfig(m).NodeName,
				Role: m.Role, APIAddr: m.APIAddr, ClusterHost: m.ClusterHost(),
				ServiceStatus: m.ServiceStatus, RaftRole: "none", InstalledVersion: m.InstalledVersion,
			})
		}
		return rep, nil
	}

	api, _, apiErr := s.apiClient(ctx, cl, "")
	var leader string
	var raft []RaftServer
	var ap *AutopilotState
	var agentMembers []AgentMember
	var connectProvider string
	if apiErr != nil {
		rep.Error = apiErr.Error()
		rep.HealthReasons = append(rep.HealthReasons, "无法连接 Consul Server API："+apiErr.Error())
	} else {
		leader, _ = api.Leader(ctx)
		rep.Leader = leader
		raft, _ = api.RaftConfiguration(ctx)
		ap, _ = api.Autopilot(ctx)
		agentMembers, _ = api.AgentMembers(ctx)
		if roots, err := api.GetConnectCARoots(ctx); err == nil && len(roots.Roots) > 0 {
			connectProvider = "consul"
		}
		rep.ConnectCA = connectProvider
	}

	serfByName := map[string]int{}
	for _, am := range agentMembers {
		serfByName[am.Name] = am.Status
	}
	apByID := map[string]AutopilotServer{}
	if ap != nil {
		for _, sv := range ap.Servers {
			apByID[sv.ID] = sv
		}
	}

	tok, _ := s.managementToken(cl)
	now := s.DB.Now()
	allActive := true
	for _, m := range members {
		mc := memberConfig(m)
		ms := MemberStatus{
			NodeID: m.NodeID, Name: m.NodeName, NodeName: mc.NodeName, Role: m.Role,
			APIAddr: m.APIAddr, ClusterHost: m.ClusterHost(), InstalledVersion: m.InstalledVersion,
			ServiceStatus: "unknown", RaftRole: "none",
		}
		if c, err := s.client(cl, m, tok); err == nil {
			if self, err := c.AgentSelf(ctx); err == nil {
				ms.ServiceStatus = "active"
				if self.Config.Version != "" {
					ms.InstalledVersion = self.Config.Version
				}
			} else {
				ms.ServiceStatus = "down"
				allActive = false
				rep.HealthReasons = append(rep.HealthReasons, fmt.Sprintf("节点 %s（%s）Consul Agent 不可达：%v", m.NodeName, m.Role, err))
			}
		} else {
			ms.ServiceStatus = "down"
			allActive = false
		}
		if st, ok := serfByName[mc.NodeName]; ok {
			switch st {
			case 1:
				ms.SerfStatus = "alive"
			case 3:
				ms.SerfStatus = "left"
			case 4:
				ms.SerfStatus = "failed"
			default:
				ms.SerfStatus = strconv.Itoa(st)
			}
		}
		if IsServer(m.Role) && raft != nil {
			if sv, ok := raftServerOf(cl, m, raft); ok {
				ms.IsVoter = sv.Voter
				switch {
				case sv.Leader:
					ms.RaftRole = "leader"
				case sv.Voter:
					ms.RaftRole = "voter"
				default:
					ms.RaftRole = "non-voter"
				}
				if av, hasAP := apByID[sv.ID]; hasAP && !av.Healthy {
					rep.HealthReasons = append(rep.HealthReasons, fmt.Sprintf("Server %s Autopilot 健康异常（Serf=%s）", m.NodeName, av.SerfStatus))
				}
			}
		}
		if IsClient(m.Role) && ms.SerfStatus != "" && ms.SerfStatus != "alive" {
			rep.HealthReasons = append(rep.HealthReasons, fmt.Sprintf("Client %s Serf 状态异常（%s）", m.NodeName, ms.SerfStatus))
		}
		m.ServiceStatus, m.RaftRole, m.IsVoter, m.LastSyncedAt = ms.ServiceStatus, ms.RaftRole, ms.IsVoter, now
		_ = db.UpdateClusterNodeState(ctx, s.DB.Writer, m, now)
		rep.Members = append(rep.Members, ms)
	}

	if ap != nil {
		rep.Voters = len(ap.Voters)
		for _, sv := range ap.Servers {
			if sv.Voter && sv.Healthy {
				rep.HealthyVoters++
			}
		}
	}

	switch {
	case apiErr != nil || leader == "":
		rep.HealthStatus = "unreachable"
	case !allActive || (ap != nil && !ap.Healthy) || len(rep.HealthReasons) > 0:
		rep.HealthStatus = "degraded"
	default:
		rep.HealthStatus = "healthy"
	}
	if cl.InitState == db.InitInDoubt {
		rep.HealthStatus = "degraded"
		rep.HealthReasons = append(rep.HealthReasons, "ACL 初始化状态存疑（init_in_doubt），请执行状态核对或补录管理凭据")
	}
	_ = db.SetClusterHealth(ctx, s.DB.Writer, cl.ID, rep.HealthStatus, now)
	return rep, nil
}
