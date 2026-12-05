package nomad

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
)

// Docker configuration sync states of a host.
const (
	DockerConfigSynced  = "synced"  // the last applied configuration matches the effective one
	DockerConfigPending = "pending" // the effective configuration changed since it was applied
	DockerConfigUnknown = "unknown" // applied before fingerprints were recorded
)

// dockerFingerprint fingerprints what NomadDeck would write to a host for
// its current effective configuration (daemon.json for managed hosts, the
// proxy drop-in for external hosts; data-root excluded).
func (s *Service) dockerFingerprint(ctx context.Context, d *dockerHost, mode string) (string, error) {
	eff := d.effective()
	proxyURL, extra, err := s.pullProxyURL(ctx, d, eff.PullProxy)
	if err != nil {
		return "", err
	}
	noProxy := s.noProxyList(ctx, d, extra)
	var body []byte
	if mode == "external" {
		body = []byte(RenderProxyDropIn(proxyURL, noProxy))
	} else {
		if body, err = RenderDaemonJSON(eff, proxyURL, noProxy, false); err != nil {
			return "", err
		}
	}
	h := sha256.Sum256(body)
	return hex.EncodeToString(h[:]), nil
}

// recordDockerApplied stores the fingerprint after a successful apply.
func (s *Service) recordDockerApplied(ctx context.Context, d *dockerHost, mode string) {
	fp, err := s.dockerFingerprint(ctx, d, mode)
	if err != nil {
		return
	}
	d.node.DockerAppliedHash = fp
	_ = db.SetNodeDockerApplied(ctx, s.DB.Writer, d.node.ID, fp)
}

// dockerConfigState compares the applied fingerprint with the current
// effective configuration ("" for hosts without Docker).
func (s *Service) dockerConfigState(ctx context.Context, d *dockerHost) string {
	mode := d.node.DockerMode
	if mode != "managed" && mode != "external" {
		return ""
	}
	if d.node.DockerAppliedHash == "" {
		return DockerConfigUnknown
	}
	fp, err := s.dockerFingerprint(ctx, d, mode)
	if err != nil {
		return DockerConfigUnknown
	}
	if fp == d.node.DockerAppliedHash {
		return DockerConfigSynced
	}
	return DockerConfigPending
}

// DockerHostState is one client of a cluster in the cluster Docker summary.
type DockerHostState struct {
	NodeID      string `json:"node_id"`
	Node        string `json:"node"`
	Mode        string `json:"mode"`
	Version     string `json:"version"`
	ConfigState string `json:"config_state"`
}

// ClusterDockerStatus lists the Docker state of a cluster's clients.
func (s *Service) ClusterDockerStatus(ctx context.Context, clusterID string) ([]DockerHostState, error) {
	if _, err := s.loadCluster(ctx, s.DB.Reader, clusterID); err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	out := []DockerHostState{}
	for _, m := range clients(members) {
		d, err := s.loadDockerHost(ctx, m.NodeID)
		if err != nil {
			return nil, err
		}
		mode := d.node.DockerMode
		if mode == "" {
			mode = "absent"
		}
		out = append(out, DockerHostState{NodeID: d.node.ID, Node: d.node.Name, Mode: mode, Version: d.node.DockerVersion,
			ConfigState: s.dockerConfigState(ctx, d)})
	}
	return out, nil
}

// ApplyClusterDockerInput selects the hosts of a cluster-wide apply.
type ApplyClusterDockerInput struct {
	// All re-applies every Docker host; otherwise only pending and unknown hosts.
	All bool `json:"all"`
	// Drain moves the workloads of each Nomad client away before Docker
	// restarts (the Nomad Docker driver restarts tasks when the daemon
	// connection drops) and restores scheduling afterwards.
	Drain bool `json:"drain"`
}

// ApplyClusterDockerConfig rewrites the Docker configuration of a cluster's
// Docker hosts one at a time (each waits for Docker and the Nomad Docker
// driver to be healthy before the next), stopping at the first failure.
func (s *Service) ApplyClusterDockerConfig(ctx context.Context, actor audit.Actor, clusterID string, in ApplyClusterDockerInput) (*db.OperationTask, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	states, err := s.ClusterDockerStatus(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	locks := []ops.LockReq{{Key: ops.ClusterLock(clusterID), Mode: ops.Shared}}
	var targets []string
	for _, st := range states {
		if st.Mode != "managed" && st.Mode != "external" {
			continue
		}
		if !in.All && st.ConfigState == DockerConfigSynced {
			continue
		}
		targets = append(targets, st.NodeID)
		locks = append(locks, ops.LockReq{Key: ops.HostLock(st.NodeID, "docker"), Mode: ops.Exclusive})
	}
	if len(targets) == 0 {
		return nil, conflict("nothing_to_apply", "所有 Docker 主机的配置均已是最新")
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{Action: "docker.cluster_config", TargetType: "cluster", TargetID: clusterID, Locks: locks,
		TriggeredBy: actor.Name, Params: map[string]any{"nodes": len(targets), "all": in.All, "drain": in.Drain},
		Run: func(ctx context.Context, t *ops.Task) error {
			for _, id := range targets {
				d, err := s.loadDockerHost(ctx, id)
				if err != nil {
					return err
				}
				if err := func() (err error) {
					nc, err := s.dockerRemote().Open(ctx, t, id, "下发 Docker 守护进程配置到")
					if err != nil {
						return err
					}
					defer func() { nc.Done(ctx, err) }()
					canDrain := d.member != nil && IsClient(d.member.Role) && d.cl != nil && d.cl.InitState == db.InitInitialized
					var allocs []string
					if in.Drain && canDrain {
						if allocs, err = s.clientAllocs(ctx, d); err != nil {
							return err
						}
						if err = s.drainClient(ctx, d.cl, d.member, nc.Step.Logf); err != nil {
							return err
						}
					} else {
						nc.Step.Logf("未疏散：Docker 重启时 Nomad 会原地重启该主机上的容器任务")
					}
					if _, err = s.writeDaemonConfig(ctx, nc, d, d.node.DockerMode, false); err != nil {
						return err
					}
					if err = s.waitDockerDriver(ctx, d, nc.Step.Logf); err != nil {
						return err
					}
					if in.Drain && canDrain {
						if err = s.undrain(ctx, d.cl, d.member); err != nil {
							return err
						}
						nc.Step.Logf("已恢复调度")
						return s.waitAllocsHealthy(ctx, d, allocs, true, nc.Step.Logf)
					}
					return nil
				}(); err != nil {
					return fmt.Errorf("%s：%w", d.node.Name, err)
				}
			}
			return nil
		}})
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "docker.cluster_config", ResourceType: "cluster", ResourceID: clusterID,
		ResourceName: cl.Name, OperationTaskID: task.ID, Summary: map[string]any{"nodes": len(targets), "all": in.All, "drain": in.Drain}})
	return task, nil
}

// BatchInstallInput installs Docker on several hosts.
type BatchInstallInput struct {
	NodeIDs  []string `json:"node_ids"`
	Version  string   `json:"version"`
	UseProxy *bool    `json:"use_proxy"`
}

// BatchInstallResult is the outcome of one host of a batch install.
type BatchInstallResult struct {
	NodeID string `json:"node_id"`
	TaskID string `json:"task_id,omitempty"`
	Error  string `json:"error,omitempty"`
}

// InstallDockerBatch submits one install task per host (each host has its
// own lock, so they run in parallel) and reports per-host results.
func (s *Service) InstallDockerBatch(ctx context.Context, actor audit.Actor, in BatchInstallInput) ([]BatchInstallResult, error) {
	if len(in.NodeIDs) == 0 {
		return nil, badRequest("请至少选择一台主机")
	}
	seen := map[string]bool{}
	out := []BatchInstallResult{}
	for _, id := range in.NodeIDs {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		r := BatchInstallResult{NodeID: id}
		t, err := s.InstallDocker(ctx, actor, id, DockerInstallInput{Version: in.Version, UseProxy: in.UseProxy}, false)
		if err != nil {
			r.Error = err.Error()
		} else if t != nil {
			r.TaskID = t.ID
		}
		out = append(out, r)
	}
	return out, nil
}

// resolveDockerVersion turns "latest" into the newest version in the
// verified official repository index for the host.
func (s *Service) resolveDockerVersion(ctx context.Context, step *ops.Step, hc *cluster.HTTPClient, n *db.Node, version string) (string, error) {
	if version != "" && version != "latest" {
		return version, nil
	}
	target, err := dockerTarget(n)
	if err != nil {
		return "", err
	}
	defer step.Interruptible()()
	index, err := s.Releases.Docker(ctx).Index(ctx, hc.Client, target, step.Log())
	if err != nil {
		return "", err
	}
	versions := index.EngineVersions()
	if len(versions) == 0 {
		return "", badRequest("Docker 官方仓库中没有适用于该主机的版本")
	}
	step.Logf("最新 Docker 版本：%s", versions[0])
	return versions[0], nil
}

// dockerInstallUsesProxy is the download choice for automatic installs
// during Nomad deploys and joins.
func (s *Service) dockerInstallUsesProxy(ctx context.Context) bool {
	return s.Proxy.UseByDefault(ctx, netx.SettingUseForDockerInstall)
}
