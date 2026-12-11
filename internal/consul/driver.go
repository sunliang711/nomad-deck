package consul

import (
	"context"

	"nomad-deck/internal/cluster"
)

type driver struct{ *Service }

// Driver returns the Consul implementation of the generic cluster.Driver contract.
func (s *Service) Driver() cluster.Driver { return driver{s} }

func (d driver) Status(ctx context.Context, clusterID string) (any, error) {
	rep, err := d.StatusDetail(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	return rep, nil
}

func (d driver) ListSnapshots(ctx context.Context, clusterID string) (any, error) {
	snaps, err := d.Service.ListSnapshots(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	return snaps, nil
}
