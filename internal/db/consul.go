package db

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// ConsulClusterSecret stores the Consul cluster's DNS ACL token.
type ConsulClusterSecret struct {
	ClusterID         string
	DNSTokenAccessor  string
	DNSTokenEncrypted string
	UpdatedAt         time.Time
}

// ConsulNodeToken stores a Consul member's per-node ACL agent token.
type ConsulNodeToken struct {
	ClusterID      string
	NodeID         string
	AccessorID     string
	TokenEncrypted string
	UpdatedAt      time.Time
}

// ConsulDNSTokenAAD binds a Consul cluster DNS token to its cluster row.
func ConsulDNSTokenAAD(clusterID string) string {
	return "consul_cluster_secrets.dns_token_encrypted:" + clusterID
}

// ConsulNodeTokenAAD binds a Consul node agent token to its cluster and node.
func ConsulNodeTokenAAD(clusterID, nodeID string) string {
	return "consul_node_tokens.token_encrypted:" + clusterID + ":" + nodeID
}

// IntegrationConsulServerTokenAAD binds a Nomad-Consul integration's server token.
func IntegrationConsulServerTokenAAD(integrationID string) string {
	return "cluster_integrations.config_json.consul_server_token_encrypted:" + integrationID
}

// IntegrationConsulClientTokenAAD binds a Nomad-Consul integration's client token.
func IntegrationConsulClientTokenAAD(integrationID string) string {
	return "cluster_integrations.config_json.consul_client_token_encrypted:" + integrationID
}

func init() {
	EncryptedFields = append(EncryptedFields,
		EncryptedField{
			Name:  "consul_cluster_secrets.dns_token_encrypted",
			Query: `SELECT cluster_id, dns_token_encrypted FROM consul_cluster_secrets WHERE dns_token_encrypted != ''`,
		},
		EncryptedField{
			Name:  "consul_node_tokens.token_encrypted",
			Query: `SELECT cluster_id || ':' || node_id, token_encrypted FROM consul_node_tokens WHERE token_encrypted != ''`,
		},
		EncryptedField{
			Name: "cluster_integrations.config_json.consul_server_token_encrypted",
			Query: `SELECT id, json_extract(config_json, '$.consul_server_token_encrypted') FROM cluster_integrations
				WHERE COALESCE(json_extract(config_json, '$.consul_server_token_encrypted'), '') != ''`,
		},
		EncryptedField{
			Name: "cluster_integrations.config_json.consul_client_token_encrypted",
			Query: `SELECT id, json_extract(config_json, '$.consul_client_token_encrypted') FROM cluster_integrations
				WHERE COALESCE(json_extract(config_json, '$.consul_client_token_encrypted'), '') != ''`,
		},
	)
}

// UpsertConsulClusterSecret inserts or updates a Consul cluster's DNS token record.
func UpsertConsulClusterSecret(ctx context.Context, q Querier, s *ConsulClusterSecret) error {
	_, err := q.ExecContext(ctx, `INSERT INTO consul_cluster_secrets (cluster_id, dns_token_accessor, dns_token_encrypted, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(cluster_id) DO UPDATE SET
			dns_token_accessor = excluded.dns_token_accessor,
			dns_token_encrypted = excluded.dns_token_encrypted,
			updated_at = excluded.updated_at`,
		s.ClusterID, s.DNSTokenAccessor, s.DNSTokenEncrypted, FormatTime(s.UpdatedAt))
	return err
}

// GetConsulClusterSecret loads a Consul cluster's DNS token record.
func GetConsulClusterSecret(ctx context.Context, q Querier, clusterID string) (*ConsulClusterSecret, error) {
	var s ConsulClusterSecret
	var updated string
	err := q.QueryRowContext(ctx, `SELECT cluster_id, dns_token_accessor, dns_token_encrypted, updated_at
		FROM consul_cluster_secrets WHERE cluster_id = ?`, clusterID).
		Scan(&s.ClusterID, &s.DNSTokenAccessor, &s.DNSTokenEncrypted, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	s.UpdatedAt = ParseTime(updated)
	return &s, nil
}

// UpsertConsulNodeToken inserts or updates a Consul member's agent ACL token.
func UpsertConsulNodeToken(ctx context.Context, q Querier, t *ConsulNodeToken) error {
	_, err := q.ExecContext(ctx, `INSERT INTO consul_node_tokens (cluster_id, node_id, accessor_id, token_encrypted, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(cluster_id, node_id) DO UPDATE SET
			accessor_id = excluded.accessor_id,
			token_encrypted = excluded.token_encrypted,
			updated_at = excluded.updated_at`,
		t.ClusterID, t.NodeID, t.AccessorID, t.TokenEncrypted, FormatTime(t.UpdatedAt))
	return err
}

// GetConsulNodeToken loads one Consul member's agent ACL token.
func GetConsulNodeToken(ctx context.Context, q Querier, clusterID, nodeID string) (*ConsulNodeToken, error) {
	var t ConsulNodeToken
	var updated string
	err := q.QueryRowContext(ctx, `SELECT cluster_id, node_id, accessor_id, token_encrypted, updated_at
		FROM consul_node_tokens WHERE cluster_id = ? AND node_id = ?`, clusterID, nodeID).
		Scan(&t.ClusterID, &t.NodeID, &t.AccessorID, &t.TokenEncrypted, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	t.UpdatedAt = ParseTime(updated)
	return &t, nil
}

// ListConsulNodeTokens lists all node agent tokens of a Consul cluster.
func ListConsulNodeTokens(ctx context.Context, q Querier, clusterID string) ([]*ConsulNodeToken, error) {
	rows, err := q.QueryContext(ctx, `SELECT cluster_id, node_id, accessor_id, token_encrypted, updated_at
		FROM consul_node_tokens WHERE cluster_id = ? ORDER BY node_id`, clusterID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*ConsulNodeToken
	for rows.Next() {
		var t ConsulNodeToken
		var updated string
		if err := rows.Scan(&t.ClusterID, &t.NodeID, &t.AccessorID, &t.TokenEncrypted, &updated); err != nil {
			return nil, err
		}
		t.UpdatedAt = ParseTime(updated)
		out = append(out, &t)
	}
	return out, rows.Err()
}

// DeleteConsulNodeToken removes a Consul member's agent ACL token record.
func DeleteConsulNodeToken(ctx context.Context, q Querier, clusterID, nodeID string) error {
	_, err := q.ExecContext(ctx, `DELETE FROM consul_node_tokens WHERE cluster_id = ? AND node_id = ?`, clusterID, nodeID)
	return err
}
