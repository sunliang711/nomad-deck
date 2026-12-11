package jobs

import (
	"context"
	"strings"

	"nomad-deck/internal/consul"
	"nomad-deck/internal/db"
	"nomad-deck/internal/integration"
)

// NewConsulInspector builds the Service.ConsulInspector callback that inspects
// any active Nomad-Consul integration, co-located Consul hosts, and Connect Intentions.
func NewConsulInspector(d *db.DB, ints *integration.Service, csl *consul.Service) func(ctx context.Context, clusterID string) (*ConsulIntegrationRef, map[string]bool) {
	return func(ctx context.Context, clusterID string) (*ConsulIntegrationRef, map[string]bool) {
		if ints == nil || csl == nil {
			return nil, nil
		}
		is, err := ints.List(ctx)
		if err != nil {
			return nil, nil
		}
		for _, i := range is {
			if i.SourceClusterID != clusterID || i.Type != integration.TypeNomadConsul {
				continue
			}
			ref := &ConsulIntegrationRef{
				ID:                i.ID,
				Name:              i.Name,
				Status:            i.Status,
				NomadSideEnabled:  i.NomadSideEnabled,
				TargetClusterID:   i.TargetClusterID,
				TargetClusterName: i.TargetCluster,
				ColocatedHostIDs:  map[string]bool{},
			}
			if d != nil {
				if dst, err := db.GetCluster(ctx, d.Reader, i.TargetClusterID); err == nil && dst != nil {
					ref.ConsulTLSEnabled = dst.TLSEnabled
					ref.ConnectEnabled = consul.ParseSettings(dst.ConfigJSON).ConnectEnabled()
				}
				if members, err := db.ListClusterNodes(ctx, d.Reader, i.TargetClusterID); err == nil {
					for _, m := range members {
						if m.InstallState == "installed" {
							ref.ColocatedHostIDs[m.NodeID] = true
						}
					}
				}
			}
			intents := map[string]bool{}
			if cc, err := csl.AdminClient(ctx, i.TargetClusterID); err == nil {
				if list, err := cc.ListIntentions(ctx); err == nil {
					ref.IntentionsQueried = true
					for _, it := range list {
						act := strings.ToLower(strings.TrimSpace(it.Action))
						if act == "" {
							act = "allow"
						}
						intents[it.SourceName+"->"+it.DestinationName+":"+act] = true
					}
				}
			}
			return ref, intents
		}
		return nil, nil
	}
}
