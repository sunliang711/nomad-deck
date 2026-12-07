-- Intra-cluster address of a member: the host Nomad advertises for RPC and
-- Serf and Vault uses for cluster_addr. Empty means the member uses its
-- advertise address (the address the control plane reaches it on).
ALTER TABLE cluster_nodes ADD COLUMN internal_addr TEXT NOT NULL DEFAULT '';
