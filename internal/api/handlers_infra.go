package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/sshx"
)

func (a *API) actor(r *http.Request) audit.Actor {
	return principalFrom(r.Context()).Actor(clientIPFrom(r.Context()))
}

// ---- SSH keys ----

type sshKeyView struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Algorithm   string `json:"algorithm"`
	PublicKey   string `json:"public_key"`
	Fingerprint string `json:"fingerprint"`
	IsDefault   bool   `json:"is_default"`
	CreatedAt   any    `json:"created_at"`
	SetupCmd    string `json:"setup_command"`
}

func sshKeyOf(k *db.SSHKey) sshKeyView {
	cmd := `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && ` +
		`(grep -qxF ` + sshx.Quote(k.PublicKey) + ` ~/.ssh/authorized_keys || echo ` + sshx.Quote(k.PublicKey) + ` >> ~/.ssh/authorized_keys)`
	return sshKeyView{ID: k.ID, Name: k.Name, Algorithm: k.Algorithm, PublicKey: k.PublicKey, Fingerprint: k.Fingerprint,
		IsDefault: k.IsDefault, CreatedAt: fmtTime(k.CreatedAt), SetupCmd: cmd}
}

func (a *API) listSSHKeys(w http.ResponseWriter, r *http.Request) {
	keys, err := db.ListSSHKeys(r.Context(), a.DB.Reader)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	out := make([]sshKeyView, 0, len(keys))
	for _, k := range keys {
		out = append(out, sshKeyOf(k))
	}
	writeJSON(w, http.StatusOK, map[string]any{"ssh_keys": out})
}

func (a *API) importSSHKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name       string `json:"name"`
		PrivateKey string `json:"private_key"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	k, err := a.Hosts.ImportKey(r.Context(), a.actor(r), req.Name, req.PrivateKey)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ssh_key": sshKeyOf(k)})
}

func (a *API) generateSSHKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	k, err := a.Hosts.GenerateKey(r.Context(), a.actor(r), req.Name)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ssh_key": sshKeyOf(k)})
}

func (a *API) setDefaultSSHKey(w http.ResponseWriter, r *http.Request) {
	if err := a.Hosts.SetDefaultKey(r.Context(), a.actor(r), chi.URLParam(r, "id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) deleteSSHKey(w http.ResponseWriter, r *http.Request) {
	if err := a.Hosts.DeleteKey(r.Context(), a.actor(r), chi.URLParam(r, "id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- Nodes ----

type nodeView struct {
	ID                   string                `json:"id"`
	Name                 string                `json:"name"`
	Host                 string                `json:"host"`
	SSHPort              int                   `json:"ssh_port"`
	SSHUser              string                `json:"ssh_user"`
	SSHKeyID             string                `json:"ssh_key_id"`
	UseSudo              bool                  `json:"use_sudo"`
	SudoReady            bool                  `json:"sudo_ready"`
	SELinuxMode          string                `json:"selinux_mode"`
	SwapEnabled          bool                  `json:"swap_enabled"`
	OSFamily             string                `json:"os_family"`
	OSCodename           string                `json:"os_codename"`
	PackageManager       string                `json:"package_manager"`
	DockerMode           string                `json:"docker_mode"`
	DockerStatus         string                `json:"docker_status"`
	DockerVersion        string                `json:"docker_version"`
	MachineID            string                `json:"machine_id"`
	AddressAliases       []string              `json:"address_aliases"`
	TimeSync             string                `json:"time_sync"`
	ClockSkewMS          int64                 `json:"clock_skew_ms"`
	HostKeyFingerprint   string                `json:"host_key_fingerprint"`
	OSInfo               string                `json:"os_info"`
	Arch                 string                `json:"arch"`
	CPUCores             int                   `json:"cpu_cores"`
	CPUPercent           float64               `json:"cpu_percent"`
	MemTotalBytes        int64                 `json:"mem_total_bytes"`
	MemUsedBytes         int64                 `json:"mem_used_bytes"`
	MemPercent           float64               `json:"mem_percent"`
	DiskMount            string                `json:"disk_mount"`
	DiskDefaultPath      string                `json:"disk_default_path"`
	DiskTotalBytes       int64                 `json:"disk_total_bytes"`
	DiskUsedBytes        int64                 `json:"disk_used_bytes"`
	DiskAvailBytes       int64                 `json:"disk_avail_bytes"`
	DiskPercent          float64               `json:"disk_percent"`
	DiskMounts           []sshx.DiskMount      `json:"disk_mounts"`
	IsControlPlaneHost   bool                  `json:"is_control_plane_host"`
	ControlPlaneInDocker bool                  `json:"control_plane_in_docker"`
	Status               string                `json:"status"`
	LastError            string                `json:"last_error,omitempty"`
	LastCheckedAt        any                   `json:"last_checked_at"`
	Labels               map[string]string     `json:"labels"`
	Notes                string                `json:"notes"`
	OutboundProxy        *netx.ScopedProxyView `json:"outbound_proxy,omitempty"`
	CreatedAt            any                   `json:"created_at"`
	UpdatedAt            any                   `json:"updated_at"`
}

func (a *API) defaultDiskPath(ctx context.Context) string {
	if a == nil || a.DB == nil || a.DB.Reader == nil {
		return "/"
	}
	var p string
	if err := db.GetSettingJSON(ctx, a.DB.Reader, "node.disk_default_path", &p); err == nil && strings.TrimSpace(p) != "" {
		return strings.TrimSpace(p)
	}
	return "/"
}

func (a *API) nodeOf(ctx context.Context, n *db.Node) nodeView {
	return a.nodeOfWithDiskPath(n, a.defaultDiskPath(ctx))
}

func (a *API) nodeOfWithDiskPath(n *db.Node, defaultDiskPath string) nodeView {
	if strings.TrimSpace(defaultDiskPath) == "" {
		defaultDiskPath = "/"
	}
	var mounts []sshx.DiskMount
	if n.DiskMountsJSON != "" {
		_ = json.Unmarshal([]byte(n.DiskMountsJSON), &mounts)
	}
	if mounts == nil {
		mounts = []sshx.DiskMount{}
	}
	diskMount, diskTotal, diskUsed, diskAvail, diskPct := n.DiskMount, n.DiskTotalBytes, n.DiskUsedBytes, n.DiskAvailBytes, n.DiskPercent
	if diskMount == "" {
		diskMount = "/"
	}
	if sel, ok := sshx.SelectDiskMount(mounts, defaultDiskPath); ok {
		diskMount = sel.MountPoint
		diskTotal = sel.TotalBytes
		diskUsed = sel.UsedBytes
		diskAvail = sel.AvailBytes
		diskPct = sel.Percent
	}
	v := nodeView{ID: n.ID, Name: n.Name, Host: n.Host, SSHPort: n.SSHPort, SSHUser: n.SSHUser, SSHKeyID: n.SSHKeyID,
		UseSudo: n.UseSudo, SudoReady: n.SudoReady, SELinuxMode: n.SELinuxMode, SwapEnabled: n.SwapEnabled,
		OSFamily: n.OSFamily, OSCodename: n.OSCodename, PackageManager: n.PackageManager, DockerMode: n.DockerMode,
		DockerStatus: n.DockerStatus, DockerVersion: n.DockerVersion, MachineID: n.MachineID, TimeSync: n.TimeSync,
		ClockSkewMS: n.ClockSkewMS, HostKeyFingerprint: n.HostKeyFingerprint, OSInfo: n.OSInfo, Arch: n.Arch,
		CPUCores: n.CPUCores, CPUPercent: n.CPUPercent, MemTotalBytes: n.MemTotalBytes, MemUsedBytes: n.MemUsedBytes, MemPercent: n.MemPercent,
		DiskMount: diskMount, DiskDefaultPath: defaultDiskPath, DiskTotalBytes: diskTotal, DiskUsedBytes: diskUsed,
		DiskAvailBytes: diskAvail, DiskPercent: diskPct, DiskMounts: mounts,
		IsControlPlaneHost:   a.Hosts.IsControlPlaneHost(n),
		ControlPlaneInDocker: a.Hosts.IsControlPlaneInDocker(),
		Status:               n.Status, LastError: n.LastError, LastCheckedAt: fmtTime(n.LastCheckedAt), Notes: n.Notes,
		OutboundProxy: netx.ViewOfScopedProxy(netx.ParseScopedProxyJSON(n.OutboundProxyJSON)),
		CreatedAt:     fmtTime(n.CreatedAt), UpdatedAt: fmtTime(n.UpdatedAt)}
	_ = json.Unmarshal([]byte(n.AddressAliasesJSON), &v.AddressAliases)
	_ = json.Unmarshal([]byte(n.LabelsJSON), &v.Labels)
	if v.AddressAliases == nil {
		v.AddressAliases = []string{}
	}
	return v
}

func (a *API) listNodes(w http.ResponseWriter, r *http.Request) {
	nodes, err := db.ListNodes(r.Context(), a.DB.Reader)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	defaultPath := a.defaultDiskPath(r.Context())
	out := make([]nodeView, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, a.nodeOfWithDiskPath(n, defaultPath))
	}
	writeJSON(w, http.StatusOK, map[string]any{"nodes": out})
}

func (a *API) getNode(w http.ResponseWriter, r *http.Request) {
	n, err := db.GetNode(r.Context(), a.DB.Reader, chi.URLParam(r, "id"))
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "主机不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	var probe json.RawMessage = []byte(n.ProbeJSON)
	if !json.Valid(probe) {
		probe = []byte("{}")
	}
	warnings := []string{}
	var clonePeers []string
	var parsed sshx.ProbeResult
	if n.ProbeJSON != "" && n.ProbeJSON != "{}" && json.Unmarshal([]byte(n.ProbeJSON), &parsed) == nil && (parsed.Arch != "" || parsed.MachineID != "") {
		warnings, clonePeers = a.Hosts.WarningsForNodeWithClones(r.Context(), n, &parsed)
	}
	writeJSON(w, http.StatusOK, map[string]any{"node": a.nodeOf(r.Context(), n), "probe": probe, "warnings": warnings, "clone_peers": clonePeers})
}

func (a *API) createNode(w http.ResponseWriter, r *http.Request) {
	var in hosts.NodeInput
	if !decodeJSON(w, r, &in) {
		return
	}
	n, err := a.Hosts.CreateNode(r.Context(), a.actor(r), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"node": a.nodeOf(r.Context(), n)})
}

func (a *API) updateNode(w http.ResponseWriter, r *http.Request) {
	var in hosts.NodeInput
	if !decodeJSON(w, r, &in) {
		return
	}
	n, err := a.Hosts.UpdateNode(r.Context(), a.actor(r), chi.URLParam(r, "id"), in)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"node": a.nodeOf(r.Context(), n)})
}

func (a *API) deleteNode(w http.ResponseWriter, r *http.Request) {
	if err := a.Hosts.DeleteNode(r.Context(), a.actor(r), chi.URLParam(r, "id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) setNodeAliases(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Aliases []string `json:"aliases"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if err := a.Hosts.SetAliases(r.Context(), a.actor(r), chi.URLParam(r, "id"), req.Aliases); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) pushNodeKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	err := a.Hosts.PushKey(r.Context(), a.actor(r), chi.URLParam(r, "id"), req.Password)
	req.Password = ""
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) testNode(w http.ResponseWriter, r *http.Request) {
	res, err := a.Hosts.Test(r.Context(), a.actor(r), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"node": a.nodeOf(r.Context(), res.Node), "probe": res.Probe, "warnings": res.Warnings, "clone_peers": res.ClonePeers})
}

func (a *API) resetNodeMachineID(w http.ResponseWriter, r *http.Request) {
	res, err := a.Hosts.ResetMachineID(r.Context(), a.actor(r), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"node": a.nodeOf(r.Context(), res.Node), "probe": res.Probe, "warnings": res.Warnings, "clone_peers": res.ClonePeers})
}

func (a *API) refreshNodeMetrics(w http.ResponseWriter, r *http.Request) {
	n, err := a.Hosts.RefreshNodeMetrics(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"node": a.nodeOf(r.Context(), n)})
}

func (a *API) refreshAllNodeMetrics(w http.ResponseWriter, r *http.Request) {
	okCount, failCount, err := a.Hosts.RefreshAllMetrics(r.Context())
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	nodes, err := db.ListNodes(r.Context(), a.DB.Reader)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	defaultPath := a.defaultDiskPath(r.Context())
	out := make([]nodeView, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, a.nodeOfWithDiskPath(n, defaultPath))
	}
	writeJSON(w, http.StatusOK, map[string]any{"nodes": out, "ok": okCount, "failed": failCount})
}

func (a *API) resetNodeFingerprint(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if err := a.Auth.VerifyPassword(principalFrom(r.Context()), req.CurrentPassword); err != nil {
		a.writeErr(w, r, err)
		return
	}
	if err := a.Hosts.ResetFingerprint(r.Context(), a.actor(r), chi.URLParam(r, "id")); err != nil {
		a.writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// mountInfra registers the infra routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountInfra(session, admin chi.Router) {
	session.Get("/ssh-keys", a.listSSHKeys)
	session.Get("/nodes", a.listNodes)
	session.Get("/nodes/{id}", a.getNode)
	admin.Post("/ssh-keys", a.importSSHKey)
	admin.Post("/ssh-keys/generate", a.generateSSHKey)
	admin.Put("/ssh-keys/{id}/default", a.setDefaultSSHKey)
	admin.Delete("/ssh-keys/{id}", a.deleteSSHKey)
	admin.Post("/nodes", a.createNode)
	admin.Put("/nodes/{id}", a.updateNode)
	admin.Delete("/nodes/{id}", a.deleteNode)
	admin.Put("/nodes/{id}/aliases", a.setNodeAliases)
	admin.Post("/nodes/{id}/push-key", a.pushNodeKey)
	admin.Post("/nodes/{id}/test", a.testNode)
	admin.Post("/nodes/{id}/metrics", a.refreshNodeMetrics)
	admin.Post("/nodes/metrics/refresh", a.refreshAllNodeMetrics)
	admin.Post("/nodes/{id}/reset-fingerprint", a.resetNodeFingerprint)
	admin.Post("/nodes/{id}/reset-machine-id", a.resetNodeMachineID)
}
