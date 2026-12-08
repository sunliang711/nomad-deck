package nomad

import (
	"encoding/json"
	"strings"
	"testing"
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

