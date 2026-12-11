package consul

import (
	"context"
	"fmt"
	"io"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/snapstore"
)

func (s *Service) snapshots() *cluster.SnapshotStore {
	return &cluster.SnapshotStore{
		DB: s.DB, Keys: s.Keys, Audit: s.Audit, Ops: s.Ops, DataDir: s.DataDir,
		Product: "consul", Label: "Consul",
	}
}

func (s *Service) takeSnapshot(ctx context.Context, cl *Cluster, trigger, by string) (*db.Snapshot, error) {
	api, m, err := s.apiClient(ctx, cl, "")
	if err != nil {
		return nil, err
	}
	version := m.InstalledVersion
	if self, err := api.AgentSelf(ctx); err == nil && self.Config.Version != "" {
		version = self.Config.Version
	}
	credGen := ""
	if tok, err := api.ACLTokenSelf(ctx); err == nil && tok != nil {
		credGen = "management-token:" + tok.AccessorID
	}
	id, path := s.snapshots().NewFile(ctx, cl.ID)
	w, err := snapstore.Create(s.Keys, path, id)
	if err != nil {
		return nil, err
	}
	if _, err := api.SnapshotSave(ctx, w); err != nil {
		w.Abort()
		return nil, fmt.Errorf("导出 Raft 快照失败：%w", err)
	}
	sha, err := s.snapshots().Seal(w, path, id)
	if err != nil {
		return nil, err
	}
	snap := &db.Snapshot{
		ID: id, ClusterID: cl.ID, ClusterType: "consul", ProductVersion: version,
		CredentialGeneration: credGen, FilePath: path, SizeBytes: w.Size(), SHA256: sha,
		TriggerType: trigger, TriggeredBy: by, CreatedAt: s.DB.Now(),
	}
	if err := s.snapshots().Register(ctx, snap); err != nil {
		return nil, err
	}
	return snap, nil
}

// TakeSnapshot exports and stores an encrypted Consul Raft snapshot.
func (s *Service) TakeSnapshot(ctx context.Context, clusterID, trigger, by string) (*db.Snapshot, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if cl.InitState != db.InitInitialized {
		return nil, conflict("not_initialized", "集群尚未完成部署与 ACL Bootstrap")
	}
	return s.takeSnapshot(ctx, cl, trigger, by)
}

// CreateSnapshot starts an async snapshot export task.
func (s *Service) CreateSnapshot(ctx context.Context, actor audit.Actor, clusterID string) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if cl.InitState != db.InitInitialized {
		return nil, conflict("not_initialized", "集群尚未完成部署与 ACL Bootstrap")
	}
	trigger := "manual"
	if actor.Name == audit.ActorCron.Name {
		trigger = "scheduled"
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.snapshot", TargetType: "cluster", TargetID: clusterID,
		Locks: []ops.LockReq{{Key: ops.ClusterLock(clusterID), Mode: ops.Shared}}, TriggeredBy: actor.Name,
		Run: func(ctx context.Context, t *ops.Task) error {
			cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
			if err != nil {
				return err
			}
			step, err := t.Step("导出并加密 Consul Raft 快照", "")
			if err != nil {
				return err
			}
			snap, err := s.takeSnapshot(ctx, cl, trigger, actor.Name)
			if err == nil {
				step.Logf("快照 %s 已加密保存（%d 字节）", snap.ID, snap.SizeBytes)
				_ = t.Checkpoint(map[string]any{"snapshot_id": snap.ID})
			}
			step.Finish(err, nil)
			return err
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.snapshot", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
	})
	return task, nil
}

// ListSnapshots lists stored snapshots for a Consul cluster.
func (s *Service) ListSnapshots(ctx context.Context, clusterID string) ([]SnapshotView, error) {
	snaps, err := db.ListSnapshots(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	out := []SnapshotView{}
	for _, sn := range snaps {
		out = append(out, SnapshotView{
			ID: sn.ID, ProductVersion: sn.ProductVersion, CredentialGeneration: sn.CredentialGeneration,
			SizeBytes: sn.SizeBytes, SHA256: sn.SHA256, TriggerType: sn.TriggerType,
			TriggeredBy: sn.TriggeredBy, CreatedAt: sn.CreatedAt,
		})
	}
	return out, nil
}

// DeleteSnapshot deletes a stored snapshot.
func (s *Service) DeleteSnapshot(ctx context.Context, actor audit.Actor, clusterID, snapID string) error {
	return s.snapshots().Delete(ctx, actor, clusterID, snapID)
}

// WriteArchive exports a passphrase-encrypted portable snapshot archive.
func (s *Service) WriteArchive(ctx context.Context, actor audit.Actor, clusterID, snapID, passphrase string, w io.Writer) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	return s.snapshots().WriteArchive(ctx, actor, clusterID, cl.Name, snapID, passphrase, w)
}

// ImportArchive registers an uploaded snapshot archive.
func (s *Service) ImportArchive(ctx context.Context, actor audit.Actor, clusterID string, src io.ReadCloser, passphrase string) (*db.Snapshot, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		src.Close()
		return nil, err
	}
	return s.snapshots().ImportArchive(ctx, actor, cl.ID, cl.Name, src, passphrase, nil)
}

// Restore restores a Consul Raft snapshot via PUT /v1/snapshot.
func (s *Service) Restore(ctx context.Context, actor audit.Actor, clusterID, snapID string, _ cluster.RestoreInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if cl.InitState == db.InitUninitialized {
		return nil, conflict("not_deployed", "集群尚未部署")
	}
	sn, err := s.snapshots().Get(ctx, clusterID, snapID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.snapshot_restore", TargetType: "cluster", TargetID: clusterID,
		Locks:       append(memberLocks(clusterID, members), ops.LockReq{Key: ops.SnapshotLock(clusterID), Mode: ops.Shared}),
		TriggeredBy: actor.Name, Params: map[string]any{"snapshot_id": sn.ID},
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runRestore(ctx, t, clusterID, sn)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.snapshot_restore", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
		Summary: map[string]any{"snapshot_id": sn.ID},
	})
	return task, nil
}

func (s *Service) runRestore(ctx context.Context, t *ops.Task, clusterID string, sn *db.Snapshot) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if err := db.SetClusterMaintenance(ctx, s.DB.Writer, clusterID, true, "snapshot_restore", s.DB.Now()); err != nil {
		return err
	}
	step, err := t.Step("恢复 Consul Raft 快照", "")
	if err != nil {
		return err
	}
	err = func() error {
		c, _, err := s.bootstrapClient(ctx, cl)
		if err != nil {
			return err
		}
		token, _ := s.managementToken(cl)
		if _, err := c.WithToken(token).ACLTokenSelf(ctx); err != nil {
			tmp, uerr := newUUID()
			if uerr != nil {
				return uerr
			}
			if _, berr := c.ACLBootstrap(ctx, tmp); berr != nil {
				return fmt.Errorf("托管的 Management Token 无效，且无法以临时 Token Bootstrap（%v）：请先补录可用的 Management Token", berr)
			}
			step.Logf("集群 ACL 未初始化（Server 已重建），以临时 Bootstrap Token 执行恢复")
			token = tmp
		}
		r, err := snapstore.Open(s.Keys, sn.FilePath, sn.ID, sn.SHA256)
		if err != nil {
			return err
		}
		defer r.Close()
		if err := c.WithToken(token).SnapshotRestore(ctx, r); err != nil {
			return fmt.Errorf("恢复快照失败：%w", err)
		}
		step.Logf("快照 %s 已恢复", sn.ID)
		return nil
	}()
	step.Finish(err, nil)
	if err != nil {
		return err
	}

	step, err = t.Step("核对集群与管理凭据", "")
	if err != nil {
		return err
	}
	err = func() error {
		members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
		if err != nil {
			return err
		}
		if err := s.waitLeader(ctx, cl, members, step.Logf); err != nil {
			return err
		}
		token, err := s.managementToken(cl)
		if err != nil {
			return err
		}
		c, _, err := s.bootstrapClient(ctx, cl)
		if err != nil {
			return err
		}
		if _, err := c.WithToken(token).ACLTokenSelf(ctx); err != nil {
			return fmt.Errorf("快照中不包含当前托管的 Management Token（%v）：请通过凭据补录提供该快照对应的 Management Token，集群保持维护态", err)
		}
		step.Logf("托管的 Management Token 在恢复后的集群中有效")
		if cl.InitState != db.InitInitialized {
			if err := db.SetClusterInitState(ctx, s.DB.Writer, cl.ID, db.InitInitialized, s.DB.Now()); err != nil {
				return err
			}
		}
		return nil
	}()
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	if err := db.SetClusterMaintenance(ctx, s.DB.Writer, clusterID, false, "", s.DB.Now()); err != nil {
		return err
	}
	_, _ = s.StatusDetail(ctx, clusterID)
	return nil
}

var _ = time.Second
