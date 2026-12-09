package nomad

import (
	"context"
	"fmt"
	"nomad-deck/internal/docker"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
)

// HostProxySyncPreview reports which services on a host need to be
// re-applied for its default outbound proxy to take effect.
type HostProxySyncPreview struct {
	// Docker is true when the host's Docker daemon configuration is pending.
	Docker bool `json:"docker"`
	// NomadCluster names the Nomad cluster whose client on this host follows
	// the host default outbound proxy ("" when none).
	NomadCluster          string `json:"nomad_cluster,omitempty"`
	RequiresSingleConfirm bool   `json:"requires_single_confirm"`
}

type hostProxyTargets struct {
	docker *dockerHost // nil when Docker needs no re-apply
	cl     *nomadCluster
	member *db.ClusterNode // nil when no Nomad client follows the host proxy
}

func (s *Service) hostProxySyncTargets(ctx context.Context, nodeID string) (*hostProxyTargets, error) {
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	out := &hostProxyTargets{}
	if s.dockerConfigState(ctx, d) == docker.ConfigPending {
		out.docker = d
	}
	m := d.member
	if d.cl != nil && m != nil && d.cl.InitState == db.InitInitialized && !d.cl.MaintenanceMode &&
		m.InstallState == "installed" && IsClient(m.Role) {
		if own := memberConfig(m).ArtifactProxy; own == nil || own.Mode == "" {
			out.cl, out.member = d.cl, m
		}
	}
	return out, nil
}

func (t *hostProxyTargets) requiresSingle() bool {
	return t.member != nil && t.cl.Mode == "single" && IsServer(t.member.Role)
}

// PreviewHostProxySync reports what SyncHostOutboundProxy would re-apply.
func (s *Service) PreviewHostProxySync(ctx context.Context, nodeID string) (*HostProxySyncPreview, error) {
	t, err := s.hostProxySyncTargets(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	p := &HostProxySyncPreview{Docker: t.docker != nil, RequiresSingleConfirm: t.requiresSingle()}
	if t.member != nil {
		p.NomadCluster = t.cl.Name
	}
	return p, nil
}

// SyncHostOutboundProxy re-applies the Docker daemon configuration and the
// Nomad client configuration of a host so a changed host default outbound
// proxy takes effect. Docker restarts the daemon; Nomad restarts the client.
func (s *Service) SyncHostOutboundProxy(ctx context.Context, actor audit.Actor, nodeID string, confirmSingle bool) ([]string, error) {
	t, err := s.hostProxySyncTargets(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if t.requiresSingle() && !confirmSingle {
		return nil, conflict("quorum_gate", "该主机是单机模式 Nomad 集群的唯一节点，同步 Artifact 代理会重启节点并短时中断调度与 API，请确认继续")
	}
	if t.docker != nil {
		if _, _, err := s.pullProxyURL(ctx, t.docker); err != nil {
			return nil, err
		}
	}
	if t.member != nil {
		if err := s.validateArtifactTargets(ctx, t.cl, []*db.ClusterNode{t.member}); err != nil {
			return nil, err
		}
	}
	var taskIDs []string
	if t.docker != nil {
		task, err := s.UpdateDockerConfig(ctx, actor, nodeID, docker.ConfigInput{Config: t.docker.host})
		if err != nil {
			return nil, fmt.Errorf("同步 Docker 配置：%w", err)
		}
		if task != nil {
			taskIDs = append(taskIDs, task.ID)
		}
	}
	if t.member != nil {
		task, err := s.submitArtifactProxyRollout(ctx, actor, t.cl, []*db.ClusterNode{t.member}, confirmSingle)
		if err != nil {
			return taskIDs, fmt.Errorf("同步 Nomad Artifact 代理：%w", err)
		}
		taskIDs = append(taskIDs, task.ID)
	}
	return taskIDs, nil
}
