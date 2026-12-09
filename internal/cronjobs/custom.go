package cronjobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"nomad-deck/internal/audit"
	"nomad-deck/internal/cron"
	"nomad-deck/internal/db"
	"nomad-deck/internal/jobs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func decodePayload(raw json.RawMessage) (*cron.CustomPayload, error) {
	var p cron.CustomPayload
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return nil, badRequest("payload 格式错误：%v", err)
	}
	return &p, nil
}

func (p *Platform) installCustom(s *cron.Scheduler) {
	clusterOf := func(ctx context.Context, id string, types ...string) (*db.Cluster, error) {
		c, err := db.GetCluster(ctx, s.DB.Reader, id)
		if err != nil {
			return nil, badRequest("集群不存在")
		}
		for _, t := range types {
			if c.Type == t {
				return c, nil
			}
		}
		return nil, badRequest("集群类型不支持该任务")
	}
	s.RegisterCustom("cluster_snapshot", cron.CustomType{
		Validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if _, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault"); err != nil {
				return nil, err
			}
			return cron.CustomPayload{Type: pl.Type, ClusterID: pl.ClusterID}, nil
		},
		Run: func(ctx context.Context, r *cron.Run) (string, error) {
			var pl cron.CustomPayload
			_ = r.Payload(&pl)
			c, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault")
			if err != nil {
				return "", err
			}
			if c.InitState != db.InitInitialized || c.MaintenanceMode {
				return "", cron.Skip("集群 %s 未初始化或处于维护态", c.Name)
			}
			return p.snapshotTask(ctx, s, r, []*db.Cluster{c}, "cluster.snapshot", c.ID, "scheduled")
		},
	})
	s.RegisterCustom("doctor", cron.CustomType{
		Validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			switch {
			case pl.ClusterID != "" && pl.NodeID == "":
				if _, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault"); err != nil {
					return nil, err
				}
			case pl.NodeID != "" && pl.ClusterID == "":
				if _, err := db.GetNode(ctx, s.DB.Reader, pl.NodeID); err != nil {
					return nil, badRequest("主机不存在")
				}
			default:
				return nil, badRequest("cluster_id 与 node_id 需且仅需指定一个")
			}
			return cron.CustomPayload{Type: pl.Type, ClusterID: pl.ClusterID, NodeID: pl.NodeID}, nil
		},
		Run: func(ctx context.Context, r *cron.Run) (string, error) {
			var pl cron.CustomPayload
			_ = r.Payload(&pl)
			if pl.NodeID != "" {
				res, err := p.Hosts.Test(ctx, audit.ActorCron, pl.NodeID)
				if err != nil {
					return "", err
				}
				for _, w := range res.Warnings {
					r.Logf("警告：%s", w)
				}
				return fmt.Sprintf("主机 %s 体检完成，%d 条警告", res.Node.Name, len(res.Warnings)), nil
			}
			c, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault")
			if err != nil {
				return "", err
			}
			rep, err := p.Drivers[c.Type].Doctor(ctx, c.ID)
			if err != nil {
				return "", err
			}
			fails, warns := 0, 0
			for _, ck := range rep.Checks {
				switch ck.Status {
				case "FAIL":
					fails++
				case "WARN":
					warns++
				}
				if ck.Status != "OK" {
					r.Logf("[%s] %s %s：%s", ck.Status, ck.Node, ck.Name, ck.Message)
				}
			}
			sum := fmt.Sprintf("集群 %s 体检：%d 项失败，%d 项警告", c.Name, fails, warns)
			if fails > 0 {
				return sum, errors.New("体检存在失败项")
			}
			return sum, nil
		},
	})
	s.RegisterCustom("nomad_job_export", cron.CustomType{
		Validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if _, err := clusterOf(ctx, pl.ClusterID, "nomad"); err != nil {
				return nil, err
			}
			if pl.Keep <= 0 {
				pl.Keep = DefaultExportRetention
			}
			if pl.Keep > 365 {
				return nil, badRequest("keep 不能超过 365")
			}
			if pl.Namespace == "" {
				pl.Namespace = "*"
			}
			return cron.CustomPayload{Type: pl.Type, ClusterID: pl.ClusterID, Namespace: pl.Namespace, Keep: pl.Keep}, nil
		},
		Run: func(ctx context.Context, r *cron.Run) (string, error) {
			var pl cron.CustomPayload
			_ = r.Payload(&pl)
			if p.Jobs == nil {
				return "", cron.Skip("Job 中心不可用")
			}
			dir := filepath.Join(p.DataDir, "exports", pl.ClusterID)
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return "", err
			}
			name := "jobs-" + time.Now().UTC().Format("20060102T150405Z") + ".zip"
			tmp := filepath.Join(dir, "."+name+".tmp")
			f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
			if err != nil {
				return "", err
			}
			err = p.Jobs.Export(ctx, audit.ActorCron, pl.ClusterID, jobs.ExportInput{Namespace: pl.Namespace}, f)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				_ = os.Remove(tmp)
				return "", err
			}
			if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
				return "", err
			}
			removed := rotateFiles(dir, "jobs-", pl.Keep)
			r.Logf("导出文件 %s，轮转删除 %d 份旧导出", name, removed)
			return "Job 定义已导出为 " + name, nil
		},
	})
	s.RegisterCustom("static_jwks_sync", cron.CustomType{
		Validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if _, err := db.GetIntegration(ctx, s.DB.Reader, pl.IntegrationID); err != nil {
				return nil, badRequest("联动配置不存在")
			}
			return cron.CustomPayload{Type: pl.Type, IntegrationID: pl.IntegrationID}, nil
		},
		Run: func(ctx context.Context, r *cron.Run) (string, error) {
			var pl cron.CustomPayload
			_ = r.Payload(&pl)
			if p.Integrations == nil {
				return "", cron.Skip("联动模块不可用")
			}
			if err := p.Integrations.SyncStaticKeys(ctx, pl.IntegrationID, r.Logf); err != nil {
				return "", err
			}
			return "静态 JWKS 公钥已同步", nil
		},
	})
	s.RegisterCustom("safekeep_backup", cron.CustomType{
		Validate: func(ctx context.Context, raw json.RawMessage) (any, error) {
			pl, err := decodePayload(raw)
			if err != nil {
				return nil, err
			}
			if pl.ClusterID != "" {
				if _, err := clusterOf(ctx, pl.ClusterID, "nomad", "vault"); err != nil {
					return nil, err
				}
			}
			if pl.TargetID != "" && p.ValidateBackupTarget != nil {
				if err := p.ValidateBackupTarget(ctx, pl.TargetID); err != nil {
					return nil, badRequest("备份目标不存在")
				}
			}
			if pl.Selection != nil {
				if pl.ClusterID != "" {
					return nil, badRequest("Raft 快照不接受迁移包数据选项")
				}
				if p.ValidateBackupSelection != nil {
					if err := p.ValidateBackupSelection(ctx, pl.Selection); err != nil {
						return nil, err
					}
				}
			}
			return cron.CustomPayload{Type: pl.Type, TargetID: pl.TargetID, ClusterID: pl.ClusterID, Selection: pl.Selection}, nil
		},
		Run: func(ctx context.Context, r *cron.Run) (string, error) {
			var pl cron.CustomPayload
			_ = r.Payload(&pl)
			if p.BackupTarget == nil {
				return "", cron.Skip("灾备服务不可用")
			}
			return p.BackupTarget(ctx, r, pl.TargetID, pl.ClusterID, pl.Selection)
		},
	})
}
