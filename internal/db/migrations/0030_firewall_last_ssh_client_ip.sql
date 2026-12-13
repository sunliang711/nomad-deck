-- Last SSH source address of the control plane as observed on the host, used to tell scheduled SSH blocks from real outages.
ALTER TABLE node_firewalls ADD COLUMN last_ssh_client_ip TEXT NOT NULL DEFAULT '';
