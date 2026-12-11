package consul

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/release"
	"nomad-deck/internal/sshx"
)

func (s *Service) nodeRole(ctx context.Context, cl *Cluster, m *db.ClusterNode, tok string) string {
	c, err := s.client(cl, m, tok)
	if err != nil {
		return "down"
	}
	if _, err := c.AgentSelf(ctx); err != nil {
		return "down"
	}
	if !IsServer(m.Role) {
		return "client"
	}
	raft, err := c.RaftConfiguration(ctx)
	if err != nil {
		return "server"
	}
	if sv, ok := raftServerOf(cl, m, raft); ok && sv.Leader {
		return "leader"
	}
	return "server"
}

// rollingOrder puts clients first, then follower servers, then the leader last.
func (s *Service) rollingOrder(ctx context.Context, cl *Cluster, members []*db.ClusterNode) []*db.ClusterNode {
	tok, _ := s.managementToken(cl)
	var clis, followers, leaders []*db.ClusterNode
	for _, m := range members {
		if !IsServer(m.Role) {
			clis = append(clis, m)
			continue
		}
		if s.nodeRole(ctx, cl, m, tok) == "leader" {
			leaders = append(leaders, m)
		} else {
			followers = append(followers, m)
		}
	}
	return append(append(clis, followers...), leaders...)
}

func (s *Service) waitHealthyMember(ctx context.Context, cl *Cluster, m *db.ClusterNode, log func(string, ...any)) error {
	deadline := time.Now().Add(s.joinTimeout())
	var last error
	for time.Now().Before(deadline) {
		api, _, err := s.apiClient(ctx, cl, "")
		if err == nil {
			var raft []RaftServer
			var ap *AutopilotState
			raft, err = api.RaftConfiguration(ctx)
			if err == nil {
				ap, err = api.Autopilot(ctx)
			}
			if err == nil {
				if sv, ok := raftServerOf(cl, m, raft); ok {
					if av, ok := ap.Servers[sv.ID]; ok && av.Healthy && (av.Status == "voter" || av.Status == "leader") {
						log("%s 健康（%s，last_index=%d）", m.NodeName, av.Status, av.LastIndex)
						return nil
					}
				}
				err = fmt.Errorf("server %s not healthy voter yet", m.NodeName)
			}
		}
		last = err
		if time.Now().After(deadline) {
			return fmt.Errorf("%s 未在超时内恢复为健康投票成员：%v", m.NodeName, last)
		}
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
	return fmt.Errorf("%s 未在超时内恢复为健康投票成员：%v", m.NodeName, last)
}

func (s *Service) waitClientAlive(ctx context.Context, cl *Cluster, m *db.ClusterNode, log func(string, ...any)) error {
	name := memberConfig(m).NodeName
	deadline := time.Now().Add(s.joinTimeout())
	var last error
	for time.Now().Before(deadline) {
		api, _, err := s.apiClient(ctx, cl, "")
		if err == nil {
			var ms []AgentMember
			if ms, err = api.AgentMembers(ctx); err == nil {
				for _, am := range ms {
					if am.Name == name && am.Status == 1 {
						log("Client %s Serf 状态正常（alive）", name)
						return nil
					}
				}
				err = fmt.Errorf("client %s not alive in Serf yet", name)
			}
		}
		last = err
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
	return fmt.Errorf("等待 Client %s 就绪超时：%v", name, last)
}

func (s *Service) recoverNode(ctx context.Context, cl *Cluster, m *db.ClusterNode, log func(string, ...any)) error {
	tok, _ := s.managementToken(cl)
	if err := s.waitAgent(ctx, cl, m, tok); err != nil {
		return err
	}
	if IsServer(m.Role) {
		return s.waitHealthyMember(ctx, cl, m, log)
	}
	return s.waitClientAlive(ctx, cl, m, log)
}

func (s *Service) applyAndVerify(ctx context.Context, cl *Cluster, nc *cluster.NodeCtx, gi *genInput, m *db.ClusterNode) error {
	prevGen := memberConfig(m).ConfigGeneration
	if err := s.applyGeneration(ctx, nc, gi, m); err != nil {
		return err
	}
	if err := s.service(ctx, nc, "restart"); err != nil {
		_ = s.rollbackGenOnFailure(ctx, nc, m, prevGen)
		return err
	}
	if err := s.recoverNode(ctx, cl, m, nc.Step.Logf); err != nil {
		_ = s.rollbackGenOnFailure(ctx, nc, m, prevGen)
		return err
	}
	return nil
}

func (s *Service) rollbackGenOnFailure(ctx context.Context, nc *cluster.NodeCtx, m *db.ClusterNode, prevGen int) error {
	if prevGen <= 0 {
		return nil
	}
	nc.Step.Logf("节点未恢复健康，自动回退到上一配置代际 %d", prevGen)
	cmd := fmt.Sprintf("ln -sfn releases/%d %s.nd-tmp && mv -Tf %s.nd-tmp %s", prevGen, ConfigLink, ConfigLink, ConfigLink)
	if _, err := nc.Run(ctx, cmd); err != nil {
		return err
	}
	_ = s.service(ctx, nc, "restart")
	mc := memberConfig(m)
	mc.ConfigGeneration = prevGen
	setMemberConfig(m, mc)
	return db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, s.DB.Now())
}

func (s *Service) rolling(ctx context.Context, t *ops.Task, cl *Cluster, title string, confirmSingle bool,
	change func(nc *cluster.NodeCtx, m *db.ClusterNode, members []*db.ClusterNode) error) error {
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return err
	}
	order := s.rollingOrder(ctx, cl, members)
	for _, m := range order {
		if m.InstallState != "installed" {
			continue
		}
		nc, err := s.Remote().Open(ctx, t, m.NodeID, title)
		if err != nil {
			return err
		}
		err = func() error {
			if err := s.gateFor(ctx, cl, m, confirmSingle, nc.Step.Logf); err != nil {
				return err
			}
			return change(nc, m, members)
		}()
		nc.Done(ctx, err)
		if err != nil {
			return err
		}
	}
	return nil
}

// NodeService runs start/stop/restart on one Consul member behind the quorum gate.
func (s *Service) NodeService(ctx context.Context, actor audit.Actor, clusterID, nodeID, action string, confirmSingle bool) (*db.OperationTask, error) {
	if action != "start" && action != "stop" && action != "restart" {
		return nil, badRequest("action 需为 start、stop 或 restart")
	}
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if cl.MaintenanceMode {
		return nil, conflict("maintenance", "集群处于维护模式（%s）", cl.MaintenanceReason)
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	m, err := memberByNode(members, nodeID)
	if err != nil {
		return nil, err
	}
	if cl.InitState == db.InitInitialized && action != "start" {
		if err := s.gateFor(ctx, cl, m, confirmSingle, func(string, ...any) {}); err != nil {
			return nil, err
		}
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.node_" + action, TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"node_id": nodeID},
		Run: func(ctx context.Context, t *ops.Task) (err error) {
			nc, err := s.Remote().Open(ctx, t, m.NodeID, action)
			if err != nil {
				return err
			}
			defer func() { nc.Done(ctx, err) }()
			if cl.InitState == db.InitInitialized && action != "start" {
				if err := s.gateFor(ctx, cl, m, confirmSingle, nc.Step.Logf); err != nil {
					return err
				}
			}
			if err := s.service(ctx, nc, action); err != nil {
				return err
			}
			if action == "stop" || cl.InitState != db.InitInitialized {
				return nil
			}
			return s.recoverNode(ctx, cl, m, nc.Step.Logf)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.node_" + action, ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": m.NodeName},
	})
	return task, nil
}

// RollbackGeneration switches one node back to its previous config generation.
func (s *Service) RollbackGeneration(ctx context.Context, actor audit.Actor, clusterID, nodeID string, confirmSingle bool) (*db.OperationTask, error) {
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
	mc := memberConfig(m)
	if mc.ConfigGeneration <= 1 {
		return nil, badRequest("没有可回退的上一代配置")
	}
	if err := s.gateFor(ctx, cl, m, confirmSingle, func(string, ...any) {}); err != nil {
		return nil, err
	}
	prev := mc.ConfigGeneration - 1
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.rollback_config", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"node_id": nodeID, "target_generation": prev},
		Run: func(ctx context.Context, t *ops.Task) (err error) {
			nc, err := s.Remote().Open(ctx, t, m.NodeID, "回退配置代际")
			if err != nil {
				return err
			}
			defer func() { nc.Done(ctx, err) }()
			if err := s.gateFor(ctx, cl, m, confirmSingle, nc.Step.Logf); err != nil {
				return err
			}
			if _, err := nc.Run(ctx, fmt.Sprintf("test -d %s && %s validate %s >/dev/null",
				sshx.Quote(GenerationDir(prev)), BinLink, sshx.Quote(GenerationDir(prev)))); err != nil {
				return fmt.Errorf("上一代配置 %d 不可用或校验失败：%w", prev, err)
			}
			cmd := fmt.Sprintf("ln -sfn releases/%d %s.nd-tmp && mv -Tf %s.nd-tmp %s", prev, ConfigLink, ConfigLink, ConfigLink)
			if _, err := nc.Run(ctx, cmd); err != nil {
				return err
			}
			if err := s.service(ctx, nc, "restart"); err != nil {
				return err
			}
			mc.ConfigGeneration = prev
			setMemberConfig(m, mc)
			if err := db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, s.DB.Now()); err != nil {
				return err
			}
			return s.recoverNode(ctx, cl, m, nc.Step.Logf)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.rollback_config", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": m.NodeName, "generation": prev},
	})
	return task, nil
}

// ---- Upgrades ----

// PlanUpgrade computes the rolling upgrade order and version-span check.
func (s *Service) PlanUpgrade(ctx context.Context, clusterID, version string) (*cluster.UpgradePlan, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := validVersion(version); err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	cur := cl.Settings.Version
	for _, m := range members {
		if m.InstalledVersion != "" && (cur == "" || release.CompareVersions(m.InstalledVersion, cur) < 0) {
			cur = m.InstalledVersion
		}
	}
	if cur == "" {
		return nil, conflict("no_version", "集群尚未记录当前版本")
	}
	maxSkip := db.IntSetting(ctx, s.DB.Reader, "upgrade.max_minor_skip", 2)
	chk := release.CheckUpgrade("consul", cur, version, maxSkip)
	var order []string
	for _, m := range s.rollingOrder(ctx, cl, members) {
		order = append(order, m.NodeName)
	}
	return &cluster.UpgradePlan{Check: chk, Order: order, Current: cur, Target: version}, nil
}

// Upgrade performs a rolling Consul upgrade (clients first, follower servers, leader last).
func (s *Service) Upgrade(ctx context.Context, actor audit.Actor, clusterID string, in cluster.UpgradeInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	plan, err := s.PlanUpgrade(ctx, clusterID, in.Version)
	if err != nil {
		return nil, err
	}
	if !plan.Check.Allowed {
		return nil, badRequest("%s", plan.Check.Reason)
	}
	if plan.Check.NeedsConfirmation && !in.Confirm {
		return nil, conflict("confirm_required", "本次升级跨度较大或存在版本变更提醒，请确认后继续")
	}
	hc, err := cluster.NewHTTPClientFor(ctx, s.Proxy, netx.SettingUseForConsul, in.UseProxy)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if len(servers(members)) == 1 && !in.ConfirmSingle {
		return nil, conflict("confirm_single_required", "单 Server 集群升级会短暂中断服务，请勾选确认单节点维护窗口")
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.upgrade", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"from": plan.Current, "to": in.Version},
		Run: func(ctx context.Context, t *ops.Task) error {
			arts, err := s.fetchArtifacts(ctx, t, hc, in.Version, members)
			if err != nil {
				return err
			}
			order := s.rollingOrder(ctx, cl, members)
			for _, m := range order {
				if m.InstallState != "installed" {
					continue
				}
				nc, err := s.Remote().Open(ctx, t, m.NodeID, "升级 Consul")
				if err != nil {
					return err
				}
				prevVer := m.InstalledVersion
				uerr := func() error {
					if err := s.gateFor(ctx, cl, m, in.ConfirmSingle, nc.Step.Logf); err != nil {
						return err
					}
					if err := s.installBinary(ctx, t, nc, arts[nc.Node.Arch]); err != nil {
						return err
					}
					if err := s.service(ctx, nc, "restart"); err != nil {
						if prevVer != "" {
							_, _ = nc.Run(ctx, ActivateBinaryScript(prevVer))
							_ = s.service(ctx, nc, "restart")
						}
						return err
					}
					if err := s.recoverNode(ctx, cl, m, nc.Step.Logf); err != nil {
						if prevVer != "" {
							nc.Step.Logf("升级后未就绪，回滚二进制到 %s", prevVer)
							_, _ = nc.Run(ctx, ActivateBinaryScript(prevVer))
							_ = s.service(ctx, nc, "restart")
						}
						return err
					}
					m.InstalledVersion = in.Version
					m.KeptVersionsJSON = cluster.AddKept(m.KeptVersionsJSON, in.Version)
					return db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, s.DB.Now())
				}()
				nc.Done(ctx, uerr)
				if uerr != nil {
					return uerr
				}
			}
			cl.Settings.Version = in.Version
			_ = s.saveSettings(ctx, cl)
			_, _ = s.StatusDetail(ctx, clusterID)
			return nil
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.upgrade", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"from": plan.Current, "to": in.Version},
	})
	return task, nil
}

// ---- Settings & Node Config ----

// UpdateSettings updates cluster-wide Consul settings and rolls out new generations when deployed.
func (s *Service) UpdateSettings(ctx context.Context, actor audit.Actor, clusterID string, in SettingsInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if in.PublicAPIURL != nil {
		uStr := strings.TrimRight(strings.TrimSpace(*in.PublicAPIURL), "/")
		if uStr != "" {
			u, err := url.Parse(uStr)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				return nil, badRequest("外部 API 地址需为合法的 http(s) URL")
			}
		}
		cl.PublicAPIURL = uStr
	}
	if in.VerifyHTTPSClient != nil {
		if *in.VerifyHTTPSClient && !cl.TLSEnabled {
			return nil, badRequest("未启用 TLS 时不能开启客户端证书校验")
		}
		cl.Settings.VerifyHTTPSClient = *in.VerifyHTTPSClient
	}
	if in.EnableConnect != nil {
		v := *in.EnableConnect
		cl.Settings.EnableConnect = &v
	}
	if in.DNSForwardEnabled != nil {
		v := *in.DNSForwardEnabled
		cl.Settings.DNSForwardEnabled = &v
	}
	if in.DisableTelemetry != nil {
		cl.Settings.DisableTelemetry = *in.DisableTelemetry
	}
	if in.UI != nil {
		cl.Settings.UI = *in.UI
	}
	if in.CustomHCL != nil {
		if err := ValidateCustomHCL("90-cluster-custom.hcl", *in.CustomHCL); err != nil {
			return nil, err
		}
		cl.Settings.CustomHCL = strings.TrimSpace(*in.CustomHCL)
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	// Refuse before persisting so a rejected request never leaves settings
	// stored in the database that were not rolled out to the nodes.
	if cl.InitState != db.InitUninitialized {
		if err := s.requireOperable(cl); err != nil {
			return nil, err
		}
		if len(servers(members)) == 1 && !in.ConfirmSingle {
			return nil, conflict("confirm_single_required", "单 Server 集群更新配置会短暂重启服务，请确认继续")
		}
	}
	if cl.TLSEnabled && cl.Settings.VerifyHTTPSClient && cl.ClientKeyEncrypted == "" {
		ca, err := s.caSigner(cl)
		if err != nil {
			return nil, err
		}
		if err := s.reissueClientCert(ctx, cl, ca); err != nil {
			return nil, err
		}
	}
	if err := s.saveSettings(ctx, cl); err != nil {
		return nil, err
	}
	if cl.InitState == db.InitUninitialized {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor: actor, Action: "cluster.settings", ResourceType: "cluster",
			ResourceID: clusterID, ResourceName: cl.Name, Summary: map[string]any{"deployed": false},
		})
		return nil, nil
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.settings", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Run: func(ctx context.Context, t *ops.Task) error {
			cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
			if err != nil {
				return err
			}
			members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
			if err != nil {
				return err
			}
			gi, err := s.genInput(ctx, cl, members)
			if err != nil {
				return err
			}
			return s.rolling(ctx, t, cl, "应用 Consul 集群配置", in.ConfirmSingle, func(nc *cluster.NodeCtx, m *db.ClusterNode, _ []*db.ClusterNode) error {
				if err := s.applyDNSForwarding(ctx, nc, cl); err != nil {
					return err
				}
				return s.applyAndVerify(ctx, cl, nc, gi, m)
			})
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.settings", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
	})
	return task, nil
}

// UpdateNodeConfig updates one Consul node's ExtraSANs / CustomHCL.
func (s *Service) UpdateNodeConfig(ctx context.Context, actor audit.Actor, clusterID, nodeID string, in NodeConfigInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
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
	for _, h := range in.ExtraSANs {
		if !validAddr(h) {
			return nil, badRequest("证书附加 SAN %q 不合法", h)
		}
	}
	if in.CustomHCL != nil {
		if err := ValidateCustomHCL("95-node-custom.hcl", *in.CustomHCL); err != nil {
			return nil, err
		}
	}
	mc := memberConfig(m)
	mc.ExtraSANs = in.ExtraSANs
	if in.CustomHCL != nil {
		mc.CustomHCL = strings.TrimSpace(*in.CustomHCL)
	}
	setMemberConfig(m, mc)
	if m.InstallState != "installed" {
		if err := db.UpdateClusterNodeInstall(ctx, s.DB.Writer, m, s.DB.Now()); err != nil {
			return nil, err
		}
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor: actor, Action: "cluster.node_config", ResourceType: "cluster",
			ResourceID: clusterID, ResourceName: cl.Name, Summary: map[string]any{"node": m.NodeName, "deployed": false},
		})
		return nil, nil
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	if len(servers(members)) == 1 && IsServer(m.Role) && !in.ConfirmSingle {
		return nil, conflict("confirm_single_required", "单 Server 集群更新节点配置会短暂重启服务，请确认继续")
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.node_config", TargetType: "cluster", TargetID: clusterID,
		Locks:       []ops.LockReq{{Key: ops.ClusterLock(clusterID), Mode: ops.Exclusive}, {Key: ops.HostLock(nodeID, "consul"), Mode: ops.Exclusive}},
		TriggeredBy: actor.Name, Params: map[string]any{"node_id": nodeID},
		Run: func(ctx context.Context, t *ops.Task) (err error) {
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
			setMemberConfig(m, mc)
			gi, err := s.genInput(ctx, cl, members)
			if err != nil {
				return err
			}
			nc, err := s.Remote().Open(ctx, t, m.NodeID, "更新 Consul 节点配置")
			if err != nil {
				return err
			}
			defer func() { nc.Done(ctx, err) }()
			if err := s.gateFor(ctx, cl, m, in.ConfirmSingle, nc.Step.Logf); err != nil {
				return err
			}
			return s.applyAndVerify(ctx, cl, nc, gi, m)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.node_config", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"node": m.NodeName},
	})
	return task, nil
}

var (
	_ = errors.New
	_ = strconv.Itoa
)
