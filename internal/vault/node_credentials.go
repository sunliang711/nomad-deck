package vault

import (
	"context"
	"errors"
	"time"

	"nomad-deck/internal/audit"
	clremote "nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nodecredentials"
	"nomad-deck/internal/ops"
)

// ExportNodeCredentials 仅为本次手动导出签发 Root Token，现有运维凭据保持原样。
func (s *Service) ExportNodeCredentials(ctx context.Context, actor audit.Actor, clusterID, passphrase string) (*db.OperationTask, error) {
	if err := nodecredentials.ValidatePassphrase(passphrase); err != nil {
		return nil, err
	}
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
	if len(nodecredentials.Members(members, "vault")) == 0 {
		return nil, conflict("no_servers", "没有已安装的 Vault 节点可保存应急凭据")
	}
	password := []byte(passphrase)
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "cluster.credentials_export", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name, Timeout: 10 * time.Minute,
		Run: func(ctx context.Context, t *ops.Task) error {
			defer clear(password)
			return s.exportNodeCredentials(ctx, t, clusterID, password)
		}})
	if err != nil {
		clear(password)
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.credentials_export", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name, OperationTaskID: task.ID, Summary: map[string]any{"product": "vault", "path": nodecredentials.Destination("vault")}})
	return task, nil
}

func (s *Service) exportNodeCredentials(ctx context.Context, t *ops.Task, clusterID string, password []byte) (err error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if err := s.requireOperable(cl); err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members = nodecredentials.Members(members, "vault")
	if len(members) == 0 {
		return conflict("no_servers", "没有已安装的 Vault 节点可保存应急凭据")
	}
	step, err := t.Step("签发应急 Root Token 并加密打包", "")
	if err != nil {
		return err
	}
	// 独立签发应急 Root，不复用或替换现有日常运维 Token。
	keys, gen, err := s.activeKeys(ctx, cl.ID)
	if err != nil {
		return err
	}
	generation, err := db.GetKeyGeneration(ctx, s.DB.Reader, cl.ID, gen)
	if err != nil {
		return err
	}
	am, err := s.activeMember(ctx, cl, members)
	if err != nil {
		return err
	}
	api, err := s.client(cl, am, "")
	if err != nil {
		return err
	}
	root, err := generateRoot(ctx, api, keys)
	if err != nil {
		return err
	}
	written := 0
	defer func() {
		// 没有节点取得此 Token 时清理本次新签发的凭据；部分成功时保留可用副本。
		if written == 0 {
			cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
			defer cancel()
			if revokeErr := api.WithToken(root).RevokeSelf(cleanupCtx); revokeErr != nil {
				err = errors.Join(err, revokeErr)
			}
		}
	}()
	p := nodecredentials.Payload{ClusterID: cl.ID, ClusterName: cl.Name, Product: "vault", CreatedAt: s.DB.Now(), Token: root,
		Unseal: &nodecredentials.UnsealKeys{Generation: gen, KeyShares: generation.KeyShares, KeyThreshold: generation.KeyThreshold, Keys: keys}}
	for _, m := range members {
		p.APIEndpoints = append(p.APIEndpoints, m.APIAddr)
	}
	if cl.TLSEnabled {
		p.CACertPEM = cl.CACertPEM
	}
	data, err := nodecredentials.Build(p, password)
	step.Finish(err, nil)
	if err != nil {
		return err
	}
	remote := &clremote.Remote{DB: s.DB, Hosts: s.Hosts, Product: "vault"}
	written, err = nodecredentials.Publish(ctx, t, members, "vault", data, nodecredentials.SSHWriter(remote, "vault"))
	return err
}
