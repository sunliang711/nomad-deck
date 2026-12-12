package integration

import (
	"context"
	"fmt"
	"time"

	"nomad-deck/internal/db"
)

// extraFiles returns the Nomad-side fragments across all active integrations
// (e.g. Vault 60-vault.hcl and Consul 65-consul.hcl) for one member.
func (s *Service) extraFiles(ctx context.Context, c *db.Cluster, m *db.ClusterNode, gen int) (map[string]string, error) {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, c.ID)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, i := range is {
		if i.SourceClusterID != c.ID || !i.NomadSideEnabled {
			continue
		}
		l, err := s.load(ctx, i.ID)
		if err != nil {
			return nil, err
		}
		if err := s.kind(i.Type).nomadFiles(ctx, l, m, gen, out); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// onNomadCA pushes the source cluster's CA bundle to the jwks_ca_pem / JWKSCACert
// of every applied integration it feeds.
func (s *Service) onNomadCA(ctx context.Context, clusterID string, log func(string, ...any)) error {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, i := range is {
		if i.SourceClusterID != clusterID || i.Status == "draft" {
			continue
		}
		l, err := s.load(ctx, i.ID)
		if err != nil {
			return err
		}
		if err := s.kind(i.Type).pushNomadCA(ctx, l, log); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) waitTask(ctx context.Context, id string) error {
	for {
		t, err := db.GetTask(ctx, s.DB.Reader, id)
		if err != nil {
			return err
		}
		switch t.Status {
		case db.TaskPending, db.TaskRunning:
		case db.TaskSuccess:
			return nil
		default:
			return fmt.Errorf("任务 %s 结束状态 %s：%s", id, t.Status, t.ErrorMessage)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

func (s *Service) markNomadSHA(ctx context.Context, id string) error {
	l, err := s.load(ctx, id)
	if err != nil {
		return err
	}
	sha, err := s.kind(l.Type).nomadSHA(ctx, l)
	if err != nil {
		return err
	}
	l.NomadConfigSHA256 = sha
	return db.UpdateIntegrationState(ctx, s.DB.Writer, l.Integration, s.DB.Now())
}
