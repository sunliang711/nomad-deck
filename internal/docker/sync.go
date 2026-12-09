package docker

// Docker configuration sync states of a host.
const (
	ConfigSynced  = "synced"  // the last applied configuration matches the effective one
	ConfigPending = "pending" // the effective configuration changed since it was applied
	ConfigUnknown = "unknown" // applied before fingerprints were recorded
)

// HostState is one client of a cluster in the cluster Docker summary.
type HostState struct {
	NodeID      string `json:"node_id"`
	Node        string `json:"node"`
	Mode        string `json:"mode"`
	Version     string `json:"version"`
	ConfigState string `json:"config_state"`
}

// BatchInstallInput installs Docker on several hosts.
type BatchInstallInput struct {
	NodeIDs  []string `json:"node_ids"`
	Version  string   `json:"version"`
	UseProxy *bool    `json:"use_proxy"`
}

// BatchInstallResult is the outcome of one host of a batch install.
type BatchInstallResult struct {
	NodeID string `json:"node_id"`
	TaskID string `json:"task_id,omitempty"`
	Error  string `json:"error,omitempty"`
}
