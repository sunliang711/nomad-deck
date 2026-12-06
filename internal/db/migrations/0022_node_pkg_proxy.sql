-- Per-host package manager (apt-get / dnf) proxy. Empty inherits the host
-- default outbound proxy.
ALTER TABLE nodes ADD COLUMN pkg_proxy_json TEXT NOT NULL DEFAULT '{}';
