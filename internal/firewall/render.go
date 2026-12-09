package firewall

import (
	"fmt"
	"net/netip"
	"strings"
)

var (
	protectedOutboundV4 = []string{
		"10.0.0.0/8",
		"100.64.0.0/10",
		"127.0.0.0/8",
		"169.254.0.0/16",
		"172.16.0.0/12",
		"192.168.0.0/16",
	}
	protectedOutboundV6 = []string{
		"::1/128",
		"fc00::/7",
		"fe80::/10",
	}
)

// RenderNFT generates the complete atomic nftables ruleset document for plan.
func RenderNFT(plan *ResolvedPlan) string {
	var b strings.Builder
	fmt.Fprintf(&b, "table %s %s\n", NFTFamily, NFTTable)
	fmt.Fprintf(&b, "delete table %s %s\n", NFTFamily, NFTTable)
	fmt.Fprintf(&b, "table %s %s {\n", NFTFamily, NFTTable)

	if plan.Config.InputEnabled {
		emitNFTChainSets(&b, "in", plan.Input)
	}
	if plan.Config.ForwardEnabled {
		emitNFTChainSets(&b, "fwd", plan.Forward)
		if plan.Config.AllowContainerOutbound() && plan.ContainerOutbound.Active() {
			emitNFTSet(&b, "fwd_priv_v4", "ipv4_addr", protectedOutboundV4)
			if plan.Config.IPv6Mode != IPv6ModeOff {
				emitNFTSet(&b, "fwd_priv_v6", "ipv6_addr", protectedOutboundV6)
			}
		}
	}
	if plan.Config.InputEnabled {
		emitNFTChain(&b, NFTInputChain, "input", "in", plan.Config, plan.Input, ContainerOutboundPlan{}, plan.Fingerprint)
	}
	if plan.Config.ForwardEnabled {
		emitNFTChain(&b, NFTForwardChain, "forward", "fwd", plan.Config, plan.Forward, plan.ContainerOutbound, plan.Fingerprint)
	}
	b.WriteString("}\n")
	return b.String()
}

func emitNFTChainSets(b *strings.Builder, prefix string, c ResolvedChain) {
	v4Elems := make([]string, len(c.AllowV4))
	for i, p := range c.AllowV4 {
		v4Elems[i] = FormatPrefix(p)
	}
	v6Elems := make([]string, len(c.AllowV6))
	for i, p := range c.AllowV6 {
		v6Elems[i] = FormatPrefix(p)
	}
	tcpElems := make([]string, len(c.PublicTCP))
	for i, r := range c.PublicTCP {
		tcpElems[i] = r.String()
	}
	udpElems := make([]string, len(c.PublicUDP))
	for i, r := range c.PublicUDP {
		udpElems[i] = r.String()
	}

	emitNFTSet(b, prefix+"_allow_v4", "ipv4_addr", v4Elems)
	emitNFTSet(b, prefix+"_allow_v6", "ipv6_addr", v6Elems)
	emitNFTSet(b, prefix+"_pub_tcp", "inet_service", tcpElems)
	emitNFTSet(b, prefix+"_pub_udp", "inet_service", udpElems)
}

func emitNFTSet(b *strings.Builder, name, setType string, elems []string) {
	fmt.Fprintf(b, "    set %s {\n", name)
	fmt.Fprintf(b, "        type %s\n", setType)
	b.WriteString("        flags interval\n")
	if len(elems) > 0 {
		fmt.Fprintf(b, "        elements = { %s }\n", strings.Join(elems, ", "))
	}
	b.WriteString("    }\n")
}

func emitNFTChain(b *strings.Builder, chainName, hook, prefix string, cfg Config, c ResolvedChain, ctr ContainerOutboundPlan, fingerprint string) {
	fmt.Fprintf(b, "    chain %s {\n", chainName)
	fmt.Fprintf(b, "        type filter hook %s priority %d; policy accept;\n", hook, NFTPriority)
	b.WriteString("        iifname \"lo\" return\n")
	b.WriteString("        ct state established,related return\n")

	if cfg.IPv6Mode == IPv6ModeOff {
		b.WriteString("        meta nfproto ipv6 counter drop\n")
	} else {
		emitNFTICMPv6Rules(b, cfg)
	}

	if hook == "forward" && cfg.AllowContainerOutbound() && ctr.Active() {
		for _, t := range ctr.Targets {
			for _, egress := range ctr.EgressIfaces {
				for _, s4 := range t.SubnetsV4 {
					fmt.Fprintf(b, "        iifname %q oifname %q ip saddr %s ip daddr != @fwd_priv_v4 return\n",
						t.Interface, egress, FormatPrefix(s4))
				}
				if cfg.IPv6Mode != IPv6ModeOff {
					for _, s6 := range t.SubnetsV6 {
						fmt.Fprintf(b, "        iifname %q oifname %q ip6 saddr %s ip6 daddr != @fwd_priv_v6 return\n",
							t.Interface, egress, FormatPrefix(s6))
					}
				}
			}
		}
	}
	if hook == "forward" && cfg.AllowSameBridge() && ctr.HasTargets() {
		for _, t := range ctr.Targets {
			for _, src4 := range t.SubnetsV4 {
				for _, dst4 := range t.SubnetsV4 {
					fmt.Fprintf(b, "        iifname %q oifname %q ip saddr %s ip daddr %s return\n",
						t.Interface, t.Interface, FormatPrefix(src4), FormatPrefix(dst4))
				}
			}
			if cfg.IPv6Mode != IPv6ModeOff {
				for _, src6 := range t.SubnetsV6 {
					for _, dst6 := range t.SubnetsV6 {
						fmt.Fprintf(b, "        iifname %q oifname %q ip6 saddr %s ip6 daddr %s return\n",
							t.Interface, t.Interface, FormatPrefix(src6), FormatPrefix(dst6))
					}
				}
			}
		}
	}

	fmt.Fprintf(b, "        tcp dport @%s_pub_tcp return\n", prefix)
	fmt.Fprintf(b, "        udp dport @%s_pub_udp return\n", prefix)
	fmt.Fprintf(b, "        ip saddr @%s_allow_v4 return\n", prefix)
	fmt.Fprintf(b, "        ip6 saddr @%s_allow_v6 return\n", prefix)

	for _, pr := range c.PortRulesV4 {
		fmt.Fprintf(b, "        ip saddr %s %s dport %s return\n", FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String())
	}
	for _, pr := range c.PortRulesV6 {
		fmt.Fprintf(b, "        ip6 saddr %s %s dport %s return\n", FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String())
	}

	fmt.Fprintf(b, "        counter drop comment \"ndfw:%s\"\n", fingerprint)
	b.WriteString("    }\n")
}

func emitNFTICMPv6Rules(b *strings.Builder, cfg Config) {
	b.WriteString("        icmpv6 type { destination-unreachable, packet-too-big, time-exceeded, parameter-problem } accept\n")
	b.WriteString("        icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert } ip6 hoplimit 255 accept\n")
	if cfg.ICMPv6AcceptRA {
		b.WriteString("        icmpv6 type { nd-router-solicit, nd-router-advert } ip6 hoplimit 255 accept\n")
	}
	if cfg.ICMPv6AcceptMLD {
		b.WriteString("        icmpv6 type { 130, 131, 132, 143 } accept\n")
	}
	if cfg.ICMPv6AcceptEcho {
		b.WriteString("        icmpv6 type echo-request accept\n")
	}
	if cfg.ICMPv6AcceptRedir {
		b.WriteString("        icmpv6 type nd-redirect ip6 hoplimit 255 accept\n")
	}
}

// RenderNFTApplyScript builds a POSIX shell script that atomically applies plan via nft -f.
func RenderNFTApplyScript(plan *ResolvedPlan) string {
	ruleset := RenderNFT(plan)
	var b strings.Builder
	b.WriteString("set -eu\n")
	b.WriteString("export PATH=\"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}\"\n")
	b.WriteString("if command -v flock >/dev/null 2>&1; then\n")
	b.WriteString("  exec 9>/run/nomad-deck-firewall.lock\n")
	b.WriteString("  flock -w 60 9\n")
	b.WriteString("fi\n")
	b.WriteString("nft -f - <<'EOF_NDFW_NFT'\n")
	b.WriteString(ruleset)
	if !strings.HasSuffix(ruleset, "\n") {
		b.WriteByte('\n')
	}
	b.WriteString("EOF_NDFW_NFT\n")
	return b.String()
}

// ValidateIPTablesPlan checks backend-specific limits before rendering iptables + ipset rules.
func ValidateIPTablesPlan(plan *ResolvedPlan, hasIP6Tables bool) error {
	if plan.Config.IPv6Mode == IPv6ModeOff && !hasIP6Tables {
		return badRequest("iptables 后端下关闭 IPv6（ipv6_mode=off）需要目标主机安装 ip6tables，但当前未检测到 ip6tables")
	}
	checkChain := func(chainLabel string, c ResolvedChain) error {
		for _, pr := range c.PortRulesV4 {
			if pr.Range.Span() > MaxIPTablesPortRangeSpan {
				return badRequest("iptables 后端：%s 链规则 %s %s/%s 端口跨度超过 %d，请缩小区间或改用 nftables 后端",
					chainLabel, FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String(), MaxIPTablesPortRangeSpan)
			}
		}
		for _, pr := range c.PortRulesV6 {
			if pr.Range.Span() > MaxIPTablesPortRangeSpan {
				return badRequest("iptables 后端：%s 链规则 %s %s/%s 端口跨度超过 %d，请缩小区间或改用 nftables 后端",
					chainLabel, FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String(), MaxIPTablesPortRangeSpan)
			}
		}
		return nil
	}
	if plan.Config.InputEnabled {
		if err := checkChain("INPUT", plan.Input); err != nil {
			return err
		}
	}
	if plan.Config.ForwardEnabled {
		if err := checkChain("FORWARD", plan.Forward); err != nil {
			return err
		}
	}
	return nil
}

// RenderIPTablesPreview produces a human-readable summary of iptables + ipset rules for dry-run preview.
func RenderIPTablesPreview(plan *ResolvedPlan) (string, error) {
	if err := ValidateIPTablesPlan(plan, true); err != nil {
		return "", err
	}
	var b strings.Builder
	fmt.Fprintf(&b, "# Backend: iptables + ipset (fingerprint: ndfw:%s)\n", plan.Fingerprint)
	emitPreviewChain := func(title, parent, chainName, setV4, setV4P, setV6, setV6P string, c ResolvedChain) {
		fmt.Fprintf(&b, "\n# ---- %s -> %s ----\n", parent, chainName)
		fmt.Fprintf(&b, "# ipset %s (hash:net, inet): %s\n", setV4, joinPrefixes(c.AllowV4))
		fmt.Fprintf(&b, "# ipset %s (hash:net,port, inet): %d rule(s)\n", setV4P, len(c.PortRulesV4))
		fmt.Fprintf(&b, "# ipset %s (hash:net, inet6): %s\n", setV6, joinPrefixes(c.AllowV6))
		fmt.Fprintf(&b, "# ipset %s (hash:net,port, inet6): %d rule(s)\n", setV6P, len(c.PortRulesV6))
		isForward := chainName == IPTForwardChain
		var ctr ContainerOutboundPlan
		if isForward {
			ctr = plan.ContainerOutbound
		}
		if isForward && plan.Config.AllowContainerOutbound() && ctr.Active() {
			fmt.Fprintf(&b, "# ipset %s (hash:net, inet): %s\n", IPSetFwdPrivV4, strings.Join(protectedOutboundV4, ", "))
			fmt.Fprintf(&b, "# ipset %s (hash:net, inet6): %s\n", IPSetFwdPrivV6, strings.Join(protectedOutboundV6, ", "))
		}
		b.WriteString("*filter (IPv4)\n")
		for _, line := range buildIPTablesRuleLines("inet", setV4, setV4P, c, plan.Config, ctr, false, isForward) {
			if line == "-j DROP" {
				fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
			} else {
				fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
			}
		}
		b.WriteString("*filter (IPv6)\n")
		for _, line := range buildIPTablesRuleLines("inet6", setV6, setV6P, c, plan.Config, ctr, true, isForward) {
			if line == "-j DROP" {
				fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
			} else {
				fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
			}
		}
	}
	if plan.Config.InputEnabled {
		emitPreviewChain("INPUT", "INPUT", IPTInputChain, IPSetInV4, IPSetInV4Port, IPSetInV6, IPSetInV6Port, plan.Input)
	}
	if plan.Config.ForwardEnabled {
		emitPreviewChain("FORWARD", "FORWARD", IPTForwardChain, IPSetFwdV4, IPSetFwdV4Port, IPSetFwdV6, IPSetFwdV6Port, plan.Forward)
	}
	return b.String(), nil
}

func joinPrefixes(ps []netip.Prefix) string {
	if len(ps) == 0 {
		return "(empty)"
	}
	out := make([]string, len(ps))
	for i, p := range ps {
		out[i] = FormatPrefix(p)
	}
	return strings.Join(out, ", ")
}

// RenderIPTablesApplyScript generates a POSIX shell script that atomically applies
// INPUT and/or FORWARD chains via ipset swap + iptables-restore --noflush.
func RenderIPTablesApplyScript(plan *ResolvedPlan, hasIP6Tables bool) (string, error) {
	if err := ValidateIPTablesPlan(plan, hasIP6Tables); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString(`set -eu
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
if command -v flock >/dev/null 2>&1; then
  exec 9>/run/nomad-deck-firewall.lock
  flock -w 60 9
fi

ensure_jump() {
  bin="$1"; parent="$2"; chain="$3"
  first="$("$bin" -S "$parent" 2>/dev/null | awk '/^-A /{print; exit}')"
  count="$("$bin" -S "$parent" 2>/dev/null | grep -cx -- "-A $parent -j $chain" || true)"
  if [ "$count" -eq 1 ] && [ "$first" = "-A $parent -j $chain" ]; then
    return 0
  fi
  "$bin" -w 5 -I "$parent" 1 -j "$chain"
  # Remove any extra jumps after position 1 (from back to front).
  nums="$("$bin" -S "$parent" 2>/dev/null | awk -v p="$parent" -v c="$chain" '/^-A /{n++; if (n>1 && $0 == "-A " p " -j " c) print n}' | sort -rn)"
  for num in $nums; do
    "$bin" -w 5 -D "$parent" "$num"
  done
}

cleanup_chain() {
  bin="$1"; parent="$2"; chain="$3"
  command -v "$bin" >/dev/null 2>&1 || return 0
  while "$bin" -C "$parent" -j "$chain" >/dev/null 2>&1; do
    "$bin" -w 5 -D "$parent" -j "$chain" || break
  done
  if "$bin" -L "$chain" -n >/dev/null 2>&1; then
    "$bin" -w 5 -F "$chain" || true
    "$bin" -w 5 -X "$chain" || true
  fi
}

swap_ipset() {
  name="$1"; stype="$2"; fam="$3"
  tmp="${name}_t$$"
  ipset destroy "$tmp" >/dev/null 2>&1 || true
  ipset create "$name" "$stype" family "$fam" -exist
  ipset create "$tmp" "$stype" family "$fam"
  while IFS= read -r item; do
    [ -n "$item" ] || continue
    ipset -exist add "$tmp" "$item"
  done
  ipset swap "$tmp" "$name"
  ipset destroy "$tmp" >/dev/null 2>&1 || true
}

hl_opt=""
if command -v ip6tables >/dev/null 2>&1; then
  probe="NDFWPRB$$"
  if ip6tables -w 5 -N "$probe" >/dev/null 2>&1; then
    if ip6tables -w 5 -A "$probe" -p icmpv6 --icmpv6-type neighbour-solicitation -m hl --hl-eq 255 -j RETURN >/dev/null 2>&1; then
      hl_opt=" -m hl --hl-eq 255"
    fi
    ip6tables -w 5 -F "$probe" >/dev/null 2>&1 || true
    ip6tables -w 5 -X "$probe" >/dev/null 2>&1 || true
  fi
fi
`)

	emitChainBlock := func(enabled bool, parent, chainName, setV4, setV4P, setV6, setV6P string, c ResolvedChain) {
		isForward := chainName == IPTForwardChain
		if !enabled {
			fmt.Fprintf(&b, "cleanup_chain iptables %s %s\n", parent, chainName)
			fmt.Fprintf(&b, "cleanup_chain ip6tables %s %s\n", parent, chainName)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV4)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV4P)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV6)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV6P)
			if isForward {
				fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV4)
				fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV6)
			}
			return
		}

		// Populate IPv4 ipsets BEFORE touching chain/jump.
		fmt.Fprintf(&b, "swap_ipset %s hash:net inet <<'EOF_SET'\n", setV4)
		for _, p := range c.AllowV4 {
			b.WriteString(FormatPrefix(p) + "\n")
		}
		b.WriteString("EOF_SET\n")

		fmt.Fprintf(&b, "swap_ipset %s hash:net,port inet <<'EOF_SET'\n", setV4P)
		for _, pr := range c.PortRulesV4 {
			pfx := FormatPrefix(pr.Prefix)
			for port := pr.Range.Start; port <= pr.Range.End; port++ {
				fmt.Fprintf(&b, "%s,%s:%d\n", pfx, pr.Proto, port)
			}
		}
		b.WriteString("EOF_SET\n")

		var ctr ContainerOutboundPlan
		if isForward {
			ctr = plan.ContainerOutbound
		}
		if isForward && plan.Config.AllowContainerOutbound() && ctr.Active() {
			fmt.Fprintf(&b, "swap_ipset %s hash:net inet <<'EOF_SET'\n", IPSetFwdPrivV4)
			for _, cidr := range protectedOutboundV4 {
				b.WriteString(cidr + "\n")
			}
			b.WriteString("EOF_SET\n")
		} else if isForward {
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV4)
		}

		fmt.Fprintf(&b, "iptables -L %s -n >/dev/null 2>&1 || iptables -w 5 -N %s\n", chainName, chainName)
		b.WriteString("iptables-restore --noflush -w 5 <<'EOF_IPT4'\n*filter\n")
		fmt.Fprintf(&b, "-F %s\n", chainName)
		for _, line := range buildIPTablesRuleLines("inet", setV4, setV4P, c, plan.Config, ctr, false, isForward) {
			if line == "-j DROP" {
				fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
			} else {
				fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
			}
		}
		b.WriteString("COMMIT\nEOF_IPT4\n")
		fmt.Fprintf(&b, "ensure_jump iptables %s %s\n", parent, chainName)

		// IPv6 (when ip6tables is present)
		b.WriteString("if command -v ip6tables >/dev/null 2>&1 && command -v ip6tables-restore >/dev/null 2>&1; then\n")
		fmt.Fprintf(&b, "  swap_ipset %s hash:net inet6 <<'EOF_SET'\n", setV6)
		for _, p := range c.AllowV6 {
			b.WriteString(FormatPrefix(p) + "\n")
		}
		b.WriteString("EOF_SET\n")

		fmt.Fprintf(&b, "  swap_ipset %s hash:net,port inet6 <<'EOF_SET'\n", setV6P)
		for _, pr := range c.PortRulesV6 {
			pfx := FormatPrefix(pr.Prefix)
			for port := pr.Range.Start; port <= pr.Range.End; port++ {
				fmt.Fprintf(&b, "%s,%s:%d\n", pfx, pr.Proto, port)
			}
		}
		b.WriteString("EOF_SET\n")

		if isForward && plan.Config.AllowContainerOutbound() && ctr.Active() && plan.Config.IPv6Mode != IPv6ModeOff {
			fmt.Fprintf(&b, "  swap_ipset %s hash:net inet6 <<'EOF_SET'\n", IPSetFwdPrivV6)
			for _, cidr := range protectedOutboundV6 {
				b.WriteString(cidr + "\n")
			}
			b.WriteString("EOF_SET\n")
		} else if isForward {
			fmt.Fprintf(&b, "  ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV6)
		}

		fmt.Fprintf(&b, "  ip6tables -L %s -n >/dev/null 2>&1 || ip6tables -w 5 -N %s\n", chainName, chainName)
		// Use unquoted heredoc only for $hl_opt substitution on ICMPv6 NDP lines.
		b.WriteString("  ip6tables-restore --noflush -w 5 <<EOF_IPT6\n*filter\n")
		fmt.Fprintf(&b, "-F %s\n", chainName)
		for _, line := range buildIPTablesRuleLines("inet6", setV6, setV6P, c, plan.Config, ctr, false, isForward) {
			if line == "-j DROP" {
				fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
			} else {
				fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
			}
		}
		b.WriteString("COMMIT\nEOF_IPT6\n")
		fmt.Fprintf(&b, "  ensure_jump ip6tables %s %s\n", parent, chainName)
		b.WriteString("fi\n")
	}

	emitChainBlock(plan.Config.InputEnabled, "INPUT", IPTInputChain, IPSetInV4, IPSetInV4Port, IPSetInV6, IPSetInV6Port, plan.Input)
	emitChainBlock(plan.Config.ForwardEnabled, "FORWARD", IPTForwardChain, IPSetFwdV4, IPSetFwdV4Port, IPSetFwdV6, IPSetFwdV6Port, plan.Forward)
	return b.String(), nil
}

func buildIPTablesRuleLines(family, srcSet, portSet string, c ResolvedChain, cfg Config, ctr ContainerOutboundPlan, preview, isForward bool) []string {
	lines := []string{
		"-i lo -j RETURN",
		"-m state --state ESTABLISHED,RELATED -j RETURN",
	}
	if family == "inet6" {
		if cfg.IPv6Mode == IPv6ModeOff {
			lines = append(lines, "-j DROP")
			return lines
		}
		hl := "${hl_opt}"
		if preview {
			hl = " -m hl --hl-eq 255"
		}
		lines = append(lines,
			"-p icmpv6 --icmpv6-type destination-unreachable -j RETURN",
			"-p icmpv6 --icmpv6-type packet-too-big -j RETURN",
			"-p icmpv6 --icmpv6-type time-exceeded -j RETURN",
			"-p icmpv6 --icmpv6-type parameter-problem -j RETURN",
			"-p icmpv6 --icmpv6-type neighbour-solicitation"+hl+" -j RETURN",
			"-p icmpv6 --icmpv6-type neighbour-advertisement"+hl+" -j RETURN",
		)
		if cfg.ICMPv6AcceptRA {
			lines = append(lines,
				"-p icmpv6 --icmpv6-type router-solicitation"+hl+" -j RETURN",
				"-p icmpv6 --icmpv6-type router-advertisement"+hl+" -j RETURN",
			)
		}
		if cfg.ICMPv6AcceptMLD {
			lines = append(lines,
				"-p icmpv6 --icmpv6-type 130 -j RETURN",
				"-p icmpv6 --icmpv6-type 131 -j RETURN",
				"-p icmpv6 --icmpv6-type 132 -j RETURN",
				"-p icmpv6 --icmpv6-type 143 -j RETURN",
			)
		}
		if cfg.ICMPv6AcceptEcho {
			lines = append(lines, "-p icmpv6 --icmpv6-type echo-request -j RETURN")
		}
		if cfg.ICMPv6AcceptRedir {
			lines = append(lines, "-p icmpv6 --icmpv6-type redirect"+hl+" -j RETURN")
		}
	}

	if isForward && cfg.AllowContainerOutbound() && ctr.Active() {
		for _, t := range ctr.Targets {
			for _, egress := range ctr.EgressIfaces {
				if family == "inet" {
					for _, s4 := range t.SubnetsV4 {
						lines = append(lines, fmt.Sprintf("-i %s -o %s -s %s -m set ! --match-set %s dst -j RETURN",
							t.Interface, egress, FormatPrefix(s4), IPSetFwdPrivV4))
					}
				} else {
					for _, s6 := range t.SubnetsV6 {
						lines = append(lines, fmt.Sprintf("-i %s -o %s -s %s -m set ! --match-set %s dst -j RETURN",
							t.Interface, egress, FormatPrefix(s6), IPSetFwdPrivV6))
					}
				}
			}
		}
	}
	if isForward && cfg.AllowSameBridge() && ctr.HasTargets() {
		for _, t := range ctr.Targets {
			if family == "inet" {
				for _, src4 := range t.SubnetsV4 {
					for _, dst4 := range t.SubnetsV4 {
						lines = append(lines, fmt.Sprintf("-i %s -o %s -s %s -d %s -j RETURN",
							t.Interface, t.Interface, FormatPrefix(src4), FormatPrefix(dst4)))
					}
				}
			} else {
				for _, src6 := range t.SubnetsV6 {
					for _, dst6 := range t.SubnetsV6 {
						lines = append(lines, fmt.Sprintf("-i %s -o %s -s %s -d %s -j RETURN",
							t.Interface, t.Interface, FormatPrefix(src6), FormatPrefix(dst6)))
					}
				}
			}
		}
	}

	for _, chunk := range multiportChunks(c.PublicTCP) {
		lines = append(lines, fmt.Sprintf("-p tcp -m multiport --dports %s -j RETURN", chunk))
	}
	for _, chunk := range multiportChunks(c.PublicUDP) {
		lines = append(lines, fmt.Sprintf("-p udp -m multiport --dports %s -j RETURN", chunk))
	}
	lines = append(lines,
		fmt.Sprintf("-m set --match-set %s src -j RETURN", srcSet),
		fmt.Sprintf("-m set --match-set %s src,dst -j RETURN", portSet),
		"-j DROP",
	)
	return lines
}

// multiportChunks splits port ranges into chunks of at most 7 items
// (iptables multiport supports up to 15 entries; a range counts as 2, so 7*2=14 is always safe).
func multiportChunks(ranges []PortRange) []string {
	if len(ranges) == 0 {
		return nil
	}
	var out []string
	var cur []string
	for _, r := range ranges {
		cur = append(cur, r.IPTablesString())
		if len(cur) >= 7 {
			out = append(out, strings.Join(cur, ","))
			cur = nil
		}
	}
	if len(cur) > 0 {
		out = append(out, strings.Join(cur, ","))
	}
	return out
}

// RenderCleanupScript removes NomadDeck-managed firewall objects for backend ("nft", "iptables", or "all").
func RenderCleanupScript(backend string) string {
	var b strings.Builder
	b.WriteString("set -eu\n")
	b.WriteString("export PATH=\"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}\"\n")
	b.WriteString("if command -v flock >/dev/null 2>&1; then\n")
	b.WriteString("  exec 9>/run/nomad-deck-firewall.lock\n")
	b.WriteString("  flock -w 60 9\n")
	b.WriteString("fi\n")

	if backend == BackendNFT || backend == "all" {
		fmt.Fprintf(&b, "if command -v nft >/dev/null 2>&1 && nft list table %s %s >/dev/null 2>&1; then\n", NFTFamily, NFTTable)
		fmt.Fprintf(&b, "  nft delete table %s %s\n", NFTFamily, NFTTable)
		b.WriteString("fi\n")
	}
	if backend == BackendIPTables || backend == "all" {
		b.WriteString(`cleanup_chain() {
  bin="$1"; parent="$2"; chain="$3"
  command -v "$bin" >/dev/null 2>&1 || return 0
  while "$bin" -C "$parent" -j "$chain" >/dev/null 2>&1; do
    "$bin" -w 5 -D "$parent" -j "$chain" || break
  done
  if "$bin" -L "$chain" -n >/dev/null 2>&1; then
    "$bin" -w 5 -F "$chain" || true
    "$bin" -w 5 -X "$chain" || true
  fi
}
`)
		fmt.Fprintf(&b, "cleanup_chain iptables INPUT %s\n", IPTInputChain)
		fmt.Fprintf(&b, "cleanup_chain ip6tables INPUT %s\n", IPTInputChain)
		fmt.Fprintf(&b, "cleanup_chain iptables FORWARD %s\n", IPTForwardChain)
		fmt.Fprintf(&b, "cleanup_chain ip6tables FORWARD %s\n", IPTForwardChain)
		b.WriteString("if command -v ipset >/dev/null 2>&1; then\n")
		for _, s := range []string{IPSetInV4, IPSetInV6, IPSetInV4Port, IPSetInV6Port, IPSetFwdV4, IPSetFwdV6, IPSetFwdV4Port, IPSetFwdV6Port, IPSetFwdPrivV4, IPSetFwdPrivV6} {
			fmt.Fprintf(&b, "  ipset destroy %s >/dev/null 2>&1 || true\n", s)
		}
		b.WriteString("fi\n")
	}
	return b.String()
}
