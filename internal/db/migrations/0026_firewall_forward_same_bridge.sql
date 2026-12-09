-- Add same-bridge container-to-container forwarding switch on FORWARD chain (defaults false on existing migrated hosts).
ALTER TABLE node_firewalls ADD COLUMN forward_allow_same_bridge INTEGER NOT NULL DEFAULT 0;
