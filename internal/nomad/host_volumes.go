package nomad

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"nomad-deck/internal/docker"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/sshx"
)

// HostVolumeAllocRef identifies a running/pending Nomad allocation using a host volume.
type HostVolumeAllocRef struct {
	AllocID      string `json:"alloc_id"`
	JobID        string `json:"job_id"`
	Namespace    string `json:"namespace"`
	TaskGroup    string `json:"task_group"`
	ClientStatus string `json:"client_status"`
}

func (a HostVolumeAllocRef) Label() string {
	shortID := a.AllocID
	if len(shortID) > 8 {
		shortID = shortID[:8]
	}
	if a.Namespace != "" && a.Namespace != "default" {
		return fmt.Sprintf("%s/%s:%s (%s)", a.Namespace, a.JobID, a.TaskGroup, shortID)
	}
	return fmt.Sprintf("%s:%s (%s)", a.JobID, a.TaskGroup, shortID)
}

// NodeHostVolumeView combines effective Nomad host volume config, live disk usage, and running allocation usage.
type NodeHostVolumeView struct {
	Name        string               `json:"name"`
	Path        string               `json:"path"`
	ReadOnly    bool                 `json:"read_only"`
	Create      bool                 `json:"create"`
	Inherited   bool                 `json:"inherited"`
	DirExists   bool                 `json:"dir_exists"`
	IsSymlink   bool                 `json:"is_symlink,omitempty"`
	NonEmpty    bool                 `json:"non_empty"`
	SizeBytes   int64                `json:"size_bytes"`
	Size        string               `json:"size"`
	InUseAllocs []HostVolumeAllocRef `json:"in_use_allocs"`
}

// NodeHostVolumesReport is returned by InspectNodeHostVolumes for the cluster node volumes drawer.
type NodeHostVolumesReport struct {
	ClusterID      string               `json:"cluster_id"`
	ClusterName    string               `json:"cluster_name"`
	NodeID         string               `json:"node_id"`
	NodeName       string               `json:"node_name"`
	Role           string               `json:"role"`
	NomadReachable bool                 `json:"nomad_reachable"`
	NomadWarning   string               `json:"nomad_warning,omitempty"`
	SSHWarning     string               `json:"ssh_warning,omitempty"`
	Volumes        []NodeHostVolumeView `json:"volumes"`
}

// HostVolumeExportInput configures a Nomad host volume export ticket request.
type HostVolumeExportInput struct {
	AllowInUse bool   `json:"allow_in_use"`
	Passphrase string `json:"passphrase"`
}

// HostVolumeImportInput configures a Nomad host volume import (upload or node-local path).
type HostVolumeImportInput struct {
	Mode                  string `json:"mode"`
	CreateDir             bool   `json:"create_dir"`
	AllowUnverifiedAllocs bool   `json:"allow_unverified_allocs"`
	Passphrase            string `json:"passphrase"`
	LocalPath             string `json:"local_path"`
	PasswordVerified      bool   `json:"-"`
	OnCleanup             func() `json:"-"`
}

type hostVolumeDiskProbe struct {
	Exists    bool
	IsSymlink bool
	NonEmpty  bool
	SizeBytes int64
	RealPath  string
}

func (s *Service) resolveClusterNodeHostVolumes(ctx context.Context, clusterID, nodeID string) (*nomadCluster, *db.ClusterNode, MemberConfig, []HostVolume, map[string]bool, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, nil, MemberConfig{}, nil, nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return nil, nil, MemberConfig{}, nil, nil, err
	}
	var m *db.ClusterNode
	for _, item := range members {
		if item.NodeID == nodeID {
			m = item
			break
		}
	}
	if m == nil {
		return nil, nil, MemberConfig{}, nil, nil, &auth.Error{Status: 404, Code: "not_found", Message: "集群中不存在该节点"}
	}
	if !IsClient(m.Role) {
		return nil, nil, MemberConfig{}, nil, nil, badRequest("纯 Server 节点不挂载 Host Volume")
	}
	mc := memberConfig(m)
	eff := EffectiveClient(cl.Settings, mc)
	ownNames := map[string]bool{}
	for _, v := range mc.HostVolumes {
		ownNames[v.Name] = true
	}
	inherited := map[string]bool{}
	for _, v := range eff.HostVolumes {
		if !ownNames[v.Name] {
			inherited[v.Name] = true
		}
	}
	return cl, m, mc, eff.HostVolumes, inherited, nil
}

func findHostVolumeByName(vols []HostVolume, name string) (HostVolume, error) {
	name = strings.TrimSpace(name)
	if !reVolumeName.MatchString(name) {
		return HostVolume{}, badRequest("Host Volume 名称 %q 不合法", name)
	}
	for _, v := range vols {
		if v.Name == name {
			if err := validateHostVolumes([]HostVolume{v}); err != nil {
				return HostVolume{}, err
			}
			return v, nil
		}
	}
	return HostVolume{}, &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("节点未配置名为 %q 的 Host Volume", name)}
}

type nomadNodeAlloc struct {
	ID           string `json:"ID"`
	Namespace    string `json:"Namespace"`
	JobID        string `json:"JobID"`
	TaskGroup    string `json:"TaskGroup"`
	ClientStatus string `json:"ClientStatus"`
	Job          *struct {
		TaskGroups []struct {
			Name    string `json:"Name"`
			Volumes map[string]struct {
				Name   string `json:"Name"`
				Type   string `json:"Type"`
				Source string `json:"Source"`
			} `json:"Volumes"`
		} `json:"TaskGroups"`
	} `json:"Job"`
}

func extractHostVolumeAllocs(allocs []nomadNodeAlloc) map[string][]HostVolumeAllocRef {
	usage := map[string][]HostVolumeAllocRef{}
	for _, a := range allocs {
		st := strings.ToLower(strings.TrimSpace(a.ClientStatus))
		if st != "running" && st != "pending" {
			continue
		}
		if a.Job == nil {
			continue
		}
		seenVols := map[string]bool{}
		for _, tg := range a.Job.TaskGroups {
			if tg.Name != a.TaskGroup {
				continue
			}
			for key, vol := range tg.Volumes {
				if !strings.EqualFold(vol.Type, "host") {
					continue
				}
				src := strings.TrimSpace(vol.Source)
				if src == "" {
					src = strings.TrimSpace(vol.Name)
				}
				if src == "" {
					src = strings.TrimSpace(key)
				}
				if src == "" || seenVols[src] {
					continue
				}
				seenVols[src] = true
				usage[src] = append(usage[src], HostVolumeAllocRef{
					AllocID:      a.ID,
					JobID:        a.JobID,
					Namespace:    a.Namespace,
					TaskGroup:    a.TaskGroup,
					ClientStatus: a.ClientStatus,
				})
			}
		}
	}
	for k := range usage {
		sort.Slice(usage[k], func(i, j int) bool {
			if usage[k][i].JobID != usage[k][j].JobID {
				return usage[k][i].JobID < usage[k][j].JobID
			}
			return usage[k][i].AllocID < usage[k][j].AllocID
		})
	}
	return usage
}

func (s *Service) nodeHostVolumeAllocs(ctx context.Context, cl *nomadCluster, mc MemberConfig) (map[string][]HostVolumeAllocRef, bool, string) {
	if cl.InitState != db.InitInitialized {
		return map[string][]HostVolumeAllocRef{}, false, "集群尚未完成部署，暂无法查询 Nomad 运行实例占用"
	}
	api, _, err := s.apiClient(ctx, cl, "")
	if err != nil {
		return map[string][]HostVolumeAllocRef{}, false, "无法连接 Nomad API 查询运行实例占用：" + err.Error()
	}
	clientID := strings.TrimSpace(mc.ClientNodeID)
	if clientID == "" {
		nodes, nerr := api.Nodes(ctx)
		if nerr != nil {
			return map[string][]HostVolumeAllocRef{}, false, "查询 Nomad Client 列表失败：" + nerr.Error()
		}
		for _, n := range nodes {
			if n.Name == mc.NodeName {
				clientID = n.ID
				break
			}
		}
	}
	if clientID == "" {
		return map[string][]HostVolumeAllocRef{}, false, "该节点尚未在 Nomad 中注册为 Client"
	}
	var allocs []nomadNodeAlloc
	if err := api.Request(ctx, http.MethodGet, "node/"+url.PathEscape(clientID)+"/allocations", nil, &allocs); err != nil {
		return map[string][]HostVolumeAllocRef{}, false, "查询节点运行实例失败：" + err.Error()
	}
	return extractHostVolumeAllocs(allocs), true, ""
}

func hostVolumePathsOverlap(a, b string) bool {
	ca := path.Clean(strings.TrimSpace(a))
	cb := path.Clean(strings.TrimSpace(b))
	if ca == "" || cb == "" || ca == "." || cb == "." {
		return false
	}
	if ca == cb {
		return true
	}
	return strings.HasPrefix(ca, cb+"/") || strings.HasPrefix(cb, ca+"/")
}

// overlappingHostVolumeAllocs collects running/pending allocations mounting the target volume
// or any other Host Volume on the same node whose resolved/configured host path overlaps targetPath.
func overlappingHostVolumeAllocs(targetName, targetPath string, allVols []HostVolume, probes map[string]hostVolumeDiskProbe, usage map[string][]HostVolumeAllocRef) []HostVolumeAllocRef {
	seenAlloc := map[string]bool{}
	var out []HostVolumeAllocRef
	addAll := func(list []HostVolumeAllocRef) {
		for _, a := range list {
			if seenAlloc[a.AllocID] {
				continue
			}
			seenAlloc[a.AllocID] = true
			out = append(out, a)
		}
	}
	addAll(usage[targetName])
	for _, v := range allVols {
		if v.Name == targetName {
			continue
		}
		vPath := v.Path
		if p, ok := probes[v.Name]; ok && p.RealPath != "" {
			vPath = p.RealPath
		}
		if hostVolumePathsOverlap(targetPath, vPath) || hostVolumePathsOverlap(targetPath, v.Path) {
			addAll(usage[v.Name])
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].JobID != out[j].JobID {
			return out[i].JobID < out[j].JobID
		}
		return out[i].AllocID < out[j].AllocID
	})
	return out
}

func buildHostVolumesProbeScript(vols []HostVolume, includeSize bool) string {
	var b strings.Builder
	b.WriteString("set -eu\n")
	b.WriteString(hostVolumePathGuardShell)
	sizeLine := `  sz=0`
	if includeSize {
		sizeLine = `  sz=$(du -sb "$real" 2>/dev/null | awk '{print $1}' || echo 0)`
	}
	for _, v := range vols {
		fmt.Fprintf(&b, `name=%[1]s; p=%[2]s
if [ -L "$p" ]; then
  printf '__ND_HV__\t%%s\t0\t1\t0\t0\t\n' "$name"
elif [ -d "$p" ]; then
  real=$(realpath -e "$p" 2>/dev/null || echo "$p")
`+sizeLine+`
  ne=0
  for item in "$real"/* "$real"/.[!.]* "$real"/..?*; do
    [ -e "$item" ] || [ -L "$item" ] || continue
    base=$(basename "$item")
    if [ "$base" = "lost+found" ]; then continue; fi
    ne=1
    break
  done
  printf '__ND_HV__\t%%s\t1\t0\t%%s\t%%s\t%%s\n' "$name" "$ne" "$sz" "$real"
else
  planned=$(_nd_resolve_planned_path "$p" 2>/dev/null || echo "")
  printf '__ND_HV__\t%%s\t0\t0\t0\t0\t%%s\n' "$name" "$planned"
fi
`, sshx.Quote(v.Name), sshx.Quote(v.Path))
	}
	return b.String()
}

func parseHostVolumesProbeOutput(raw string) map[string]hostVolumeDiskProbe {
	out := map[string]hostVolumeDiskProbe{}
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if !strings.HasPrefix(line, "__ND_HV__\t") {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) < 7 {
			continue
		}
		sz, _ := strconv.ParseInt(strings.TrimSpace(parts[5]), 10, 64)
		out[parts[1]] = hostVolumeDiskProbe{
			Exists:    parts[2] == "1",
			IsSymlink: parts[3] == "1",
			NonEmpty:  parts[4] == "1",
			SizeBytes: sz,
			RealPath:  strings.TrimSpace(parts[6]),
		}
	}
	return out
}

func validateResolvedHostVolumePath(name, realPath string) error {
	if realPath == "" {
		return badRequest("Host Volume %q 的宿主机目录不存在", name)
	}
	return validateHostVolumes([]HostVolume{{Name: name, Path: path.Clean(realPath)}})
}

// InspectNodeHostVolumes inspects all effective Host Volumes configured on a Nomad cluster member node.
func (s *Service) InspectNodeHostVolumes(ctx context.Context, clusterID, nodeID string) (*NodeHostVolumesReport, error) {
	cl, m, mc, vols, inherited, err := s.resolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
	if err != nil {
		return nil, err
	}
	usage, reachable, nomadWarn := s.nodeHostVolumeAllocs(ctx, cl, mc)

	probes := map[string]hostVolumeDiskProbe{}
	sshWarn := ""
	if len(vols) > 0 {
		_, c, connErr := s.remote().Connect(ctx, nodeID)
		if connErr != nil {
			sshWarn = "SSH 探测目录大小失败：" + connErr.Error()
		} else {
			res, runErr := c.Run(ctx, buildHostVolumesProbeScript(vols, true), sshx.RunOptions{Sudo: true})
			if runErr != nil {
				sshWarn = "读取宿主机目录大小失败：" + runErr.Error()
			} else if res != nil {
				probes = parseHostVolumesProbeOutput(string(res.Stdout))
			}
		}
	}

	items := make([]NodeHostVolumeView, 0, len(vols))
	for _, v := range vols {
		p := probes[v.Name]
		targetPath := v.Path
		if p.RealPath != "" {
			targetPath = p.RealPath
		}
		allocs := overlappingHostVolumeAllocs(v.Name, targetPath, vols, probes, usage)
		if allocs == nil {
			allocs = []HostVolumeAllocRef{}
		}
		sizeLabel := "-"
		if p.Exists {
			sizeLabel = docker.FormatBytes(p.SizeBytes)
		}
		items = append(items, NodeHostVolumeView{
			Name:        v.Name,
			Path:        v.Path,
			ReadOnly:    v.ReadOnly,
			Create:      v.Create,
			Inherited:   inherited[v.Name],
			DirExists:   p.Exists,
			IsSymlink:   p.IsSymlink,
			NonEmpty:    p.NonEmpty,
			SizeBytes:   p.SizeBytes,
			Size:        sizeLabel,
			InUseAllocs: allocs,
		})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return &NodeHostVolumesReport{
		ClusterID:      cl.ID,
		ClusterName:    cl.Name,
		NodeID:         m.NodeID,
		NodeName:       m.NodeName,
		Role:           m.Role,
		NomadReachable: reachable,
		NomadWarning:   nomadWarn,
		SSHWarning:     sshWarn,
		Volumes:        items,
	}, nil
}

// PrepareHostVolumeExport validates a Nomad Host Volume and issues a short-lived one-time export ticket.
func (s *Service) PrepareHostVolumeExport(ctx context.Context, sessionID, adminID, clusterID, nodeID, volumeName string, in HostVolumeExportInput) (*VolumeExportTicket, error) {
	if err := validateVolumePassphrase(in.Passphrase); err != nil {
		return nil, err
	}
	cl, m, mc, vols, _, err := s.resolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
	if err != nil {
		return nil, err
	}
	hv, err := findHostVolumeByName(vols, volumeName)
	if err != nil {
		return nil, err
	}
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	res, err := c.Run(ctx, buildHostVolumesProbeScript(vols, false), sshx.RunOptions{Sudo: true})
	if err != nil {
		return nil, fmt.Errorf("检查 Host Volume 目录失败：%w", err)
	}
	probes := parseHostVolumesProbeOutput(string(res.Stdout))
	probe := probes[hv.Name]
	if probe.IsSymlink {
		return nil, badRequest("Host Volume %q 的宿主机路径为符号链接，已拒绝访问", hv.Name)
	}
	if !probe.Exists {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("宿主机目录 %s 尚不存在，无法导出", hv.Path)}
	}
	if err := validateResolvedHostVolumePath(hv.Name, probe.RealPath); err != nil {
		return nil, err
	}
	usage, _, _ := s.nodeHostVolumeAllocs(ctx, cl, mc)
	allocs := overlappingHostVolumeAllocs(hv.Name, probe.RealPath, vols, probes, usage)
	inUseLabels := make([]string, 0, len(allocs))
	for _, a := range allocs {
		inUseLabels = append(inUseLabels, a.Label())
	}
	if len(inUseLabels) > 0 && !in.AllowInUse {
		return nil, &VolumeInUseError{
			Message: fmt.Sprintf("Host Volume %q 对应目录正被运行中 Nomad 实例占用（%s），热导出可能导致数据不一致", hv.Name, strings.Join(inUseLabels, "、")),
			InUse:   inUseLabels,
		}
	}

	encrypted := in.Passphrase != ""
	return s.volTickets.Issue(VolumeExportTicket{
		SessionID:  sessionID,
		AdminID:    adminID,
		Kind:       "nomad_host",
		ClusterID:  cl.ID,
		Cluster:    cl.Name,
		NodeID:     m.NodeID,
		NodeName:   m.NodeName,
		VolumeName: hv.Name,
		TargetDir:  probe.RealPath,
		Filename:   volumeExportFilename(cl.Name+"-"+m.NodeName, hv.Name, encrypted, time.Now()),
		Encrypted:  encrypted,
		SizeBytes:  probe.SizeBytes,
		InUse:      inUseLabels,
		Passphrase: in.Passphrase,
		AllowInUse: in.AllowInUse,
	})
}

// ExportHostVolume redeems a one-time ticket and streams the Nomad Host Volume archive to dst.
func (s *Service) ExportHostVolume(ctx context.Context, actor audit.Actor, sessionID, adminID, clusterID, nodeID, volumeName, ticketID string, onReady func(filename, contentType string), dst io.Writer) error {
	ticket, err := s.volTickets.Redeem(ticketID, sessionID, adminID, "nomad_host", clusterID, nodeID, volumeName)
	if err != nil {
		return err
	}
	defer func() { ticket.Passphrase = "" }()

	cl, m, mc, vols, _, err := s.resolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
	if err != nil {
		return err
	}
	hv, err := findHostVolumeByName(vols, volumeName)
	if err != nil {
		return err
	}

	if s.Ops != nil && s.Ops.Locks != nil {
		release, lockErr := s.Ops.Locks.Acquire(ctx, []ops.LockReq{
			{Key: ops.HostLock(nodeID, "nomad"), Mode: ops.Shared},
			{Key: ops.VolumeLock("nomad", nodeID, path.Clean(hv.Path)), Mode: ops.Shared},
		})
		if lockErr != nil {
			return lockErr
		}
		defer release()
	}

	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return err
	}
	res, err := c.Run(ctx, buildHostVolumesProbeScript(vols, false), sshx.RunOptions{Sudo: true})
	if err != nil {
		return fmt.Errorf("检查 Host Volume 目录失败：%w", err)
	}
	probes := parseHostVolumesProbeOutput(string(res.Stdout))
	probe := probes[hv.Name]
	if probe.IsSymlink || !probe.Exists {
		return badRequest("Host Volume %q 的宿主机目录不存在或为符号链接", hv.Name)
	}
	if err := validateResolvedHostVolumePath(hv.Name, probe.RealPath); err != nil {
		return err
	}
	usage, _, _ := s.nodeHostVolumeAllocs(ctx, cl, mc)
	allocs := overlappingHostVolumeAllocs(hv.Name, probe.RealPath, vols, probes, usage)
	if len(allocs) > 0 && !ticket.AllowInUse {
		labels := make([]string, 0, len(allocs))
		for _, a := range allocs {
			labels = append(labels, a.Label())
		}
		return &VolumeInUseError{
			Message: fmt.Sprintf("Host Volume %q 对应目录正被运行中 Nomad 实例占用（%s）", hv.Name, strings.Join(labels, "、")),
			InUse:   labels,
		}
	}

	ct := "application/gzip"
	if ticket.Encrypted {
		ct = "application/octet-stream"
	}
	if onReady != nil {
		onReady(ticket.Filename, ct)
	}
	meta := VolumeArchiveMeta{
		Kind:        "nomad_host",
		ClusterName: cl.Name,
		NodeName:    m.NodeName,
		VolumeName:  hv.Name,
		Format:      "tar.gz",
		CreatedAt:   time.Now().UTC(),
	}
	written, streamErr := streamDirectoryExport(ctx, c, probe.RealPath, meta, ticket.Passphrase, dst)
	if streamErr != nil {
		return streamErr
	}
	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "nomad.host_volume_export",
			ResourceType: "cluster",
			ResourceID:   cl.ID,
			ResourceName: cl.Name,
			Summary: map[string]any{
				"node_id":    m.NodeID,
				"node_name":  m.NodeName,
				"volume":     hv.Name,
				"path":       hv.Path,
				"encrypted":  ticket.Encrypted,
				"bytes":      written,
				"hot_export": len(allocs) > 0,
			},
		})
	}
	return nil
}

// HostVolumeImportRequiresPassword reports whether importing into the host volume requires current password confirmation.
func (s *Service) HostVolumeImportRequiresPassword(ctx context.Context, clusterID, nodeID, volumeName, mode string) (bool, error) {
	mode, err := normalizeVolumeImportMode(mode)
	if err != nil {
		return false, err
	}
	_, _, _, vols, _, err := s.resolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
	if err != nil {
		return false, err
	}
	hv, err := findHostVolumeByName(vols, volumeName)
	if err != nil {
		return false, err
	}
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return false, err
	}
	res, err := c.Run(ctx, buildHostVolumesProbeScript([]HostVolume{hv}, false), sshx.RunOptions{Sudo: true})
	if err != nil {
		return false, fmt.Errorf("检查 Host Volume 目录失败：%w", err)
	}
	probe := parseHostVolumesProbeOutput(string(res.Stdout))[hv.Name]
	if !probe.Exists {
		return false, nil
	}
	return mode == VolumeImportReplace || probe.NonEmpty, nil
}

// ImportHostVolume stages & validates an uploaded or node-local archive and submits an async ops.Task to import it.
func (s *Service) ImportHostVolume(ctx context.Context, actor audit.Actor, clusterID, nodeID, volumeName string, in HostVolumeImportInput, uploadSrc io.Reader) (*db.OperationTask, error) {
	mode, err := normalizeVolumeImportMode(in.Mode)
	if err != nil {
		return nil, err
	}
	fromLocal := strings.TrimSpace(in.LocalPath) != ""
	if fromLocal && uploadSrc != nil {
		return nil, badRequest("不能同时指定上传文件与节点本地路径")
	}
	if !fromLocal && uploadSrc == nil {
		return nil, badRequest("请选择需要导入的归档文件")
	}
	cl, m, mc, vols, _, err := s.resolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
	if err != nil {
		return nil, err
	}
	hv, err := findHostVolumeByName(vols, volumeName)
	if err != nil {
		return nil, err
	}

	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	res, err := c.Run(ctx, buildHostVolumesProbeScript(vols, false), sshx.RunOptions{Sudo: true})
	if err != nil {
		return nil, fmt.Errorf("检查 Host Volume 目录失败：%w", err)
	}
	probes := parseHostVolumesProbeOutput(string(res.Stdout))
	probe := probes[hv.Name]
	if probe.IsSymlink {
		return nil, badRequest("Host Volume %q 的宿主机路径为符号链接，已拒绝写入", hv.Name)
	}
	createDir := in.CreateDir || hv.Create
	if !probe.Exists && !createDir {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("宿主机目录 %s 不存在，请先创建目录或勾选自动创建", hv.Path)}
	}
	targetDir := hv.Path
	if probe.RealPath != "" {
		if err := validateResolvedHostVolumePath(hv.Name, probe.RealPath); err != nil {
			return nil, err
		}
		targetDir = probe.RealPath
	} else if !probe.Exists {
		return nil, badRequest("无法校验 Host Volume %q 的实际目标路径", hv.Name)
	}

	usage, reachable, nomadWarn := s.nodeHostVolumeAllocs(ctx, cl, mc)
	if !reachable && !in.AllowUnverifiedAllocs {
		return nil, conflict("nomad_unreachable", "%s；请确认该卷未被运行中任务挂载后勾选忽略占用检查再重试", nomadWarn)
	}
	if allocs := overlappingHostVolumeAllocs(hv.Name, targetDir, vols, probes, usage); len(allocs) > 0 {
		labels := make([]string, 0, len(allocs))
		for _, a := range allocs {
			labels = append(labels, a.Label())
		}
		return nil, &VolumeInUseError{
			Message: fmt.Sprintf("Host Volume %q 对应目录正被运行中 Nomad 实例占用（%s），请先停止对应 Job 后再导入", hv.Name, strings.Join(labels, "、")),
			InUse:   labels,
		}
	}

	opToken := "hv-" + randomOpToken()
	var staged *StagedArchive
	if fromLocal {
		staged, err = prepareNodeLocalArchive(ctx, c, opToken, in.LocalPath, targetDir, in.Passphrase, MaxVolumeUncompressedBytes)
	} else {
		staged, err = stageArchiveStream(ctx, c, opToken, uploadSrc, in.Passphrase, MaxVolumeUploadBytes, MaxVolumeUncompressedBytes)
	}
	if err != nil {
		return nil, err
	}

	sourceKind := "upload"
	if fromLocal {
		sourceKind = "node_local"
	}
	params := map[string]any{
		"node_id":            m.NodeID,
		"node_name":          m.NodeName,
		"volume":             hv.Name,
		"path":               hv.Path,
		"mode":               mode,
		"source":             sourceKind,
		"encrypted":          staged.WasEncrypted,
		"entry_count":        staged.EntryCount,
		"uncompressed_bytes": staged.UncompressedBytes,
	}
	if fromLocal {
		params["local_path"] = path.Clean(strings.TrimSpace(in.LocalPath))
	}

	locks := []ops.LockReq{
		{Key: ops.HostLock(m.NodeID, "nomad"), Mode: ops.Shared},
		{Key: ops.VolumeLock("nomad", m.NodeID, path.Clean(hv.Path)), Mode: ops.Exclusive},
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action:      "nomad.host_volume_import",
		TargetType:  "cluster",
		TargetID:    cl.ID,
		Locks:       locks,
		TriggeredBy: actor.Name,
		Params:      params,
		Cleanup: func() {
			if staged.DeleteSourceAfter {
				s.cleanupRemoteStagingForNode(nodeID, staged.RemotePath)
			}
			if in.OnCleanup != nil {
				in.OnCleanup()
			}
		},
		Run: func(ctx context.Context, t *ops.Task) error {
			n, sc, connErr := s.remote().Connect(ctx, nodeID)
			if connErr != nil {
				return connErr
			}
			step, stepErr := t.Step("导入 Host Volume "+hv.Name+" ("+n.Name+")", n.ID)
			if stepErr != nil {
				return stepErr
			}
			var runErr error
			defer func() { step.Finish(runErr, nil) }()

			// Re-resolve the Host Volume definition under the lock in case node config changed while queued.
			curCl, _, curMC, curVols, _, resolveErr := s.resolveClusterNodeHostVolumes(ctx, clusterID, nodeID)
			if resolveErr != nil {
				runErr = fmt.Errorf("复查节点 Host Volume 配置失败：%w", resolveErr)
				return runErr
			}
			curHV, findErr := findHostVolumeByName(curVols, volumeName)
			if findErr != nil {
				runErr = fmt.Errorf("节点 Host Volume %q 在排队期间已被移除，已中止导入", volumeName)
				return runErr
			}
			if path.Clean(curHV.Path) != path.Clean(hv.Path) {
				runErr = fmt.Errorf("Host Volume %q 的目标路径已由 %s 变更为 %s，请重新发起导入", volumeName, hv.Path, curHV.Path)
				return runErr
			}

			// Re-probe target and sibling Host Volume directories under the exclusive volume lock.
			curRes, probeErr := sc.Run(ctx, buildHostVolumesProbeScript(curVols, false), sshx.RunOptions{Sudo: true})
			if probeErr != nil {
				runErr = fmt.Errorf("复查 Host Volume 目录失败：%w", probeErr)
				return runErr
			}
			curProbes := parseHostVolumesProbeOutput(string(curRes.Stdout))
			curProbe := curProbes[curHV.Name]
			if curProbe.IsSymlink {
				runErr = fmt.Errorf("Host Volume %q 的宿主机路径为符号链接，已中止写入", curHV.Name)
				return runErr
			}
			if !curProbe.Exists && !createDir {
				runErr = fmt.Errorf("宿主机目录 %s 不存在，已中止导入", curHV.Path)
				return runErr
			}
			if vErr := validateResolvedHostVolumePath(curHV.Name, curProbe.RealPath); vErr != nil {
				runErr = vErr
				return runErr
			}
			if curProbe.Exists && (mode == VolumeImportReplace || curProbe.NonEmpty) && !in.PasswordVerified {
				runErr = fmt.Errorf("目标 Host Volume %q 在排队期间已存在或写入新数据，覆盖写入需验证当前账号密码，已中止导入", curHV.Name)
				return runErr
			}

			// Re-verify no running allocations mount this directory (including via another Host Volume alias).
			curUsage, curReachable, curWarn := s.nodeHostVolumeAllocs(ctx, curCl, curMC)
			if !curReachable && !in.AllowUnverifiedAllocs {
				runErr = fmt.Errorf("%s；未允许忽略占用检查，已中止导入", curWarn)
				return runErr
			}
			if curReachable {
				if curAllocs := overlappingHostVolumeAllocs(curHV.Name, curProbe.RealPath, curVols, curProbes, curUsage); len(curAllocs) > 0 {
					labels := make([]string, 0, len(curAllocs))
					for _, a := range curAllocs {
						labels = append(labels, a.Label())
					}
					runErr = fmt.Errorf("Host Volume %q 对应目录正被运行中 Nomad 实例占用（%s），已中止导入", curHV.Name, strings.Join(labels, "、"))
					return runErr
				}
			}

			step.Logf("目标宿主机目录：%s（模式：%s，条目：%d，解压约 %s）", curHV.Path, mode, staged.EntryCount, docker.FormatBytes(staged.UncompressedBytes))
			script := buildVolumeExtractScript(curHV.Path, staged, mode, opToken, createDir, true)
			execRes, execErr := sc.Run(ctx, script, sshx.RunOptions{Sudo: true})
			if execRes != nil {
				for _, outChunk := range []string{string(execRes.Stdout), string(execRes.Stderr)} {
					for _, line := range strings.Split(strings.TrimSpace(outChunk), "\n") {
						if strings.TrimSpace(line) != "" {
							step.Logf("%s", line)
						}
					}
				}
			}
			runErr = execErr
			return runErr
		},
	})
	if err != nil {
		if staged.DeleteSourceAfter {
			cleanupRemoteStagingFile(c, staged.RemotePath)
		}
		return nil, err
	}
	if s.Audit != nil {
		summary := map[string]any{
			"node_id":            m.NodeID,
			"node_name":          m.NodeName,
			"volume":             hv.Name,
			"path":               hv.Path,
			"mode":               mode,
			"source":             sourceKind,
			"encrypted":          staged.WasEncrypted,
			"entry_count":        staged.EntryCount,
			"uncompressed_bytes": staged.UncompressedBytes,
		}
		if fromLocal {
			summary["local_path"] = path.Clean(strings.TrimSpace(in.LocalPath))
		}
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:           actor,
			Action:          "nomad.host_volume_import",
			ResourceType:    "cluster",
			ResourceID:      cl.ID,
			ResourceName:    cl.Name,
			OperationTaskID: task.ID,
			Summary:         summary,
		})
	}
	return task, nil
}
