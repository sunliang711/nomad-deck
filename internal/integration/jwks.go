package integration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"nomad-deck/internal/db"
)

// fetchJWKS reads the Nomad JWKS document through the control plane's
// trust in the Nomad CA.
func (s *Service) fetchJWKS(ctx context.Context, l *loaded, jwksURL string) ([]byte, error) {
	ms, err := db.ListClusterNodes(ctx, s.DB.Reader, l.src.ID)
	if err != nil || len(ms) == 0 {
		return nil, errors.New("Nomad 集群没有成员")
	}
	c, err := s.Nomad.AnonClient(ctx, l.src.ID, ms[0])
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, jwksURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if _, err := JWKSToPEM(body); err != nil {
		return nil, err
	}
	return body, nil
}

func (s *Service) resolveStaticPubKeys(ctx context.Context, l *loaded, jwksURL string) ([]string, error) {
	doc, err := s.fetchJWKS(ctx, l, jwksURL)
	if err != nil {
		return nil, err
	}
	keys, err := JWKSToPEM(doc)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	known := map[string]bool{}
	var merged []StaticKey
	for _, k := range sortedKeys(keys) {
		merged = append(merged, StaticKey{KeyID: k, PEM: keys[k], LastSeen: now})
		known[k] = true
	}
	ttl, _ := time.ParseDuration(l.cfg.IdentityTTL)
	for _, old := range l.cfg.StaticKeys {
		seen, _ := time.Parse(time.RFC3339, old.LastSeen)
		if !known[old.KeyID] && time.Since(seen) < ttl+time.Hour {
			merged = append(merged, old) // retiring key: keep until its tokens expire
		}
	}
	pems := make([]string, 0, len(merged))
	for _, k := range merged {
		pems = append(pems, k.PEM)
	}
	l.cfg.StaticKeys = merged
	b, _ := json.Marshal(l.cfg)
	l.ConfigJSON = string(b)
	if err := db.UpdateIntegrationConfig(ctx, s.DB.Writer, l.Integration, s.DB.Now()); err != nil {
		return nil, err
	}
	return pems, nil
}
