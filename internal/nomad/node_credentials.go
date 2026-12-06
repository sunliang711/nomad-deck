package nomad

import (
	"context"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nodecredentials"
	"nomad-deck/internal/ops"
)

// ExportNodeCredentials 手动生成应急凭据，不改变现有管理 Token 或节点配置。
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
	if len(nodecredentials.Members(members, "nomad")) == 0 {
		return nil, conflict("no_servers", "没有已安装的 Server 节点可保存应急凭据")
	}
	password := []byte(passphrase)
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "cluster.credentials_export", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name, Timeout: 10 * time.Minute,
		Run: func(ctx context.Context, t *ops.Task) error {
			defer clear(password)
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
			members = nodecredentials.Members(members, "nomad")
			if len(members) == 0 {
				return conflict("no_servers", "没有已安装的 Server 节点可保存应急凭据")
			}
			step, err := t.Step("生成加密应急凭据包", "")
			if err != nil {
				return err
			}
			data, err := s.nodeCredentialsArchive(ctx, cl, members, password)
			step.Finish(err, nil)
			if err != nil {
				return err
			}
			_, err = nodecredentials.Publish(ctx, t, members, "nomad", data, nodecredentials.SSHWriter(s.remote(), "nomad"))
			return err
		}})
	if err != nil {
		clear(password)
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.credentials_export", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name, OperationTaskID: task.ID, Summary: map[string]any{"product": "nomad", "path": nodecredentials.Destination("nomad")}})
	return task, nil
}

func (s *Service) nodeCredentialsArchive(ctx context.Context, cl *nomadCluster, members []*db.ClusterNode, password []byte) ([]byte, error) {
	token, err := s.managementToken(cl)
	if err != nil {
		return nil, err
	}
	api, _, err := s.apiClient(ctx, cl, "")
	if err != nil {
		return nil, err
	}
	self, err := api.TokenSelf(ctx)
	if err != nil {
		return nil, err
	}
	if self.Type != "management" {
		return nil, conflict("not_management", "托管的 Token 不是最高权限 Management Token")
	}
	p := nodecredentials.Payload{ClusterID: cl.ID, ClusterName: cl.Name, Product: "nomad", CreatedAt: s.DB.Now(), Token: token}
	for _, m := range members {
		p.APIEndpoints = append(p.APIEndpoints, m.APIAddr)
	}
	if cl.TLSEnabled {
		p.CACertPEM = cl.CACertPEM
		if cl.Settings.VerifyHTTPSClient {
			if cl.ClientCertPEM == "" || cl.ClientKeyEncrypted == "" {
				return nil, conflict("no_client_certificate", "缺少控制面客户端证书，无法生成可独立使用的凭据包")
			}
			p.ClientCertPEM = cl.ClientCertPEM
			p.ClientKeyPEM, err = s.Keys.DecryptString(cl.ClientKeyEncrypted, db.ClusterClientKeyAAD(cl.ID))
			if err != nil {
				return nil, err
			}
		}
	}
	return nodecredentials.Build(p, password)
}
