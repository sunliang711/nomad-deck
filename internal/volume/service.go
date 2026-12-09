// Package volume exports and imports Docker volumes and Nomad host volumes as
// encrypted archives, and browses node file systems for volume paths.
// Nomad-specific lookups (cluster membership, host volume configuration,
// allocations using a volume) are delegated to the nomad package.
package volume

import (
	"context"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/ops"
)

var (
	badRequest = cluster.BadRequest
	conflict   = cluster.Conflict
)

// Service runs volume transfers.
type Service struct {
	Audit *audit.Recorder
	Ops   *ops.Engine
	Nomad *nomad.Service

	volTickets ticketStore
}

// Remote connects to managed nodes.
func (s *Service) Remote() *cluster.Remote { return s.Nomad.Remote() }

// ResolveClusterNodeHostVolumes returns the host volumes configured for a
// Nomad cluster member.
func (s *Service) ResolveClusterNodeHostVolumes(ctx context.Context, clusterID, nodeID string) (*nomad.Cluster, *db.ClusterNode, nomad.MemberConfig, []nomad.HostVolume, map[string]bool, error) {
	return s.Nomad.ResolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
}

// NodeHostVolumeAllocs lists the allocations using each host volume of a
// cluster member.
func (s *Service) NodeHostVolumeAllocs(ctx context.Context, cl *nomad.Cluster, mc nomad.MemberConfig) (map[string][]nomad.HostVolumeAllocRef, bool, string) {
	return s.Nomad.NodeHostVolumeAllocs(ctx, cl, mc)
}

type dockerHost struct{ node *db.Node }

func (s *Service) loadDockerHost(ctx context.Context, nodeID string) (*dockerHost, error) {
	n, err := s.Nomad.DockerHostNode(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	return &dockerHost{node: n}, nil
}
