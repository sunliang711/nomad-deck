package nomad

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"io"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/snapstore"
)

type tarSpecEntry struct {
	Name     string
	Typeflag byte
	Body     string
	Linkname string
}

func makeTarArchive(t *testing.T, gzipped bool, entries []tarSpecEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	var w io.Writer = &buf
	var gz *gzip.Writer
	if gzipped {
		gz = gzip.NewWriter(&buf)
		w = gz
	}
	tw := tar.NewWriter(w)
	for _, e := range entries {
		tf := e.Typeflag
		if tf == 0 {
			tf = tar.TypeReg
		}
		hdr := &tar.Header{
			Name:     e.Name,
			Typeflag: tf,
			Mode:     0o644,
			Linkname: e.Linkname,
			Size:     int64(len(e.Body)),
		}
		if tf == tar.TypeDir {
			hdr.Mode = 0o755
			hdr.Size = 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if tf == tar.TypeReg && len(e.Body) > 0 {
			if _, err := tw.Write([]byte(e.Body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if gz != nil {
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return buf.Bytes()
}

func TestValidateTarArchiveStream(t *testing.T) {
	t.Run("valid tar.gz with dotfiles and intra-volume symlink", func(t *testing.T) {
		raw := makeTarArchive(t, true, []tarSpecEntry{
			{Name: "./", Typeflag: tar.TypeDir},
			{Name: "./.env", Body: "FOO=bar\n"},
			{Name: "./sub/", Typeflag: tar.TypeDir},
			{Name: "./sub/data.txt", Body: "hello world"},
			{Name: "./sub/link", Typeflag: tar.TypeSymlink, Linkname: "../.env"},
			{Name: "./sub/hard", Typeflag: tar.TypeLink, Linkname: "./.env"},
		})
		sum, err := ValidateTarArchiveStream(bytes.NewReader(raw), 1<<20, 100)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !sum.IsGzip {
			t.Fatal("expected IsGzip=true")
		}
		if sum.EntryCount != 6 {
			t.Fatalf("EntryCount=%d want 6", sum.EntryCount)
		}
		if sum.UncompressedBytes != int64(len("FOO=bar\n")+len("hello world")) {
			t.Fatalf("UncompressedBytes=%d", sum.UncompressedBytes)
		}
	})

	t.Run("valid plain tar", func(t *testing.T) {
		raw := makeTarArchive(t, false, []tarSpecEntry{
			{Name: "app.db", Body: "sqlite"},
		})
		sum, err := ValidateTarArchiveStream(bytes.NewReader(raw), 1<<20, 100)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if sum.IsGzip {
			t.Fatal("expected IsGzip=false")
		}
		if sum.EntryCount != 1 {
			t.Fatalf("EntryCount=%d want 1", sum.EntryCount)
		}
	})

	badCases := []struct {
		name    string
		entries []tarSpecEntry
		wantSub string
	}{
		{
			name:    "absolute path",
			entries: []tarSpecEntry{{Name: "/etc/passwd", Body: "x"}},
			wantSub: "绝对路径",
		},
		{
			name:    "parent traversal",
			entries: []tarSpecEntry{{Name: "a/../../evil", Body: "x"}},
			wantSub: "上级目录跳转",
		},
		{
			name:    "escaping relative symlink",
			entries: []tarSpecEntry{{Name: "sub/link", Typeflag: tar.TypeSymlink, Linkname: "../../etc/shadow"}},
			wantSub: "逃逸出卷目录的符号链接",
		},
		{
			name:    "absolute symlink",
			entries: []tarSpecEntry{{Name: "link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"}},
			wantSub: "绝对路径的符号链接",
		},
		{
			name:    "escaping hardlink",
			entries: []tarSpecEntry{{Name: "hl", Typeflag: tar.TypeLink, Linkname: "../outside"}},
			wantSub: "逃逸出卷目录的硬链接",
		},
		{
			name:    "char device",
			entries: []tarSpecEntry{{Name: "devnull", Typeflag: tar.TypeChar}},
			wantSub: "设备节点",
		},
		{
			name:    "block device",
			entries: []tarSpecEntry{{Name: "sda", Typeflag: tar.TypeBlock}},
			wantSub: "设备节点",
		},
		{
			name:    "fifo",
			entries: []tarSpecEntry{{Name: "pipe", Typeflag: tar.TypeFifo}},
			wantSub: "设备节点或管道",
		},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			raw := makeTarArchive(t, true, tc.entries)
			_, err := ValidateTarArchiveStream(bytes.NewReader(raw), 1<<20, 100)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.wantSub)
			}
			if !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("err=%q want substring %q", err.Error(), tc.wantSub)
			}
		})
	}

	t.Run("zip bomb uncompressed limit", func(t *testing.T) {
		raw := makeTarArchive(t, true, []tarSpecEntry{
			{Name: "big.bin", Body: strings.Repeat("A", 2048)},
		})
		_, err := ValidateTarArchiveStream(bytes.NewReader(raw), 1024, 100)
		if err == nil || !strings.Contains(err.Error(), "上限") {
			t.Fatalf("expected size limit error, got %v", err)
		}
	})

	t.Run("entry count limit", func(t *testing.T) {
		raw := makeTarArchive(t, true, []tarSpecEntry{
			{Name: "a", Body: "1"},
			{Name: "b", Body: "2"},
			{Name: "c", Body: "3"},
		})
		_, err := ValidateTarArchiveStream(bytes.NewReader(raw), 1<<20, 2)
		if err == nil || !strings.Contains(err.Error(), "条目超过安全上限") {
			t.Fatalf("expected entry limit error, got %v", err)
		}
	})

	t.Run("trailing gzip bomb after tar EOF rejected", func(t *testing.T) {
		plainTar := makeTarArchive(t, false, []tarSpecEntry{
			{Name: "small.txt", Body: "ok"},
		})
		// Append 2 MiB of zero bytes after tar EOF inside the same gzip stream.
		var gzBuf bytes.Buffer
		gz := gzip.NewWriter(&gzBuf)
		_, _ = gz.Write(plainTar)
		_, _ = gz.Write(make([]byte, 2<<20))
		_ = gz.Close()

		_, err := ValidateTarArchiveStream(bytes.NewReader(gzBuf.Bytes()), 1<<20, 100)
		if err == nil || !strings.Contains(err.Error(), "上限") {
			t.Fatalf("expected trailing gzip bomb rejection, got %v", err)
		}
	})

	t.Run("non-tar data rejected", func(t *testing.T) {
		_, err := ValidateTarArchiveStream(strings.NewReader("this is definitely not a tar file"), 1<<20, 100)
		if err == nil {
			t.Fatal("expected error for non-tar input")
		}
	})
}

func TestValidateGNUTarListing(t *testing.T) {
	listing := strings.Join([]string{
		`drwxr-xr-x 0/0               0 2026-12-08 14:00 "./"`,
		`-rw-r--r-- 999/999         512 2026-12-08 14:00 "./pgdata/PG_VERSION"`,
		`-rw-r--r-- 0/0              10 2026-12-08 14:00 "./\344\270\255\346\226\207.txt"`,
		`lrwxrwxrwx 0/0               0 2026-12-08 14:00 "./pgdata/name -> tricky" -> "PG_VERSION"`,
		`hrw-r--r-- 0/0               0 2026-12-08 14:00 "./pgdata/hlink link to fake" link to "./pgdata/PG_VERSION"`,
	}, "\n")
	sum, err := validateGNUTarListing(strings.NewReader(listing), 1<<20, 100)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if sum.EntryCount != 5 || sum.UncompressedBytes != 522 {
		t.Fatalf("unexpected summary: %+v", sum)
	}

	// Tricky filename with embedded " -> " pointing to an escaping symlink MUST be rejected.
	trickyEscape := `lrwxrwxrwx 0/0 0 2026-12-08 14:00 "./safe -> inside" -> "../../etc/passwd"`
	if _, err := validateGNUTarListing(strings.NewReader(trickyEscape), 1<<20, 100); err == nil {
		t.Fatal("expected error for escaping symlink whose filename contains ' -> '")
	}

	trickyHardEscape := `hrw-r--r-- 0/0 0 2026-12-08 14:00 "./a link to b" link to "../outside"`
	if _, err := validateGNUTarListing(strings.NewReader(trickyHardEscape), 1<<20, 100); err == nil {
		t.Fatal("expected error for escaping hardlink whose filename contains ' link to '")
	}

	// Unquoted or trailing junk lines must be rejected.
	for _, bad := range []string{
		`-rw-r--r-- 0/0 10 2026-12-08 14:00 ./unquoted.txt`,
		`-rw-r--r-- 0/0 10 2026-12-08 14:00 "./ok.txt" trailing`,
		`lrwxrwxrwx 0/0 0 2026-12-08 14:00 "./escape" -> "../../etc/passwd"`,
		`crw-rw-rw- 0/0 1,3 2026-12-08 14:00 "./null"`,
	} {
		if _, err := validateGNUTarListing(strings.NewReader(bad), 1<<20, 100); err == nil {
			t.Fatalf("expected error for GNU tar line %q", bad)
		}
	}
}

func TestVolumeEncryptedArchiveRoundTrip(t *testing.T) {
	plainTarGz := makeTarArchive(t, true, []tarSpecEntry{
		{Name: "./", Typeflag: tar.TypeDir},
		{Name: "./secret.txt", Body: "encrypted volume payload"},
	})
	var sealed bytes.Buffer
	meta := VolumeArchiveMeta{
		Kind:       "docker_local",
		NodeName:   "node-1",
		VolumeName: "pgdata",
		Format:     "tar.gz",
		CreatedAt:  time.Now().UTC(),
	}
	if err := snapstore.SealStream(&sealed, bytes.NewReader(plainTarGz), VolumeArchiveMagic, meta, "secret123"); err != nil {
		t.Fatalf("SealStream: %v", err)
	}
	if !bytes.HasPrefix(sealed.Bytes(), []byte(VolumeArchiveMagic)) {
		t.Fatal("expected NDVL magic prefix")
	}
	// Wrong passphrase fails.
	_, badR, err := snapstore.OpenStream(io.NopCloser(bytes.NewReader(sealed.Bytes())), VolumeArchiveMagic, "wrongpass")
	if err == nil {
		_, readErr := io.ReadAll(badR)
		_ = badR.Close()
		if readErr == nil {
			t.Fatal("expected auth error for wrong passphrase")
		}
	}
	// Correct passphrase decrypts cleanly and passes ValidateTarArchiveStream.
	_, okR, err := snapstore.OpenStream(io.NopCloser(bytes.NewReader(sealed.Bytes())), VolumeArchiveMagic, "secret123")
	if err != nil {
		t.Fatalf("OpenStream: %v", err)
	}
	defer okR.Close()
	sum, err := ValidateTarArchiveStream(okR, 1<<20, 100)
	if err != nil {
		t.Fatalf("ValidateTarArchiveStream on decrypted stream: %v", err)
	}
	if !sum.IsGzip || sum.EntryCount != 2 {
		t.Fatalf("unexpected summary: %+v", sum)
	}
}

func TestVolumeTicketStore(t *testing.T) {
	var st volumeTicketStore
	pub, err := st.Issue(VolumeExportTicket{
		SessionID:  "s1",
		AdminID:    "a1",
		Kind:       "docker_local",
		NodeID:     "n1",
		VolumeName: "pgdata",
		Passphrase: "secret-pass",
	})
	if err != nil {
		t.Fatal(err)
	}
	if pub.Passphrase != "" {
		t.Fatal("public ticket response must not expose passphrase")
	}
	// Wrong session must be rejected without consuming the ticket.
	if _, err := st.Redeem(pub.ID, "s2", "a1", "docker_local", "", "n1", "pgdata"); err == nil {
		t.Fatal("expected session mismatch rejection")
	}
	// Valid redeem succeeds and returns passphrase once.
	got, err := st.Redeem(pub.ID, "s1", "a1", "docker_local", "", "n1", "pgdata")
	if err != nil {
		t.Fatalf("Redeem: %v", err)
	}
	if got.Passphrase != "secret-pass" {
		t.Fatalf("passphrase=%q want secret-pass", got.Passphrase)
	}
	// Replay fails.
	if _, err := st.Redeem(pub.ID, "s1", "a1", "docker_local", "", "n1", "pgdata"); err == nil {
		t.Fatal("expected replay rejection")
	}

	// Active expiry zeroes passphrase and deletes entry.
	pub2, err := st.Issue(VolumeExportTicket{
		SessionID:  "s1",
		AdminID:    "a1",
		Kind:       "docker_local",
		NodeID:     "n1",
		VolumeName: "pgdata",
		Passphrase: "ephemeral-secret",
	})
	if err != nil {
		t.Fatal(err)
	}
	st.mu.Lock()
	entry := st.tickets[pub2.ID]
	st.mu.Unlock()
	st.expire(pub2.ID)
	if entry.Passphrase != "" {
		t.Fatal("expired ticket must clear passphrase from memory")
	}
	if _, err := st.Redeem(pub2.ID, "s1", "a1", "docker_local", "", "n1", "pgdata"); err == nil {
		t.Fatal("expected expired ticket rejection")
	}
}

func TestBuildVolumeExtractScript(t *testing.T) {
	staged := &StagedArchive{
		RemotePath:        VolumeStagingDir + "/op1.tar.gz",
		IsGzip:            true,
		UncompressedBytes: 1024,
		EntryCount:        5,
		DeleteSourceAfter: true,
	}
	script := buildVolumeExtractScript("/var/lib/docker/volumes/pgdata/_data", staged, VolumeImportReplace, "op1", false, false)
	for _, want := range []string{
		"tar --numeric-owner -xzpf",
		".nd-backup-op1",
		`lost+found`,
		`trap '_nd_restore_on_error' EXIT`,
		`/proc/mounts`,
		`refusing replace mode`,
		`remaining original files are preserved at $backup_dir`,
		`rm -f -- "$src"`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("expected script to contain %q\n%s", want, script)
		}
	}
	if strings.Contains(script, `rmdir -- "$backup_dir" 2>/dev/null || rm -rf -- "$backup_dir"`) {
		t.Fatal("rollback path must never rm -rf backup_dir when restore fails")
	}
	// Rollback trap must be armed BEFORE moving any existing entries into backup_dir.
	trapIdx := strings.Index(script, "trap '_nd_restore_on_error' EXIT")
	mvIdx := strings.Index(script, `mv -- "$item" "$backup_dir/"`)
	if trapIdx < 0 || mvIdx < 0 || trapIdx > mvIdx {
		t.Fatalf("rollback trap (idx=%d) must be registered before backup move loop (idx=%d)", trapIdx, mvIdx)
	}

	hvStaged := &StagedArchive{
		RemotePath:        VolumeStagingDir + "/op2.tar",
		IsGzip:            false,
		UncompressedBytes: 1024,
		EntryCount:        5,
		DeleteSourceAfter: true,
	}
	hvScript := buildVolumeExtractScript("/opt/nomad-deck/nomad/volumes/pg", hvStaged, VolumeImportMerge, "op2", true, true)
	for _, want := range []string{
		"install -d -m 0755",
		"_nd_resolve_planned_path",
		"_nd_check_hv_path \"$planned_dst\"",
		"_nd_check_hv_path \"$dst_real\"",
	} {
		if !strings.Contains(hvScript, want) {
			t.Fatalf("expected host volume script to contain %q\n%s", want, hvScript)
		}
	}
}
