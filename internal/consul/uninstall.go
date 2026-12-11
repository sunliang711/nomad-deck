package consul

import (
	"context"
	"fmt"
	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"os"
	"strings"
)

// ---- Uninstall, Reconcile & Maintenance ----

// PlanUninstall previews what an uninstall removes.
func (s *Service) PlanUninstall(ctx context.Context, clusterID string) (*cluster.UninstallPlan, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if s.InUse != nil {
		if msg := s.InUse(ctx, clusterID); msg != "" {
			return nil, conflict("cluster_in_use", "%s", msg)
		}
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	snaps, err := db.ListSnapshots(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	plan := &cluster.UninstallPlan{Nodes: []string{}, Snapshots: len(snaps), Warnings: []string{}}
	for _, m := range members {
		plan.Nodes = append(plan.Nodes, m.NodeName)
		if _, _, err := s.Remote().Connect(ctx, m.NodeID); err != nil {
			plan.UnreachableNodes = append(plan.UnreachableNodes, m.NodeName)
		}
	}
	if len(plan.UnreachableNodes) > 0 {
		plan.Warnings = append(plan.Warnings, fmt.Sprintf("以下节点当前不可达（若需强行移除记录请勾选 force）：%s", strings.Join(plan.UnreachableNodes, "、")))
	}
	if len(snaps) > 0 {
		plan.Warnings = append(plan.Warnings, fmt.Sprintf("将同步删除控制面保存的 %d 份 Raft 快照", len(snaps)))
	}
	_ = cl
	return plan, nil
}

// Uninstall removes Consul binaries, configs, DNS drop-ins, snapshots and cluster records.
func (s *Service) Uninstall(ctx context.Context, actor audit.Actor, clusterID, confirmName string, force bool) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if confirmName != cl.Name {
		return nil, badRequest("输入的集群名称 %q 与 %q 不一致", confirmName, cl.Name)
	}
	if s.InUse != nil {
		if msg := s.InUse(ctx, clusterID); msg != "" {
			return nil, conflict("cluster_in_use", "%s", msg)
		}
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.uninstall", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Params: map[string]any{"force": force},
		Run: func(ctx context.Context, t *ops.Task) error {
			for _, m := range members {
				nc, err := s.Remote().Open(ctx, t, m.NodeID, "卸载 Consul 节点")
				if err != nil {
					if force {
						continue
					}
					return err
				}
				uerr := nc.Remote(ctx, "uninstall", UninstallScript())
				nc.Done(ctx, uerr)
				if uerr != nil && !force {
					return uerr
				}
			}
			snaps, _ := db.ListSnapshots(ctx, s.DB.Reader, clusterID)
			if err := db.DeleteCluster(ctx, s.DB.Writer, clusterID); err != nil {
				return err
			}
			for _, sn := range snaps {
				_ = os.Remove(sn.FilePath)
			}
			return nil
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.uninstall", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"force": force},
	})
	return task, nil
}

// Reconcile checks interrupted tasks and restores cluster operability.
func (s *Service) Reconcile(ctx context.Context, actor audit.Actor, clusterID string) (*cluster.ReconcileReport, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	rep, _, err := s.Remote().ReconcileTasks(ctx, "cluster", clusterID)
	if err != nil {
		return nil, err
	}
	if cl.InitState == db.InitInDoubt && cl.AdminTokenEncrypted != "" {
		if tok, terr := s.managementToken(cl); terr == nil {
			for _, m := range servers(members) {
				if c, err := s.client(cl, m, tok); err == nil {
					if _, err := c.ACLTokenSelf(ctx); err == nil {
						_ = db.SetClusterInitState(ctx, s.DB.Writer, cl.ID, db.InitInitialized, s.DB.Now())
						break
					}
				}
			}
		}
	}
	if rep.Resolved && cl.MaintenanceMode {
		_ = db.SetClusterMaintenance(ctx, s.DB.Writer, cl.ID, false, "", s.DB.Now())
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.reconcile", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, Summary: map[string]any{"resolved": rep.Resolved},
	})
	return rep, nil
}

// SetMaintenance toggles maintenance mode on a Consul cluster.
func (s *Service) SetMaintenance(ctx context.Context, actor audit.Actor, clusterID string, on bool) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	reason := ""
	if on {
		reason = "manual"
	}
	if err := db.SetClusterMaintenance(ctx, s.DB.Writer, cl.ID, on, reason, s.DB.Now()); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.maintenance", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, Summary: map[string]any{"enabled": on},
	})
}
