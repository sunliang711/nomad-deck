-- Fingerprint of the Docker daemon configuration last applied to a host,
-- compared with the current effective configuration to detect pending changes.
ALTER TABLE nodes ADD COLUMN docker_applied_hash TEXT NOT NULL DEFAULT '';
