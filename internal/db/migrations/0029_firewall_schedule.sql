-- Per-chain 24-hour schedule slots and timezone settings for node firewalls.
ALTER TABLE node_firewalls ADD COLUMN schedule_json TEXT NOT NULL DEFAULT '{}';
