package volume

import (
	"context"
	"errors"
	"fmt"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/sshx"
)

const maxNodeFSBrowseEntries = 500

// NodeFSEntry represents one directory item returned by BrowseNodeFS.
type NodeFSEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	IsDir     bool   `json:"is_dir"`
	IsSymlink bool   `json:"is_symlink"`
	Size      int64  `json:"size"`
	ModTime   string `json:"mod_time,omitempty"`
	IsArchive bool   `json:"is_archive"`
}

// NodeFSBrowseResult is the read-only directory listing returned to the import picker.
type NodeFSBrowseResult struct {
	NodeID    string        `json:"node_id"`
	NodeName  string        `json:"node_name"`
	Path      string        `json:"path"`
	Parent    string        `json:"parent"`
	Shortcuts []string      `json:"shortcuts"`
	Truncated bool          `json:"truncated"`
	Entries   []NodeFSEntry `json:"entries"`
}

func isVolumeArchiveFilename(name string) bool {
	lower := strings.ToLower(name)
	return strings.HasSuffix(lower, ".tar.gz") ||
		strings.HasSuffix(lower, ".tgz") ||
		strings.HasSuffix(lower, ".tar") ||
		strings.HasSuffix(lower, ".ndvol")
}

func buildNodeFSBrowseScript(dir string) string {
	return fmt.Sprintf(`set -eu
dir=%[1]s
if [ ! -e "$dir" ]; then echo "NOT_FOUND" >&2; exit 10; fi
real=$(realpath -e "$dir")
case "$real" in
  /proc|/proc/*|/sys|/sys/*|/dev|/dev/*) echo "FORBIDDEN_FS" >&2; exit 11 ;;
esac
if [ ! -d "$real" ]; then echo "NOT_DIR" >&2; exit 12; fi
printf '__ND_REAL__\t%%s\n' "$real"
for sc in /opt/nomad-deck /var/backups /tmp /mnt /srv /home /root; do
  if [ -d "$sc" ]; then
    printf '__ND_SHORTCUT__\t%%s\n' "$sc"
  fi
done
count=0
truncated=0
for item in "$real"/* "$real"/.[!.]* "$real"/..?*; do
  [ -e "$item" ] || [ -L "$item" ] || continue
  base=$(basename "$item")
  case "$real/$base" in
    /proc|/sys|/dev|//proc|//sys|//dev) continue ;;
  esac
  if [ "$count" -ge %[2]d ]; then
    truncated=1
    break
  fi
  is_sym=0
  [ -L "$item" ] && is_sym=1
  is_dir=0
  [ -d "$item" ] && is_dir=1
  sz=0
  mt=0
  if [ -e "$item" ]; then
    sz=$(stat -L -c '%%s' "$item" 2>/dev/null || echo 0)
    mt=$(stat -L -c '%%Y' "$item" 2>/dev/null || echo 0)
  fi
  printf '__ND_ITEM__\t%%s\t%%s\t%%s\t%%s\t%%s\n' "$is_dir" "$is_sym" "$sz" "$mt" "$base"
  count=$((count + 1))
done
printf '__ND_TRUNC__\t%%s\n' "$truncated"
`, sshx.Quote(dir), maxNodeFSBrowseEntries)
}

func parseNodeFSBrowseOutput(nodeID, nodeName, raw string) (*NodeFSBrowseResult, error) {
	out := &NodeFSBrowseResult{
		NodeID:    nodeID,
		NodeName:  nodeName,
		Shortcuts: []string{},
		Entries:   []NodeFSEntry{},
	}
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		switch parts[0] {
		case "__ND_REAL__":
			if len(parts) >= 2 {
				out.Path = path.Clean(parts[1])
			}
		case "__ND_SHORTCUT__":
			if len(parts) >= 2 && parts[1] != "" {
				out.Shortcuts = append(out.Shortcuts, parts[1])
			}
		case "__ND_TRUNC__":
			if len(parts) >= 2 && parts[1] == "1" {
				out.Truncated = true
			}
		case "__ND_ITEM__":
			if len(parts) < 6 {
				continue
			}
			isDir := parts[1] == "1"
			isSym := parts[2] == "1"
			sz, _ := strconv.ParseInt(parts[3], 10, 64)
			mtSec, _ := strconv.ParseInt(parts[4], 10, 64)
			name := strings.Join(parts[5:], "\t")
			if name == "" || name == "." || name == ".." {
				continue
			}
			fullPath := path.Join(out.Path, name)
			modTime := ""
			if mtSec > 0 {
				modTime = time.Unix(mtSec, 0).UTC().Format(time.RFC3339)
			}
			out.Entries = append(out.Entries, NodeFSEntry{
				Name:      name,
				Path:      fullPath,
				IsDir:     isDir,
				IsSymlink: isSym,
				Size:      sz,
				ModTime:   modTime,
				IsArchive: !isDir && isVolumeArchiveFilename(name),
			})
		}
	}
	if out.Path == "" {
		return nil, fmt.Errorf("无法解析节点目录列表")
	}
	if out.Path == "/" {
		out.Parent = ""
	} else {
		out.Parent = path.Dir(out.Path)
	}
	sort.Slice(out.Entries, func(i, j int) bool {
		if out.Entries[i].IsDir != out.Entries[j].IsDir {
			return out.Entries[i].IsDir
		}
		if out.Entries[i].IsArchive != out.Entries[j].IsArchive {
			return out.Entries[i].IsArchive
		}
		return out.Entries[i].Name < out.Entries[j].Name
	})
	return out, nil
}

// BrowseNodeFS lists directories and archive files on a managed host for node-local volume import.
func (s *Service) BrowseNodeFS(ctx context.Context, nodeID, reqPath string) (*NodeFSBrowseResult, error) {
	if strings.TrimSpace(reqPath) == "" {
		reqPath = sshx.RemoteBase
	}
	cleaned, err := validateNodeLocalPath(reqPath)
	if err != nil {
		return nil, err
	}
	n, c, err := s.Remote().Connect(ctx, nodeID)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return nil, &auth.Error{Status: 404, Code: "not_found", Message: "主机不存在"}
		}
		return nil, err
	}
	res, err := c.Run(ctx, buildNodeFSBrowseScript(cleaned), sshx.RunOptions{Sudo: true})
	if err != nil {
		stderr := ""
		if res != nil {
			stderr = strings.TrimSpace(string(res.Stderr))
		}
		switch {
		case strings.Contains(stderr, "NOT_FOUND"):
			// If default /opt/nomad-deck doesn't exist yet on a fresh host, gracefully fall back to "/".
			if cleaned == sshx.RemoteBase {
				res2, err2 := c.Run(ctx, buildNodeFSBrowseScript("/"), sshx.RunOptions{Sudo: true})
				if err2 == nil {
					return parseNodeFSBrowseOutput(n.ID, n.Name, string(res2.Stdout))
				}
			}
			return nil, &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("目录不存在：%s", cleaned)}
		case strings.Contains(stderr, "FORBIDDEN_FS"):
			return nil, badRequest("不允许浏览系统伪文件系统目录：%s", cleaned)
		case strings.Contains(stderr, "NOT_DIR"):
			return nil, badRequest("路径不是目录：%s", cleaned)
		default:
			return nil, fmt.Errorf("浏览节点目录失败：%w", err)
		}
	}
	return parseNodeFSBrowseOutput(n.ID, n.Name, string(res.Stdout))
}
