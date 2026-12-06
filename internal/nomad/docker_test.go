package nomad

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/sshx"
)

// TestDockerPackagePolicy verifies runtime restart suppression and cleanup after installer failure.
func TestDockerPackagePolicy(t *testing.T) {
	for _, existing := range []bool{false, true} {
		t.Run(map[bool]string{false: "without host policy", true: "with host policy"}[existing], func(t *testing.T) {
			dir := t.TempDir()
			path, calls := filepath.Join(dir, "policy-rc.d"), filepath.Join(dir, "calls")
			original := "#!/bin/sh\necho \"$*\" >> " + sshx.Quote(calls) + "\nexit 0\n"
			if existing {
				if err := os.WriteFile(path, []byte(original), 0700); err != nil {
					t.Fatal(err)
				}
			}
			script := "set -e\n" + dockerPackagePolicyScript(path) + `
for service in docker docker.service docker.socket containerd containerd.service; do
  if "$policy_path" "$service" restart; then exit 42; else test "$?" = 101; fi
done
"$policy_path" unrelated.service restart
exit 9
`
			err := exec.Command("sh", "-c", script).Run()
			if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 9 {
				t.Fatalf("installer exit status was lost: %v", err)
			}
			got, err := os.ReadFile(path)
			if existing {
				if err != nil || string(got) != original {
					t.Fatalf("host policy was not restored: %q %v", got, err)
				}
				log, err := os.ReadFile(calls)
				if err != nil || strings.TrimSpace(string(log)) != "unrelated.service restart" {
					t.Fatalf("unrelated service policy was not preserved: %s %v", log, err)
				}
			} else if !os.IsNotExist(err) {
				t.Fatalf("temporary host policy was not removed: %v", err)
			}
		})
	}
}

// TestDockerEnsureRunning exercises recovery without duplicate daemon restarts.
func TestDockerEnsureRunning(t *testing.T) {
	for _, tc := range []struct {
		name, running string
		failStart     bool
		probeOnly     bool
		restarts      int
	}{
		{name: "package already restarted daemon", running: "29.10.1"},
		{name: "old daemon needs restart", running: "29.10.0", restarts: 1},
		{name: "failed daemon is started"},
		{name: "preflight preserves a newer active daemon", running: "29.10.0", probeOnly: true},
		{name: "start failure is reported", failStart: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			state, calls := filepath.Join(dir, "state"), filepath.Join(dir, "calls")
			if tc.running != "" {
				if err := os.WriteFile(state, []byte(tc.running), 0600); err != nil {
					t.Fatal(err)
				}
			}
			scripts := map[string]string{
				"systemctl": `#!/bin/sh
echo "$*" >> "$DOCKER_TEST_CALLS"
case "$1" in
  start) [ "$DOCKER_TEST_FAIL" != 1 ] || exit 7
         [ -f "$DOCKER_TEST_STATE" ] || echo 29.10.1 > "$DOCKER_TEST_STATE" ;;
  restart) echo 29.10.1 > "$DOCKER_TEST_STATE" ;;
esac
`,
				"docker": `#!/bin/sh
[ -f "$DOCKER_TEST_STATE" ] || exit 1
if [ "$1" = version ]; then cat "$DOCKER_TEST_STATE"; fi
`,
				"timeout": "#!/bin/sh\nshift\nexec \"$@\"\n",
			}
			for name, script := range scripts {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
					t.Fatal(err)
				}
			}
			target, want := "29.10.1", "29.10.1"
			if tc.probeOnly {
				target, want = "", tc.running
			}
			cmd := exec.Command("sh", "-c", dockerEnsureRunningScript(target))
			cmd.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"), "DOCKER_TEST_STATE="+state, "DOCKER_TEST_CALLS="+calls)
			if tc.failStart {
				cmd.Env = append(cmd.Env, "DOCKER_TEST_FAIL=1")
			}
			out, err := cmd.CombinedOutput()
			if tc.failStart {
				if err == nil {
					t.Fatal("daemon start failure was ignored")
				}
				return
			}
			if err != nil || strings.TrimSpace(string(out)) != want {
				t.Fatalf("daemon recovery: %s %v", out, err)
			}
			log, err := os.ReadFile(calls)
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.Count(string(log), "restart docker"); got != tc.restarts {
				t.Fatalf("daemon restarted %d times, want %d: %s", got, tc.restarts, log)
			}
		})
	}
}

func TestClassifyDockerUpgrade(t *testing.T) {
	cases := []struct {
		cur, target, cc, tc string
		inPlace             bool
	}{
		{"27.3.0", "27.3.1", "1.7.22", "1.7.24", true},
		{"27.3.0", "27.3.2", "", "", false},            // skips a patch
		{"27.3.1", "27.4.0", "", "", false},            // minor
		{"27.3.1", "28.0.0", "", "", false},            // major
		{"27.3.0", "27.3.1", "1.7.22", "2.0.0", false}, // containerd minor
		{"27.3.0", "27.3.1", "", "", true},
	}
	for _, c := range cases {
		if got := classifyDockerUpgrade(c.cur, c.target, c.cc, c.tc); got.InPlace != c.inPlace {
			t.Errorf("%s -> %s (containerd %s -> %s): in place %v, want %v (%s)", c.cur, c.target, c.cc, c.tc, got.InPlace, c.inPlace, got.Reason)
		}
	}
}

func TestDockerConfigMergeAndRender(t *testing.T) {
	defaults := DockerConfig{Version: "27.3.1", LogMaxSize: "100m", RegistryMirrors: []string{"https://mirror.example.com"},
		PullProxy: &PullProxy{Mode: "system"}}
	host := DockerConfig{LogMaxFile: 5, PullProxy: &PullProxy{Mode: "none"}}
	d := &dockerHost{defaults: defaults, host: host}
	eff := d.effective()
	if eff.Version != "27.3.1" || eff.LogMaxSize != "100m" || eff.LogMaxFile != 5 || eff.PullProxy.Mode != "none" {
		t.Fatalf("merge: %+v", eff)
	}
	b, err := RenderDaemonJSON(eff, "http://u:p@proxy:3128", []string{"localhost", "10.0.0.1"}, true)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	if m["live-restore"] != true || m["proxies"].(map[string]any)["no-proxy"] != "localhost,10.0.0.1" ||
		m["log-opts"].(map[string]any)["max-file"] != "5" {
		t.Fatalf("daemon.json: %s", b)
	}
	bad := DockerConfig{PullProxy: &PullProxy{Mode: "custom", URL: "http://user:pw@proxy:3128"}}
	if err := bad.validate(); err == nil {
		t.Fatal("credentials inside the proxy URL must be rejected")
	}
	if !strings.Contains(RenderProxyDropIn("http://p:3128", []string{"a", "b"}), `"NO_PROXY=a,b"`) {
		t.Fatal("drop-in")
	}
}

func TestDockerExtraDaemonJSONMergeValidateAndRender(t *testing.T) {
	defaults := DockerConfig{
		LogMaxSize: "80m",
		ExtraDaemonJSON: map[string]any{
			"ipv6":          true,
			"fixed-cidr-v6": "fd00::/80",
			"mtu":           1450,
		},
	}
	host := DockerConfig{
		ExtraDaemonJSON: map[string]any{
			"fixed-cidr-v6": "fd01::/80",
			"ip6tables":     true,
		},
	}
	if err := defaults.validate(); err != nil {
		t.Fatalf("defaults validate failed: %v", err)
	}
	if err := host.validate(); err != nil {
		t.Fatalf("host validate failed: %v", err)
	}

	d := &dockerHost{defaults: defaults, host: host}
	eff := d.effective()
	if eff.ExtraDaemonJSON["ipv6"] != true || eff.ExtraDaemonJSON["fixed-cidr-v6"] != "fd01::/80" ||
		eff.ExtraDaemonJSON["ip6tables"] != true || eff.ExtraDaemonJSON["mtu"] != 1450 {
		t.Fatalf("unexpected merged extra_daemon_json: %+v", eff.ExtraDaemonJSON)
	}
	// Ensure merging did not mutate defaults or host maps.
	if defaults.ExtraDaemonJSON["fixed-cidr-v6"] != "fd00::/80" {
		t.Fatalf("defaults map mutated: %+v", defaults.ExtraDaemonJSON)
	}
	if _, ok := host.ExtraDaemonJSON["ipv6"]; ok {
		t.Fatalf("host map mutated: %+v", host.ExtraDaemonJSON)
	}

	rendered, err := RenderDaemonJSON(eff, "", nil, false)
	if err != nil {
		t.Fatalf("RenderDaemonJSON failed: %v", err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(rendered, &parsed); err != nil {
		t.Fatalf("unmarshal rendered daemon.json: %v", err)
	}
	if parsed["ipv6"] != true || parsed["fixed-cidr-v6"] != "fd01::/80" || parsed["ip6tables"] != true || parsed["live-restore"] != true {
		t.Fatalf("unexpected rendered daemon.json:\n%s", rendered)
	}

	for _, reserved := range []string{"live-restore", "log-driver", "log-opts", "registry-mirrors", "data-root", "proxies"} {
		bad := DockerConfig{ExtraDaemonJSON: map[string]any{reserved: "override"}}
		if err := bad.validate(); err == nil {
			t.Fatalf("expected reserved key %q to be rejected", reserved)
		}
	}
	for _, tc := range []struct {
		name string
		m    map[string]any
	}{
		{name: "empty key", m: map[string]any{"": true}},
		{name: "padded key", m: map[string]any{" ipv6 ": true}},
		{name: "null value", m: map[string]any{"ipv6": nil}},
		{name: "oversized", m: map[string]any{"blob": strings.Repeat("a", 65*1024)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := DockerConfig{ExtraDaemonJSON: tc.m}
			if err := bad.validate(); err == nil {
				t.Fatalf("expected %s to be rejected", tc.name)
			}
		})
	}
}

// 验证未填写版本时可安装最新版，并保留显式配置的优先级。
func TestDockerInstallVersion(t *testing.T) {
	for _, tc := range []struct {
		name, requested, configured, want string
	}{
		{name: "empty uses latest", want: "latest"},
		{name: "spaces use latest", requested: "  ", want: "latest"},
		{name: "host default", configured: "29.0.1", want: "29.0.1"},
		{name: "explicit wins", requested: " 28.0.2 ", configured: "29.0.1", want: "28.0.2"},
		{name: "explicit latest", requested: "latest", configured: "29.0.1", want: "latest"},
		{name: "invalid stays invalid", requested: "bad-version", want: "bad-version"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dockerInstallVersion(tc.requested, tc.configured); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestPullProxyURLCentralSetting(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	keys, _ := crypto.NewKeyringForTest(bytes.Repeat([]byte{9}, 32))
	pm := &netx.Manager{DB: d, Keys: keys}
	svc := &Service{Proxy: pm, Keys: keys}

	pw := "p@ss"
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		if err := pm.Save(ctx, tx, &netx.ProxyConfig{Type: "http", Host: "10.0.0.2", Port: 3128, Username: "alice"}, &pw); err != nil {
			return err
		}
		return db.PutSettingJSON(ctx, tx, netx.SettingUseForDockerPull, true, d.NowString())
	}); err != nil {
		t.Fatal(err)
	}

	got, _, err := svc.pullProxyURL(ctx, &dockerHost{})
	if err != nil || !strings.HasPrefix(got, "http://alice:") || !strings.HasSuffix(got, "@10.0.0.2:3128") {
		t.Fatalf("expected central http proxy url, got %q err=%v", got, err)
	}

	// Explicit mode "none" overrides centralized proxy setting.
	got, _, err = svc.pullProxyURL(ctx, &dockerHost{node: &db.Node{ID: "n0"}, host: DockerConfig{PullProxy: &PullProxy{Mode: "none"}}})
	if err != nil || got != "" {
		t.Fatalf("mode none should disable pull proxy even if setting enabled, got %q err=%v", got, err)
	}

	// Disabling centralized switch reverts blank/nil host config to direct.
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		return db.PutSettingJSON(ctx, tx, netx.SettingUseForDockerPull, false, d.NowString())
	}); err != nil {
		t.Fatal(err)
	}
	got, _, err = svc.pullProxyURL(ctx, &dockerHost{})
	if err != nil || got != "" {
		t.Fatalf("expected direct when central switch false, got %q err=%v", got, err)
	}

	// Host-level default outbound proxy is inherited when Docker pull proxy is unset,
	// and overridden by cluster or Docker-specific settings.
	hostEnc, err := keys.EncryptString("hostpw", db.NodeOutboundProxyAAD("n-host"))
	if err != nil {
		t.Fatal(err)
	}
	hostNode := &db.Node{
		ID:                "n-host",
		OutboundProxyJSON: `{"mode":"custom","url":"http://10.8.8.8:3128","username":"hu","password_encrypted":"` + hostEnc + `"}`,
	}
	dh := &dockerHost{node: hostNode, hostOutbound: netx.ParseScopedProxyJSON(hostNode.OutboundProxyJSON)}
	got, _, err = svc.pullProxyURL(ctx, dh)
	if err != nil || got != "http://hu:hostpw@10.8.8.8:3128" {
		t.Fatalf("expected pullProxyURL to inherit host outbound proxy, got %q err=%v", got, err)
	}
	// The host default outbound proxy wins over the cluster Docker defaults.
	dh.clusterID = "c1"
	dh.defaults = DockerConfig{PullProxy: &PullProxy{Mode: "system"}}
	if got, _, err = svc.pullProxyURL(ctx, dh); err != nil || got != "http://hu:hostpw@10.8.8.8:3128" {
		t.Fatalf("host outbound proxy should win over cluster defaults, got %q err=%v", got, err)
	}
	// The host's own Docker pull proxy wins over the host default outbound proxy.
	dh.host = DockerConfig{PullProxy: &PullProxy{Mode: "none"}}
	if got, _, err = svc.pullProxyURL(ctx, dh); err != nil || got != "" {
		t.Fatalf("host Docker override should win over host outbound proxy, got %q err=%v", got, err)
	}
	// Without a host-level setting the cluster defaults apply.
	dh.host = DockerConfig{}
	dh.hostOutbound = nil
	if got, _, err = svc.pullProxyURL(ctx, dh); err != nil || !strings.HasPrefix(got, "http://alice:") {
		t.Fatalf("cluster defaults should apply without host-level settings, got %q err=%v", got, err)
	}
	// Package manager proxy uses host outbound proxy, or falls back to SettingUseForPkgManager
	// (decoupled from SettingUseForDockerInstall).
	pp, err := svc.packageManagerProxy(ctx, hostNode)
	if err != nil || pp.URL != "http://hu:hostpw@10.8.8.8:3128" {
		t.Fatalf("expected pkg manager proxy from host outbound proxy, got %+v err=%v", pp, err)
	}
	plainNode := &db.Node{ID: "n-plain", OutboundProxyJSON: "{}"}
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		if err := db.PutSettingJSON(ctx, tx, netx.SettingUseForDockerInstall, true, d.NowString()); err != nil {
			return err
		}
		return db.PutSettingJSON(ctx, tx, netx.SettingUseForPkgManager, false, d.NowString())
	}); err != nil {
		t.Fatal(err)
	}
	if pp, err := svc.packageManagerProxy(ctx, plainNode); err != nil || pp.URL != "" {
		t.Fatalf("SettingUseForDockerInstall must NOT enable package manager proxy, got %+v err=%v", pp, err)
	}
	if err := d.WithTx(ctx, func(tx *sql.Tx) error {
		return db.PutSettingJSON(ctx, tx, netx.SettingUseForPkgManager, true, d.NowString())
	}); err != nil {
		t.Fatal(err)
	}
	if pp, err := svc.packageManagerProxy(ctx, plainNode); err != nil || !strings.HasPrefix(pp.URL, "http://alice:") {
		t.Fatalf("SettingUseForPkgManager should enable package manager proxy, got %+v err=%v", pp, err)
	}
}

func TestDockerSizeHelpers(t *testing.T) {
	cases := []struct {
		in   string
		want int64
	}{
		{"0B", 0},
		{"512B", 512},
		{"1.5kB", 1500},
		{"240MB", 240_000_000},
		{"1.25GB", 1_250_000_000},
		{"2MiB", 2 * 1024 * 1024},
		{"N/A", 0},
	}
	for _, tc := range cases {
		if got := parseDockerSizeBytes(tc.in); got != tc.want {
			t.Fatalf("parseDockerSizeBytes(%q) = %d, want %d", tc.in, got, tc.want)
		}
	}
	if got := formatDockerBytes(0); got != "0 B" {
		t.Fatalf("formatDockerBytes(0) = %q", got)
	}
	if got := formatDockerBytes(1_250_000_000); got != "1.25 GB" {
		t.Fatalf("formatDockerBytes(1.25GB) = %q", got)
	}
	if got := formatDockerBytes(240_000_000); got != "240 MB" {
		t.Fatalf("formatDockerBytes(240MB) = %q", got)
	}
}

func TestParseDockerInspectOutput(t *testing.T) {
	raw := strings.Join([]string{
		"__ND_DF__",
		`{"Type":"Images","TotalCount":"4","Active":"2","Size":"1.2GB","Reclaimable":"450MB (37%)"}`,
		`{"Type":"Local Volumes","TotalCount":"2","Active":"1","Size":"360MB","Reclaimable":"120MB (33%)"}`,
		`{"Type":"Build Cache","TotalCount":"3","Active":"0","Size":"120MB","Reclaimable":"120MB"}`,
		"__ND_IMAGES__",
		`{"ID":"abc123def456","Repository":"postgres","Tag":"16-alpine","Size":"240MB","CreatedSince":"2 weeks ago"}`,
		`{"ID":"abc123def456","Repository":"postgres","Tag":"latest","Size":"240MB","CreatedSince":"2 weeks ago"}`,
		`{"ID":"999888777666","Repository":"redis","Tag":"7-alpine","Size":"100MB","CreatedSince":"5 days ago"}`,
		`{"ID":"deadbeef0001","Repository":"<none>","Tag":"<none>","Size":"60MB","CreatedSince":"1 month ago"}`,
		"__ND_CONTAINERS__",
		"abcdef1234567890\tpostgres-123\tpostgres:16-alpine\trunning\tUp 3 hours\talloc-111\tpostgres",
		"fedcba0987654321\tnomad-deck\tghcr.io/foo/nomad-deck:v0.6.2\texited\tExited (0) 2 days ago\t\t",
		"1122334455667788\tredis-old\tredis:7-alpine\texited\tExited (0) 1 day ago\t\t",
		"__ND_CONTAINER_IMAGES__",
		"abcdef1234567890\tsha256:abc123def4560000000000000000000000000000000000000000000000000000\t" + `{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8080"},{"HostIp":"::","HostPort":"8080"}],"53/udp":[{"HostIp":"0.0.0.0","HostPort":"54053"}],"443/tcp":null}` + "\t" + `{"80/tcp":[{"HostIp":"","HostPort":""}]}`,
		"fedcba0987654321\tsha256:unknown\t" + `{"8080/tcp":null}` + "\tnull",
		"1122334455667788\tsha256:9998887776660000000000000000000000000000000000000000000000000000\t{}\t" + `{"6379/tcp":[{"HostIp":"127.0.0.1","HostPort":"16379"}],"8080/tcp":[{"HostIp":"","HostPort":"0"}],"8081/tcp":[{"HostIp":"","HostPort":"18081-18089"}]}`,
		"__ND_VOLUMES__",
		`{"Name":"pg-data","Driver":"local","Mountpoint":"/var/lib/docker/volumes/pg-data/_data","Scope":"local"}`,
		`{"Name":"cache-vol","Driver":"local","Mountpoint":"/var/lib/docker/volumes/cache-vol/_data","Scope":"local"}`,
		"__ND_DF_VOLUMES__",
		"cache-vol\t0\t120MB",
		"pg-data\t1\t240MB",
		"__ND_ACTUAL__",
		`{`,
		`  "proxies": {`,
		`    "http-proxy": "http://alice:supersecret@10.0.0.2:3128"`,
		`  }`,
		`}`,
	}, "\n")

	parsed := parseDockerInspectOutput(raw)
	if len(parsed.DiskUsage) != 3 || parsed.DiskUsage[0].Type != "Images" || parsed.DiskUsage[2].Reclaimable != "120MB" {
		t.Fatalf("unexpected df: %+v", parsed.DiskUsage)
	}
	if len(parsed.Images) != 4 || parsed.Images[0].Repository != "postgres" || parsed.Images[0].Tag != "16-alpine" {
		t.Fatalf("unexpected images: %+v", parsed.Images)
	}
	if !parsed.Images[0].InUse || len(parsed.Images[0].RunningContainers) != 1 || parsed.Images[0].RunningContainers[0] != "postgres-123" {
		t.Fatalf("expected postgres image to be linked to running container: %+v", parsed.Images[0])
	}
	if !parsed.Images[2].InUse || len(parsed.Images[2].StoppedContainers) != 1 || parsed.Images[2].StoppedContainers[0] != "redis-old" {
		t.Fatalf("expected redis image to be linked to stopped container: %+v", parsed.Images[2])
	}
	if parsed.Images[3].InUse {
		t.Fatalf("expected dangling image to be unused: %+v", parsed.Images[3])
	}
	// Total image bytes must deduplicate shared image ID abc123def456 (240 + 100 + 60 = 400 MB).
	if parsed.TotalImagesBytes != 400_000_000 || parsed.TotalImagesSize != "400 MB" {
		t.Fatalf("unexpected total image size: bytes=%d size=%q", parsed.TotalImagesBytes, parsed.TotalImagesSize)
	}
	if len(parsed.Volumes) != 2 {
		t.Fatalf("unexpected volumes len: %d", len(parsed.Volumes))
	}
	// Sorted by SizeBytes descending: pg-data (240MB) first, cache-vol (120MB) second.
	if parsed.Volumes[0].Name != "pg-data" || parsed.Volumes[0].Links != 1 || parsed.Volumes[0].SizeBytes != 240_000_000 {
		t.Fatalf("unexpected first volume: %+v", parsed.Volumes[0])
	}
	if parsed.Volumes[1].Name != "cache-vol" || parsed.Volumes[1].Links != 0 || parsed.Volumes[1].SizeBytes != 120_000_000 {
		t.Fatalf("unexpected second volume: %+v", parsed.Volumes[1])
	}
	if parsed.TotalVolumesBytes != 360_000_000 || parsed.TotalVolumesSize != "360 MB" {
		t.Fatalf("unexpected total volumes size: bytes=%d size=%q", parsed.TotalVolumesBytes, parsed.TotalVolumesSize)
	}
	if len(parsed.Containers) != 3 {
		t.Fatalf("unexpected containers len: %d", len(parsed.Containers))
	}
	if !parsed.Containers[0].IsNomadManaged || parsed.Containers[0].NomadJobID != "postgres" {
		t.Fatalf("expected Nomad container to be marked managed: %+v", parsed.Containers[0])
	}
	if parsed.Containers[1].IsNomadManaged || parsed.Containers[1].ID != "fedcba098765" {
		t.Fatalf("expected standalone container to be marked unmanaged: %+v", parsed.Containers[1])
	}
	wantPorts := [][]DockerPortMapping{
		{
			{HostIP: "0.0.0.0", HostPort: "54053", ContainerPort: "53/udp"},
			{HostIP: "127.0.0.1", HostPort: "8080", ContainerPort: "80/tcp"},
			{HostIP: "::", HostPort: "8080", ContainerPort: "80/tcp"},
		},
		nil,
		{{HostIP: "127.0.0.1", HostPort: "16379", ContainerPort: "6379/tcp"}},
	}
	for i, want := range wantPorts {
		if got := parsed.Containers[i].PortMappings; !slices.Equal(got, want) {
			t.Errorf("container %s port mappings = %+v, want %+v", parsed.Containers[i].Name, got, want)
		}
	}
	if strings.Contains(parsed.ActualConfig, "supersecret") || !strings.Contains(parsed.ActualConfig, "http://***@10.0.0.2:3128") {
		t.Fatalf("expected proxy credentials redacted in actual config: %s", parsed.ActualConfig)
	}
}

func TestBuildDockerPruneScript(t *testing.T) {
	script := buildDockerPruneScript(DockerPruneInput{
		DanglingImages:    true,
		UnusedImages:      true,
		BuildCache:        true,
		StoppedContainers: true,
		Images:            []string{"redis:7-alpine", "deadbeef0001"},
	})
	if !strings.Contains(script, "docker container prune -f") {
		t.Fatalf("missing container prune: %s", script)
	}
	if !strings.Contains(script, "docker image prune -a -f") {
		t.Fatalf("unused_images should run -a -f: %s", script)
	}
	if !strings.Contains(script, "docker image rm 'redis:7-alpine'") || !strings.Contains(script, "docker image rm 'deadbeef0001'") {
		t.Fatalf("missing selective image rm: %s", script)
	}
	if !strings.Contains(script, "docker builder prune -f") {
		t.Fatalf("missing builder prune: %s", script)
	}
	if strings.Contains(script, "volume prune") {
		t.Fatalf("prune script must never prune volumes automatically: %s", script)
	}

	if _, err := validateDockerImageTargets([]string{"--force"}); err == nil {
		t.Fatalf("expected flag-like image target to fail validation")
	}
	if _, err := validateDockerImageTargets([]string{"nginx:latest;rm -rf /"}); err == nil {
		t.Fatalf("expected shell metacharacters in image target to fail validation")
	}
	got, err := validateDockerImageTargets([]string{" nginx:latest ", "nginx:latest", "sha256:abc123"})
	if err != nil || len(got) != 2 || got[0] != "nginx:latest" || got[1] != "sha256:abc123" {
		t.Fatalf("unexpected validated targets: %v err=%v", got, err)
	}
}

func TestDockerInstallScriptsProxy(t *testing.T) {
	dir := "/opt/nomad-deck/.staging/op1/docker-29.10.1"
	proxy := pkgProxy{URL: "http://user:nopass@10.2.1.115:9605", NoProxy: []string{"mirror.internal", ".corp", "10.0.0.0/8", "*.lan", "repo:8080"}}

	preDeb := dockerPrecheckScript("deb", dir, proxy)
	if !strings.Contains(preDeb, `Acquire::http::Proxy "http://user:nopass@10.2.1.115:9605";`) ||
		!strings.Contains(preDeb, `apt-get -c "$apt_proxy_conf" update -o APT::Update::Error-Mode=any`) ||
		!strings.Contains(preDeb, `apt-get -c "$apt_proxy_conf" install --simulate`) ||
		!strings.Contains(preDeb, `trap cleanup_apt_proxy EXIT`) {
		t.Fatalf("unexpected proxied deb precheck script:\n%s", preDeb)
	}
	// apt bypasses exact host names only.
	if !strings.Contains(preDeb, `Acquire::http::Proxy::mirror.internal "DIRECT";`) ||
		!strings.Contains(preDeb, `Acquire::https::Proxy::mirror.internal "DIRECT";`) ||
		strings.Contains(preDeb, `Proxy::.corp`) || strings.Contains(preDeb, `10.0.0.0/8`) ||
		strings.Contains(preDeb, `*.lan`) || strings.Contains(preDeb, `repo:8080`) {
		t.Fatalf("unexpected apt DIRECT entries:\n%s", preDeb)
	}
	if strings.Index(preDeb, `apt-get -c "$apt_proxy_conf" update`) > strings.Index(preDeb, `apt-get -c "$apt_proxy_conf" install --simulate`) {
		t.Fatalf("apt-get update should run before install --simulate:\n%s", preDeb)
	}

	instDeb := dockerInstallScript("deb", dir, proxy, false)
	if !strings.Contains(instDeb, `Acquire::https::Proxy "http://user:nopass@10.2.1.115:9605";`) ||
		!strings.Contains(instDeb, `apt-get -c "$apt_proxy_conf" install -y`) ||
		!strings.Contains(instDeb, `trap cleanup_install EXIT`) ||
		!strings.Contains(instDeb, `restore_policy`) {
		t.Fatalf("unexpected proxied deb install script:\n%s", instDeb)
	}

	preDirect := dockerPrecheckScript("deb", dir, pkgProxy{})
	if strings.Contains(preDirect, "Acquire::http::Proxy") || strings.Contains(preDirect, "apt_proxy_conf") ||
		!strings.Contains(preDirect, "apt-get update") {
		t.Fatalf("direct precheck should run apt-get update without configuring apt proxy:\n%s", preDirect)
	}

	preRPM := dockerPrecheckScript("rpm", dir, proxy)
	if !strings.Contains(preRPM, "export http_proxy=") || !strings.Contains(preRPM, "dnf makecache --refresh") ||
		!strings.Contains(preRPM, "export no_proxy='mirror.internal,.corp,10.0.0.0/8,*.lan,repo:8080'") ||
		!strings.Contains(preRPM, "dnf install --assumeno") {
		t.Fatalf("unexpected proxied rpm precheck script:\n%s", preRPM)
	}
	if strings.Index(preRPM, "dnf makecache --refresh") > strings.Index(preRPM, "dnf install --assumeno") {
		t.Fatalf("dnf makecache should run before dnf install --assumeno:\n%s", preRPM)
	}

	instRPM := dockerInstallScript("rpm", dir, proxy, false)
	if !strings.Contains(instRPM, "export http_proxy=") || !strings.Contains(instRPM, "HTTPS_PROXY=") {
		t.Fatalf("unexpected proxied rpm install script:\n%s", instRPM)
	}
}

func TestDockerInspectScriptSurfacesErrors(t *testing.T) {
	dir := t.TempDir()
	fakeDocker := filepath.Join(dir, "docker")
	errMsg := "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock"
	if err := os.WriteFile(fakeDocker, []byte("#!/bin/sh\necho '"+errMsg+"' >&2\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}

	missingCfg := filepath.Join(dir, "missing-daemon.json")
	cmd := exec.Command("sh", "-c", dockerInspectScript(missingCfg))
	cmd.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"))
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("absent config file should not cause non-zero exit when trailing cat is guarded: %v (stderr=%s)", err, stderr.String())
	}

	gotErr := dedupInspectStderr(stderr.String())
	if gotErr != errMsg {
		t.Fatalf("dedupInspectStderr() = %q, want %q", gotErr, errMsg)
	}

	// Verify existing config file is read cleanly.
	cfgPath := filepath.Join(dir, "daemon.json")
	if err := os.WriteFile(cfgPath, []byte(`{"live-restore":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	cmd2 := exec.Command("sh", "-c", dockerInspectScript(cfgPath))
	cmd2.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"))
	var out2, err2 bytes.Buffer
	cmd2.Stdout = &out2
	cmd2.Stderr = &err2
	if err := cmd2.Run(); err != nil {
		t.Fatalf("unexpected error reading existing config: %v", err)
	}
	parsed := parseDockerInspectOutput(out2.String())
	if strings.TrimSpace(parsed.ActualConfig) != `{"live-restore":true}` {
		t.Fatalf("ActualConfig = %q", parsed.ActualConfig)
	}
	if dedupInspectStderr(err2.String()) != errMsg {
		t.Fatalf("dedupInspectStderr(err2) = %q, want %q", dedupInspectStderr(err2.String()), errMsg)
	}
}

// 通过隔离的 Docker 命令替身验证实际执行分支，避免触碰宿主机资源。
func TestDockerSelectiveCleanupGuards(t *testing.T) {
	for _, tc := range []struct {
		name         string
		mode         string
		input        DockerPruneInput
		want         string
		wantError    bool
		wantMutation bool
	}{
		{"unused volume", "unused", DockerPruneInput{Volumes: []string{"data"}}, "volume\tremoved\tdata", false, true},
		{"stopped container reference", "referenced", DockerPruneInput{Volumes: []string{"data"}}, "volume\tskipped\tdata\treferenced", false, false},
		{"unknown references", "references_failed", DockerPruneInput{Volumes: []string{"data"}}, "volume\tfailed\tdata\treference_check_failed", true, false},
		{"unknown volume", "inspect_failed", DockerPruneInput{Volumes: []string{"data"}}, "volume\tfailed\tdata\tinspection_failed", true, false},
		{"external driver", "external", DockerPruneInput{Volumes: []string{"data"}}, "volume\tskipped\tdata\tunsupported_driver", false, false},
		{"volume became busy", "remove_failed", DockerPruneInput{Volumes: []string{"data"}}, "volume\tfailed\tdata\tremove_failed", true, true},
		{"running container", "running", DockerPruneInput{Containers: []string{"abcdef123456"}}, "container\tskipped\tabcdef123456\tactive_or_unknown_state", false, false},
		{"paused container", "paused", DockerPruneInput{Containers: []string{"abcdef123456"}}, "container\tskipped\tabcdef123456\tactive_or_unknown_state", false, false},
		{"stopped container", "exited", DockerPruneInput{Containers: []string{"abcdef123456"}}, "container\tremoved\tabcdef123456", false, true},
		{"image reference", "referenced", DockerPruneInput{Images: []string{"redis:7"}}, "image\tskipped\tredis:7\treferenced", false, false},
		{"image check failed", "references_failed", DockerPruneInput{Images: []string{"redis:7"}}, "image\tfailed\tredis:7\treference_check_failed", true, false},
		{"unused image", "unused", DockerPruneInput{Images: []string{"redis:7"}}, "image\tremoved\tredis:7", false, true},
		{"partial failure continues", "image_failed", DockerPruneInput{Images: []string{"redis:7"}, Volumes: []string{"data"}}, "Cleanup summary: removed=1 skipped=0 failed=1", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			fake := `#!/bin/sh
case "$1 $2" in
  'system df') exit 0 ;;
  'volume inspect')
    if [ "$ND_MODE" = inspect_failed ]; then exit 1; fi
    if [ "$ND_MODE" = external ]; then echo nfs; else echo local; fi ;;
  'container inspect') echo "$ND_MODE" ;;
  'image inspect') echo sha256:abc123 ;;
  'ps -aq')
    if [ "$ND_MODE" = references_failed ]; then exit 1; fi
    if [ "$ND_MODE" = referenced ]; then echo abcdef123456; fi ;;
  'volume rm'|'container rm'|'image rm')
    echo "$*" >> "$ND_MUTATIONS"
    if [ "$ND_MODE" = remove_failed ]; then exit 1; fi
    if [ "$ND_MODE" = image_failed ] && [ "$1" = image ]; then exit 1; fi ;;
  *) echo "Unexpected command: $*" >&2; exit 42 ;;
esac
`
			if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(fake), 0700); err != nil {
				t.Fatal(err)
			}
			mutations := filepath.Join(dir, "mutations")
			cmd := exec.Command("sh", "-c", buildDockerPruneScript(tc.input))
			cmd.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"), "ND_MODE="+tc.mode, "ND_MUTATIONS="+mutations)
			out, err := cmd.CombinedOutput()
			if (err != nil) != tc.wantError {
				t.Fatalf("error=%v output=%s", err, out)
			}
			if !strings.Contains(string(out), tc.want) {
				t.Fatalf("missing %q in %s", tc.want, out)
			}
			results := parseDockerCleanupResults(string(out))
			if len(results) != len(tc.input.Images)+len(tc.input.Containers)+len(tc.input.Volumes) {
				t.Fatalf("incomplete structured results: %+v", results)
			}
			calls, readErr := os.ReadFile(mutations)
			if tc.wantMutation != (readErr == nil && len(calls) > 0) {
				t.Fatalf("unexpected mutations: %s (error=%v)", calls, readErr)
			}
			if strings.Contains(string(calls), " -f") || strings.Contains(string(calls), " -v") {
				t.Fatalf("unsafe flags: %s", calls)
			}
		})
	}
}

func TestDockerCleanupTargetValidation(t *testing.T) {
	for _, tc := range []struct {
		target string
		volume bool
	}{
		{"--force", true}, {"data;id", true}, {"../data", true}, {"data/name", true}, {"", true},
		{"--force", false}, {"not-a-container", false}, {"abc123", false},
	} {
		pattern := reDockerContainerID
		if tc.volume {
			pattern = reDockerVolumeName
		}
		if _, err := validateDockerResourceTargets([]string{tc.target}, pattern); err == nil {
			t.Errorf("accepted %q", tc.target)
		}
	}
	got, err := validateDockerResourceTargets([]string{" data ", "data", "cache-vol_1.2"}, reDockerVolumeName)
	if err != nil || !slices.Equal(got, []string{"data", "cache-vol_1.2"}) {
		t.Fatalf("got=%v error=%v", got, err)
	}
}

func TestDockerVolumeContainerLinks(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mounts string
		want   []string
	}{
		{"running and stopped", `[{"Type":"volume","Name":"data"}]`, []string{"aaaaaaaaaaaa", "z-app"}},
		{"duplicate mounts", `[{"Type":"volume","Name":"data"},{"Type":"volume","Name":"data"}]`, []string{"aaaaaaaaaaaa", "z-app"}},
		{"ignore other mounts", `[{"Type":"bind","Name":"data"},{"Type":"tmpfs","Name":"data"},{"Type":"volume","Name":"other"},{"Type":"volume","Name":""}]`, nil},
		{"invalid mounts", `{broken`, nil},
		{"null mounts", `null`, nil},
		{"legacy output", ``, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			suffix := ""
			if tc.mounts != "" {
				suffix = "\t" + tc.mounts
			}
			raw := strings.Join([]string{
				"__ND_CONTAINERS__",
				"bbbbbbbbbbbb0000\tz-app\tapp:latest\trunning\tUp\t\t",
				"aaaaaaaaaaaa0000\t\tapp:latest\texited\tExited\t\t",
				"__ND_CONTAINER_IMAGES__",
				"bbbbbbbbbbbb0000\tsha256:app\t{}\t{}" + suffix,
				"aaaaaaaaaaaa0000\tsha256:app\t{}\t{}" + suffix,
				"__ND_VOLUMES__",
				`{"Name":"data","Driver":"local"}`,
				"__ND_DF_VOLUMES__",
				"data\t2\t1MB",
			}, "\n")
			got := parseDockerInspectOutput(raw)
			for _, volume := range got.Volumes {
				if volume.Name == "data" {
					if !slices.Equal(volume.Containers, tc.want) || volume.Links != 2 || !volume.LinksKnown {
						t.Fatalf("unexpected volume references: %+v, want %v", volume, tc.want)
					}
					return
				}
			}
			t.Fatal("data volume is missing")
		})
	}
}

func TestDockerVolumeUnknownLinks(t *testing.T) {
	raw := "__ND_VOLUMES__\n" + `{"Name":"unknown","Driver":"local"}` + "\n" + `{"Name":"invalid","Driver":"local"}` + "\n" + `{"Name":"free","Driver":"local"}` + "\n__ND_DF_VOLUMES__\ninvalid\tbad\t1MB\nfree\t0\t1MB\n"
	got := parseDockerInspectOutput(raw)
	for _, v := range got.Volumes {
		if v.LinksKnown != (v.Name == "free") {
			t.Errorf("incorrect link certainty: %+v", v)
		}
	}
}
