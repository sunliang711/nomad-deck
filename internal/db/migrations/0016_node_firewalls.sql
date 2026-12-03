-- Per-host domain/IP whitelist firewall managed by NomadDeck control plane.
CREATE TABLE node_firewalls (
    node_id                TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    input_enabled          INTEGER NOT NULL DEFAULT 0,
    forward_enabled        INTEGER NOT NULL DEFAULT 0,
    backend                TEXT NOT NULL DEFAULT 'auto',
    active_backend         TEXT NOT NULL DEFAULT '',
    ipv6_mode              TEXT NOT NULL DEFAULT 'on',
    icmpv6_accept_ra       INTEGER NOT NULL DEFAULT 1,
    icmpv6_accept_mld      INTEGER NOT NULL DEFAULT 1,
    icmpv6_accept_echo     INTEGER NOT NULL DEFAULT 0,
    icmpv6_accept_redirect INTEGER NOT NULL DEFAULT 0,
    rules_json             TEXT NOT NULL DEFAULT '[]',
    resolve_cache_json     TEXT NOT NULL DEFAULT '{}',
    applied_snapshot_json  TEXT NOT NULL DEFAULT '{}',
    applied_fingerprint    TEXT NOT NULL DEFAULT '',
    last_status            TEXT NOT NULL DEFAULT 'disabled',
    last_error             TEXT NOT NULL DEFAULT '',
    conflict_details_json  TEXT NOT NULL DEFAULT '[]',
    last_sync_at           TEXT,
    last_applied_at        TEXT,
    updated_at             TEXT NOT NULL
);
