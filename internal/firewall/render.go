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
		for i, sl := range plan.InputSlots {
			emitNFTChainSets(&b, fmt.Sprintf("in_s%d", i), sl.Chain)
		}
	}
	if plan.Config.ForwardEnabled {
		emitNFTChainSets(&b, "fwd", plan.Forward)
		for i, sl := range plan.ForwardSlots {
			emitNFTChainSets(&b, fmt.Sprintf("fwd_s%d", i), sl.Chain)
		}
		if plan.Config.AllowContainerOutbound() && plan.ContainerOutbound.Active() {
			emitNFTSet(&b, "fwd_priv_v4", "ipv4_addr", protectedOutboundV4)
			if plan.Config.IPv6Mode != IPv6ModeOff {
				emitNFTSet(&b, "fwd_priv_v6", "ipv6_addr", protectedOutboundV6)
			}
		}
	}
	if plan.Config.InputEnabled {
		for i, sl := range plan.InputSlots {
			emitNFTSlotChain(&b, fmt.Sprintf("input_slot_%d", i), fmt.Sprintf("in_s%d", i), sl)
		}
		emitNFTChain(&b, NFTInputChain, "input", "in", "input_slot", plan.Config, plan.Input, plan.InputSlots, plan.EffectiveTimezone, ContainerOutboundPlan{}, plan.Fingerprint)
	}
	if plan.Config.ForwardEnabled {
		for i, sl := range plan.ForwardSlots {
			emitNFTSlotChain(&b, fmt.Sprintf("fwd_slot_%d", i), fmt.Sprintf("fwd_s%d", i), sl)
		}
		emitNFTChain(&b, NFTForwardChain, "forward", "fwd", "fwd_slot", plan.Config, plan.Forward, plan.ForwardSlots, plan.EffectiveTimezone, plan.ContainerOutbound, plan.Fingerprint)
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

func emitNFTSlotChain(b *strings.Builder, chainName, prefix string, sl ResolvedSlot) {
	fmt.Fprintf(b, "    chain %s {\n", chainName)
	fmt.Fprintf(b, "        # %s-%s\n", sl.Slot.Start, sl.Slot.End)
	emitNFTAllowRules(b, prefix, sl.Chain)
	b.WriteString("        counter drop\n")
	b.WriteString("    }\n")
}

func emitNFTAllowRules(b *strings.Builder, prefix string, c ResolvedChain) {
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
}

func emitNFTChain(b *strings.Builder, chainName, hook, prefix, slotChainPrefix string, cfg Config, c ResolvedChain, slots []ResolvedSlot, effectiveTZ string, ctr ContainerOutboundPlan, fingerprint string) {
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

	emitNFTAllowRules(b, prefix, c)

	if len(slots) > 0 {
		if effectiveTZ != "" {
			fmt.Fprintf(b, "        # Schedule timezone: %s (compiled to UTC)\n", effectiveTZ)
		}
		for i, sl := range slots {
			target := fmt.Sprintf("%s_%d", slotChainPrefix, i)
			for _, w := range sl.UTCWindows {
				fmt.Fprintf(b, "        meta hour %q-%q goto %s\n", w.StartStr, w.EndStr, target)
			}
		}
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
	b.WriteString("TZ=UTC nft -f - <<'EOF_NDFW_NFT'\n")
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
		for _, sl := range plan.InputSlots {
			if err := checkChain(fmt.Sprintf("INPUT(%s-%s)", sl.Slot.Start, sl.Slot.End), sl.Chain); err != nil {
				return err
			}
		}
	}
	if plan.Config.ForwardEnabled {
		if err := checkChain("FORWARD", plan.Forward); err != nil {
			return err
		}
		for _, sl := range plan.ForwardSlots {
			if err := checkChain(fmt.Sprintf("FORWARD(%s-%s)", sl.Slot.Start, sl.Slot.End), sl.Chain); err != nil {
				return err
			}
		}
	}
	return nil
}

func iptSlotChainName(isForward bool, idx int) string {
	if isForward {
		return fmt.Sprintf("NDFW_FWD_S%d", idx)
	}
	return fmt.Sprintf("NDFW_IN_S%d", idx)
}

func iptSlotSetNames(isForward bool, idx int) (v4, v4p, v6, v6p string) {
	p := "in"
	if isForward {
		p = "fwd"
	}
	return fmt.Sprintf("ndfw_%s_s%d_v4", p, idx),
		fmt.Sprintf("ndfw_%s_s%d_v4p", p, idx),
		fmt.Sprintf("ndfw_%s_s%d_v6", p, idx),
		fmt.Sprintf("ndfw_%s_s%d_v6p", p, idx)
}

// RenderIPTablesPreview produces a human-readable summary of iptables + ipset rules for dry-run preview.
func RenderIPTablesPreview(plan *ResolvedPlan) (string, error) {
	if err := ValidateIPTablesPlan(plan, true); err != nil {
		return "", err
	}
	var b strings.Builder
	fmt.Fprintf(&b, "# Backend: iptables + ipset (fingerprint: ndfw:%s)\n", plan.Fingerprint)
	if plan.EffectiveTimezone != "" && (len(plan.InputSlots) > 0 || len(plan.ForwardSlots) > 0) {
		fmt.Fprintf(&b, "# Schedule timezone: %s (compiled to UTC)\n", plan.EffectiveTimezone)
	}
	emitPreviewChain := func(parent, chainName, setV4, setV4P, setV6, setV6P string, c ResolvedChain, slots []ResolvedSlot) {
		isForward := chainName == IPTForwardChain
		fmt.Fprintf(&b, "\n# ---- %s -> %s ----\n", parent, chainName)
		fmt.Fprintf(&b, "# ipset %s (hash:net, inet): %s\n", setV4, joinPrefixes(c.AllowV4))
		fmt.Fprintf(&b, "# ipset %s (hash:net,port, inet): %d rule(s)\n", setV4P, len(c.PortRulesV4))
		fmt.Fprintf(&b, "# ipset %s (hash:net, inet6): %s\n", setV6, joinPrefixes(c.AllowV6))
		fmt.Fprintf(&b, "# ipset %s (hash:net,port, inet6): %d rule(s)\n", setV6P, len(c.PortRulesV6))
		for i, sl := range slots {
			sv4, sv4p, sv6, sv6p := iptSlotSetNames(isForward, i)
			fmt.Fprintf(&b, "# slot %s-%s (%s):\n", sl.Slot.Start, sl.Slot.End, iptSlotChainName(isForward, i))
			fmt.Fprintf(&b, "#   ipset %s (hash:net, inet): %s\n", sv4, joinPrefixes(sl.Chain.AllowV4))
			fmt.Fprintf(&b, "#   ipset %s (hash:net,port, inet): %d rule(s)\n", sv4p, len(sl.Chain.PortRulesV4))
			fmt.Fprintf(&b, "#   ipset %s (hash:net, inet6): %s\n", sv6, joinPrefixes(sl.Chain.AllowV6))
			fmt.Fprintf(&b, "#   ipset %s (hash:net,port, inet6): %d rule(s)\n", sv6p, len(sl.Chain.PortRulesV6))
		}
		var ctr ContainerOutboundPlan
		if isForward {
			ctr = plan.ContainerOutbound
		}
		if isForward && plan.Config.AllowContainerOutbound() && ctr.Active() {
			fmt.Fprintf(&b, "# ipset %s (hash:net, inet): %s\n", IPSetFwdPrivV4, strings.Join(protectedOutboundV4, ", "))
			fmt.Fprintf(&b, "# ipset %s (hash:net, inet6): %s\n", IPSetFwdPrivV6, strings.Join(protectedOutboundV6, ", "))
		}
		emitPreviewFamily := func(label, family, sSet, pSet string, previewHL bool) {
			b.WriteString(label + "\n")
			for i, sl := range slots {
				scName := iptSlotChainName(isForward, i)
				sv4, sv4p, sv6, sv6p := iptSlotSetNames(isForward, i)
				slotS, slotP := sv4, sv4p
				if family == "inet6" {
					slotS, slotP = sv6, sv6p
				}
				for _, line := range buildIPTablesSlotLines(slotS, slotP, sl.Chain) {
					fmt.Fprintf(&b, "-A %s %s\n", scName, line)
				}
			}
			for _, line := range buildIPTablesRuleLines(family, sSet, pSet, c, slots, plan.Config, ctr, previewHL, isForward) {
				if line == "-j DROP" {
					fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
				} else {
					fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
				}
			}
		}
		emitPreviewFamily("*filter (IPv4)", "inet", setV4, setV4P, false)
		emitPreviewFamily("*filter (IPv6)", "inet6", setV6, setV6P, true)
	}
	if plan.Config.InputEnabled {
		emitPreviewChain("INPUT", IPTInputChain, IPSetInV4, IPSetInV4Port, IPSetInV6, IPSetInV6Port, plan.Input, plan.InputSlots)
	}
	if plan.Config.ForwardEnabled {
		emitPreviewChain("FORWARD", IPTForwardChain, IPSetFwdV4, IPSetFwdV4Port, IPSetFwdV6, IPSetFwdV6Port, plan.Forward, plan.ForwardSlots)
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

cleanup_slot_chains() {
  bin="$1"; pfx="$2"; keep="$3"
  command -v "$bin" >/dev/null 2>&1 || return 0
  for ch in $("$bin" -S 2>/dev/null | awk -v p="$pfx" '$1 == "-N" && index($2, p) == 1 {print $2}'); do
    idx="${ch#"$pfx"}"
    case "$idx" in
      ''|*[!0-9]*) continue ;;
    esac
    if [ "$idx" -ge "$keep" ]; then
      "$bin" -w 5 -F "$ch" >/dev/null 2>&1 || true
      "$bin" -w 5 -X "$ch" >/dev/null 2>&1 || true
    fi
  done
}

cleanup_slot_ipsets() {
  pfx="$1"; keep="$2"
  command -v ipset >/dev/null 2>&1 || return 0
  for sn in $(ipset list -n 2>/dev/null | awk -v p="$pfx" 'index($0, p) == 1'); do
    rest="${sn#"$pfx"}"
    idx="${rest%%_*}"
    case "$idx" in
      ''|*[!0-9]*) continue ;;
    esac
    if [ "$idx" -ge "$keep" ]; then
      ipset destroy "$sn" >/dev/null 2>&1 || true
    fi
  done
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

	emitChainIPSets := func(setV4, setV4P string, c ResolvedChain) {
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
	}

	emitChainIPSetsV6 := func(setV6, setV6P string, c ResolvedChain) {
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
	}

	emitChainBlock := func(enabled bool, parent, chainName, setV4, setV4P, setV6, setV6P string, c ResolvedChain, slots []ResolvedSlot) {
		isForward := chainName == IPTForwardChain
		slotChainPfx := "NDFW_IN_S"
		slotSetPfx := "ndfw_in_s"
		if isForward {
			slotChainPfx = "NDFW_FWD_S"
			slotSetPfx = "ndfw_fwd_s"
		}
		if !enabled {
			fmt.Fprintf(&b, "cleanup_chain iptables %s %s\n", parent, chainName)
			fmt.Fprintf(&b, "cleanup_chain ip6tables %s %s\n", parent, chainName)
			fmt.Fprintf(&b, "cleanup_slot_chains iptables %s 0\n", slotChainPfx)
			fmt.Fprintf(&b, "cleanup_slot_chains ip6tables %s 0\n", slotChainPfx)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV4)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV4P)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV6)
			fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", setV6P)
			fmt.Fprintf(&b, "cleanup_slot_ipsets %s 0\n", slotSetPfx)
			if isForward {
				fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV4)
				fmt.Fprintf(&b, "ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV6)
			}
			return
		}

		// Populate IPv4 ipsets BEFORE touching chain/jump.
		emitChainIPSets(setV4, setV4P, c)
		for i, sl := range slots {
			sv4, sv4p, _, _ := iptSlotSetNames(isForward, i)
			emitChainIPSets(sv4, sv4p, sl.Chain)
		}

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

		b.WriteString("iptables-restore --noflush -w 5 <<'EOF_IPT4'\n*filter\n")
		for i, sl := range slots {
			scName := iptSlotChainName(isForward, i)
			sv4, sv4p, _, _ := iptSlotSetNames(isForward, i)
			fmt.Fprintf(&b, ":%s - [0:0]\n-F %s\n", scName, scName)
			for _, line := range buildIPTablesSlotLines(sv4, sv4p, sl.Chain) {
				fmt.Fprintf(&b, "-A %s %s\n", scName, line)
			}
		}
		fmt.Fprintf(&b, ":%s - [0:0]\n-F %s\n", chainName, chainName)
		for _, line := range buildIPTablesRuleLines("inet", setV4, setV4P, c, slots, plan.Config, ctr, false, isForward) {
			if line == "-j DROP" {
				fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
			} else {
				fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
			}
		}
		b.WriteString("COMMIT\nEOF_IPT4\n")
		fmt.Fprintf(&b, "ensure_jump iptables %s %s\n", parent, chainName)
		fmt.Fprintf(&b, "cleanup_slot_chains iptables %s %d\n", slotChainPfx, len(slots))

		// IPv6 (when ip6tables is present)
		b.WriteString("if command -v ip6tables >/dev/null 2>&1 && command -v ip6tables-restore >/dev/null 2>&1; then\n")
		emitChainIPSetsV6(setV6, setV6P, c)
		for i, sl := range slots {
			_, _, sv6, sv6p := iptSlotSetNames(isForward, i)
			emitChainIPSetsV6(sv6, sv6p, sl.Chain)
		}

		if isForward && plan.Config.AllowContainerOutbound() && ctr.Active() && plan.Config.IPv6Mode != IPv6ModeOff {
			fmt.Fprintf(&b, "  swap_ipset %s hash:net inet6 <<'EOF_SET'\n", IPSetFwdPrivV6)
			for _, cidr := range protectedOutboundV6 {
				b.WriteString(cidr + "\n")
			}
			b.WriteString("EOF_SET\n")
		} else if isForward {
			fmt.Fprintf(&b, "  ipset destroy %s >/dev/null 2>&1 || true\n", IPSetFwdPrivV6)
		}

		// Use unquoted heredoc only for $hl_opt substitution on ICMPv6 NDP lines.
		b.WriteString("  ip6tables-restore --noflush -w 5 <<EOF_IPT6\n*filter\n")
		for i, sl := range slots {
			scName := iptSlotChainName(isForward, i)
			_, _, sv6, sv6p := iptSlotSetNames(isForward, i)
			fmt.Fprintf(&b, ":%s - [0:0]\n-F %s\n", scName, scName)
			for _, line := range buildIPTablesSlotLines(sv6, sv6p, sl.Chain) {
				fmt.Fprintf(&b, "-A %s %s\n", scName, line)
			}
		}
		fmt.Fprintf(&b, ":%s - [0:0]\n-F %s\n", chainName, chainName)
		for _, line := range buildIPTablesRuleLines("inet6", setV6, setV6P, c, slots, plan.Config, ctr, false, isForward) {
			if line == "-j DROP" {
				fmt.Fprintf(&b, "-A %s -m comment --comment \"ndfw:%s\" -j DROP\n", chainName, plan.Fingerprint)
			} else {
				fmt.Fprintf(&b, "-A %s %s\n", chainName, line)
			}
		}
		b.WriteString("COMMIT\nEOF_IPT6\n")
		fmt.Fprintf(&b, "  ensure_jump ip6tables %s %s\n", parent, chainName)
		fmt.Fprintf(&b, "  cleanup_slot_chains ip6tables %s %d\n", slotChainPfx, len(slots))
		b.WriteString("fi\n")
		fmt.Fprintf(&b, "cleanup_slot_ipsets %s %d\n", slotSetPfx, len(slots))
	}

	emitChainBlock(plan.Config.InputEnabled, "INPUT", IPTInputChain, IPSetInV4, IPSetInV4Port, IPSetInV6, IPSetInV6Port, plan.Input, plan.InputSlots)
	emitChainBlock(plan.Config.ForwardEnabled, "FORWARD", IPTForwardChain, IPSetFwdV4, IPSetFwdV4Port, IPSetFwdV6, IPSetFwdV6Port, plan.Forward, plan.ForwardSlots)
	return b.String(), nil
}

func appendIPTablesAllowLines(lines []string, srcSet, portSet string, c ResolvedChain) []string {
	for _, chunk := range multiportChunks(c.PublicTCP) {
		lines = append(lines, fmt.Sprintf("-p tcp -m multiport --dports %s -j RETURN", chunk))
	}
	for _, chunk := range multiportChunks(c.PublicUDP) {
		lines = append(lines, fmt.Sprintf("-p udp -m multiport --dports %s -j RETURN", chunk))
	}
	return append(lines,
		fmt.Sprintf("-m set --match-set %s src -j RETURN", srcSet),
		fmt.Sprintf("-m set --match-set %s src,dst -j RETURN", portSet),
	)
}

func buildIPTablesSlotLines(srcSet, portSet string, c ResolvedChain) []string {
	lines := appendIPTablesAllowLines(nil, srcSet, portSet, c)
	return append(lines, "-j DROP")
}

func buildIPTablesRuleLines(family, srcSet, portSet string, c ResolvedChain, slots []ResolvedSlot, cfg Config, ctr ContainerOutboundPlan, preview, isForward bool) []string {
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

	lines = appendIPTablesAllowLines(lines, srcSet, portSet, c)
	for i, sl := range slots {
		target := iptSlotChainName(isForward, i)
		for _, w := range sl.UTCWindows {
			lines = append(lines, fmt.Sprintf("-m time --timestart %s --timestop %s --utc -g %s", w.StartStr, w.EndStr, target))
		}
	}
	lines = append(lines, "-j DROP")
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
cleanup_prefix_chains() {
  bin="$1"; pfx="$2"
  command -v "$bin" >/dev/null 2>&1 || return 0
  for ch in $("$bin" -S 2>/dev/null | awk -v p="$pfx" '$1 == "-N" && index($2, p) == 1 {print $2}'); do
    "$bin" -w 5 -F "$ch" >/dev/null 2>&1 || true
    "$bin" -w 5 -X "$ch" >/dev/null 2>&1 || true
  done
}
`)
		fmt.Fprintf(&b, "cleanup_chain iptables INPUT %s\n", IPTInputChain)
		fmt.Fprintf(&b, "cleanup_chain ip6tables INPUT %s\n", IPTInputChain)
		fmt.Fprintf(&b, "cleanup_chain iptables FORWARD %s\n", IPTForwardChain)
		fmt.Fprintf(&b, "cleanup_chain ip6tables FORWARD %s\n", IPTForwardChain)
		b.WriteString("cleanup_prefix_chains iptables NDFW_IN_S\n")
		b.WriteString("cleanup_prefix_chains ip6tables NDFW_IN_S\n")
		b.WriteString("cleanup_prefix_chains iptables NDFW_FWD_S\n")
		b.WriteString("cleanup_prefix_chains ip6tables NDFW_FWD_S\n")
		b.WriteString("if command -v ipset >/dev/null 2>&1; then\n")
		for _, s := range []string{IPSetInV4, IPSetInV6, IPSetInV4Port, IPSetInV6Port, IPSetFwdV4, IPSetFwdV6, IPSetFwdV4Port, IPSetFwdV6Port, IPSetFwdPrivV4, IPSetFwdPrivV6} {
			fmt.Fprintf(&b, "  ipset destroy %s >/dev/null 2>&1 || true\n", s)
		}
		b.WriteString("  for sn in $(ipset list -n 2>/dev/null | awk '/^ndfw_(in|fwd)_s[0-9]+_/'); do ipset destroy \"$sn\" >/dev/null 2>&1 || true; done\n")
		b.WriteString("fi\n")
	}
	return b.String()
}
