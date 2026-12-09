package docker

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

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
			script := "set -e\n" + packagePolicyScript(path) + `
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
			cmd := exec.Command("sh", "-c", EnsureRunningScript(target))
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
			if got := InstallVersion(tc.requested, tc.configured); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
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
		if got := ParseSizeBytes(tc.in); got != tc.want {
			t.Fatalf("parseDockerSizeBytes(%q) = %d, want %d", tc.in, got, tc.want)
		}
	}
	if got := FormatBytes(0); got != "0 B" {
		t.Fatalf("formatDockerBytes(0) = %q", got)
	}
	if got := FormatBytes(1_250_000_000); got != "1.25 GB" {
		t.Fatalf("formatDockerBytes(1.25GB) = %q", got)
	}
	if got := FormatBytes(240_000_000); got != "240 MB" {
		t.Fatalf("formatDockerBytes(240MB) = %q", got)
	}
}

func TestDockerInstallScriptsProxy(t *testing.T) {
	dir := "/opt/nomad-deck/.staging/op1/docker-29.10.1"
	proxy := PkgProxy{URL: "http://user:nopass@10.2.1.115:9605", NoProxy: []string{"mirror.internal", ".corp", "10.0.0.0/8", "*.lan", "repo:8080"}}

	preDeb := PrecheckScript("deb", dir, proxy)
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

	instDeb := InstallScript("deb", dir, proxy, false)
	if !strings.Contains(instDeb, `Acquire::https::Proxy "http://user:nopass@10.2.1.115:9605";`) ||
		!strings.Contains(instDeb, `apt-get -c "$apt_proxy_conf" install -y`) ||
		!strings.Contains(instDeb, `trap cleanup_install EXIT`) ||
		!strings.Contains(instDeb, `restore_policy`) {
		t.Fatalf("unexpected proxied deb install script:\n%s", instDeb)
	}

	preDirect := PrecheckScript("deb", dir, PkgProxy{})
	if strings.Contains(preDirect, "Acquire::http::Proxy") || strings.Contains(preDirect, "apt_proxy_conf") ||
		!strings.Contains(preDirect, "apt-get update") {
		t.Fatalf("direct precheck should run apt-get update without configuring apt proxy:\n%s", preDirect)
	}

	preRPM := PrecheckScript("rpm", dir, proxy)
	if !strings.Contains(preRPM, "export http_proxy=") || !strings.Contains(preRPM, "dnf makecache --refresh") ||
		!strings.Contains(preRPM, "export no_proxy='mirror.internal,.corp,10.0.0.0/8,*.lan,repo:8080'") ||
		!strings.Contains(preRPM, "dnf install --assumeno") {
		t.Fatalf("unexpected proxied rpm precheck script:\n%s", preRPM)
	}
	if strings.Index(preRPM, "dnf makecache --refresh") > strings.Index(preRPM, "dnf install --assumeno") {
		t.Fatalf("dnf makecache should run before dnf install --assumeno:\n%s", preRPM)
	}

	instRPM := InstallScript("rpm", dir, proxy, false)
	if !strings.Contains(instRPM, "export http_proxy=") || !strings.Contains(instRPM, "HTTPS_PROXY=") {
		t.Fatalf("unexpected proxied rpm install script:\n%s", instRPM)
	}
}

// 通过隔离的 Docker 命令替身验证实际执行分支，避免触碰宿主机资源。
func TestDockerSelectiveCleanupGuards(t *testing.T) {
	for _, tc := range []struct {
		name         string
		mode         string
		input        PruneInput
		want         string
		wantError    bool
		wantMutation bool
	}{
		{"unused volume", "unused", PruneInput{Volumes: []string{"data"}}, "volume\tremoved\tdata", false, true},
		{"stopped container reference", "referenced", PruneInput{Volumes: []string{"data"}}, "volume\tskipped\tdata\treferenced", false, false},
		{"unknown references", "references_failed", PruneInput{Volumes: []string{"data"}}, "volume\tfailed\tdata\treference_check_failed", true, false},
		{"unknown volume", "inspect_failed", PruneInput{Volumes: []string{"data"}}, "volume\tfailed\tdata\tinspection_failed", true, false},
		{"external driver", "external", PruneInput{Volumes: []string{"data"}}, "volume\tskipped\tdata\tunsupported_driver", false, false},
		{"volume became busy", "remove_failed", PruneInput{Volumes: []string{"data"}}, "volume\tfailed\tdata\tremove_failed", true, true},
		{"running container", "running", PruneInput{Containers: []string{"abcdef123456"}}, "container\tskipped\tabcdef123456\tactive_or_unknown_state", false, false},
		{"paused container", "paused", PruneInput{Containers: []string{"abcdef123456"}}, "container\tskipped\tabcdef123456\tactive_or_unknown_state", false, false},
		{"stopped container", "exited", PruneInput{Containers: []string{"abcdef123456"}}, "container\tremoved\tabcdef123456", false, true},
		{"image reference", "referenced", PruneInput{Images: []string{"redis:7"}}, "image\tskipped\tredis:7\treferenced", false, false},
		{"image check failed", "references_failed", PruneInput{Images: []string{"redis:7"}}, "image\tfailed\tredis:7\treference_check_failed", true, false},
		{"unused image", "unused", PruneInput{Images: []string{"redis:7"}}, "image\tremoved\tredis:7", false, true},
		{"partial failure continues", "image_failed", PruneInput{Images: []string{"redis:7"}, Volumes: []string{"data"}}, "Cleanup summary: removed=1 skipped=0 failed=1", true, true},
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
			cmd := exec.Command("sh", "-c", PruneScript(tc.input))
			cmd.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"), "ND_MODE="+tc.mode, "ND_MUTATIONS="+mutations)
			out, err := cmd.CombinedOutput()
			if (err != nil) != tc.wantError {
				t.Fatalf("error=%v output=%s", err, out)
			}
			if !strings.Contains(string(out), tc.want) {
				t.Fatalf("missing %q in %s", tc.want, out)
			}
			results := ParseCleanupResults(string(out))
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
