package consul

import (
	"context"
	"fmt"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/pki"
)

func (s *Service) reissueClientCert(ctx context.Context, cl *Cluster, ca *pki.CA) error {
	cn := "cli." + cl.Datacenter + ".consul"
	cli, err := ca.Issue(pki.Request{CommonName: cn, Hosts: []string{cn, "localhost"}}, time.Now())
	if err != nil {
		return err
	}
	enc, err := s.Keys.EncryptString(cli.KeyPEM, db.ClusterClientKeyAAD(cl.ID))
	if err != nil {
		return err
	}
	cl.ClientCertPEM, cl.ClientKeyEncrypted, cl.ClientCertExpiresAt = cli.CertPEM, enc, cli.NotAfter
	return db.UpdateClusterTLS(ctx, s.DB.Writer, cl.Cluster, s.DB.Now())
}

// RenewCerts reissues node certificates and the control-plane client cert.
func (s *Service) RenewCerts(ctx context.Context, actor audit.Actor, clusterID string, confirmSingle bool) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	if !cl.TLSEnabled {
		return nil, conflict("tls_disabled", "集群未启用 TLS")
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.cert_renew", TargetType: "cluster", TargetID: clusterID,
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
			if err := s.rolling(ctx, t, cl, "续期 Consul 证书", confirmSingle, func(nc *cluster.NodeCtx, m *db.ClusterNode, _ []*db.ClusterNode) error {
				return s.applyAndVerify(ctx, cl, nc, gi, m)
			}); err != nil {
				return err
			}
			if cl.Settings.VerifyHTTPSClient {
				step, err := t.Step("续期控制面客户端证书", "")
				if err != nil {
					return err
				}
				err = s.reissueClientCert(ctx, cl, gi.ca)
				step.Finish(err, nil)
				return err
			}
			return nil
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.cert_renew", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
	})
	return task, nil
}

// RotateCA replaces the Consul CA in two phases (dual-CA overlap -> reissue -> drop old CA)
// and notifies linked Nomad integrations via OnCAChange.
func (s *Service) RotateCA(ctx context.Context, actor audit.Actor, clusterID string, confirmSingle bool) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	if err := s.requireOperable(cl); err != nil {
		return nil, err
	}
	if !cl.TLSEnabled {
		return nil, conflict("tls_disabled", "集群未启用 TLS")
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.ca_rotate", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runRotateCA(ctx, t, clusterID, confirmSingle)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.ca_rotate", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
	})
	return task, nil
}

func (s *Service) notifyCA(ctx context.Context, t *ops.Task, clusterID, title string) error {
	if s.OnCAChange == nil {
		return nil
	}
	step, err := t.Step(title, "")
	if err != nil {
		return err
	}
	err = s.OnCAChange(ctx, clusterID, step.Logf)
	step.Finish(err, nil)
	return err
}

func (s *Service) runRotateCA(ctx context.Context, t *ops.Task, clusterID string, confirmSingle bool) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	certs, err := pki.ParseCerts(cl.CACertPEM)
	if err != nil {
		return err
	}
	if len(certs) == 1 {
		step, err := t.Step("生成新 CA 并组成双 CA 信任链", "")
		if err != nil {
			return err
		}
		err = func() error {
			caM, err := pki.NewCA("NomadDeck Consul CA "+cl.Name, pki.CATTL, time.Now())
			if err != nil {
				return err
			}
			enc, err := s.Keys.EncryptString(caM.KeyPEM, db.ClusterCAKeyAAD(cl.ID))
			if err != nil {
				return err
			}
			cl.CACertPEM = strings.TrimSpace(cl.CACertPEM) + "\n" + caM.CertPEM
			cl.CAKeyEncrypted = enc
			cl.CAExpiresAt, _ = pki.EarliestExpiry(cl.CACertPEM)
			return db.UpdateClusterTLS(ctx, s.DB.Writer, cl.Cluster, s.DB.Now())
		}()
		step.Finish(err, nil)
		if err != nil {
			return err
		}
	}
	_ = t.Checkpoint(map[string]any{"phase": "overlap"})
	if err := s.notifyCA(ctx, t, clusterID, "向联动 Nomad 集群下发双 CA 信任链"); err != nil {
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
	gi.reuseLeaf = true
	if err := s.rolling(ctx, t, cl, "下发双 CA 信任链", confirmSingle, func(nc *cluster.NodeCtx, m *db.ClusterNode, _ []*db.ClusterNode) error {
		return s.applyAndVerify(ctx, cl, nc, gi, m)
	}); err != nil {
		return err
	}
	_ = t.Checkpoint(map[string]any{"phase": "reissue"})
	gi.reuseLeaf = false
	if err := s.rolling(ctx, t, cl, "签发新 CA 证书", confirmSingle, func(nc *cluster.NodeCtx, m *db.ClusterNode, _ []*db.ClusterNode) error {
		return s.applyAndVerify(ctx, cl, nc, gi, m)
	}); err != nil {
		return err
	}
	if cl.Settings.VerifyHTTPSClient {
		if err := s.reissueClientCert(ctx, cl, gi.ca); err != nil {
			return err
		}
	}
	_ = t.Checkpoint(map[string]any{"phase": "drop_old"})
	cl.CACertPEM = pki.EncodeCert(gi.ca.Cert.Raw)
	cl.CAExpiresAt = gi.ca.Cert.NotAfter
	if err := db.UpdateClusterTLS(ctx, s.DB.Writer, cl.Cluster, s.DB.Now()); err != nil {
		return err
	}
	gi.caBundle = cl.CACertPEM
	if err := s.rolling(ctx, t, cl, "移除旧 CA", confirmSingle, func(nc *cluster.NodeCtx, m *db.ClusterNode, _ []*db.ClusterNode) error {
		return s.applyAndVerify(ctx, cl, nc, gi, m)
	}); err != nil {
		return err
	}
	return s.notifyCA(ctx, t, clusterID, "向联动 Nomad 集群下发新 CA 信任链")
}

// RotateGossip rotates the Serf LAN gossip encryption key via /v1/operator/keyring
// without restarting Consul, then persists the new key in a reloaded config generation.
func (s *Service) RotateGossip(ctx context.Context, actor audit.Actor, clusterID string) (*db.OperationTask, error) {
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
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action: "cluster.gossip_rotate", TargetType: "cluster", TargetID: clusterID,
		Locks: memberLocks(clusterID, members), TriggeredBy: actor.Name,
		Run: func(ctx context.Context, t *ops.Task) error {
			return s.runRotateGossip(ctx, t, clusterID)
		},
	})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.gossip_rotate", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name, OperationTaskID: task.ID,
	})
	return task, nil
}

func (s *Service) runRotateGossip(ctx context.Context, t *ops.Task, clusterID string) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	step, err := t.Step("经 Keyring 接口轮换 Gossip 密钥", "")
	if err != nil {
		return err
	}
	var pending string
	err = func() error {
		old, err := s.gossipKey(cl)
		if err != nil {
			return err
		}
		encPending, err := db.GetClusterGossipPending(ctx, s.DB.Reader, cl.ID)
		if err != nil {
			return err
		}
		if encPending == "" {
			if pending, err = GenerateGossipKey(); err != nil {
				return err
			}
			enc, err := s.Keys.EncryptString(pending, db.ClusterGossipPendingAAD(cl.ID))
			if err != nil {
				return err
			}
			if err := db.SetClusterGossipKeys(ctx, s.DB.Writer, cl.ID, cl.GossipKeyEncrypted, enc, s.DB.Now()); err != nil {
				return err
			}
			step.Logf("新 Gossip 密钥已加密写入待生效槽位")
		} else {
			if pending, err = s.Keys.DecryptString(encPending, db.ClusterGossipPendingAAD(cl.ID)); err != nil {
				return err
			}
			step.Logf("复用上次中断的待生效 Gossip 密钥")
		}
		api, _, err := s.apiClient(ctx, cl, "")
		if err != nil {
			return err
		}
		if err := api.KeyringInstall(ctx, pending); err != nil {
			return fmt.Errorf("install gossip key: %w", err)
		}
		if err := api.KeyringUse(ctx, pending); err != nil {
			return fmt.Errorf("use gossip key: %w", err)
		}
		list, err := api.KeyringList(ctx)
		if err != nil {
			return fmt.Errorf("list keyring: %w", err)
		}
		for _, kr := range list {
			if !kr.WAN && kr.PrimaryKeys[pending] == 0 {
				return fmt.Errorf("数据中心 %s 主密钥尚未切换为新密钥", kr.Datacenter)
			}
		}
		if old != "" && old != pending {
			if err := api.KeyringRemove(ctx, old); err != nil {
				return fmt.Errorf("remove old gossip key: %w", err)
			}
		}
		encNew, err := s.Keys.EncryptString(pending, db.ClusterGossipKeyAAD(cl.ID))
		if err != nil {
			return err
		}
		if err := db.SetClusterGossipKeys(ctx, s.DB.Writer, cl.ID, encNew, "", s.DB.Now()); err != nil {
			return err
		}
		cl.GossipKeyEncrypted = encNew
		step.Logf("所有节点 Keyring 已切换至新密钥并移除旧密钥")
		return nil
	}()
	step.Finish(err, nil)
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
	gi.reuseLeaf = true
	for _, m := range members {
		if m.InstallState != "installed" {
			continue
		}
		nc, err := s.Remote().Open(ctx, t, m.NodeID, "更新配置代际以持久化新 Gossip 密钥")
		if err != nil {
			return err
		}
		uerr := func() error {
			if err := s.applyGeneration(ctx, nc, gi, m); err != nil {
				return err
			}
			return s.service(ctx, nc, "reload")
		}()
		nc.Done(ctx, uerr)
		if uerr != nil {
			return uerr
		}
	}
	return nil
}
