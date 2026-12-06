-- Per-host default outbound HTTP(S) proxy inherited by package managers,
-- Docker image pulls, and Nomad task artifact downloads unless overridden.
ALTER TABLE nodes ADD COLUMN outbound_proxy_json TEXT NOT NULL DEFAULT '{}';
