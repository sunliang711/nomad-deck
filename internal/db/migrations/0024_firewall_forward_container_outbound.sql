-- Preserve existing host firewall policy on upgrade; new configs default to true in application code.
ALTER TABLE node_firewalls ADD COLUMN forward_allow_container_outbound INTEGER NOT NULL DEFAULT 0;
