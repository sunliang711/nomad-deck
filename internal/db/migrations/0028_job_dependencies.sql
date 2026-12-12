-- Manual service-call edges between Nomad jobs within the same cluster.
CREATE TABLE job_dependencies (
    id               TEXT PRIMARY KEY,
    cluster_id       TEXT NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
    source_namespace TEXT NOT NULL,
    source_job_id    TEXT NOT NULL,
    target_namespace TEXT NOT NULL,
    target_job_id    TEXT NOT NULL,
    service_name     TEXT NOT NULL DEFAULT '',
    note             TEXT NOT NULL DEFAULT '',
    created_by       TEXT NOT NULL DEFAULT '',
    created_at       TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_job_dependencies_edge
    ON job_dependencies(cluster_id, source_namespace, source_job_id, target_namespace, target_job_id, service_name);

CREATE INDEX idx_job_dependencies_cluster
    ON job_dependencies(cluster_id);
