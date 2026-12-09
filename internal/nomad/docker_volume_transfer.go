package nomad

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"nomad-deck/internal/docker"
	"path"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/sshx"
)

// DockerVolumeExportInput configures a Docker local volume export ticket request.
type DockerVolumeExportInput struct {
	AllowInUse bool   `json:"allow_in_use"`
	Passphrase string `json:"passphrase"`
}

// DockerVolumeImportInput configures a Docker local volume import (upload or node-local path).
type DockerVolumeImportInput struct {
	VolumeName       string `json:"volume_name"`
	Mode             string `json:"mode"`
	CreateIfMissing  bool   `json:"create_if_missing"`
	Passphrase       string `json:"passphrase"`
	LocalPath        string `json:"local_path"`
	PasswordVerified bool   `json:"-"`
	OnCleanup        func() `json:"-"`
}

type dockerVolumeInspectInfo struct {
	Exists            bool
	Driver            string
	Mountpoint        string
	DockerRootDir     string
	HasCustomOptions  bool
	SizeBytes         int64
	NonEmpty          bool
	RunningContainers []string
	StoppedContainers []string
}

func validateSingleDockerVolumeName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if !docker.ReVolumeName.MatchString(name) {
		return "", badRequest("数据卷名称 %q 不合法（仅支持字母、数字、点、下划线与连字符）", name)
	}
	return name, nil
}

func buildDockerVolumeProbeScript(volumeName string, includeSize bool) string {
	q := sshx.Quote(volumeName)
	sizeSnippet := `    printf '__ND_SIZE__\t0\n'`
	if includeSize {
		sizeSnippet = `    sz=$(du -sb "$mp_real" 2>/dev/null | awk '{print $1}' || echo 0)
    printf '__ND_SIZE__\t%%s\n' "$sz"`
	}
	return fmt.Sprintf(`set -eu
vol=%[1]s
root_dir=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)
printf '__ND_ROOT__\t%%s\n' "$root_dir"
if docker volume inspect "$vol" >/dev/null 2>&1; then
  printf '__ND_EXISTS__\t1\n'
  info=$(docker volume inspect --format '{{.Driver}}	{{.Mountpoint}}	{{json .Options}}' "$vol")
  printf '__ND_INFO__\t%%s\n' "$info"
  mp=$(docker volume inspect --format '{{.Mountpoint}}' "$vol")
  if [ -d "$mp" ] && [ ! -L "$mp" ]; then
    mp_real=$(realpath -e "$mp" 2>/dev/null || echo "$mp")
    printf '__ND_MP_REAL__\t%%s\n' "$mp_real"
`+sizeSnippet+`
    ne=0
    for item in "$mp_real"/* "$mp_real"/.[!.]* "$mp_real"/..?*; do
      [ -e "$item" ] || [ -L "$item" ] || continue
      base=$(basename "$item")
      if [ "$base" = "lost+found" ]; then continue; fi
      ne=1
      break
    done
    printf '__ND_NONEMPTY__\t%%s\n' "$ne"
  fi
  ps_out=$(docker ps -a --no-trunc --filter "volume=$vol" --format '{{.Names}}	{{.ID}}	{{.State}}')
  if [ -n "$ps_out" ]; then
    printf '%%s\n' "$ps_out" | while IFS= read -r line; do
      [ -n "$line" ] && printf '__ND_CONTAINER__\t%%s\n' "$line"
    done
  fi
else
  printf '__ND_EXISTS__\t0\n'
fi
`, q)
}

func parseDockerVolumeProbeOutput(raw string) (*dockerVolumeInspectInfo, error) {
	info := &dockerVolumeInspectInfo{}
	var mpReal string
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		switch parts[0] {
		case "__ND_ROOT__":
			if len(parts) >= 2 {
				info.DockerRootDir = strings.TrimSpace(parts[1])
			}
		case "__ND_EXISTS__":
			if len(parts) >= 2 && strings.TrimSpace(parts[1]) == "1" {
				info.Exists = true
			}
		case "__ND_INFO__":
			if len(parts) >= 4 {
				info.Driver = strings.TrimSpace(parts[1])
				info.Mountpoint = strings.TrimSpace(parts[2])
				optsRaw := strings.TrimSpace(parts[3])
				if optsRaw != "" && optsRaw != "null" && optsRaw != "{}" {
					var m map[string]any
					if json.Unmarshal([]byte(optsRaw), &m) == nil && len(m) > 0 {
						info.HasCustomOptions = true
					}
				}
			}
		case "__ND_MP_REAL__":
			if len(parts) >= 2 {
				mpReal = strings.TrimSpace(parts[1])
			}
		case "__ND_SIZE__":
			if len(parts) >= 2 {
				info.SizeBytes, _ = strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64)
			}
		case "__ND_NONEMPTY__":
			if len(parts) >= 2 && strings.TrimSpace(parts[1]) == "1" {
				info.NonEmpty = true
			}
		case "__ND_CONTAINER__":
			if len(parts) >= 4 {
				cname := strings.TrimSpace(parts[1])
				cid := docker.ShortContainerID(parts[2])
				if cname == "" {
					cname = cid
				}
				state := strings.TrimSpace(parts[3])
				isRunning := strings.EqualFold(state, "running") || strings.EqualFold(state, "restarting") || strings.EqualFold(state, "paused")
				if isRunning {
					info.RunningContainers = append(info.RunningContainers, cname)
				} else {
					info.StoppedContainers = append(info.StoppedContainers, cname)
				}
			}
		}
	}
	if mpReal != "" {
		info.Mountpoint = mpReal
	}
	return info, nil
}

func validateDockerLocalMountpoint(info *dockerVolumeInspectInfo, volumeName string) error {
	if !info.Exists {
		return &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("Docker 数据卷 %q 不存在", volumeName)}
	}
	if info.Driver != "local" {
		return badRequest("仅支持 local 驱动的数据卷（当前驱动：%s）", info.Driver)
	}
	if info.HasCustomOptions {
		return badRequest("数据卷 %q 配置了自定义挂载选项（如 bind/nfs/tmpfs），暂不支持直接导入导出", volumeName)
	}
	if info.Mountpoint == "" || !strings.HasPrefix(info.Mountpoint, "/") {
		return badRequest("无法获取数据卷 %q 的宿主机挂载路径", volumeName)
	}
	cleanMP := path.Clean(info.Mountpoint)
	if !strings.HasSuffix(cleanMP, "/_data") {
		return badRequest("数据卷 %q 的挂载路径异常：%s", volumeName, cleanMP)
	}
	if info.DockerRootDir != "" {
		wantPrefix := path.Clean(info.DockerRootDir) + "/volumes/"
		if !strings.HasPrefix(cleanMP, wantPrefix) {
			return badRequest("数据卷 %q 的挂载路径不在 Docker 数据目录下", volumeName)
		}
	}
	return nil
}

func (s *Service) inspectDockerVolumeForTransfer(ctx context.Context, c *sshx.Client, volumeName string, includeSize bool) (*dockerVolumeInspectInfo, error) {
	res, err := c.Run(ctx, buildDockerVolumeProbeScript(volumeName, includeSize), sshx.RunOptions{Sudo: true})
	if err != nil {
		return nil, fmt.Errorf("检查 Docker 数据卷状态失败：%w", err)
	}
	return parseDockerVolumeProbeOutput(string(res.Stdout))
}

// PrepareDockerVolumeExport validates a Docker local volume and issues a short-lived one-time export ticket.
func (s *Service) PrepareDockerVolumeExport(ctx context.Context, sessionID, adminID, nodeID, volumeName string, in DockerVolumeExportInput) (*VolumeExportTicket, error) {
	volName, err := validateSingleDockerVolumeName(volumeName)
	if err != nil {
		return nil, err
	}
	if err := validateVolumePassphrase(in.Passphrase); err != nil {
		return nil, err
	}
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if d.node.DockerMode == "absent" {
		return nil, conflict("docker_absent", "主机尚未安装 Docker Engine")
	}
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	info, err := s.inspectDockerVolumeForTransfer(ctx, c, volName, true)
	if err != nil {
		return nil, err
	}
	if err := validateDockerLocalMountpoint(info, volName); err != nil {
		return nil, err
	}
	if len(info.RunningContainers) > 0 && !in.AllowInUse {
		return nil, &VolumeInUseError{
			Message: fmt.Sprintf("数据卷 %q 正被运行中容器占用（%s），热导出可能导致数据库等文件不一致", volName, strings.Join(info.RunningContainers, "、")),
			InUse:   info.RunningContainers,
		}
	}
	encrypted := in.Passphrase != ""
	return s.volTickets.Issue(VolumeExportTicket{
		SessionID:  sessionID,
		AdminID:    adminID,
		Kind:       "docker_local",
		NodeID:     d.node.ID,
		NodeName:   d.node.Name,
		VolumeName: volName,
		TargetDir:  info.Mountpoint,
		Filename:   volumeExportFilename(d.node.Name, volName, encrypted, time.Now()),
		Encrypted:  encrypted,
		SizeBytes:  info.SizeBytes,
		InUse:      info.RunningContainers,
		Passphrase: in.Passphrase,
		AllowInUse: in.AllowInUse,
	})
}

// ExportDockerVolume redeems a one-time ticket and streams the Docker local volume archive to dst.
func (s *Service) ExportDockerVolume(ctx context.Context, actor audit.Actor, sessionID, adminID, nodeID, volumeName, ticketID string, onReady func(filename, contentType string), dst io.Writer) error {
	volName, err := validateSingleDockerVolumeName(volumeName)
	if err != nil {
		return err
	}
	ticket, err := s.volTickets.Redeem(ticketID, sessionID, adminID, "docker_local", "", nodeID, volName)
	if err != nil {
		return err
	}
	defer func() { ticket.Passphrase = "" }()

	if s.Ops != nil && s.Ops.Locks != nil {
		release, lockErr := s.Ops.Locks.Acquire(ctx, []ops.LockReq{
			{Key: ops.HostLock(nodeID, "docker"), Mode: ops.Shared},
			{Key: ops.VolumeLock("docker", nodeID, volName), Mode: ops.Shared},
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
	// Re-check volume before streaming to prevent TOCTOU races (skip du -sb so streaming begins promptly).
	info, err := s.inspectDockerVolumeForTransfer(ctx, c, volName, false)
	if err != nil {
		return err
	}
	if err := validateDockerLocalMountpoint(info, volName); err != nil {
		return err
	}
	if len(info.RunningContainers) > 0 && !ticket.AllowInUse {
		return &VolumeInUseError{
			Message: fmt.Sprintf("数据卷 %q 正被运行中容器占用（%s）", volName, strings.Join(info.RunningContainers, "、")),
			InUse:   info.RunningContainers,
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
		Kind:       "docker_local",
		NodeName:   ticket.NodeName,
		VolumeName: volName,
		Format:     "tar.gz",
		CreatedAt:  time.Now().UTC(),
	}
	written, streamErr := streamDirectoryExport(ctx, c, info.Mountpoint, meta, ticket.Passphrase, dst)
	if streamErr != nil {
		return streamErr
	}
	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "docker.volume_export",
			ResourceType: "node",
			ResourceID:   nodeID,
			ResourceName: ticket.NodeName,
			Summary: map[string]any{
				"volume":     volName,
				"encrypted":  ticket.Encrypted,
				"bytes":      written,
				"hot_export": len(info.RunningContainers) > 0,
			},
		})
	}
	return nil
}

// DockerVolumeImportRequiresPassword reports whether importing into volumeName requires current account password verification.
func (s *Service) DockerVolumeImportRequiresPassword(ctx context.Context, nodeID, volumeName, mode string) (bool, error) {
	volName, err := validateSingleDockerVolumeName(volumeName)
	if err != nil {
		return false, err
	}
	mode, err = normalizeVolumeImportMode(mode)
	if err != nil {
		return false, err
	}
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return false, err
	}
	if d.node.DockerMode == "absent" {
		return false, conflict("docker_absent", "主机尚未安装 Docker Engine")
	}
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return false, err
	}
	info, err := s.inspectDockerVolumeForTransfer(ctx, c, volName, false)
	if err != nil {
		return false, err
	}
	if !info.Exists {
		return false, nil
	}
	return mode == VolumeImportReplace || info.NonEmpty, nil
}

// ImportDockerVolume stages & validates an uploaded or node-local archive and submits an async ops.Task to import it.
func (s *Service) ImportDockerVolume(ctx context.Context, actor audit.Actor, nodeID string, in DockerVolumeImportInput, uploadSrc io.Reader) (*db.OperationTask, error) {
	volName, err := validateSingleDockerVolumeName(in.VolumeName)
	if err != nil {
		return nil, err
	}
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
	d, err := s.loadDockerHost(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if d.node.DockerMode == "absent" {
		return nil, conflict("docker_absent", "主机尚未安装 Docker Engine")
	}
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	info, err := s.inspectDockerVolumeForTransfer(ctx, c, volName, false)
	if err != nil {
		return nil, err
	}
	if info.Exists {
		if err := validateDockerLocalMountpoint(info, volName); err != nil {
			return nil, err
		}
		if len(info.RunningContainers) > 0 {
			return nil, &VolumeInUseError{
				Message: fmt.Sprintf("数据卷 %q 正被运行中容器占用（%s），请先停止相关容器后再导入", volName, strings.Join(info.RunningContainers, "、")),
				InUse:   info.RunningContainers,
			}
		}
	} else if !in.CreateIfMissing {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("Docker 数据卷 %q 不存在", volName)}
	}

	opToken := "dv-" + randomOpToken()
	var staged *StagedArchive
	if fromLocal {
		staged, err = prepareNodeLocalArchive(ctx, c, opToken, in.LocalPath, info.Mountpoint, in.Passphrase, MaxVolumeUncompressedBytes)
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
		"volume":             volName,
		"mode":               mode,
		"create_if_missing":  in.CreateIfMissing,
		"source":             sourceKind,
		"encrypted":          staged.WasEncrypted,
		"entry_count":        staged.EntryCount,
		"uncompressed_bytes": staged.UncompressedBytes,
	}
	if fromLocal {
		params["local_path"] = path.Clean(strings.TrimSpace(in.LocalPath))
	}

	locks := []ops.LockReq{
		{Key: ops.HostLock(d.node.ID, "docker"), Mode: ops.Shared},
		{Key: ops.VolumeLock("docker", d.node.ID, volName), Mode: ops.Exclusive},
	}
	task, err := s.Ops.Submit(ctx, ops.Spec{
		Action:      "docker.volume_import",
		TargetType:  "node",
		TargetID:    nodeID,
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
			step, stepErr := t.Step("导入 Docker Local Volume "+volName+" ("+n.Name+")", n.ID)
			if stepErr != nil {
				return stepErr
			}
			var runErr error
			defer func() { step.Finish(runErr, nil) }()

			curInfo, probeErr := s.inspectDockerVolumeForTransfer(ctx, sc, volName, false)
			if probeErr != nil {
				runErr = probeErr
				return runErr
			}
			if !curInfo.Exists {
				if !in.CreateIfMissing {
					runErr = fmt.Errorf("Docker 数据卷 %q 不存在", volName)
					return runErr
				}
				step.Logf("数据卷 %s 不存在，正在创建 local 数据卷…", volName)
				if _, createErr := sc.Run(ctx, "docker volume create --driver local -- "+sshx.Quote(volName), sshx.RunOptions{Sudo: true}); createErr != nil {
					runErr = fmt.Errorf("创建 Docker 数据卷失败：%w", createErr)
					return runErr
				}
				curInfo, probeErr = s.inspectDockerVolumeForTransfer(ctx, sc, volName, false)
				if probeErr != nil {
					runErr = probeErr
					return runErr
				}
			} else if (mode == VolumeImportReplace || curInfo.NonEmpty) && !in.PasswordVerified {
				runErr = fmt.Errorf("目标数据卷 %q 在排队期间已存在或写入新数据，覆盖写入需验证当前账号密码，已中止导入", volName)
				return runErr
			}
			if vErr := validateDockerLocalMountpoint(curInfo, volName); vErr != nil {
				runErr = vErr
				return runErr
			}
			if len(curInfo.RunningContainers) > 0 {
				runErr = fmt.Errorf("数据卷 %q 正被运行中容器占用（%s），已中止导入", volName, strings.Join(curInfo.RunningContainers, "、"))
				return runErr
			}
			step.Logf("目标挂载目录：%s（模式：%s，条目：%d，解压约 %s）", curInfo.Mountpoint, mode, staged.EntryCount, docker.FormatBytes(staged.UncompressedBytes))
			script := buildVolumeExtractScript(curInfo.Mountpoint, staged, mode, opToken, false, false)
			res, execErr := sc.Run(ctx, script, sshx.RunOptions{Sudo: true})
			if res != nil {
				for _, outChunk := range []string{string(res.Stdout), string(res.Stderr)} {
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
			"volume":             volName,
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
			Action:          "docker.volume_import",
			ResourceType:    "node",
			ResourceID:      nodeID,
			ResourceName:    d.node.Name,
			OperationTaskID: task.ID,
			Summary:         summary,
		})
	}
	return task, nil
}
