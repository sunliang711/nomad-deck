package nomad

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"nomad-deck/internal/cluster"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/sshx"
	"nomad-deck/internal/sshx/sshxtest"
)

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

func TestPreflightStaticHostVolumeMissingDirectoryBlocks(t *testing.T) {
	dirExists := false
	host, port, signer := sshxtest.StartFakeServer(t, func(cmd string, ch ssh.Channel) int {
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

type fakeScriptRunner struct {
	scripts []string
	states  map[string]string
}

func (f *fakeScriptRunner) Run(_ context.Context, script string) (string, error) {
	f.scripts = append(f.scripts, script)
	if !strings.Contains(script, "__ND_HV_CHK__") {
		return "", nil
	}
	var b strings.Builder
	for name, st := range f.states {
		fmt.Fprintf(&b, "__ND_HV_CHK__\t%s\t%s\n", name, st)
	}
	return b.String(), nil
}

func TestPrepareHostVolumeDirsStopsOnMissingStaticDirectory(t *testing.T) {
	ctx := context.Background()
	static := HostVolume{Name: "hv-static", Path: "/srv/hv-static"}
	created := HostVolume{Name: "hv-auto", Path: "/srv/hv-auto", Create: true}

	r := &fakeScriptRunner{states: map[string]string{"hv-static": "missing"}}
	err := prepareHostVolumeDirs(ctx, r, []HostVolume{static})
	if err == nil || !strings.Contains(err.Error(), "hv-static") || !strings.Contains(err.Error(), "/srv/hv-static") || !strings.Contains(err.Error(), "Nomad 未重启") {
		t.Fatalf("missing static directory: err = %v", err)
	}
	if len(r.scripts) != 1 || strings.Contains(r.scripts[0], "install -d") {
		t.Fatalf("a static volume alone must only be checked, ran %q", r.scripts)
	}

	r = &fakeScriptRunner{states: map[string]string{"hv-static": "not_dir"}}
	if err := prepareHostVolumeDirs(ctx, r, []HostVolume{static}); err == nil || !strings.Contains(err.Error(), "不是目录") {
		t.Fatalf("static path that is a file: err = %v", err)
	}

	r = &fakeScriptRunner{}
	if err := prepareHostVolumeDirs(ctx, r, []HostVolume{created}); err != nil {
		t.Fatalf("create-only volume: %v", err)
	}
	if len(r.scripts) != 1 || !strings.Contains(r.scripts[0], "install -d -m 0755 '/srv/hv-auto'") {
		t.Fatalf("create-only volume must only run the create script, ran %q", r.scripts)
	}

	r = &fakeScriptRunner{states: map[string]string{"hv-static": "ok"}}
	if err := prepareHostVolumeDirs(ctx, r, []HostVolume{created, static}); err != nil {
		t.Fatalf("existing static directory: %v", err)
	}
	if len(r.scripts) != 2 || strings.Contains(r.scripts[1], "hv-auto") {
		t.Fatalf("mixed volumes must create, then check only the static one, ran %q", r.scripts)
	}

	r = &fakeScriptRunner{}
	if err := prepareHostVolumeDirs(ctx, r, nil); err != nil || len(r.scripts) != 0 {
		t.Fatalf("no volumes: err = %v, ran %q", err, r.scripts)
	}
}
