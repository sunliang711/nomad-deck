package sshx

import (
	"bufio"
	"context"
	"fmt"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
)

// probeScript gathers host facts as key=value lines. It runs as the login
// user and uses "sudo -n" only for checks that need root.
const probeScript = `set +e
emit() { printf '%s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' ' ')"; }
emit uid "$(id -u)"
emit kernel "$(uname -r)"
emit arch "$(uname -m)"
if [ -r /etc/os-release ]; then
  . /etc/os-release
  emit os_id "$ID"; emit os_id_like "$ID_LIKE"; emit os_version_id "$VERSION_ID"
  emit os_codename "${VERSION_CODENAME:-}"; emit os_pretty "$PRETTY_NAME"
fi
for t in systemctl journalctl systemd-run tar gzip sha256sum ip curl wget; do
  if command -v "$t" >/dev/null 2>&1; then emit "has_$t" 1; else emit "has_$t" 0; fi
done
for pm in apt-get dnf yum; do
  if command -v "$pm" >/dev/null 2>&1; then emit package_manager "$pm"; break; fi
done
if [ "$(id -u)" = 0 ]; then emit sudo root; SUDO=""
elif sudo -n true 2>/dev/null; then emit sudo ok; SUDO="sudo -n"
else emit sudo none; SUDO="false"; fi
if command -v getenforce >/dev/null 2>&1; then emit selinux "$(getenforce 2>/dev/null)"
elif [ -d /sys/fs/selinux ]; then emit selinux unknown
else emit selinux disabled; fi
emit swap_entries "$(awk 'NR>1' /proc/swaps 2>/dev/null | wc -l | tr -d ' ')"
emit swap_crypt "$(awk 'NR>1{print $1}' /proc/swaps 2>/dev/null | grep -c '^/dev/mapper/' )"
emit machine_id "$(cat /etc/machine-id 2>/dev/null)"
if [ -r /sys/class/dmi/id/product_uuid ]; then
  emit product_uuid "$(cat /sys/class/dmi/id/product_uuid 2>/dev/null)"
elif [ "$SUDO" != "false" ] && $SUDO test -r /sys/class/dmi/id/product_uuid 2>/dev/null; then
  emit product_uuid "$($SUDO cat /sys/class/dmi/id/product_uuid 2>/dev/null)"
fi
macs=""
for p in /sys/class/net/*; do
  [ -e "$p/address" ] || continue
  ifn="${p##*/}"
  case "$ifn" in
    lo|docker*|veth*|br-*|cni*|flannel*|cali*|virbr*|tun*|tap*|wg*|tailscale*|dummy*) continue ;;
  esac
  if [ -r "$p/type" ] && [ "$(cat "$p/type" 2>/dev/null)" != "1" ]; then continue; fi
  mac="$(cat "$p/address" 2>/dev/null)"
  case "$mac" in
    ""|00:00:00:00:00:00|ff:ff:ff:ff:ff:ff) continue ;;
  esac
  macs="${macs:+$macs,}$mac"
done
emit mac_addrs "$macs"
emit epoch "$(date +%s.%N 2>/dev/null)"
if command -v timedatectl >/dev/null 2>&1; then
  emit ntp_synced "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)"
elif command -v chronyc >/dev/null 2>&1; then
  if chronyc tracking 2>/dev/null | grep -q 'Leap status *: Normal'; then emit ntp_synced yes; else emit ntp_synced no; fi
fi
if command -v dockerd >/dev/null 2>&1 || command -v docker >/dev/null 2>&1; then
  emit docker_installed 1
  emit docker_version "$( (dockerd --version || docker --version) 2>/dev/null | head -1)"
  emit docker_active "$(systemctl is-active docker 2>/dev/null)"
  if command -v dpkg-query >/dev/null 2>&1; then
    emit docker_pkg "$(dpkg-query -W -f='${Package} ' docker-ce docker.io moby-engine 2>/dev/null)"
  elif command -v rpm >/dev/null 2>&1; then
    emit docker_pkg "$(rpm -q --qf '%{NAME} ' docker-ce docker moby-engine 2>/dev/null | grep -v 'not installed')"
  fi
  [ -e /etc/docker/daemon.json.managed-by-nomad-deck ] && emit docker_managed_marker 1
else
  emit docker_installed 0
fi
if [ -d /opt/nomad-deck ]; then d=/opt/nomad-deck; else d=/opt; fi
if [ "$SUDO" != "false" ] && $SUDO test -w "$d" 2>/dev/null; then emit opt_writable 1; else emit opt_writable 0; fi
` + commonMetricsSnippet

// commonMetricsSnippet gathers CPU core count, memory, and local disk
// capacities over a 1s /proc/stat window (avoiding sub-second jiffy
// quantization, transient bursts on 1-vCPU hosts, and hung network mounts).
const commonMetricsSnippet = `if [ -r /proc/cpuinfo ]; then
  emit cpu_cores "$( (nproc || grep -c '^processor' /proc/cpuinfo) 2>/dev/null )"
fi
if [ -r /proc/meminfo ]; then
  awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} /^MemFree:/{f=$2} /^Buffers:/{b=$2} /^Cached:/{c=$2} END{
    if (t>0) {
      if (a=="" || a==0) a=f+b+c;
      printf "mem_total_kb=%s\nmem_avail_kb=%s\n", t, a
    }
  }' /proc/meminfo
fi
if [ -r /proc/stat ]; then
  s1="$(head -n1 /proc/stat 2>/dev/null)"
  sleep 1
  s2="$(head -n1 /proc/stat 2>/dev/null)"
  emit cpu_stat_1 "$s1"
  emit cpu_stat_2 "$s2"
fi
if command -v df >/dev/null 2>&1; then
  has_mounts=0
  [ -r /proc/mounts ] && has_mounts=1
  disk_mounts_raw="$(df -lkP 2>/dev/null | awk -v hm="$has_mounts" '
    BEGIN {
      if (hm == 1) {
        while ((getline < "/proc/mounts") > 0) {
          mp=$2; gsub(/\\040/, " ", mp)
          if (!(mp in fs)) fs[mp]=$3
        }
        close("/proc/mounts")
      }
    }
    NR>1 && NF>=6 {
      dev=$1; tot=$2+0; used=$3+0; avail=$4+0;
      mp=$6; for(i=7;i<=NF;i++) mp=mp" "$i;
      t=""; if (mp in fs) t=fs[mp];
      printf "%s|%s|%s|%s|%s|%s;", dev, t, tot, used, avail, mp
    }')"
  emit disk_mounts "$disk_mounts_raw"
fi
`

const metricsScript = `set +e
emit() { printf '%s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' ' ')"; }
` + commonMetricsSnippet

// DiskMount holds capacity and free space for one filesystem mount point.
type DiskMount struct {
	Device     string  `json:"device"`
	FSType     string  `json:"fs_type,omitempty"`
	MountPoint string  `json:"mount_point"`
	TotalBytes int64   `json:"total_bytes"`
	UsedBytes  int64   `json:"used_bytes"`
	AvailBytes int64   `json:"avail_bytes"`
	Percent    float64 `json:"percent"`
}

// NodeMetrics holds CPU, memory, and disk utilization collected from a host.
type NodeMetrics struct {
	CPUCores       int         `json:"cpu_cores"`
	CPUPercent     float64     `json:"cpu_percent"`
	MemTotalBytes  int64       `json:"mem_total_bytes"`
	MemUsedBytes   int64       `json:"mem_used_bytes"`
	MemPercent     float64     `json:"mem_percent"`
	DiskMount      string      `json:"disk_mount"`
	DiskTotalBytes int64       `json:"disk_total_bytes"`
	DiskUsedBytes  int64       `json:"disk_used_bytes"`
	DiskAvailBytes int64       `json:"disk_avail_bytes"`
	DiskPercent    float64     `json:"disk_percent"`
	DiskMounts     []DiskMount `json:"disk_mounts,omitempty"`
}

// ProbeResult holds parsed host facts.
type ProbeResult struct {
	Raw            map[string]string `json:"raw"`
	Arch           string            `json:"arch"`
	Kernel         string            `json:"kernel"`
	OSInfo         string            `json:"os_info"`
	OSFamily       string            `json:"os_family"`
	OSCodename     string            `json:"os_codename"`
	PackageManager string            `json:"package_manager"`
	IsRoot         bool              `json:"is_root"`
	SudoReady      bool              `json:"sudo_ready"`
	SELinux        string            `json:"selinux"`
	SwapEnabled    bool              `json:"swap_enabled"`
	SwapEncrypted  bool              `json:"swap_encrypted"`
	MachineID      string            `json:"machine_id"`
	ProductUUID    string            `json:"product_uuid,omitempty"`
	MACAddrs       []string          `json:"mac_addrs,omitempty"`
	TimeSync       string            `json:"time_sync"`
	ClockSkewMS    int64             `json:"clock_skew_ms"`
	DockerMode     string            `json:"docker_mode"`
	DockerStatus   string            `json:"docker_status"`
	DockerVersion  string            `json:"docker_version"`
	OptWritable    bool              `json:"opt_writable"`
	CPUCores       int               `json:"cpu_cores"`
	CPUPercent     float64           `json:"cpu_percent"`
	MemTotalBytes  int64             `json:"mem_total_bytes"`
	MemUsedBytes   int64             `json:"mem_used_bytes"`
	MemPercent     float64           `json:"mem_percent"`
	DiskMount      string            `json:"disk_mount"`
	DiskTotalBytes int64             `json:"disk_total_bytes"`
	DiskUsedBytes  int64             `json:"disk_used_bytes"`
	DiskAvailBytes int64             `json:"disk_avail_bytes"`
	DiskPercent    float64           `json:"disk_percent"`
	DiskMounts     []DiskMount       `json:"disk_mounts,omitempty"`
	Tools          map[string]bool   `json:"tools"`
	Missing        []string          `json:"missing_tools"`
}

// CollectMetrics gathers lightweight CPU and memory utilization from c.
func CollectMetrics(ctx context.Context, c *Client) (*NodeMetrics, error) {
	res, err := c.Run(ctx, metricsScript, RunOptions{})
	if err != nil {
		return nil, err
	}
	raw := parseKV(string(res.Stdout))
	m := parseMetrics(raw)
	return &m, nil
}

func parseKV(out string) map[string]string {
	raw := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if ok {
			raw[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return raw
}

func parseMetrics(raw map[string]string) NodeMetrics {
	m := NodeMetrics{CPUPercent: -1, MemPercent: -1, DiskMount: "/", DiskPercent: -1}
	if c, err := strconv.Atoi(raw["cpu_cores"]); err == nil && c > 0 {
		m.CPUCores = c
	}
	if totalKB, err := strconv.ParseInt(raw["mem_total_kb"], 10, 64); err == nil && totalKB > 0 {
		availKB, _ := strconv.ParseInt(raw["mem_avail_kb"], 10, 64)
		if availKB < 0 {
			availKB = 0
		}
		if availKB > totalKB {
			availKB = totalKB
		}
		m.MemTotalBytes = totalKB * 1024
		m.MemUsedBytes = (totalKB - availKB) * 1024
		m.MemPercent = float64(totalKB-availKB) * 100.0 / float64(totalKB)
	}
	if pct, ok := cpuPercentFromProcStat(raw["cpu_stat_1"], raw["cpu_stat_2"]); ok {
		m.CPUPercent = pct
	}
	m.DiskMounts = parseDiskMounts(raw["disk_mounts"])
	if sel, ok := SelectDiskMount(m.DiskMounts, "/"); ok {
		m.DiskMount = sel.MountPoint
		m.DiskTotalBytes = sel.TotalBytes
		m.DiskUsedBytes = sel.UsedBytes
		m.DiskAvailBytes = sel.AvailBytes
		m.DiskPercent = sel.Percent
	}
	return m
}

func ignoredDiskFS(device, fsType, mountPoint string) bool {
	fsType = strings.ToLower(strings.TrimSpace(fsType))
	device = strings.ToLower(strings.TrimSpace(device))
	switch fsType {
	case "tmpfs", "devtmpfs", "proc", "sysfs", "cgroup", "cgroup2", "devpts",
		"securityfs", "debugfs", "tracefs", "configfs", "fusectl", "pstore",
		"efivarfs", "autofs", "mqueue", "hugetlbfs", "binfmt_misc", "rpc_pipefs",
		"nfsd", "overlay", "squashfs", "nsfs", "ramfs", "bpf", "fuse.lxcfs",
		"fuse.gvfsd-fuse", "iso9660", "udf":
		return true
	}
	switch device {
	case "tmpfs", "devtmpfs", "udev", "none", "overlay", "shm":
		return true
	}
	for _, prefix := range []string{"/snap/", "/run/", "/sys/", "/proc/", "/dev/", "/var/lib/docker/overlay2/", "/var/lib/docker/containers/", "/var/lib/nomad/alloc/"} {
		if mountPoint == strings.TrimSuffix(prefix, "/") || strings.HasPrefix(mountPoint, prefix) {
			return true
		}
	}
	return false
}

func parseDiskMounts(raw string) []DiskMount {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	byMount := map[string]DiskMount{}
	byDev := map[string]DiskMount{}
	var order []DiskMount
	for _, rec := range strings.Split(raw, ";") {
		rec = strings.TrimSpace(rec)
		if rec == "" {
			continue
		}
		parts := strings.SplitN(rec, "|", 6)
		if len(parts) != 6 {
			continue
		}
		dev := strings.TrimSpace(parts[0])
		fsType := strings.TrimSpace(parts[1])
		totKB, err1 := strconv.ParseInt(strings.TrimSpace(parts[2]), 10, 64)
		usedKB, err2 := strconv.ParseInt(strings.TrimSpace(parts[3]), 10, 64)
		availKB, err3 := strconv.ParseInt(strings.TrimSpace(parts[4]), 10, 64)
		mp := strings.TrimSpace(parts[5])
		if err1 != nil || err2 != nil || err3 != nil || totKB <= 0 || mp == "" || !strings.HasPrefix(mp, "/") {
			continue
		}
		mp = path.Clean(mp)
		if ignoredDiskFS(dev, fsType, mp) {
			continue
		}
		if usedKB < 0 {
			usedKB = 0
		}
		if availKB < 0 {
			availKB = 0
		}
		pct := 0.0
		if denom := usedKB + availKB; denom > 0 {
			pct = float64(usedKB) * 100.0 / float64(denom)
		} else if totKB > 0 {
			pct = float64(usedKB) * 100.0 / float64(totKB)
		}
		if pct > 100 {
			pct = 100
		}
		item := DiskMount{
			Device:     dev,
			FSType:     fsType,
			MountPoint: mp,
			TotalBytes: totKB * 1024,
			UsedBytes:  usedKB * 1024,
			AvailBytes: availKB * 1024,
			Percent:    pct,
		}
		if _, exists := byMount[mp]; exists {
			continue
		}
		byMount[mp] = item
		if strings.HasPrefix(dev, "/dev/") {
			if prev, exists := byDev[dev]; exists {
				// Prefer "/" or the shorter mount path for the same underlying block device.
				if mp == "/" || (prev.MountPoint != "/" && len(mp) < len(prev.MountPoint)) {
					byDev[dev] = item
				}
				continue
			}
			byDev[dev] = item
		} else {
			order = append(order, item)
		}
	}
	for _, item := range byDev {
		order = append(order, item)
	}
	sort.Slice(order, func(i, j int) bool {
		if order[i].MountPoint == "/" {
			return true
		}
		if order[j].MountPoint == "/" {
			return false
		}
		return order[i].MountPoint < order[j].MountPoint
	})
	return order
}

// SelectDiskMount picks the mount containing targetPath using longest-prefix matching,
// falling back to "/" or the first mount when no prefix matches.
func SelectDiskMount(mounts []DiskMount, targetPath string) (DiskMount, bool) {
	if len(mounts) == 0 {
		return DiskMount{}, false
	}
	cleanTarget := strings.TrimSpace(targetPath)
	if cleanTarget == "" {
		cleanTarget = "/"
	} else {
		cleanTarget = path.Clean(cleanTarget)
	}
	var best DiskMount
	bestLen := -1
	var rootMount *DiskMount
	for i := range mounts {
		mp := path.Clean(mounts[i].MountPoint)
		if mp == "/" {
			m := mounts[i]
			rootMount = &m
		}
		match := cleanTarget == mp || mp == "/" || strings.HasPrefix(cleanTarget, mp+"/")
		if match && len(mp) > bestLen {
			bestLen = len(mp)
			best = mounts[i]
		}
	}
	if bestLen >= 0 {
		return best, true
	}
	if rootMount != nil {
		return *rootMount, true
	}
	return mounts[0], true
}

func cpuPercentFromProcStat(s1, s2 string) (float64, bool) {
	parseLine := func(line string) (total, idle uint64, ok bool) {
		fields := strings.Fields(line)
		if len(fields) < 5 || fields[0] != "cpu" {
			return 0, 0, false
		}
		var nums []uint64
		for _, f := range fields[1:] {
			v, err := strconv.ParseUint(f, 10, 64)
			if err != nil {
				return 0, 0, false
			}
			nums = append(nums, v)
			total += v
		}
		idle = nums[3]
		if len(nums) > 4 {
			idle += nums[4] // iowait
		}
		return total, idle, true
	}
	t1, i1, ok1 := parseLine(s1)
	t2, i2, ok2 := parseLine(s2)
	if !ok1 || !ok2 || t2 <= t1 {
		return 0, false
	}
	dt := float64(t2 - t1)
	di := float64(0)
	if i2 > i1 {
		di = float64(i2 - i1)
	}
	pct := (dt - di) * 100.0 / dt
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	return pct, true
}

// Probe runs the probe script and parses the result. The clock skew is the
// remote clock minus the midpoint of the local request/response times.
func Probe(ctx context.Context, c *Client) (*ProbeResult, error) {
	t0 := time.Now()
	res, err := c.Run(ctx, probeScript, RunOptions{})
	t1 := time.Now()
	if err != nil {
		return nil, err
	}
	return ParseProbe(string(res.Stdout), t0.Add(t1.Sub(t0)/2)), nil
}

const resetMachineIDScript = `set -e
rm -f /etc/machine-id /var/lib/dbus/machine-id
if command -v systemd-machine-id-setup >/dev/null 2>&1; then
  systemd-machine-id-setup >/dev/null
elif command -v dbus-uuidgen >/dev/null 2>&1; then
  dbus-uuidgen --ensure=/etc/machine-id
else
  cat /proc/sys/kernel/random/uuid | tr -d '-' > /etc/machine-id
  chmod 0444 /etc/machine-id
fi
if [ -e /etc/machine-id ] && [ ! -e /var/lib/dbus/machine-id ] && command -v dbus-uuidgen >/dev/null 2>&1; then
  ln -sf /etc/machine-id /var/lib/dbus/machine-id 2>/dev/null || true
fi
cat /etc/machine-id
`

// ResetMachineID regenerates /etc/machine-id on the remote host (requires root
// or passwordless sudo) and returns the newly generated machine-id.
func ResetMachineID(ctx context.Context, c *Client) (string, error) {
	res, err := c.Run(ctx, resetMachineIDScript, RunOptions{Sudo: true})
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(string(res.Stdout))
	if id == "" {
		return "", fmt.Errorf("machine-id regenerated but empty")
	}
	return id, nil
}

// ParseProbe converts probe output into a ProbeResult.
func ParseProbe(out string, localMid time.Time) *ProbeResult {
	raw := parseKV(out)
	m := parseMetrics(raw)
	p := &ProbeResult{
		Raw: raw, Tools: map[string]bool{},
		CPUCores: m.CPUCores, CPUPercent: m.CPUPercent,
		MemTotalBytes: m.MemTotalBytes, MemUsedBytes: m.MemUsedBytes, MemPercent: m.MemPercent,
		DiskMount: m.DiskMount, DiskTotalBytes: m.DiskTotalBytes, DiskUsedBytes: m.DiskUsedBytes,
		DiskAvailBytes: m.DiskAvailBytes, DiskPercent: m.DiskPercent, DiskMounts: m.DiskMounts,
	}
	p.Arch = normalizeArch(raw["arch"])
	p.Kernel = raw["kernel"]
	p.OSInfo = strings.TrimSpace(raw["os_pretty"] + " / " + raw["kernel"])
	p.OSFamily, p.OSCodename = osFamily(raw["os_id"], raw["os_id_like"], raw["os_version_id"], raw["os_codename"])
	p.PackageManager = map[string]string{"apt-get": "apt", "dnf": "dnf", "yum": "yum"}[raw["package_manager"]]
	p.IsRoot = raw["sudo"] == "root"
	p.SudoReady = raw["sudo"] == "root" || raw["sudo"] == "ok"
	switch strings.ToLower(raw["selinux"]) {
	case "enforcing", "permissive", "disabled":
		p.SELinux = strings.ToLower(raw["selinux"])
	default:
		p.SELinux = "unknown"
	}
	entries, _ := strconv.Atoi(raw["swap_entries"])
	crypt, _ := strconv.Atoi(raw["swap_crypt"])
	p.SwapEnabled = entries > 0
	p.SwapEncrypted = entries > 0 && crypt == entries
	p.MachineID = strings.TrimSpace(raw["machine_id"])
	p.ProductUUID = strings.ToLower(strings.TrimSpace(raw["product_uuid"]))
	p.MACAddrs = NormalizeMACList(strings.Split(raw["mac_addrs"], ","))
	switch strings.ToLower(raw["ntp_synced"]) {
	case "yes", "true", "1":
		p.TimeSync = "synced"
	case "no", "false", "0":
		p.TimeSync = "unsynced"
	default:
		p.TimeSync = "unknown"
	}
	if f, err := strconv.ParseFloat(raw["epoch"], 64); err == nil && f > 0 && !localMid.IsZero() {
		remote := time.Unix(0, int64(f*1e9))
		p.ClockSkewMS = remote.Sub(localMid).Milliseconds()
	}
	if raw["docker_installed"] == "1" {
		p.DockerVersion = parseDockerVersion(raw["docker_version"])
		if raw["docker_active"] == "active" {
			p.DockerStatus = "running"
		} else {
			p.DockerStatus = "installed_stopped"
		}
		if raw["docker_managed_marker"] == "1" && strings.Contains(raw["docker_pkg"], "docker-ce") {
			p.DockerMode = "managed"
		} else {
			p.DockerMode = "external"
		}
	} else {
		p.DockerMode, p.DockerStatus = "absent", "absent"
	}
	p.OptWritable = raw["opt_writable"] == "1"
	for _, t := range []string{"systemctl", "journalctl", "systemd-run", "tar", "gzip", "sha256sum"} {
		ok := raw["has_"+t] == "1"
		p.Tools[t] = ok
		if !ok {
			p.Missing = append(p.Missing, t)
		}
	}
	// Optional tools: required only by some roles (ip for Nomad clients,
	// curl or wget for the image pull proxy test).
	for _, t := range []string{"ip", "curl", "wget"} {
		p.Tools[t] = raw["has_"+t] == "1"
	}
	return p
}

func normalizeArch(a string) string {
	switch a {
	case "x86_64", "amd64":
		return "amd64"
	case "aarch64", "arm64":
		return "arm64"
	default:
		return a
	}
}

func osFamily(id, like, versionID, codename string) (family, code string) {
	id, like = strings.ToLower(id), strings.ToLower(like)
	has := func(s string) bool { return id == s || strings.Contains(" "+like+" ", " "+s+" ") }
	switch {
	case has("debian") || has("ubuntu"):
		return "debian", codename
	case has("rhel") || has("fedora") || has("centos"):
		major, _, _ := strings.Cut(versionID, ".")
		return "rhel", major
	default:
		return id, codename
	}
}

// IsPhysicalInterfaceName reports whether a network interface name looks like a
// physical or primary VM NIC rather than a virtual bridge/tunnel/container veth.
func IsPhysicalInterfaceName(name string) bool {
	if name == "" || name == "lo" {
		return false
	}
	for _, p := range []string{"docker", "veth", "br-", "cni", "flannel", "cali", "virbr", "tun", "tap", "wg", "tailscale", "dummy"} {
		if strings.HasPrefix(name, p) {
			return false
		}
	}
	return true
}

// NormalizeMACList cleans, deduplicates, and sorts MAC addresses.
func NormalizeMACList(raw []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range raw {
		m := strings.ToLower(strings.TrimSpace(s))
		if m == "" || m == "00:00:00:00:00:00" || m == "ff:ff:ff:ff:ff:ff" || seen[m] {
			continue
		}
		seen[m] = true
		out = append(out, m)
	}
	sort.Strings(out)
	return out
}

// parseDockerVersion extracts "27.3.1" from "Docker version 27.3.1, build ...".
func parseDockerVersion(s string) string {
	f := strings.Fields(s)
	for i, w := range f {
		if w == "version" && i+1 < len(f) {
			return strings.TrimSuffix(f[i+1], ",")
		}
	}
	return strings.TrimSpace(s)
}
