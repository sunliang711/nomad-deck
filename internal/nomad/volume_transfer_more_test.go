package nomad

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"nomad-deck/internal/cluster"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/snapstore"
	"nomad-deck/internal/sshx"
)

func TestParseNodeFSBrowseOutput(t *testing.T) {
	raw := strings.Join([]string{
		"__ND_REAL__\t/var/backups",
		"__ND_SHORTCUT__\t/opt/nomad-deck",
		"__ND_SHORTCUT__\t/var/backups",
		"__ND_ITEM__\t0\t0\t1024\t1765171200\tnotes.txt",
		"__ND_ITEM__\t1\t0\t4096\t1765171200\tsubdir",
		"__ND_ITEM__\t0\t0\t2048\t1765171200\tpgdata.tar.gz",
		"__ND_ITEM__\t0\t0\t4096\t1765171200\tredis.ndvol",
		"__ND_TRUNC__\t0",
	}, "\n")
	res, err := parseNodeFSBrowseOutput("n1", "worker-1", raw)
	if err != nil {
		t.Fatal(err)
	}
	if res.Path != "/var/backups" || res.Parent != "/var" {
		t.Fatalf("unexpected path/parent: %q / %q", res.Path, res.Parent)
	}
	if len(res.Entries) != 4 {
		t.Fatalf("entries=%d want 4", len(res.Entries))
	}
	// Sorted: dirs first, then archive files, then other files.
	if !res.Entries[0].IsDir || res.Entries[0].Name != "subdir" {
		t.Fatalf("entry[0]=%+v want dir subdir", res.Entries[0])
	}
	if !res.Entries[1].IsArchive || res.Entries[1].Name != "pgdata.tar.gz" {
		t.Fatalf("entry[1]=%+v want archive pgdata.tar.gz", res.Entries[1])
	}
	if !res.Entries[2].IsArchive || res.Entries[2].Name != "redis.ndvol" {
		t.Fatalf("entry[2]=%+v want archive redis.ndvol", res.Entries[2])
	}
	if res.Entries[3].IsArchive || res.Entries[3].Name != "notes.txt" {
		t.Fatalf("entry[3]=%+v want non-archive notes.txt", res.Entries[3])
	}
}

func TestValidateNodeLocalPath(t *testing.T) {
	for _, bad := range []string{"", "relative/path", "/proc/self/mem", "/sys/kernel", "/dev/null", "/tmp/a\x00b"} {
		if _, err := validateNodeLocalPath(bad); err == nil {
			t.Fatalf("expected error for %q", bad)
		}
	}
	got, err := validateNodeLocalPath("/var/backups//pg/../pg.tar.gz")
	if err != nil {
		t.Fatal(err)
	}
	if got != "/var/backups/pg.tar.gz" {
		t.Fatalf("got=%q want /var/backups/pg.tar.gz", got)
	}
}

func TestParseAndValidateDockerVolumeProbe(t *testing.T) {
	raw := strings.Join([]string{
		"__ND_ROOT__\t/var/lib/docker",
		"__ND_EXISTS__\t1",
		"__ND_INFO__\tlocal\t/var/lib/docker/volumes/pgdata/_data\tnull",
		"__ND_MP_REAL__\t/var/lib/docker/volumes/pgdata/_data",
		"__ND_SIZE__\t40960",
		"__ND_NONEMPTY__\t1",
		"__ND_CONTAINER__\tpg-1\tabcdef1234567890\trunning",
		"__ND_CONTAINER__\tpg-old\t1234567890abcdef\texited",
	}, "\n")
	info, err := parseDockerVolumeProbeOutput(raw)
	if err != nil {
		t.Fatal(err)
	}
	if err := validateDockerLocalMountpoint(info, "pgdata"); err != nil {
		t.Fatalf("unexpected validation err: %v", err)
	}
	if len(info.RunningContainers) != 1 || info.RunningContainers[0] != "pg-1" {
		t.Fatalf("running=%v", info.RunningContainers)
	}
	if len(info.StoppedContainers) != 1 || info.StoppedContainers[0] != "pg-old" {
		t.Fatalf("stopped=%v", info.StoppedContainers)
	}

	// Custom options (e.g., nfs/bind) must be rejected.
	customRaw := strings.Join([]string{
		"__ND_ROOT__\t/var/lib/docker",
		"__ND_EXISTS__\t1",
		`__ND_INFO__	local	/var/lib/docker/volumes/nfs_vol/_data	{"device":":/export","o":"addr=10.0.0.1","type":"nfs"}`,
	}, "\n")
	customInfo, err := parseDockerVolumeProbeOutput(customRaw)
	if err != nil {
		t.Fatal(err)
	}
	if err := validateDockerLocalMountpoint(customInfo, "nfs_vol"); err == nil || !strings.Contains(err.Error(), "自定义挂载选项") {
		t.Fatalf("expected custom options rejection, got %v", err)
	}
}

func TestExtractHostVolumeAllocs(t *testing.T) {
	payload := `[
		{
			"ID": "11111111-aaaa-bbbb-cccc-000000000001",
			"Namespace": "default",
			"JobID": "postgres",
			"TaskGroup": "db",
			"ClientStatus": "running",
			"Job": {
				"TaskGroups": [
					{
						"Name": "db",
						"Volumes": {
							"data": {"Name": "data", "Type": "host", "Source": "pgdata"},
							"csi1": {"Name": "csi1", "Type": "csi", "Source": "other"}
						}
					},
					{
						"Name": "other-group",
						"Volumes": {
							"ignored": {"Name": "ignored", "Type": "host", "Source": "redis-data"}
						}
					}
				]
			}
		},
		{
			"ID": "22222222-aaaa-bbbb-cccc-000000000002",
			"Namespace": "prod",
			"JobID": "postgres-old",
			"TaskGroup": "db",
			"ClientStatus": "complete",
			"Job": {
				"TaskGroups": [
					{
						"Name": "db",
						"Volumes": {
							"data": {"Name": "data", "Type": "host", "Source": "pgdata"}
						}
					}
				]
			}
		}
	]`
	var allocs []nomadNodeAlloc
	if err := json.Unmarshal([]byte(payload), &allocs); err != nil {
		t.Fatal(err)
	}
	usage := extractHostVolumeAllocs(allocs)
	if len(usage["pgdata"]) != 1 || usage["pgdata"][0].JobID != "postgres" {
		t.Fatalf("unexpected pgdata usage: %+v", usage["pgdata"])
	}
	if len(usage["redis-data"]) != 0 {
		t.Fatalf("other task group must not be counted: %+v", usage["redis-data"])
	}
	if len(usage["other"]) != 0 {
		t.Fatalf("csi volume must not be counted: %+v", usage["other"])
	}
}

func TestParseHostVolumesProbeOutput(t *testing.T) {
	raw := strings.Join([]string{
		"__ND_HV__\tpgdata\t1\t0\t1\t8192\t/opt/nomad-deck/nomad/volumes/pgdata",
		"__ND_HV__\temptyvol\t0\t0\t0\t0\t",
		"__ND_HV__\tsymvol\t0\t1\t0\t0\t",
	}, "\n")
	m := parseHostVolumesProbeOutput(raw)
	if !m["pgdata"].Exists || !m["pgdata"].NonEmpty || m["pgdata"].SizeBytes != 8192 {
		t.Fatalf("unexpected pgdata probe: %+v", m["pgdata"])
	}
	if m["emptyvol"].Exists || m["emptyvol"].IsSymlink {
		t.Fatalf("unexpected emptyvol probe: %+v", m["emptyvol"])
	}
	if !m["symvol"].IsSymlink {
		t.Fatalf("unexpected symvol probe: %+v", m["symvol"])
	}
}

func TestDockerProbeCapturesDockerPSExitStatus(t *testing.T) {
	script := buildDockerVolumeProbeScript("pgdata", false)
	if !strings.Contains(script, `ps_out=$(docker ps -a`) {
		t.Fatalf("expected docker ps output capture so set -e catches failures:\n%s", script)
	}
	if strings.Contains(script, "du -sb") {
		t.Fatalf("probe with includeSize=false must skip du -sb:\n%s", script)
	}
	if strings.Contains(script, "docker ps -a") && strings.Contains(script, ") | while") {
		t.Fatalf("docker ps must not be piped directly into while:\n%s", script)
	}
}

func TestHostVolumeProbeResolvesPlannedPathForMissingDir(t *testing.T) {
	script := buildHostVolumesProbeScript([]HostVolume{{Name: "pgdata", Path: "/srv/vols/pgdata"}}, false)
	if !strings.Contains(script, `_nd_resolve_planned_path "$p"`) {
		t.Fatalf("expected planned path resolution for missing host volume dir:\n%s", script)
	}
	if strings.Contains(script, "du -sb") {
		t.Fatalf("probe with includeSize=false must skip du -sb:\n%s", script)
	}
}

func TestOverlappingHostVolumeAllocs(t *testing.T) {
	vols := []HostVolume{
		{Name: "pgdata", Path: "/srv/data/pg"},
		{Name: "pgdata_alias", Path: "/srv/data/pg"},
		{Name: "parent_dir", Path: "/srv/data"},
		{Name: "unrelated", Path: "/srv/other"},
	}
	probes := map[string]hostVolumeDiskProbe{
		"pgdata":       {Exists: true, RealPath: "/srv/data/pg"},
		"pgdata_alias": {Exists: true, RealPath: "/srv/data/pg"},
		"parent_dir":   {Exists: true, RealPath: "/srv/data"},
		"unrelated":    {Exists: true, RealPath: "/srv/other"},
	}
	usage := map[string][]HostVolumeAllocRef{
		"pgdata_alias": {{AllocID: "alloc-1", JobID: "postgres", TaskGroup: "db", ClientStatus: "running"}},
		"parent_dir":   {{AllocID: "alloc-2", JobID: "backup-agent", TaskGroup: "agent", ClientStatus: "running"}},
		"unrelated":    {{AllocID: "alloc-3", JobID: "redis", TaskGroup: "cache", ClientStatus: "running"}},
	}
	got := overlappingHostVolumeAllocs("pgdata", "/srv/data/pg", vols, probes, usage)
	if len(got) != 2 {
		t.Fatalf("expected 2 overlapping allocs (alias + parent), got %+v", got)
	}
	for _, a := range got {
		if a.AllocID == "alloc-3" {
			t.Fatalf("unrelated volume alloc must not be included: %+v", got)
		}
	}
}

// startFakeSSHServer runs an in-process SSH server for regression tests that need real
// SSH channel window flow control (e.g., streaming an 8 MiB file and cancelling early).
func startFakeSSHServer(t *testing.T, onExec func(cmd string, ch ssh.Channel) int) (host string, port int, signer ssh.Signer) {
	t.Helper()
	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatal(err)
	}
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err = ssh.NewSignerFromKey(clientPriv)
	if err != nil {
		t.Fatal(err)
	}

	cfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, _ ssh.PublicKey) (*ssh.Permissions, error) {
			return &ssh.Permissions{}, nil
		},
	}
	cfg.AddHostKey(hostSigner)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(nc net.Conn) {
				defer nc.Close()
				sconn, chans, reqs, err := ssh.NewServerConn(nc, cfg)
				if err != nil {
					return
				}
				defer sconn.Close()
				go ssh.DiscardRequests(reqs)
				for newChan := range chans {
					if newChan.ChannelType() != "session" {
						_ = newChan.Reject(ssh.UnknownChannelType, "unsupported")
						continue
					}
					ch, chReqs, err := newChan.Accept()
					if err != nil {
						continue
					}
					go func(ch ssh.Channel, reqs <-chan *ssh.Request) {
						defer ch.Close()
						for req := range reqs {
							if req.Type == "exec" && len(req.Payload) >= 4 {
								l := int(req.Payload[0])<<24 | int(req.Payload[1])<<16 | int(req.Payload[2])<<8 | int(req.Payload[3])
								cmd := ""
								if 4+l <= len(req.Payload) {
									cmd = string(req.Payload[4 : 4+l])
								}
								_ = req.Reply(true, nil)
								go func() {
									code := onExec(cmd, ch)
									_, _ = ch.SendRequest("exit-status", false, []byte{0, 0, 0, byte(code)})
									_ = ch.Close()
								}()
							} else if req.WantReply {
								_ = req.Reply(true, nil)
							}
						}
					}(ch, chReqs)
				}
			}(conn)
		}
	}()

	addr := ln.Addr().(*net.TCPAddr)
	return addr.IP.String(), addr.Port, signer
}

func TestPrepareNodeLocalEncryptedArchiveWrongPassphraseDoesNotHang(t *testing.T) {
	// Build an ~8 MiB encrypted .ndvol (larger than the 2 MiB SSH channel window) to reproduce
	// the exact deadlock that happened when wrong passphrase aborted reading early.
	rawPayload := make([]byte, 8<<20)
	if _, err := rand.Read(rawPayload); err != nil {
		t.Fatal(err)
	}
	var tarBuf bytes.Buffer
	tw := tar.NewWriter(&tarBuf)
	if err := tw.WriteHeader(&tar.Header{Name: "./blob.bin", Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(rawPayload))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(rawPayload); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	var sealed bytes.Buffer
	if err := snapstore.SealStream(&sealed, bytes.NewReader(tarBuf.Bytes()), VolumeArchiveMagic, VolumeArchiveMeta{
		Kind:       "docker_local",
		NodeName:   "vm126",
		VolumeName: "pgdata",
		Format:     "tar.gz",
		CreatedAt:  time.Now().UTC(),
	}, "correct-passphrase"); err != nil {
		t.Fatal(err)
	}
	ndvol := sealed.Bytes()
	magicHex := hex.EncodeToString(ndvol[:4])

	host, port, signer := startFakeSSHServer(t, func(cmd string, ch ssh.Channel) int {
		if strings.Contains(cmd, "od -An -tx1 -N4") {
			fmt.Fprintf(ch, "/var/backups/big.ndvol\t%d\t%s\t1\n", len(ndvol), magicHex)
			return 0
		}
		if strings.Contains(cmd, "cat -- ") {
			_, _ = io.Copy(ch, bytes.NewReader(ndvol))
			return 0
		}
		return 0
	})

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := sshx.Dial(ctx, sshx.Target{Host: host, Port: port, User: "root", Signer: signer})
	if err != nil {
		t.Fatalf("sshx.Dial: %v", err)
	}
	defer c.Close()

	start := time.Now()
	_, err = prepareNodeLocalArchive(ctx, c, "dv-testwrong", "/var/backups/big.ndvol", "/var/lib/docker/volumes/pgdata/_data", "wrong-passphrase", MaxVolumeUncompressedBytes)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("expected error for wrong passphrase")
	}
	if !strings.Contains(err.Error(), "解密") {
		t.Fatalf("unexpected error: %v", err)
	}
	if elapsed > 4*time.Second {
		t.Fatalf("wrong passphrase took too long (%v), possible SSH pipe hang", elapsed)
	}
}

func TestPreflightStaticHostVolumeMissingDirectoryBlocks(t *testing.T) {
	dirExists := false
	host, port, signer := startFakeSSHServer(t, func(cmd string, ch ssh.Channel) int {
		if strings.Contains(cmd, "__ND_HV_CHK__") {
			if dirExists {
				fmt.Fprint(ch, "__ND_HV_CHK__\thv-newdir\tok\n")
			} else {
				fmt.Fprint(ch, "__ND_HV_CHK__\thv-newdir\tmissing\n")
			}
			return 0
		}
		return 0
	})

	dir := t.TempDir()
	d, err := db.Open(context.Background(), filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	keys, err := crypto.LoadKeyring(crypto.LoadOptions{DataDir: dir, AllowGenerate: true})
	if err != nil {
		t.Fatal(err)
	}
	// Persist an OpenSSH Ed25519 private key so hosts.Service can decrypt and dial our fake SSH server.
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(pemBlock)
	pub := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
	encKey, err := keys.Encrypt(pemBytes, db.SSHKeyAAD("k1"))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	if err := db.InsertSSHKey(context.Background(), d.Writer, &db.SSHKey{
		ID: "k1", Name: "default", Algorithm: "ed25519", PublicKey: pub, PrivateKeyEncrypted: encKey, Fingerprint: "fp1", CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	probeJSON, _ := json.Marshal(map[string]any{"tools": map[string]bool{"ip": true}})
	node := &db.Node{
		ID: "n1", Name: "vm126", Host: host, SSHPort: port, SSHUser: "root", SSHKeyID: "k1",
		Status: "online", SudoReady: true, OSFamily: "debian", Arch: "amd64",
		DockerMode: "managed", ProbeJSON: string(probeJSON), CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertNode(context.Background(), d.Writer, node); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateNodeProbe(context.Background(), d.Writer, node, now); err != nil {
		t.Fatal(err)
	}

	// Create Nomad cluster and member with a static (create=false) Host Volume.
	cfgJSON, _ := json.Marshal(Settings{HTTPPort: 4646, RPCPort: 4647, SerfPort: 4648})
	cl := &db.Cluster{
		ID: "c1", Name: "nomad-1", Type: "nomad", Mode: "single", Region: "global", Datacenter: "dc1",
		ConfigJSON: string(cfgJSON), InitState: db.InitUninitialized, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertCluster(context.Background(), d.Writer, cl); err != nil {
		t.Fatal(err)
	}
	mcJSON, _ := json.Marshal(MemberConfig{
		NodeName: "vm126",
		ClientSettings: ClientSettings{
			HostVolumes: []HostVolume{
				{Name: "hv-newdir", Path: "/srv/nd-volume-test/hv-newdir", Create: false},
			},
		},
	})
	if err := db.InsertClusterNode(context.Background(), d.Writer, &db.ClusterNode{
		ID: "m1", ClusterID: "c1", NodeID: "n1", Role: RoleServerClient,
		AdvertiseAddr: "127.0.0.1", NodeConfigJSON: string(mcJSON), CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}

	pool := sshx.NewPool(4)
	defer pool.Close()
	hostSvc := &hosts.Service{DB: d, Keys: keys, Pool: pool}
	svc := &Service{DB: d, Keys: keys, Hosts: hostSvc}

	ctx := context.Background()
	issues, err := svc.Preflight(ctx, "c1", false)
	if err != nil {
		t.Fatalf("Preflight failed: %v", err)
	}
	if err := cluster.Blocking(issues); err == nil {
		t.Fatalf("expected blocking preflight issue for missing create=false Host Volume, got issues=%+v", issues)
	}
	found := false
	for _, iss := range issues {
		if iss.Severity == "block" && strings.Contains(iss.Message, "hv-newdir") && strings.Contains(iss.Message, "/srv/nd-volume-test/hv-newdir") {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected missing host volume block issue, got %+v", issues)
	}

	// Once directory exists on host, preflight should have no blocking issues.
	dirExists = true
	issues, err = svc.Preflight(ctx, "c1", false)
	if err != nil {
		t.Fatalf("Preflight after dir created failed: %v", err)
	}
	if err := cluster.Blocking(issues); err != nil {
		t.Fatalf("expected no blocking issues once dir exists, got %v (%+v)", err, issues)
	}
}

