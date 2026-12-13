package firewall

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// inspectScript gathers firewall tools, active managers, nftables/iptables rulesets,
// NomadDeck runtime fingerprint, and current SSH connection origin (read-only).
const inspectScript = `set +e
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
echo "===ND_FW_META==="
for t in nft iptables iptables-restore ip6tables ip6tables-restore ipset docker dockerd; do
  if command -v "$t" >/dev/null 2>&1; then printf 'has_%s=1\n' "$t"; else printf 'has_%s=0\n' "$t"; fi
done
if command -v nft >/dev/null 2>&1; then
  if TZ=UTC nft -c -f - >/dev/null 2>&1 <<'EOF_NDFW_TPROBE'
table inet ndfw_tprobe {
  chain c {
    meta hour "00:00:00"-"23:59:59" return
  }
}
EOF_NDFW_TPROBE
  then printf 'has_nft_time=1\n'; else printf 'has_nft_time=0\n'; fi
fi
if command -v iptables >/dev/null 2>&1; then
  ipt_time=0
  if iptables -m time --help >/dev/null 2>&1; then
    ipt_time=1
    # Userspace extension found; also require the xt_time kernel module to be
    # loaded, built in, or installed. Unknown module layout keeps the positive result.
    kdir="/lib/modules/$(uname -r 2>/dev/null)"
    if [ -f "$kdir/modules.dep" ] && [ ! -d /sys/module/xt_time ] \
      && ! grep -qs '/xt_time\.ko' "$kdir/modules.builtin" \
      && ! grep -qs '/xt_time\.ko' "$kdir/modules.dep"; then
      ipt_time=0
    fi
  fi
  printf 'has_iptables_time=%s\n' "$ipt_time"
fi
if command -v ufw >/dev/null 2>&1; then
  ufw_st="$(ufw status 2>/dev/null | head -n1)"
  printf 'mgr_ufw=%s\n' "$ufw_st"
fi
for svc in firewalld fail2ban shorewall csf lfd; do
  if command -v systemctl >/dev/null 2>&1; then
    st="$(systemctl is-active "$svc" 2>/dev/null)"
    printf 'svc_%s=%s\n' "$svc" "$st"
  fi
done
if command -v firewall-cmd >/dev/null 2>&1; then
  printf 'cmd_firewalld=%s\n' "$(firewall-cmd --state 2>/dev/null)"
fi

echo "===ND_FW_SSH==="
conn="${SSH_CONNECTION:-}"
pid="$$"
depth=0
while [ -z "$conn" ] && [ "$depth" -lt 32 ]; do
  if [ -r "/proc/$pid/environ" ]; then
    conn="$(tr '\0' '\n' <"/proc/$pid/environ" 2>/dev/null | sed -n 's/^SSH_CONNECTION=//p' | head -n1)"
  fi
  [ -n "$conn" ] && break
  [ "$pid" -le 1 ] && break
  stat_line="$(cat "/proc/$pid/stat" 2>/dev/null)" || break
  stat_rest="${stat_line##*) }"
  ppid="$(printf '%s\n' "$stat_rest" | awk '{print $2}')"
  [ -n "$ppid" ] || break
  pid="$ppid"
  depth=$((depth + 1))
done
printf 'ssh_connection=%s\n' "$conn"

echo "===ND_FW_NFT_JSON==="
nft_json=""
if command -v nft >/dev/null 2>&1; then
  nft_json="$(nft -j list ruleset 2>/dev/null)"
  printf '%s\n' "$nft_json"
fi
echo "===ND_FW_NFT_TEXT==="
# Only dump text ruleset when nft -j produced no output (older nftables fallback).
if [ -z "$nft_json" ] && command -v nft >/dev/null 2>&1; then
  nft list ruleset 2>/dev/null
fi
echo ""
echo "===ND_FW_IPT4==="
if command -v iptables-save >/dev/null 2>&1; then
  iptables-save 2>/dev/null
fi
echo ""
echo "===ND_FW_IPT6==="
if command -v ip6tables-save >/dev/null 2>&1; then
  ip6tables-save 2>/dev/null
fi
echo ""
echo "===ND_FW_CONTAINERS==="
if command -v ip >/dev/null 2>&1; then
  ip -4 route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print "egress_if=" $(i+1); break}}'
  ip -6 route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print "egress_if=" $(i+1); break}}'
fi
if command -v docker >/dev/null 2>&1; then
  net_ids="$(docker network ls --filter driver=bridge -q 2>/dev/null)"
  if [ -n "$net_ids" ]; then
    docker network inspect $net_ids --format 'docker_bridge={{.Id}}|{{index .Options "com.docker.network.bridge.name"}}|{{range .IPAM.Config}}{{.Subnet}},{{end}}' 2>/dev/null
  fi
fi
if command -v ip >/dev/null 2>&1; then
  cni_bridges="nomad"
  for f in /opt/cni/config/*.conf /opt/cni/config/*.conflist /etc/cni/net.d/*.conf /etc/cni/net.d/*.conflist; do
    [ -r "$f" ] || continue
    bn="$(sed -n 's/.*"bridge"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$f" 2>/dev/null)"
    [ -n "$bn" ] && cni_bridges="$cni_bridges $bn"
  done
  for br in $(printf '%s\n' $cni_bridges | sort -u); do
    ip link show dev "$br" >/dev/null 2>&1 || continue
    cidrs="$(ip -o addr show dev "$br" scope global 2>/dev/null | awk '{print $4}' | tr '\n' ',')"
    [ -n "$cidrs" ] && printf 'cni_bridge=%s|%s\n' "$br" "$cidrs"
  done
fi
echo "===ND_FW_END==="
`

var reNDFWComment = regexp.MustCompile(`ndfw:([0-9a-f]{8,64})`)

// ParseInspectOutput parses the stdout of inspectScript into a structured InspectResult.
func ParseInspectOutput(raw string, now time.Time) *InspectResult {
	sections := splitSections(raw)
	meta := parseMetaKV(sections["ND_FW_META"])
	sshMeta := parseMetaKV(sections["ND_FW_SSH"])

	res := &InspectResult{
		HasNFT:        meta["has_nft"] == "1",
		HasIPTables:   meta["has_iptables"] == "1" && meta["has_iptables-restore"] == "1",
		HasIP6Tables:  meta["has_ip6tables"] == "1" && meta["has_ip6tables-restore"] == "1",
		HasIPSet:      meta["has_ipset"] == "1",
		DockerPresent: meta["has_docker"] == "1" || meta["has_dockerd"] == "1",
		Conflicts:     []CustomFirewallConflict{},
		InspectedAt:   now.UTC(),
	}
	if res.HasNFT {
		res.SupportedBackends = append(res.SupportedBackends, BackendNFT)
	}
	if res.HasIPTables && res.HasIPSet {
		res.SupportedBackends = append(res.SupportedBackends, BackendIPTables)
	}
	if v, ok := meta["has_nft_time"]; ok {
		b := v == "1"
		res.HasNFTTime = &b
	}
	if v, ok := meta["has_iptables_time"]; ok {
		b := v == "1"
		res.HasIPTablesTime = &b
	}
	if res.HasNFT {
		res.Recommended = BackendNFT
	} else if res.HasIPTables && res.HasIPSet {
		res.Recommended = BackendIPTables
	}

	// Parse SSH_CONNECTION: "<client_ip> <client_port> <server_ip> <server_port>"
	if fields := strings.Fields(sshMeta["ssh_connection"]); len(fields) >= 4 {
		ipStr := strings.TrimPrefix(fields[0], "::ffff:")
		if addr, err := netip.ParseAddr(ipStr); err == nil {
			res.SSHClientIP = addr.Unmap().String()
		}
		if port, err := strconv.Atoi(fields[3]); err == nil && port > 0 && port <= 65535 {
			res.SSHServerPort = port
		}
	}

	// 1. Check active firewall manager daemons.
	checkManagerServices(meta, res)

	// 2. Inspect iptables-save and ip6tables-save.
	ipt4 := analyzeIPTablesSave("iptables", sections["ND_FW_IPT4"], res.DockerPresent)
	ipt6 := analyzeIPTablesSave("ip6tables", sections["ND_FW_IPT6"], res.DockerPresent)
	if ipt4.dockerDetected || ipt6.dockerDetected {
		res.DockerPresent = true
	}

	// 3. Inspect nftables ruleset (prefer JSON, fallback to text).
	nftRes := analyzeNFTRuleset(sections["ND_FW_NFT_JSON"], sections["ND_FW_NFT_TEXT"], res.DockerPresent)
	if nftRes.dockerDetected {
		res.DockerPresent = true
	}

	// Runtime NomadDeck state: nft takes precedence if present.
	if nftRes.managedPresent {
		res.RuntimeBackend = BackendNFT
		res.RuntimeInput = nftRes.managedInput
		res.RuntimeForward = nftRes.managedForward
		res.RuntimeFingerprint = nftRes.managedFingerprint
	} else if ipt4.managedPresent || ipt6.managedPresent {
		res.RuntimeBackend = BackendIPTables
		res.RuntimeInput = ipt4.managedInput || ipt6.managedInput
		res.RuntimeForward = ipt4.managedForward || ipt6.managedForward
		if ipt4.managedFingerprint != "" {
			res.RuntimeFingerprint = ipt4.managedFingerprint
		} else {
			res.RuntimeFingerprint = ipt6.managedFingerprint
		}
	}

	// Merge and deduplicate conflicts across iptables-save and nftables.
	// Note: On systems using iptables-nft, iptables-save and nft both show ip/ip6 filter/nat/raw/mangle.
	// When iptables-save already reports a conflict in ip/ip6 filter/nat/raw/mangle, avoid duplicate wording.
	iptConflictTables := map[string]bool{}
	for _, c := range ipt4.conflicts {
		addUniqueConflict(res, c)
		iptConflictTables["ip "+c.Source] = true
	}
	for _, c := range ipt6.conflicts {
		addUniqueConflict(res, c)
		iptConflictTables["ip6 "+c.Source] = true
	}
	for _, c := range nftRes.conflicts {
		// Deduplicate exact iptables-nft mirror if already captured from iptables-save.
		if c.Kind == "nftables" && isCompatMirrorConflict(c.Source, ipt4.conflicts, ipt6.conflicts) {
			continue
		}
		addUniqueConflict(res, c)
	}

	res.CustomDetected = len(res.Conflicts) > 0
	res.DockerOnly = !res.CustomDetected && (ipt4.dockerDetected || ipt6.dockerDetected || nftRes.dockerDetected)
	res.ContainerBridges, res.EgressIfaces = parseContainerNetworks(sections["ND_FW_CONTAINERS"])
	return res
}

func parseContainerNetworks(raw string) ([]ContainerBridge, []string) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	type acc struct {
		v4 map[string]bool
		v6 map[string]bool
	}
	bridges := map[string]*acc{}
	addSubnet := func(iface, cidr string) {
		if !isValidIfaceName(iface) {
			return
		}
		p, err := netip.ParsePrefix(strings.TrimSpace(cidr))
		if err != nil || p.Bits() == 0 {
			return
		}
		p = p.Masked()
		entry := bridges[iface]
		if entry == nil {
			entry = &acc{v4: map[string]bool{}, v6: map[string]bool{}}
			bridges[iface] = entry
		}
		if p.Addr().Is4() {
			entry.v4[p.String()] = true
		} else if p.Addr().Is6() {
			entry.v6[p.String()] = true
		}
	}

	egressSeen := map[string]bool{}
	sc := bufio.NewScanner(strings.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		switch {
		case strings.HasPrefix(line, "egress_if="):
			iface := strings.TrimSpace(strings.TrimPrefix(line, "egress_if="))
			if isValidIfaceName(iface) {
				egressSeen[iface] = true
			}
		case strings.HasPrefix(line, "docker_bridge="):
			val := strings.TrimPrefix(line, "docker_bridge=")
			parts := strings.SplitN(val, "|", 3)
			if len(parts) != 3 {
				continue
			}
			id := strings.TrimSpace(parts[0])
			iface := strings.TrimSpace(parts[1])
			if iface == "" && len(id) >= 12 {
				iface = "br-" + id[:12]
			}
			for _, sub := range strings.Split(parts[2], ",") {
				addSubnet(iface, sub)
			}
		case strings.HasPrefix(line, "cni_bridge="):
			val := strings.TrimPrefix(line, "cni_bridge=")
			parts := strings.SplitN(val, "|", 2)
			if len(parts) != 2 {
				continue
			}
			iface := strings.TrimSpace(parts[0])
			for _, sub := range strings.Split(parts[1], ",") {
				addSubnet(iface, sub)
			}
		}
	}

	var outBridges []ContainerBridge
	for iface, entry := range bridges {
		if len(entry.v4) == 0 && len(entry.v6) == 0 {
			continue
		}
		cb := ContainerBridge{Interface: iface}
		for s := range entry.v4 {
			cb.SubnetsV4 = append(cb.SubnetsV4, s)
		}
		for s := range entry.v6 {
			cb.SubnetsV6 = append(cb.SubnetsV6, s)
		}
		sortStrings(cb.SubnetsV4)
		sortStrings(cb.SubnetsV6)
		outBridges = append(outBridges, cb)
	}
	sortContainerBridges(outBridges)

	var outEgress []string
	for iface := range egressSeen {
		if bridges[iface] != nil || !isAllowedEgressIface(iface) {
			continue
		}
		outEgress = append(outEgress, iface)
	}
	sortStrings(outEgress)
	return outBridges, outEgress
}

func isCompatMirrorConflict(nftSource string, ipt4, ipt6 []CustomFirewallConflict) bool {
	// nftSource looks like "nft ip filter/INPUT" or "nft ip6 filter/DOCKER-USER"
	if strings.HasPrefix(nftSource, "nft ip ") {
		suffix := strings.TrimPrefix(nftSource, "nft ip ")
		for _, c := range ipt4 {
			if strings.HasSuffix(c.Source, suffix) {
				return true
			}
		}
	}
	if strings.HasPrefix(nftSource, "nft ip6 ") {
		suffix := strings.TrimPrefix(nftSource, "nft ip6 ")
		for _, c := range ipt6 {
			if strings.HasSuffix(c.Source, suffix) {
				return true
			}
		}
	}
	return false
}

func addUniqueConflict(res *InspectResult, c CustomFirewallConflict) {
	for _, existing := range res.Conflicts {
		if existing.Kind == c.Kind && existing.Source == c.Source && existing.Summary == c.Summary {
			return
		}
	}
	res.Conflicts = append(res.Conflicts, c)
}

func splitSections(raw string) map[string]string {
	out := map[string]string{}
	cur := ""
	var buf strings.Builder
	sc := bufio.NewScanner(strings.NewReader(raw))
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "===ND_FW_") && strings.HasSuffix(line, "===") {
			if cur != "" {
				out[cur] = buf.String()
				buf.Reset()
			}
			name := strings.TrimPrefix(strings.TrimSuffix(line, "==="), "===")
			if name == "ND_FW_END" {
				cur = ""
			} else {
				cur = name
			}
			continue
		}
		if cur != "" {
			buf.WriteString(line)
			buf.WriteByte('\n')
		}
	}
	if cur != "" {
		out[cur] = buf.String()
	}
	return out
}

func parseMetaKV(s string) map[string]string {
	m := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(s))
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if ok {
			m[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return m
}

func checkManagerServices(meta map[string]string, res *InspectResult) {
	if ufw := strings.ToLower(meta["mgr_ufw"]); strings.Contains(ufw, "status: active") {
		addUniqueConflict(res, CustomFirewallConflict{
			Kind:    "service",
			Source:  "ufw",
			Summary: "检测到 UFW 防火墙处于启用状态（Status: active）",
		})
	}
	if meta["svc_firewalld"] == "active" || strings.EqualFold(meta["cmd_firewalld"], "running") {
		addUniqueConflict(res, CustomFirewallConflict{
			Kind:    "service",
			Source:  "firewalld",
			Summary: "检测到 firewalld 防火墙服务处于运行状态",
		})
	}
	if meta["svc_fail2ban"] == "active" {
		addUniqueConflict(res, CustomFirewallConflict{
			Kind:    "service",
			Source:  "fail2ban",
			Summary: "检测到 fail2ban 服务处于运行状态，会动态管理防火墙规则",
		})
	}
	if meta["svc_shorewall"] == "active" {
		addUniqueConflict(res, CustomFirewallConflict{
			Kind:    "service",
			Source:  "shorewall",
			Summary: "检测到 Shorewall 防火墙服务处于运行状态",
		})
	}
	if meta["svc_csf"] == "active" || meta["svc_lfd"] == "active" {
		addUniqueConflict(res, CustomFirewallConflict{
			Kind:    "service",
			Source:  "csf",
			Summary: "检测到 CSF/LFD 防火墙服务处于运行状态",
		})
	}
}

type ruleAnalysis struct {
	dockerDetected     bool
	managedPresent     bool
	managedInput       bool
	managedForward     bool
	managedFingerprint string
	conflicts          []CustomFirewallConflict
}

func isDockerChainName(name string) bool {
	return name == "DOCKER" || strings.HasPrefix(name, "DOCKER-")
}

func isNomadCNIChainName(name string) bool {
	return strings.HasPrefix(name, "CNI-") || name == "NOMAD-ADMIN"
}

func isContainerRuntimeChainName(name string) bool {
	return isDockerChainName(name) || isNomadCNIChainName(name)
}

func isManagedIPTablesChain(name string) bool {
	return name == IPTInputChain || name == IPTForwardChain ||
		strings.HasPrefix(name, "NDFW_IN_S") || strings.HasPrefix(name, "NDFW_FWD_S")
}

func isBuiltinIPTablesChain(name string) bool {
	switch name {
	case "INPUT", "FORWARD", "OUTPUT", "PREROUTING", "POSTROUTING":
		return true
	}
	return false
}

// analyzeIPTablesSave inspects iptables-save or ip6tables-save output and reports
// any non-Docker/CNI, non-NomadDeck rules, policies, or custom chains.
func analyzeIPTablesSave(kind, dump string, dockerHint bool) ruleAnalysis {
	var res ruleAnalysis
	if strings.TrimSpace(dump) == "" {
		return res
	}

	// First pass: check whether Docker or Nomad CNI chains exist in this dump.
	hasDocker := dockerHint
	hasRuntime := dockerHint
	sc1 := bufio.NewScanner(strings.NewReader(dump))
	for sc1.Scan() {
		line := strings.TrimSpace(sc1.Text())
		if strings.HasPrefix(line, ":") {
			fields := strings.Fields(line[1:])
			if len(fields) >= 1 {
				if isDockerChainName(fields[0]) {
					hasDocker = true
					hasRuntime = true
					res.dockerDetected = true
				} else if isNomadCNIChainName(fields[0]) {
					hasRuntime = true
					res.dockerDetected = true
				}
			}
		}
	}

	curTable := ""
	customChains := map[string]bool{} // "table/chain" -> seen
	customChainHasRules := map[string]bool{}

	sc := bufio.NewScanner(strings.NewReader(dump))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") || line == "COMMIT" {
			continue
		}
		if strings.HasPrefix(line, "*") {
			curTable = strings.TrimSpace(line[1:])
			continue
		}
		if curTable == "" {
			continue
		}

		// Chain header: ":INPUT ACCEPT [0:0]" or ":MYCHAIN - [0:0]"
		if strings.HasPrefix(line, ":") {
			fields := strings.Fields(line[1:])
			if len(fields) < 2 {
				continue
			}
			chain := fields[0]
			policy := fields[1]

			if isManagedIPTablesChain(chain) {
				res.managedPresent = true
				if chain == IPTInputChain {
					res.managedInput = true
				}
				if chain == IPTForwardChain {
					res.managedForward = true
				}
				continue
			}
			if isContainerRuntimeChainName(chain) {
				res.dockerDetected = true
				continue
			}
			if isBuiltinIPTablesChain(chain) {
				if policy != "ACCEPT" && policy != "-" {
					// Docker sets filter/FORWARD policy to DROP by default.
					if curTable == "filter" && chain == "FORWARD" && policy == "DROP" && hasDocker {
						res.dockerDetected = true
						continue
					}
					res.conflicts = append(res.conflicts, CustomFirewallConflict{
						Kind:    kind,
						Source:  fmt.Sprintf("%s %s/%s", kind, curTable, chain),
						Summary: fmt.Sprintf("默认策略为 %s（非默认 ACCEPT）", policy),
					})
				}
				continue
			}
			customChains[curTable+"/"+chain] = true
			continue
		}

		// Rule line: "-A CHAIN ..."
		if strings.HasPrefix(line, "-A ") {
			rest := strings.TrimSpace(line[3:])
			chain, ruleBody, _ := strings.Cut(rest, " ")
			ruleBody = strings.TrimSpace(ruleBody)

			if isManagedIPTablesChain(chain) {
				res.managedPresent = true
				if chain == IPTInputChain {
					res.managedInput = true
				}
				if chain == IPTForwardChain {
					res.managedForward = true
				}
				if m := reNDFWComment.FindStringSubmatch(ruleBody); len(m) == 2 {
					res.managedFingerprint = m[1]
				}
				continue
			}

			// DOCKER-USER is created by Docker with a single default `-j RETURN`.
			// Any other rule inside DOCKER-USER is user-defined!
			if chain == "DOCKER-USER" {
				res.dockerDetected = true
				if isDefaultDockerUserReturn(ruleBody) {
					continue
				}
				res.conflicts = append(res.conflicts, CustomFirewallConflict{
					Kind:    kind,
					Source:  fmt.Sprintf("%s %s/DOCKER-USER", kind, curTable),
					Summary: fmt.Sprintf("DOCKER-USER 链包含自定义规则：%s", truncateRule(line)),
				})
				continue
			}

			if isContainerRuntimeChainName(chain) {
				res.dockerDetected = true
				continue
			}

			if isBuiltinIPTablesChain(chain) {
				if isManagedJumpRule(chain, ruleBody) {
					res.managedPresent = true
					if chain == "INPUT" {
						res.managedInput = true
					}
					if chain == "FORWARD" {
						res.managedForward = true
					}
					continue
				}
				if hasRuntime && isDockerBuiltinRule(curTable, chain, ruleBody) {
					res.dockerDetected = true
					continue
				}
				res.conflicts = append(res.conflicts, CustomFirewallConflict{
					Kind:    kind,
					Source:  fmt.Sprintf("%s %s/%s", kind, curTable, chain),
					Summary: fmt.Sprintf("检测到自定义规则：%s", truncateRule(line)),
				})
				continue
			}

			// Non-Docker, non-NomadDeck custom chain rule.
			key := curTable + "/" + chain
			if !customChainHasRules[key] {
				customChainHasRules[key] = true
				res.conflicts = append(res.conflicts, CustomFirewallConflict{
					Kind:    kind,
					Source:  fmt.Sprintf("%s %s", kind, key),
					Summary: fmt.Sprintf("检测到自定义链 %s 及规则：%s", chain, truncateRule(line)),
				})
			}
		}
	}

	// Also flag non-empty? Already flagged above. What about referenced or stray custom chains?
	// Stray custom chains from ufw/firewalld/f2b/domain-whitelist should also be flagged.
	for key := range customChains {
		if customChainHasRules[key] {
			continue
		}
		_, chain, _ := strings.Cut(key, "/")
		res.conflicts = append(res.conflicts, CustomFirewallConflict{
			Kind:    kind,
			Source:  fmt.Sprintf("%s %s", kind, key),
			Summary: fmt.Sprintf("检测到非 Docker / CNI 自定义链 %s", chain),
		})
	}

	return res
}

func isDefaultDockerUserReturn(ruleBody string) bool {
	b := strings.TrimSpace(ruleBody)
	return b == "-j RETURN" || b == "-g RETURN"
}

func isManagedJumpRule(chain, ruleBody string) bool {
	b := strings.TrimSpace(ruleBody)
	if chain == "INPUT" && b == "-j "+IPTInputChain {
		return true
	}
	if chain == "FORWARD" && b == "-j "+IPTForwardChain {
		return true
	}
	return false
}

// isDockerBuiltinRule identifies standard rules automatically inserted by Docker Engine
// into builtin filter/nat/raw chains across Docker 20.x–29.x.
func isDockerBuiltinRule(table, chain, ruleBody string) bool {
	fields := strings.Fields(ruleBody)
	target := ""
	for i := 0; i < len(fields)-1; i++ {
		if fields[i] == "-j" || fields[i] == "-g" {
			target = fields[i+1]
		}
	}
	if isContainerRuntimeChainName(target) {
		return true
	}
	hasDockerIface := hasDockerInterfaceToken(fields)

	switch table {
	case "filter":
		if chain == "FORWARD" && hasDockerIface {
			// Legacy Docker (pre-28) placed bridge forwarding rules directly in filter/FORWARD.
			return true
		}
	case "nat":
		if (chain == "POSTROUTING" || chain == "PREROUTING" || chain == "OUTPUT") &&
			(hasDockerIface || (target == "MASQUERADE" && strings.Contains(ruleBody, "-m addrtype"))) {
			return true
		}
		// Docker per-container port hairpin MASQUERADE:
		// -A POSTROUTING -s 172.17.0.2/32 -d 172.17.0.2/32 -p tcp -m tcp --dport 80 -j MASQUERADE
		if chain == "POSTROUTING" && target == "MASQUERADE" && isSameSrcDstHostRule(fields) {
			return true
		}
	case "raw":
		// Docker 28+ adds raw PREROUTING rules to block direct non-bridge routing to bridge container IPs:
		// -A PREROUTING -d 172.17.0.2/32 ! -i docker0 -j DROP
		if chain == "PREROUTING" && hasDockerIface && target == "DROP" {
			return true
		}
	}
	return false
}

func hasDockerInterfaceToken(fields []string) bool {
	for i := 0; i < len(fields)-1; i++ {
		if fields[i] == "-i" || fields[i] == "-o" {
			ifn := fields[i+1]
			if isDockerInterfaceName(ifn) {
				return true
			}
		}
	}
	return false
}

func isDockerInterfaceName(ifn string) bool {
	return ifn == "docker0" ||
		ifn == "nomad" ||
		strings.HasPrefix(ifn, "docker") ||
		strings.HasPrefix(ifn, "br-") ||
		strings.HasPrefix(ifn, "veth") ||
		strings.HasPrefix(ifn, "cni")
}

func isSameSrcDstHostRule(fields []string) bool {
	var src, dst string
	for i := 0; i < len(fields)-1; i++ {
		if fields[i] == "-s" {
			src = fields[i+1]
		}
		if fields[i] == "-d" {
			dst = fields[i+1]
		}
	}
	return src != "" && src == dst && (strings.HasSuffix(src, "/32") || strings.HasSuffix(src, "/128"))
}

func truncateRule(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 120 {
		return s[:120] + "..."
	}
	return s
}

// ---- nftables JSON & text analyzer ----

type nftJSONDoc struct {
	NFTables []json.RawMessage `json:"nftables"`
}

type nftTableObj struct {
	Family string `json:"family"`
	Name   string `json:"name"`
}

type nftChainObj struct {
	Family string `json:"family"`
	Table  string `json:"table"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Hook   string `json:"hook"`
	Policy string `json:"policy"`
}

type nftRuleObj struct {
	Family  string            `json:"family"`
	Table   string            `json:"table"`
	Chain   string            `json:"chain"`
	Comment string            `json:"comment"`
	Expr    []json.RawMessage `json:"expr"`
}

func analyzeNFTRuleset(jsonRaw, textRaw string, dockerHint bool) ruleAnalysis {
	trimmedJSON := strings.TrimSpace(jsonRaw)
	if trimmedJSON != "" && strings.HasPrefix(trimmedJSON, "{") {
		if res, ok := analyzeNFTJSON(trimmedJSON, dockerHint); ok {
			return res
		}
	}
	return analyzeNFTText(textRaw, dockerHint)
}

func analyzeNFTJSON(raw string, dockerHint bool) (ruleAnalysis, bool) {
	var doc nftJSONDoc
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		return ruleAnalysis{}, false
	}

	var res ruleAnalysis
	var tables []nftTableObj
	var chains []nftChainObj
	var rules []nftRuleObj

	for _, item := range doc.NFTables {
		var wrapper map[string]json.RawMessage
		if json.Unmarshal(item, &wrapper) != nil {
			continue
		}
		if tb, ok := wrapper["table"]; ok {
			var t nftTableObj
			if json.Unmarshal(tb, &t) == nil && t.Name != "" {
				tables = append(tables, t)
			}
		}
		if cb, ok := wrapper["chain"]; ok {
			var c nftChainObj
			if json.Unmarshal(cb, &c) == nil && c.Name != "" {
				chains = append(chains, c)
			}
		}
		if rb, ok := wrapper["rule"]; ok {
			var r nftRuleObj
			if json.Unmarshal(rb, &r) == nil && r.Chain != "" {
				rules = append(rules, r)
			}
		}
	}

	hasDocker := dockerHint
	hasRuntime := dockerHint
	for _, t := range tables {
		if isDockerNFTTable(t.Name) {
			hasRuntime = true
			if strings.HasPrefix(strings.ToLower(t.Name), "docker") {
				hasDocker = true
			}
			res.dockerDetected = true
		}
	}
	for _, c := range chains {
		if isDockerChainName(c.Name) {
			hasDocker = true
			hasRuntime = true
			res.dockerDetected = true
		} else if isNomadCNIChainName(c.Name) {
			hasRuntime = true
			res.dockerDetected = true
		}
	}

	// Group chains and rules by table key "family/table".
	type tkey struct{ family, table string }
	chainsByTable := map[tkey][]nftChainObj{}
	rulesByChain := map[string][]nftRuleObj{} // "family/table/chain"
	for _, c := range chains {
		k := tkey{c.Family, c.Table}
		chainsByTable[k] = append(chainsByTable[k], c)
	}
	for _, r := range rules {
		ck := fmt.Sprintf("%s/%s/%s", r.Family, r.Table, r.Chain)
		rulesByChain[ck] = append(rulesByChain[ck], r)
	}

	for _, t := range tables {
		// Ignore NomadDeck's own table; extract runtime state & fingerprint.
		if t.Family == NFTFamily && t.Name == NFTTable {
			res.managedPresent = true
			for _, c := range chainsByTable[tkey{t.Family, t.Name}] {
				if c.Name == NFTInputChain {
					res.managedInput = true
				}
				if c.Name == NFTForwardChain {
					res.managedForward = true
				}
				ck := fmt.Sprintf("%s/%s/%s", t.Family, t.Name, c.Name)
				for _, r := range rulesByChain[ck] {
					if m := reNDFWComment.FindStringSubmatch(r.Comment); len(m) == 2 {
						res.managedFingerprint = m[1]
					}
				}
			}
			continue
		}

		// Ignore native Docker nftables tables (e.g. "docker", "docker-bridges").
		if isDockerNFTTable(t.Name) {
			res.dockerDetected = true
			continue
		}

		isCompatTable := (t.Family == "ip" || t.Family == "ip6") &&
			(t.Name == "filter" || t.Name == "nat" || t.Name == "mangle" || t.Name == "raw" || t.Name == "security")

		tChains := chainsByTable[tkey{t.Family, t.Name}]
		if !isCompatTable {
			// For non-compat tables (e.g. inet filter, inet ufw, inet firewalld, inet domain_whitelist):
			// Allow a completely empty default skeleton table (e.g. Debian default /etc/nftables.conf
			// with only base chains having policy=accept and 0 rules).
			hasCustom := false
			for _, c := range tChains {
				ck := fmt.Sprintf("%s/%s/%s", t.Family, t.Name, c.Name)
				cRules := rulesByChain[ck]
				if len(cRules) > 0 {
					hasCustom = true
					res.conflicts = append(res.conflicts, CustomFirewallConflict{
						Kind:    "nftables",
						Source:  fmt.Sprintf("nft %s %s/%s", t.Family, t.Name, c.Name),
						Summary: fmt.Sprintf("检测到自定义 nftables 表 %s %s（链 %s 含 %d 条规则）", t.Family, t.Name, c.Name, len(cRules)),
					})
				} else if c.Policy != "" && c.Policy != "accept" {
					hasCustom = true
					res.conflicts = append(res.conflicts, CustomFirewallConflict{
						Kind:    "nftables",
						Source:  fmt.Sprintf("nft %s %s/%s", t.Family, t.Name, c.Name),
						Summary: fmt.Sprintf("检测到自定义 nftables 策略：表 %s %s 链 %s 默认策略为 %s", t.Family, t.Name, c.Name, c.Policy),
					})
				} else if c.Hook == "" {
					// Non-base custom chain inside a non-compat table.
					hasCustom = true
					res.conflicts = append(res.conflicts, CustomFirewallConflict{
						Kind:    "nftables",
						Source:  fmt.Sprintf("nft %s %s/%s", t.Family, t.Name, c.Name),
						Summary: fmt.Sprintf("检测到自定义 nftables 链 %s（表 %s %s）", c.Name, t.Family, t.Name),
					})
				}
			}
			// If a non-default table name exists even with 0 chains (e.g. inet domain_whitelist or custom table)
			// flag it unless it is the standard Debian skeleton `inet filter`.
			if !hasCustom && !(t.Family == "inet" && t.Name == "filter") {
				res.conflicts = append(res.conflicts, CustomFirewallConflict{
					Kind:    "nftables",
					Source:  fmt.Sprintf("nft %s %s", t.Family, t.Name),
					Summary: fmt.Sprintf("检测到自定义 nftables 表 %s %s", t.Family, t.Name),
				})
			}
			continue
		}

		// Compat table (ip/ip6 filter/nat/mangle/raw): apply Docker & NomadDeck exclusion.
		for _, c := range tChains {
			ck := fmt.Sprintf("%s/%s/%s", t.Family, t.Name, c.Name)
			cRules := rulesByChain[ck]

			if isManagedIPTablesChain(c.Name) {
				continue
			}
			if c.Name == "DOCKER-USER" {
				res.dockerDetected = true
				for _, r := range cRules {
					if !isNFTDefaultReturn(r.Expr) {
						res.conflicts = append(res.conflicts, CustomFirewallConflict{
							Kind:    "nftables",
							Source:  fmt.Sprintf("nft %s %s/DOCKER-USER", t.Family, t.Name),
							Summary: "DOCKER-USER 链包含除默认 return 外的自定义规则",
						})
						break
					}
				}
				continue
			}
			if isContainerRuntimeChainName(c.Name) {
				res.dockerDetected = true
				continue
			}

			if isBuiltinIPTablesChain(c.Name) || c.Hook != "" {
				if c.Policy != "" && c.Policy != "accept" {
					if t.Name == "filter" && (c.Name == "FORWARD" || c.Hook == "forward") && c.Policy == "drop" && hasDocker {
						res.dockerDetected = true
					} else {
						res.conflicts = append(res.conflicts, CustomFirewallConflict{
							Kind:    "nftables",
							Source:  fmt.Sprintf("nft %s %s/%s", t.Family, t.Name, c.Name),
							Summary: fmt.Sprintf("默认策略为 %s（非默认 accept）", c.Policy),
						})
					}
				}
				for _, r := range cRules {
					if isNFTManagedJump(r.Expr) {
						continue
					}
					if hasRuntime && isNFTDockerRule(t.Name, c.Name, r.Expr) {
						res.dockerDetected = true
						continue
					}
					res.conflicts = append(res.conflicts, CustomFirewallConflict{
						Kind:    "nftables",
						Source:  fmt.Sprintf("nft %s %s/%s", t.Family, t.Name, c.Name),
						Summary: fmt.Sprintf("链 %s 包含非 Docker / CNI 自定义规则", c.Name),
					})
					break
				}
				continue
			}

			// Non-Docker/CNI custom chain in compat table.
			res.conflicts = append(res.conflicts, CustomFirewallConflict{
				Kind:    "nftables",
				Source:  fmt.Sprintf("nft %s %s/%s", t.Family, t.Name, c.Name),
				Summary: fmt.Sprintf("检测到非 Docker / CNI 自定义链 %s", c.Name),
			})
		}
	}

	return res, true
}

func isDockerNFTTable(name string) bool {
	lower := strings.ToLower(name)
	return lower == "docker" ||
		strings.HasPrefix(lower, "docker-") ||
		strings.HasPrefix(lower, "docker_") ||
		strings.HasPrefix(lower, "cni-") ||
		strings.HasPrefix(lower, "cni_")
}

func isNFTDefaultReturn(expr []json.RawMessage) bool {
	if len(expr) == 0 {
		return false
	}
	hasReturn := false
	for _, e := range expr {
		var obj map[string]json.RawMessage
		if json.Unmarshal(e, &obj) != nil {
			return false
		}
		for k := range obj {
			switch k {
			case "counter":
				// counter + return is standard iptables-nft output for `-j RETURN`
			case "return":
				hasReturn = true
			default:
				return false
			}
		}
	}
	return hasReturn
}

func isNFTManagedJump(expr []json.RawMessage) bool {
	for _, e := range expr {
		s := string(e)
		if strings.Contains(s, `"`+IPTInputChain+`"`) || strings.Contains(s, `"`+IPTForwardChain+`"`) {
			return true
		}
	}
	return false
}

func isNFTDockerRule(table, chain string, expr []json.RawMessage) bool {
	joined := make([]string, len(expr))
	for i, e := range expr {
		joined[i] = string(e)
	}
	all := strings.Join(joined, " ")

	// Jump/goto to any DOCKER* or Nomad CNI* / NOMAD-ADMIN chain.
	if strings.Contains(all, `"DOCKER"`) ||
		strings.Contains(all, `"DOCKER-`) ||
		strings.Contains(all, `"CNI-`) ||
		strings.Contains(all, `"NOMAD-ADMIN"`) {
		return true
	}
	// References to docker0 / br-* / veth* / cni* / nomad interfaces.
	hasIface := strings.Contains(all, `"docker0"`) ||
		strings.Contains(all, `"nomad"`) ||
		strings.Contains(all, `"docker`) ||
		strings.Contains(all, `"br-`) ||
		strings.Contains(all, `"veth`) ||
		strings.Contains(all, `"cni`)
	if hasIface {
		return true
	}
	// Docker hairpin masquerade in nat POSTROUTING (matches specific container host saddr+daddr).
	if table == "nat" && strings.EqualFold(chain, "POSTROUTING") &&
		strings.Contains(all, `"masquerade"`) &&
		strings.Contains(all, `"saddr"`) && strings.Contains(all, `"daddr"`) {
		return true
	}
	return false
}

// analyzeNFTText is a best-effort fallback when `nft -j` is unsupported.
func analyzeNFTText(raw string, dockerHint bool) ruleAnalysis {
	var res ruleAnalysis
	if strings.TrimSpace(raw) == "" {
		return res
	}
	curFamily, curTable, curChain := "", "", ""
	sc := bufio.NewScanner(strings.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "table ") {
			fields := strings.Fields(line)
			if len(fields) >= 3 {
				curFamily = fields[1]
				curTable = strings.TrimSuffix(fields[2], "{")
				if curFamily == NFTFamily && curTable == NFTTable {
					res.managedPresent = true
				}
				if isDockerNFTTable(curTable) {
					res.dockerDetected = true
				}
			}
			curChain = ""
			continue
		}
		if strings.HasPrefix(line, "chain ") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				curChain = strings.TrimSuffix(fields[1], "{")
				if curFamily == NFTFamily && curTable == NFTTable {
					if curChain == NFTInputChain {
						res.managedInput = true
					}
					if curChain == NFTForwardChain {
						res.managedForward = true
					}
				}
				if isContainerRuntimeChainName(curChain) {
					res.dockerDetected = true
				}
			}
			continue
		}
		if line == "}" {
			if curChain != "" {
				curChain = ""
			} else {
				curFamily, curTable = "", ""
			}
			continue
		}
		if curFamily == NFTFamily && curTable == NFTTable {
			if m := reNDFWComment.FindStringSubmatch(line); len(m) == 2 {
				res.managedFingerprint = m[1]
			}
			continue
		}
		if isDockerNFTTable(curTable) || isContainerRuntimeChainName(curChain) {
			if curChain == "DOCKER-USER" && line != "return" && !strings.HasSuffix(line, " return") {
				res.conflicts = append(res.conflicts, CustomFirewallConflict{
					Kind:    "nftables",
					Source:  fmt.Sprintf("nft %s %s/DOCKER-USER", curFamily, curTable),
					Summary: fmt.Sprintf("DOCKER-USER 链包含自定义规则：%s", truncateRule(line)),
				})
			}
			continue
		}
		if curChain != "" && !strings.HasPrefix(line, "type ") {
			if strings.Contains(line, IPTInputChain) || strings.Contains(line, IPTForwardChain) {
				continue
			}
			if (dockerHint || res.dockerDetected) && (strings.Contains(line, "DOCKER") || strings.Contains(line, "CNI-") || strings.Contains(line, "NOMAD-ADMIN") || strings.Contains(line, "docker0") || strings.Contains(line, "br-") || strings.Contains(line, `"nomad"`)) {
				continue
			}
			res.conflicts = append(res.conflicts, CustomFirewallConflict{
				Kind:    "nftables",
				Source:  fmt.Sprintf("nft %s %s/%s", curFamily, curTable, curChain),
				Summary: fmt.Sprintf("检测到自定义 nftables 规则：%s", truncateRule(line)),
			})
		}
	}
	return res
}
