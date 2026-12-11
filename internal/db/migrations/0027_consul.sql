-- Consul cluster DNS token and per-node agent ACL tokens, plus Nomad-Consul
-- integration uniqueness constraint.
CREATE TABLE consul_cluster_secrets (
    cluster_id          TEXT PRIMARY KEY REFERENCES clusters(id) ON DELETE CASCADE,
    dns_token_accessor  TEXT NOT NULL DEFAULT '',
    dns_token_encrypted TEXT NOT NULL DEFAULT '',
    updated_at          TEXT NOT NULL
);

CREATE TABLE consul_node_tokens (
    cluster_id      TEXT NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
    node_id         TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    accessor_id     TEXT NOT NULL DEFAULT '',
    token_encrypted TEXT NOT NULL DEFAULT '',
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (cluster_id, node_id)
);

CREATE UNIQUE INDEX idx_integrations_nomad_consul_source
    ON cluster_integrations(source_cluster_id)
    WHERE integration_type = 'nomad_consul';
