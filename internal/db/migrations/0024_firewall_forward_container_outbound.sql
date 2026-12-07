-- Allow container bridge outbound traffic by default when FORWARD firewall is enabled.
ALTER TABLE node_firewalls ADD COLUMN forward_allow_container_outbound INTEGER NOT NULL DEFAULT 1;
