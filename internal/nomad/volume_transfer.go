package nomad

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"nomad-deck/internal/docker"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/snapstore"
	"nomad-deck/internal/sshx"
	"nomad-deck/internal/vaultbackup"
)

const (
	// VolumeArchiveMagic identifies passphrase-encrypted NomadDeck volume archives (.ndvol).
	VolumeArchiveMagic = "NDVL"

	// MaxVolumeUploadBytes caps HTTP uploaded volume archive size (10 GiB).
	MaxVolumeUploadBytes int64 = 10 << 30

	// MaxVolumeUncompressedBytes caps total extracted payload size to defend against zip/tar bombs (50 GiB).
	MaxVolumeUncompressedBytes int64 = 50 << 30

	// MaxVolumeTarEntries caps total entries inside one volume archive.
	MaxVolumeTarEntries = 500_000

	// VolumeStagingDir holds temporary validated archives on remote hosts during import.
	VolumeStagingDir = sshx.RemoteBase + "/.staging/volume-imports"

	// VolumeTicketTTL bounds one-time export download tickets.
	VolumeTicketTTL = 60 * time.Second

	// MinVolumePassphrase is the minimum passphrase length when encrypting an exported volume.
	MinVolumePassphrase = vaultbackup.MinPassphrase

	// VolumeImportReplace clears existing entries (with atomic rollback) before extracting.
	VolumeImportReplace = "replace"
	// VolumeImportMerge extracts over existing files without deleting unrelated files.
	VolumeImportMerge = "merge"
)

// VolumeArchiveMeta is stored inside the authenticated header of encrypted .ndvol archives.
type VolumeArchiveMeta struct {
	Kind        string    `json:"kind"` // docker_local | nomad_host
	NodeName    string    `json:"node_name"`
	ClusterName string    `json:"cluster_name,omitempty"`
	VolumeName  string    `json:"volume_name"`
	Format      string    `json:"format"`
	CreatedAt   time.Time `json:"created_at"`
}

// VolumeInUseError carries the conflicting running containers or Nomad allocations.
type VolumeInUseError struct {
	Message string
	InUse   []string
}

func (e *VolumeInUseError) Error() string { return e.Message }

// VolumeExportTicket describes a prepared one-time download.
type VolumeExportTicket struct {
	ID         string      `json:"ticket"`
	ExpiresAt  time.Time   `json:"expires_at"`
	Filename   string      `json:"filename"`
	Encrypted  bool        `json:"encrypted"`
	SizeBytes  int64       `json:"size_bytes,omitempty"`
	InUse      []string    `json:"in_use,omitempty"`
	SessionID  string      `json:"-"`
	AdminID    string      `json:"-"`
	Kind       string      `json:"-"` // docker_local | nomad_host
	ClusterID  string      `json:"-"`
	NodeID     string      `json:"-"`
	VolumeName string      `json:"-"`
	TargetDir  string      `json:"-"`
	NodeName   string      `json:"-"`
	Cluster    string      `json:"-"`
	Passphrase string      `json:"-"`
	AllowInUse bool        `json:"-"`
	timer      *time.Timer `json:"-"`
}

type volumeTicketStore struct {
	mu      sync.Mutex
	tickets map[string]*VolumeExportTicket
}

func (st *volumeTicketStore) expire(ticketID string) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if item, ok := st.tickets[ticketID]; ok {
		item.Passphrase = ""
		item.timer = nil
		delete(st.tickets, ticketID)
	}
}

func (st *volumeTicketStore) Issue(t VolumeExportTicket) (*VolumeExportTicket, error) {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	t.ID = hex.EncodeToString(raw)
	t.ExpiresAt = now.Add(VolumeTicketTTL)

	st.mu.Lock()
	defer st.mu.Unlock()
	if st.tickets == nil {
		st.tickets = map[string]*VolumeExportTicket{}
	}
	for id, item := range st.tickets {
		if !item.ExpiresAt.After(now) {
			if item.timer != nil {
				item.timer.Stop()
				item.timer = nil
			}
			item.Passphrase = ""
			delete(st.tickets, id)
		}
	}
	cp := t
	cp.timer = time.AfterFunc(VolumeTicketTTL, func() { st.expire(t.ID) })
	st.tickets[t.ID] = &cp
	pub := t
	pub.Passphrase = ""
	pub.timer = nil
	return &pub, nil
}

func (st *volumeTicketStore) Redeem(ticketID, sessionID, adminID, kind, clusterID, nodeID, volumeName string) (*VolumeExportTicket, error) {
	ticketID = strings.TrimSpace(ticketID)
	if ticketID == "" {
		return nil, &auth.Error{Status: 400, Code: "invalid_ticket", Message: "缺少导出下载票据"}
	}
	now := time.Now().UTC()
	st.mu.Lock()
	defer st.mu.Unlock()
	for id, item := range st.tickets {
		if !item.ExpiresAt.After(now) {
			if item.timer != nil {
				item.timer.Stop()
				item.timer = nil
			}
			item.Passphrase = ""
			delete(st.tickets, id)
		}
	}
	t, ok := st.tickets[ticketID]
	if !ok {
		return nil, &auth.Error{Status: 403, Code: "invalid_ticket", Message: "导出票据无效或已过期，请重新发起导出"}
	}
	if t.SessionID != sessionID || t.AdminID != adminID || t.Kind != kind || t.ClusterID != clusterID || t.NodeID != nodeID || t.VolumeName != volumeName {
		return nil, &auth.Error{Status: 403, Code: "invalid_ticket", Message: "导出票据与当前会话或目标卷不匹配"}
	}
	if t.timer != nil {
		t.timer.Stop()
		t.timer = nil
	}
	delete(st.tickets, ticketID)
	out := *t
	t.Passphrase = ""
	return &out, nil
}

func validateVolumePassphrase(passphrase string) error {
	if passphrase != "" && len(passphrase) < MinVolumePassphrase {
		return badRequest("归档加密口令至少需要 %d 位字符", MinVolumePassphrase)
	}
	return nil
}

func normalizeVolumeImportMode(mode string) (string, error) {
	mode = strings.TrimSpace(strings.ToLower(mode))
	if mode == "" {
		return VolumeImportReplace, nil
	}
	switch mode {
	case VolumeImportReplace, VolumeImportMerge:
		return mode, nil
	default:
		return "", badRequest("不支持的导入模式：%s（仅支持 replace 或 merge）", mode)
	}
}

func volumeExportFilename(prefix, volName string, encrypted bool, now time.Time) string {
	clean := func(s string) string {
		var b strings.Builder
		for _, r := range s {
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
				b.WriteRune(r)
			} else {
				b.WriteByte('_')
			}
		}
		res := strings.Trim(b.String(), "._-")
		if res == "" {
			return "volume"
		}
		return res
	}
	ext := ".tar.gz"
	if encrypted {
		ext = ".ndvol"
	}
	return fmt.Sprintf("%s-%s-%s%s", clean(prefix), clean(volName), now.UTC().Format("20060102-150405"), ext)
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

// buildVolumeExportScript creates a read-only POSIX shell script that verifies targetDir
// is a real directory and streams a numeric-owner gzipped tar archive to stdout.
func buildVolumeExportScript(targetDir string) string {
	q := sshx.Quote(targetDir)
	return fmt.Sprintf(`set -eu
dir=%[1]s
if [ ! -d "$dir" ] || [ -L "$dir" ]; then
  echo "target volume directory does not exist or is a symlink" >&2
  exit 2
fi
tar --numeric-owner --one-file-system -C "$dir" -czf - .
`, q)
}

// streamDirectoryExport streams targetDir from c as a .tar.gz or passphrase-encrypted .ndvol archive.
func streamDirectoryExport(ctx context.Context, c *sshx.Client, targetDir string, meta VolumeArchiveMeta, passphrase string, dst io.Writer) (int64, error) {
	if err := sshx.ValidPath(targetDir); err != nil {
		return 0, badRequest("目标目录路径不合法")
	}
	if err := validateVolumePassphrase(passphrase); err != nil {
		return 0, err
	}
	script := buildVolumeExportScript(targetDir)
	cw := &countingWriter{w: dst}
	if passphrase == "" {
		_, err := c.Run(ctx, script, sshx.RunOptions{Sudo: true, Stdout: cw})
		return cw.n, err
	}

	exportCtx, cancelExport := context.WithCancel(ctx)
	defer cancelExport()
	pr, pw := io.Pipe()
	runErrCh := make(chan error, 1)
	go func() {
		_, err := c.Run(exportCtx, script, sshx.RunOptions{Sudo: true, Stdout: pw})
		if err != nil {
			_ = pw.CloseWithError(err)
		} else {
			_ = pw.Close()
		}
		runErrCh <- err
	}()
	sealErr := snapstore.SealStream(cw, pr, VolumeArchiveMagic, meta, passphrase)
	if sealErr != nil {
		cancelExport()
	}
	_ = pr.Close()
	runErr := <-runErrCh
	if sealErr != nil {
		return cw.n, sealErr
	}
	return cw.n, runErr
}

// TarInspectSummary holds verified metadata about a tar or tar.gz archive stream.
type TarInspectSummary struct {
	IsGzip            bool
	WasEncrypted      bool
	EntryCount        int
	UncompressedBytes int64
}

func validateTarEntryMeta(name string, typeflag byte, linkname string, size int64) error {
	if strings.ContainsRune(name, '\x00') || strings.ContainsRune(linkname, '\x00') {
		return badRequest("归档包含非法空字节路径")
	}
	if size < 0 {
		return badRequest("归档包含非法文件大小")
	}
	// Reject device nodes and FIFOs to prevent host privilege/device abuse.
	switch typeflag {
	case tar.TypeChar, tar.TypeBlock, tar.TypeFifo:
		return badRequest("归档包含不允许的设备节点或管道文件：%s", name)
	}
	if strings.HasPrefix(name, "/") {
		return badRequest("归档包含非法绝对路径：%s", name)
	}
	norm := strings.TrimPrefix(name, "./")
	if norm == "" || norm == "." {
		if typeflag == tar.TypeSymlink || typeflag == tar.TypeLink {
			return badRequest("归档根目录不能为链接文件")
		}
		return nil
	}
	for _, seg := range strings.Split(norm, "/") {
		if seg == ".." {
			return badRequest("归档包含非法上级目录跳转路径：%s", name)
		}
	}
	cleanName := path.Clean(norm)
	if cleanName == ".." || strings.HasPrefix(cleanName, "../") {
		return badRequest("归档包含非法越界路径：%s", name)
	}
	switch typeflag {
	case tar.TypeSymlink:
		if strings.HasPrefix(linkname, "/") {
			return badRequest("归档包含指向绝对路径的符号链接：%s -> %s", name, linkname)
		}
		baseDir := path.Dir(cleanName)
		var resolved string
		if baseDir == "." {
			resolved = path.Clean(linkname)
		} else {
			resolved = path.Clean(baseDir + "/" + linkname)
		}
		if resolved == ".." || strings.HasPrefix(resolved, "../") {
			return badRequest("归档包含逃逸出卷目录的符号链接：%s -> %s", name, linkname)
		}
	case tar.TypeLink:
		if strings.HasPrefix(linkname, "/") {
			return badRequest("归档包含指向绝对路径的硬链接：%s -> %s", name, linkname)
		}
		linkNorm := strings.TrimPrefix(linkname, "./")
		for _, seg := range strings.Split(linkNorm, "/") {
			if seg == ".." {
				return badRequest("归档包含逃逸出卷目录的硬链接：%s -> %s", name, linkname)
			}
		}
		cleanLink := path.Clean(linkNorm)
		if cleanLink == ".." || strings.HasPrefix(cleanLink, "../") {
			return badRequest("归档包含逃逸出卷目录的硬链接：%s -> %s", name, linkname)
		}
	}
	return nil
}

// ValidateTarArchiveStream inspects a .tar or .tar.gz stream for safety, structural
// validity, and size/entry limits without extracting anything to disk.
func ValidateTarArchiveStream(r io.Reader, maxUncompressed int64, maxEntries int) (*TarInspectSummary, error) {
	if maxUncompressed <= 0 {
		maxUncompressed = MaxVolumeUncompressedBytes
	}
	if maxEntries <= 0 {
		maxEntries = MaxVolumeTarEntries
	}
	br := bufio.NewReaderSize(r, 64<<10)
	peek, err := br.Peek(2)
	if err != nil {
		if errors.Is(err, io.EOF) {
			return nil, badRequest("归档文件为空")
		}
		return nil, badRequest("无法读取归档文件头：%v", err)
	}
	summary := &TarInspectSummary{}
	// Cap total decompressed stream bytes (payload + tar headers/padding allowance) to defeat
	// gzip bombs hidden in tar headers or trailing bytes after the tar EOF marker.
	maxDecompressedStream := maxUncompressed + int64(maxEntries)*1024 + (16 << 20)
	if maxDecompressedStream < maxUncompressed {
		maxDecompressedStream = maxUncompressed
	}
	var tarSrc io.Reader = br
	var gz *gzip.Reader
	var gzLimit *maxBytesLimitReader
	if peek[0] == 0x1f && peek[1] == 0x8b {
		summary.IsGzip = true
		gz, err = gzip.NewReader(br)
		if err != nil {
			return nil, badRequest("无法解析 gzip 归档文件：%v", err)
		}
		defer gz.Close()
		gzLimit = &maxBytesLimitReader{r: gz, max: maxDecompressedStream}
		tarSrc = gzLimit
	}

	tr := tar.NewReader(tarSrc)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if errors.Is(err, errUploadTooLarge) {
				return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("归档解压后体积超过上限（%s）", docker.FormatBytes(maxUncompressed))}
			}
			return nil, badRequest("归档内容不是合法的 tar 文件或已损坏：%v", err)
		}
		summary.EntryCount++
		if summary.EntryCount > maxEntries {
			return nil, badRequest("归档包含的文件条目超过安全上限（%d）", maxEntries)
		}
		if err := validateTarEntryMeta(hdr.Name, hdr.Typeflag, hdr.Linkname, hdr.Size); err != nil {
			return nil, err
		}
		if hdr.Size > 0 {
			remaining := maxUncompressed - summary.UncompressedBytes
			if remaining < 0 {
				return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("归档解压后体积超过上限（%s）", docker.FormatBytes(maxUncompressed))}
			}
			n, copyErr := io.Copy(io.Discard, io.LimitReader(tr, remaining+1))
			summary.UncompressedBytes += n
			if summary.UncompressedBytes > maxUncompressed {
				return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("归档解压后体积超过上限（%s）", docker.FormatBytes(maxUncompressed))}
			}
			if copyErr != nil {
				if errors.Is(copyErr, errUploadTooLarge) {
					return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("归档解压后体积超过上限（%s）", docker.FormatBytes(maxUncompressed))}
				}
				return nil, badRequest("读取归档数据失败，文件可能已损坏：%v", copyErr)
			}
		}
	}
	if summary.EntryCount == 0 {
		return nil, badRequest("归档中不包含任何有效 tar 条目")
	}
	if gz != nil {
		// Drain only bounded trailing tar zero-padding (<= 1 MiB) and verify gzip CRC trailer;
		// reject any oversized trailing gzip payload after tar EOF.
		const maxTrailingPadding int64 = 1 << 20
		tailN, tailErr := io.Copy(io.Discard, io.LimitReader(gzLimit, maxTrailingPadding+1))
		if errors.Is(tailErr, errUploadTooLarge) || tailN > maxTrailingPadding {
			return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("归档包含异常超长尾部解压数据，已超过安全上限（%s）", docker.FormatBytes(maxUncompressed))}
		}
		if tailErr != nil {
			return nil, badRequest("gzip 归档校验失败，文件可能已损坏：%v", tailErr)
		}
		if err := gz.Close(); err != nil {
			return nil, badRequest("gzip 归档校验失败：%v", err)
		}
	}
	return summary, nil
}

// StagedArchive describes an archive that has been validated and staged on the target host.
type StagedArchive struct {
	RemotePath        string
	IsGzip            bool
	WasEncrypted      bool
	UploadedBytes     int64
	UncompressedBytes int64
	EntryCount        int
	DeleteSourceAfter bool
}

type maxBytesLimitReader struct {
	r   io.Reader
	max int64
	n   int64
}

var errUploadTooLarge = errors.New("upload exceeds maximum allowed size")

func (m *maxBytesLimitReader) Read(p []byte) (int, error) {
	if m.n > m.max {
		return 0, errUploadTooLarge
	}
	if int64(len(p)) > m.max-m.n+1 {
		p = p[:m.max-m.n+1]
	}
	n, err := m.r.Read(p)
	m.n += int64(n)
	if m.n > m.max {
		return n, errUploadTooLarge
	}
	return n, err
}

func randomOpToken() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func cleanupRemoteStagingFile(c *sshx.Client, remotePath string) {
	if c == nil || remotePath == "" || !strings.HasPrefix(remotePath, VolumeStagingDir+"/") {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, _ = c.Run(ctx, "rm -f -- "+sshx.Quote(remotePath), sshx.RunOptions{Sudo: true})
}

func (s *Service) cleanupRemoteStagingForNode(nodeID, remotePath string) {
	if remotePath == "" || !strings.HasPrefix(remotePath, VolumeStagingDir+"/") {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_, c, err := s.remote().Connect(ctx, nodeID)
	if err != nil {
		return
	}
	cleanupRemoteStagingFile(c, remotePath)
}

const pruneStaleStagingSnippet = `find "$stage_dir" -maxdepth 1 -type f -mmin +1440 -delete 2>/dev/null || true`

// stageArchiveStream reads src (plain .tar/.tar.gz or encrypted .ndvol), decrypts if encrypted,
// validates every tar entry in-flight, and streams the plaintext tar/tar.gz directly into a
// root-only staging file on the remote host without writing to control-plane disk.
func stageArchiveStream(ctx context.Context, c *sshx.Client, opID string, src io.Reader, passphrase string, maxInputBytes, maxUncompressed int64) (*StagedArchive, error) {
	if err := sshx.ValidIdent(opID); err != nil {
		return nil, err
	}
	if maxInputBytes <= 0 {
		maxInputBytes = MaxVolumeUploadBytes
	}
	if maxUncompressed <= 0 {
		maxUncompressed = MaxVolumeUncompressedBytes
	}

	limited := &maxBytesLimitReader{r: src, max: maxInputBytes}
	br := bufio.NewReaderSize(limited, 64<<10)
	head, err := br.Peek(4)
	if err != nil {
		if errors.Is(err, errUploadTooLarge) {
			return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("上传归档体积超过上限（%s）", docker.FormatBytes(maxInputBytes))}
		}
		return nil, badRequest("无法读取归档文件头：%v", err)
	}

	var (
		plainReader  io.Reader = br
		plainCloser  io.Closer
		wasEncrypted bool
	)
	if string(head) == VolumeArchiveMagic {
		wasEncrypted = true
		if passphrase == "" {
			return nil, badRequest("该归档已加密，请填写归档解密口令")
		}
		_, dec, openErr := snapstore.OpenStream(io.NopCloser(br), VolumeArchiveMagic, passphrase)
		if openErr != nil {
			if errors.Is(openErr, snapstore.ErrPassphraseRequired) {
				return nil, badRequest("该归档已加密，请填写归档解密口令")
			}
			return nil, badRequest("无法解密归档文件：%v", openErr)
		}
		plainReader = dec
		plainCloser = dec
		defer plainCloser.Close()
	}

	// Peek gzip magic on the plaintext stream so the remote staging file name reflects its format.
	pbr := bufio.NewReaderSize(plainReader, 64<<10)
	phead, err := pbr.Peek(2)
	if err != nil {
		if wasEncrypted {
			return nil, badRequest("归档解密失败，请检查解密口令是否正确")
		}
		if errors.Is(err, errUploadTooLarge) {
			return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("上传归档体积超过上限（%s）", docker.FormatBytes(maxInputBytes))}
		}
		return nil, badRequest("无法读取归档内容：%v", err)
	}
	ext := ".tar"
	if phead[0] == 0x1f && phead[1] == 0x8b {
		ext = ".tar.gz"
	}
	stagePath := VolumeStagingDir + "/" + opID + ext

	// Pipe plaintext stream to BOTH remote staging file and in-flight tar security validator.
	valPR, valPW := io.Pipe()
	type valResult struct {
		summary *TarInspectSummary
		err     error
	}
	valCh := make(chan valResult, 1)
	go func() {
		s, verr := ValidateTarArchiveStream(valPR, maxUncompressed, MaxVolumeTarEntries)
		// Drain remaining bytes if validator finished early (e.g., after tar EOF blocks)
		// so the TeeReader does not stall.
		if verr == nil {
			_, _ = io.Copy(io.Discard, valPR)
		}
		_ = valPR.Close()
		valCh <- valResult{summary: s, err: verr}
	}()

	uploadCtx, cancelUpload := context.WithCancel(ctx)
	defer cancelUpload()

	stageScript := fmt.Sprintf(`set -eu
stage_dir=%[1]s
install -d -m 0700 "$stage_dir"
`+pruneStaleStagingSnippet+`
tmp=%[2]s.part.$$
trap 'rm -f "$tmp"' EXIT
(umask 077; cat > "$tmp")
mv -f "$tmp" %[2]s
trap - EXIT
`, sshx.Quote(VolumeStagingDir), sshx.Quote(stagePath))

	tee := io.TeeReader(pbr, valPW)
	sshErrCh := make(chan error, 1)
	go func() {
		_, rerr := c.Run(uploadCtx, stageScript, sshx.RunOptions{Sudo: true, Stdin: tee})
		_ = valPW.Close()
		sshErrCh <- rerr
	}()

	var (
		vr     valResult
		sshErr error
	)
	select {
	case vr = <-valCh:
		if vr.err != nil {
			cancelUpload()
		}
		sshErr = <-sshErrCh
	case sshErr = <-sshErrCh:
		vr = <-valCh
	}

	if limited.n > maxInputBytes {
		cleanupRemoteStagingFile(c, stagePath)
		return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("上传归档体积超过上限（%s）", docker.FormatBytes(maxInputBytes))}
	}
	if vr.err != nil {
		cleanupRemoteStagingFile(c, stagePath)
		if wasEncrypted && strings.Contains(vr.err.Error(), "authentication") {
			return nil, badRequest("归档解密失败，请检查解密口令是否正确")
		}
		return nil, vr.err
	}
	if sshErr != nil {
		cleanupRemoteStagingFile(c, stagePath)
		if wasEncrypted && strings.Contains(sshErr.Error(), "authentication") {
			return nil, badRequest("归档解密失败，请检查解密口令是否正确")
		}
		return nil, fmt.Errorf("上传归档至目标主机失败：%w", sshErr)
	}

	return &StagedArchive{
		RemotePath:        stagePath,
		IsGzip:            vr.summary.IsGzip,
		WasEncrypted:      wasEncrypted,
		UploadedBytes:     limited.n,
		UncompressedBytes: vr.summary.UncompressedBytes,
		EntryCount:        vr.summary.EntryCount,
		DeleteSourceAfter: true,
	}, nil
}

// parseQuotedTarCString parses a double-quoted C-escaped string produced by GNU tar --quoting-style=c.
// It strictly respects backslash escapes (including octal escapes like \344\270\255) and returns the
// decoded value plus the remaining unparsed suffix after the closing quote.
func parseQuotedTarCString(s string) (val string, rem string, ok bool) {
	if len(s) < 2 || s[0] != '"' {
		return "", "", false
	}
	var out []byte
	i := 1
	for i < len(s) {
		ch := s[i]
		if ch == '"' {
			return string(out), s[i+1:], true
		}
		if ch != '\\' {
			out = append(out, ch)
			i++
			continue
		}
		i++
		if i >= len(s) {
			return "", "", false
		}
		esc := s[i]
		switch esc {
		case 'a':
			out = append(out, '\a')
			i++
		case 'b':
			out = append(out, '\b')
			i++
		case 'f':
			out = append(out, '\f')
			i++
		case 'n':
			out = append(out, '\n')
			i++
		case 'r':
			out = append(out, '\r')
			i++
		case 't':
			out = append(out, '\t')
			i++
		case 'v':
			out = append(out, '\v')
			i++
		case '\\', '"', '\'', '?':
			out = append(out, esc)
			i++
		case '0', '1', '2', '3', '4', '5', '6', '7':
			v := int(esc - '0')
			i++
			for d := 0; d < 2 && i < len(s) && s[i] >= '0' && s[i] <= '7'; d++ {
				v = v*8 + int(s[i]-'0')
				i++
			}
			if v > 255 {
				return "", "", false
			}
			out = append(out, byte(v))
		default:
			return "", "", false
		}
	}
	return "", "", false
}

// parseGNUTarVerboseLine parses one line from `tar --quoting-style=c -tv` output.
// With --quoting-style=c, GNU tar always quotes both the entry path and link target in C double quotes:
//
//	drwxr-xr-x 0/0               0 2026-12-08 14:00 "./"
//	-rw-r--r-- 999/999       12345 2026-12-08 14:00 "./pgdata/PG_VERSION"
//	lrwxrwxrwx 0/0               0 2026-12-08 14:00 "./name -> tricky" -> "release-1"
//	hrw-r--r-- 0/0               0 2026-12-08 14:00 "./hardlink" link to "./target"
func parseGNUTarVerboseLine(line string) (name string, typeflag byte, linkname string, size int64, ok bool) {
	line = strings.TrimRight(line, "\r\n")
	if len(line) < 10 {
		return "", 0, "", 0, false
	}
	switch line[0] {
	case '-':
		typeflag = tar.TypeReg
	case 'd':
		typeflag = tar.TypeDir
	case 'l':
		typeflag = tar.TypeSymlink
	case 'h':
		typeflag = tar.TypeLink
	case 'c':
		typeflag = tar.TypeChar
	case 'b':
		typeflag = tar.TypeBlock
	case 'p':
		typeflag = tar.TypeFifo
	default:
		return "", 0, "", 0, false
	}
	// Fields: perms, owner/group, size (or major,minor for devices), date, time, rest(quoted name [-> quoted link | link to quoted target]).
	fields := strings.Fields(line)
	if len(fields) < 6 {
		return "", 0, "", 0, false
	}
	if typeflag != tar.TypeChar && typeflag != tar.TypeBlock {
		sz, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil {
			return "", 0, "", 0, false
		}
		size = sz
	}
	// Locate the start of the 6th token (filename) preserving spaces inside the name.
	pos := 0
	for col := 0; col < 5; col++ {
		for pos < len(line) && (line[pos] == ' ' || line[pos] == '\t') {
			pos++
		}
		for pos < len(line) && line[pos] != ' ' && line[pos] != '\t' {
			pos++
		}
	}
	for pos < len(line) && (line[pos] == ' ' || line[pos] == '\t') {
		pos++
	}
	if pos >= len(line) {
		return "", 0, "", 0, false
	}
	rest := line[pos:]

	parsedName, rem, parsedOK := parseQuotedTarCString(rest)
	if !parsedOK {
		return "", 0, "", 0, false
	}

	switch typeflag {
	case tar.TypeSymlink:
		if !strings.HasPrefix(rem, " -> ") {
			return "", 0, "", 0, false
		}
		parsedLink, tail, linkOK := parseQuotedTarCString(strings.TrimPrefix(rem, " -> "))
		if !linkOK || tail != "" {
			return "", 0, "", 0, false
		}
		return parsedName, typeflag, parsedLink, size, true
	case tar.TypeLink:
		if !strings.HasPrefix(rem, " link to ") {
			return "", 0, "", 0, false
		}
		parsedLink, tail, linkOK := parseQuotedTarCString(strings.TrimPrefix(rem, " link to "))
		if !linkOK || tail != "" {
			return "", 0, "", 0, false
		}
		return parsedName, typeflag, parsedLink, size, true
	default:
		if rem != "" {
			return "", 0, "", 0, false
		}
		return parsedName, typeflag, "", size, true
	}
}

// validateGNUTarListing validates the full output of `tar --quoting-style=c -tv`.
func validateGNUTarListing(listing io.Reader, maxUncompressed int64, maxEntries int) (*TarInspectSummary, error) {
	if maxUncompressed <= 0 {
		maxUncompressed = MaxVolumeUncompressedBytes
	}
	if maxEntries <= 0 {
		maxEntries = MaxVolumeTarEntries
	}
	sc := bufio.NewScanner(listing)
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	summary := &TarInspectSummary{}
	for sc.Scan() {
		line := sc.Text()
		if strings.TrimSpace(line) == "" {
			continue
		}
		name, tf, link, sz, ok := parseGNUTarVerboseLine(line)
		if !ok {
			return nil, badRequest("无法安全解析远端 tar 目录列表：%s", line)
		}
		summary.EntryCount++
		if summary.EntryCount > maxEntries {
			return nil, badRequest("归档包含的文件条目超过安全上限（%d）", maxEntries)
		}
		if err := validateTarEntryMeta(name, tf, link, sz); err != nil {
			return nil, err
		}
		summary.UncompressedBytes += sz
		if summary.UncompressedBytes > maxUncompressed {
			return nil, &auth.Error{Status: 413, Code: "archive_too_large", Message: fmt.Sprintf("归档解压后体积超过上限（%s）", docker.FormatBytes(maxUncompressed))}
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("读取远端 tar 列表失败：%w", err)
	}
	if summary.EntryCount == 0 {
		return nil, badRequest("归档中不包含任何有效 tar 条目")
	}
	return summary, nil
}

// validateRemoteArchivePath rejects pseudo-filesystems and malformed paths for node-local browsing/import.
func validateNodeLocalPath(p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", badRequest("路径不能为空")
	}
	if strings.ContainsRune(p, '\x00') || strings.ContainsAny(p, "\r\n") {
		return "", badRequest("路径包含非法字符")
	}
	if !strings.HasPrefix(p, "/") {
		return "", badRequest("节点路径必须为绝对路径")
	}
	cleaned := path.Clean(p)
	for _, blocked := range []string{"/proc", "/sys", "/dev"} {
		if cleaned == blocked || strings.HasPrefix(cleaned, blocked+"/") {
			return "", badRequest("不允许访问系统伪文件系统目录 %s", blocked)
		}
	}
	return cleaned, nil
}

// prepareNodeLocalArchive validates an archive file already present on the target node.
// Plaintext .tar/.tar.gz archives are validated directly on the node without control-plane transfer;
// encrypted .ndvol archives are streamed through the control plane to decrypt and validate into staging.
func prepareNodeLocalArchive(ctx context.Context, c *sshx.Client, opID, localPath, targetDir, passphrase string, maxUncompressed int64) (*StagedArchive, error) {
	cleaned, err := validateNodeLocalPath(localPath)
	if err != nil {
		return nil, err
	}
	if maxUncompressed <= 0 {
		maxUncompressed = MaxVolumeUncompressedBytes
	}

	probeScript := fmt.Sprintf(`set -eu
src=%[1]s
dst=%[2]s
if [ ! -e "$src" ]; then echo "NOT_FOUND" >&2; exit 10; fi
real=$(realpath -e "$src")
case "$real" in
  /proc|/proc/*|/sys|/sys/*|/dev|/dev/*) echo "FORBIDDEN_FS" >&2; exit 11 ;;
esac
if [ ! -f "$real" ]; then echo "NOT_REGULAR" >&2; exit 12; fi
if [ -n "$dst" ] && [ -d "$dst" ]; then
  dst_real=$(realpath -e "$dst")
  case "$real" in
    "$dst_real"|"$dst_real"/*) echo "INSIDE_TARGET" >&2; exit 13 ;;
  esac
fi
sz=$(stat -c '%%s' "$real")
magic=$(od -An -tx1 -N4 "$real" | tr -d ' \t\n\r')
gnu_quote=0
if tar --help 2>/dev/null | grep -q -- '--quoting-style'; then gnu_quote=1; fi
printf '%%s\t%%s\t%%s\t%%s\n' "$real" "$sz" "$magic" "$gnu_quote"
`, sshx.Quote(cleaned), sshx.Quote(targetDir))

	res, err := c.Run(ctx, probeScript, sshx.RunOptions{Sudo: true})
	if err != nil {
		stderr := ""
		if res != nil {
			stderr = strings.TrimSpace(string(res.Stderr))
		}
		switch {
		case strings.Contains(stderr, "NOT_FOUND"):
			return nil, &auth.Error{Status: 404, Code: "not_found", Message: fmt.Sprintf("节点上不存在文件：%s", cleaned)}
		case strings.Contains(stderr, "FORBIDDEN_FS"):
			return nil, badRequest("不允许从系统伪文件系统导入：%s", cleaned)
		case strings.Contains(stderr, "NOT_REGULAR"):
			return nil, badRequest("所选路径不是普通归档文件：%s", cleaned)
		case strings.Contains(stderr, "INSIDE_TARGET"):
			return nil, badRequest("源归档文件不能位于目标卷目录内部，请先移至其他目录后再导入")
		default:
			return nil, fmt.Errorf("检查节点本地文件失败：%w", err)
		}
	}
	parts := strings.Split(strings.TrimSpace(string(res.Stdout)), "\t")
	if len(parts) < 4 {
		return nil, fmt.Errorf("无法解析节点本地文件探测结果")
	}
	realPath := parts[0]
	fileSize, _ := strconv.ParseInt(parts[1], 10, 64)
	magicHex := strings.ToLower(strings.TrimSpace(parts[2]))
	hasGNUQuote := parts[3] == "1"
	if fileSize <= 0 {
		return nil, badRequest("所选归档文件为空")
	}

	// Encrypted .ndvol ("NDVL" = 4e44564c) or non-GNU tar fallback: stream through control plane
	// to decrypt/validate and stage onto remote host without storing on control-plane disk.
	isEncrypted := strings.HasPrefix(magicHex, "4e44564c")
	if isEncrypted || !hasGNUQuote {
		if isEncrypted && passphrase == "" {
			return nil, badRequest("该归档已加密，请填写归档解密口令")
		}
		readCtx, cancelRead := context.WithCancel(ctx)
		defer cancelRead()
		pr, pw := io.Pipe()
		readErrCh := make(chan error, 1)
		go func() {
			_, rerr := c.Run(readCtx, "cat -- "+sshx.Quote(realPath), sshx.RunOptions{Sudo: true, Stdout: pw})
			if rerr != nil {
				_ = pw.CloseWithError(rerr)
			} else {
				_ = pw.Close()
			}
			readErrCh <- rerr
		}()
		staged, stageErr := stageArchiveStream(ctx, c, opID, pr, passphrase, maxUncompressed, maxUncompressed)
		if stageErr != nil {
			// Cancel the remote SSH cat session before waiting on readErrCh; otherwise a large
			// file blocks on SSH channel flow control after pr is closed and hangs until timeout.
			cancelRead()
		}
		_ = pr.Close()
		readErr := <-readErrCh
		if stageErr != nil {
			return nil, stageErr
		}
		if readErr != nil {
			cleanupRemoteStagingFile(c, staged.RemotePath)
			return nil, fmt.Errorf("读取节点本地归档失败：%w", readErr)
		}
		return staged, nil
	}

	// Plaintext .tar.gz / .tar on GNU tar: copy into root-only staging dir first so the file
	// validated here is the exact immutable copy extracted by the async task (prevents TOCTOU swaps
	// while never modifying or deleting the user's original local archive).
	isGzip := strings.HasPrefix(magicHex, "1f8b")
	ext := ".tar"
	tarFlags := "-tvf"
	if isGzip {
		ext = ".tar.gz"
		tarFlags = "-tzvf"
	}
	stagePath := VolumeStagingDir + "/" + opID + ext
	needStageBytes := fileSize + (16 << 20)
	copyScript := fmt.Sprintf(`set -eu
src=%[1]s
stage_dir=%[2]s
stage_file=%[3]s
need_bytes=%[4]d
install -d -m 0700 "$stage_dir"
`+pruneStaleStagingSnippet+`
avail=$(df -PB1 "$stage_dir" | awk 'NR==2 {print $4}')
if [ -n "$avail" ] && [ "$avail" -lt "$need_bytes" ]; then
  echo "STAGING_NO_SPACE" >&2
  exit 14
fi
tmp="${stage_file}.part.$$"
trap 'rm -f "$tmp"' EXIT
(umask 077; cp -- "$src" "$tmp")
chmod 0600 "$tmp"
mv -f "$tmp" "$stage_file"
trap - EXIT
`, sshx.Quote(realPath), sshx.Quote(VolumeStagingDir), sshx.Quote(stagePath), needStageBytes)
	if cpRes, cpErr := c.Run(ctx, copyScript, sshx.RunOptions{Sudo: true}); cpErr != nil {
		stderr := ""
		if cpRes != nil {
			stderr = strings.TrimSpace(string(cpRes.Stderr))
		}
		if strings.Contains(stderr, "STAGING_NO_SPACE") {
			return nil, badRequest("宿主机暂存目录（%s）剩余空间不足，无法暂存待校验归档副本", VolumeStagingDir)
		}
		return nil, fmt.Errorf("复制节点归档到受保护暂存目录失败：%w", cpErr)
	}

	listScript := fmt.Sprintf("LC_ALL=C tar --quoting-style=c %s %s", tarFlags, sshx.Quote(stagePath))
	pr, pw := io.Pipe()
	type listResult struct {
		summary *TarInspectSummary
		err     error
	}
	valCh := make(chan listResult, 1)
	go func() {
		s, verr := validateGNUTarListing(pr, maxUncompressed, MaxVolumeTarEntries)
		if verr == nil {
			_, _ = io.Copy(io.Discard, pr)
		}
		_ = pr.Close()
		valCh <- listResult{summary: s, err: verr}
	}()

	listCtx, cancelList := context.WithCancel(ctx)
	defer cancelList()
	var stderrBuf bytes.Buffer
	sshErrCh := make(chan error, 1)
	go func() {
		_, rerr := c.Run(listCtx, listScript, sshx.RunOptions{Sudo: true, Stdout: pw, Stderr: &stderrBuf})
		_ = pw.Close()
		sshErrCh <- rerr
	}()

	var (
		lr     listResult
		sshErr error
	)
	select {
	case lr = <-valCh:
		if lr.err != nil {
			cancelList()
		}
		sshErr = <-sshErrCh
	case sshErr = <-sshErrCh:
		lr = <-valCh
	}

	if lr.err != nil {
		cleanupRemoteStagingFile(c, stagePath)
		return nil, lr.err
	}
	if sshErr != nil {
		cleanupRemoteStagingFile(c, stagePath)
		msg := strings.TrimSpace(stderrBuf.String())
		if msg != "" {
			return nil, badRequest("归档文件不是合法的 tar/tar.gz 或已损坏：%s", msg)
		}
		return nil, badRequest("归档文件校验失败：%v", sshErr)
	}
	return &StagedArchive{
		RemotePath:        stagePath,
		IsGzip:            isGzip,
		WasEncrypted:      false,
		UploadedBytes:     fileSize,
		UncompressedBytes: lr.summary.UncompressedBytes,
		EntryCount:        lr.summary.EntryCount,
		DeleteSourceAfter: true, // Cleans up our protected staging copy; user's original archive is untouched.
	}, nil
}

const hostVolumePathGuardShell = `
_nd_check_hv_path() {
  _p="$1"
  case "$_p" in
    /|""|/etc|/etc/*|/usr|/usr/*|/bin|/bin/*|/sbin|/sbin/*|/lib|/lib/*|/boot|/boot/*|/proc|/proc/*|/sys|/sys/*|/dev|/dev/*|/run|/run/*|/var/lib/docker|/var/lib/docker/*)
      echo "resolved host volume path is in a forbidden system directory: $_p" >&2
      return 1
      ;;
    /opt/nomad-deck|/opt/nomad-deck/*)
      case "$_p" in
        /opt/nomad-deck/nomad/volumes/*) ;;
        *)
          echo "resolved host volume path under /opt/nomad-deck must be inside /opt/nomad-deck/nomad/volumes/: $_p" >&2
          return 1
          ;;
      esac
      ;;
  esac
  return 0
}
_nd_resolve_planned_path() {
  _cur="$1"
  _suffix=""
  while [ ! -e "$_cur" ] && [ "$_cur" != "/" ]; do
    _base=$(basename "$_cur")
    if [ -z "$_suffix" ]; then
      _suffix="$_base"
    else
      _suffix="$_base/$_suffix"
    fi
    _cur=$(dirname "$_cur")
  done
  _anc=$(realpath -e "$_cur")
  if [ -z "$_suffix" ]; then
    printf '%s\n' "$_anc"
  elif [ "$_anc" = "/" ]; then
    printf '/%s\n' "$_suffix"
  else
    printf '%s/%s\n' "$_anc" "$_suffix"
  fi
}
`

// buildVolumeExtractScript builds a fixed-template POSIX shell script that validates disk space,
// enforces target path safety (including before/after directory creation for Host Volumes),
// performs an atomic backup-and-rollback extraction for replace mode (rolling back on both
// partial move failures and tar failures while preserving mountpoint root and lost+found),
// or extracts in-place for merge mode.
func buildVolumeExtractScript(targetDir string, staged *StagedArchive, mode, opID string, createTargetDir, enforceHostVolumePath bool) string {
	tarFlags := "-xpf"
	if staged.IsGzip {
		tarFlags = "-xzpf"
	}
	needBytes := staged.UncompressedBytes + (16 << 20)
	if needBytes < 16<<20 {
		needBytes = 16 << 20
	}
	hvGuardDef := ""
	hvGuardPre := ""
	hvGuardPost := ""
	if enforceHostVolumePath {
		hvGuardDef = hostVolumePathGuardShell
		hvGuardPre = `planned_dst=$(_nd_resolve_planned_path "$dst")
_nd_check_hv_path "$planned_dst"`
		hvGuardPost = `_nd_check_hv_path "$dst_real"`
	}
	createSnippet := ""
	if createTargetDir {
		createSnippet = `if [ ! -e "$dst" ]; then install -d -m 0755 "$dst"; fi`
	}
	cleanupSrc := ""
	if staged.DeleteSourceAfter {
		cleanupSrc = `rm -f -- "$src"`
	}
	return fmt.Sprintf(`set -eu
src=%[1]s
dst=%[2]s
mode=%[3]s
backup_name=%[4]s
need_bytes=%[5]d
%[6]s
if [ ! -f "$src" ] || [ -L "$src" ]; then
  echo "source archive is missing or not a regular file" >&2
  exit 2
fi
%[7]s
%[8]s
if [ ! -d "$dst" ] || [ -L "$dst" ]; then
  echo "target volume directory does not exist or is a symlink" >&2
  exit 3
fi

src_real=$(realpath -e "$src")
dst_real=$(realpath -e "$dst")
%[9]s
case "$src_real" in
  "$dst_real"|"$dst_real"/*)
    echo "source archive cannot reside inside target volume directory" >&2
    exit 4
    ;;
esac

avail=$(df -PB1 "$dst_real" | awk 'NR==2 {print $4}')
if [ -n "$avail" ] && [ "$avail" -lt "$need_bytes" ]; then
  echo "insufficient disk space on target volume filesystem: avail=${avail} need=${need_bytes}" >&2
  exit 5
fi

orig_owner=$(stat -c '%%u:%%g' "$dst_real")
orig_mode=$(stat -c '%%a' "$dst_real")

if [ "$mode" = "replace" ]; then
  # Refuse replace mode if any nested filesystem mountpoint exists beneath dst_real,
  # preventing recursive backup cleanup from crossing mount boundaries and deleting mounted data.
  if [ -r /proc/mounts ]; then
    while IFS=' ' read -r _ _mp _; do
      _mp_unesc=$(printf '%%b' "$_mp")
      case "$_mp_unesc" in
        "$dst_real"/*)
          echo "target volume contains nested mountpoint ($_mp_unesc); refusing replace mode" >&2
          exit 7
          ;;
      esac
    done < /proc/mounts
  fi

  backup_dir="$dst_real/$backup_name"
  mkdir -m 0700 "$backup_dir"
  _nd_restore_on_error() {
    _rc=$?
    trap - EXIT
    echo "replace operation failed (exit=${_rc}), rolling back previous volume contents..." >&2
    for item in "$dst_real"/* "$dst_real"/.[!.]* "$dst_real"/..?*; do
      [ -e "$item" ] || [ -L "$item" ] || continue
      base=$(basename "$item")
      if [ "$base" = "$backup_name" ] || [ "$base" = "lost+found" ]; then
        continue
      fi
      if [ -e "$backup_dir/$base" ] || [ -L "$backup_dir/$base" ]; then
        rm -rf -- "$item" 2>/dev/null || true
      elif [ "${_nd_tar_started:-0}" = "1" ]; then
        rm -rf -- "$item" 2>/dev/null || true
      fi
    done
    _nd_restore_failed=0
    if [ -d "$backup_dir" ]; then
      for item in "$backup_dir"/* "$backup_dir"/.[!.]* "$backup_dir"/..?*; do
        [ -e "$item" ] || [ -L "$item" ] || continue
        if ! mv -- "$item" "$dst_real/"; then
          _nd_restore_failed=1
        fi
      done
      if [ "$_nd_restore_failed" -eq 0 ]; then
        if ! rmdir -- "$backup_dir" 2>/dev/null; then
          _nd_restore_failed=1
        fi
      fi
      if [ "$_nd_restore_failed" -ne 0 ]; then
        echo "WARNING: rollback could not restore every entry; remaining original files are preserved at $backup_dir" >&2
      fi
    fi
    chown "$orig_owner" "$dst_real" 2>/dev/null || true
    chmod "$orig_mode" "$dst_real" 2>/dev/null || true
    %[11]s
    exit "$_rc"
  }
  _nd_tar_started=0
  trap '_nd_restore_on_error' EXIT

  for item in "$dst_real"/* "$dst_real"/.[!.]* "$dst_real"/..?*; do
    [ -e "$item" ] || [ -L "$item" ] || continue
    base=$(basename "$item")
    if [ "$base" = "$backup_name" ] || [ "$base" = "lost+found" ]; then
      continue
    fi
    mv -- "$item" "$backup_dir/"
  done

  _nd_tar_started=1
  tar --numeric-owner %[10]s "$src_real" -C "$dst_real"
  trap - EXIT
  rm -rf -- "$backup_dir"
else
  tar --numeric-owner %[10]s "$src_real" -C "$dst_real"
fi

%[11]s
echo "Volume import completed successfully (entries=%[12]d, uncompressed=%[13]d bytes)"
`, sshx.Quote(staged.RemotePath), sshx.Quote(targetDir), sshx.Quote(mode), sshx.Quote(".nd-backup-"+opID),
		needBytes, hvGuardDef, hvGuardPre, createSnippet, hvGuardPost, tarFlags, cleanupSrc, staged.EntryCount, staged.UncompressedBytes)
}
