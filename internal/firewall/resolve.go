package firewall

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"regexp"
	"sort"
	"strings"
	"time"

	"nomad-deck/internal/auth"
)

// Resolver abstracts DNS lookup for testability.
type Resolver interface {
	LookupIP(ctx context.Context, network, host string) ([]net.IP, error)
}

type defaultResolver struct{}

func (defaultResolver) LookupIP(ctx context.Context, network, host string) ([]net.IP, error) {
	return net.DefaultResolver.LookupIP(ctx, network, host)
}

// cacheOnlyResolver never queries DNS. Every lookup fails, so ResolveConfig
// falls back to the previous resolve cache for each domain. Used where only an
// approximate plan is needed (read-only views) and DNS latency must not apply.
type cacheOnlyResolver struct{}

var errCacheOnlyLookup = errors.New("cache-only resolver: DNS lookup skipped")

func (cacheOnlyResolver) LookupIP(context.Context, string, string) ([]net.IP, error) {
	return nil, errCacheOnlyLookup
}

// ResolveConfig resolves all domain rules in cfg using resolver, falling back
// per-domain to prevCache on DNS errors, and returns the compiled plan plus
// updated resolve cache.
func ResolveConfig(ctx context.Context, cfg Config, prevCache ResolveCache, resolver Resolver, now time.Time) (*ResolvedPlan, ResolveCache, error) {
	return ResolveConfigWithTimezone(ctx, cfg, "", prevCache, resolver, now)
}

// ResolveConfigWithTimezone behaves like ResolveConfig, using fallbackTZ when cfg.Timezone is empty.
func ResolveConfigWithTimezone(ctx context.Context, cfg Config, fallbackTZ string, prevCache ResolveCache, resolver Resolver, now time.Time) (*ResolvedPlan, ResolveCache, error) {
	normCfg, err := ValidateAndNormalizeConfig(cfg)
	if err != nil {
		return nil, nil, err
	}
	tzName := strings.TrimSpace(normCfg.Timezone)
	if tzName == "" {
		tzName = strings.TrimSpace(fallbackTZ)
	}
	loc, effTZ, err := ResolveScheduleLocation(tzName)
	if err != nil {
		return nil, nil, err
	}
	if resolver == nil {
		resolver = defaultResolver{}
	}
	if prevCache == nil {
		prevCache = ResolveCache{}
	}
	nextCache := make(ResolveCache, len(prevCache))
	for k, v := range prevCache {
		nextCache[k] = v
	}

	// Collect unique domains referenced by enabled rules.
	domainSet := map[string]bool{}
	for _, r := range normCfg.Rules {
		if !r.Enabled || r.Src == "" {
			continue
		}
		kind, normSrc, _, err := classifySource(r.Src)
		if err == nil && kind == srcDomain {
			domainSet[normSrc] = true
		}
	}
	domains := make([]string, 0, len(domainSet))
	for d := range domainSet {
		domains = append(domains, d)
	}
	sort.Strings(domains)

	domainInfo := make(map[string]DomainResolutionInfo, len(domains))
	degraded := false
	nowStr := now.UTC().Format(time.RFC3339)

	for _, d := range domains {
		info := resolveOneDomain(ctx, resolver, d, prevCache[d], nowStr)
		domainInfo[d] = info
		if info.UsedCache {
			degraded = true
		}
		if len(info.V4) > 0 || len(info.V6) > 0 {
			nextCache[d] = ResolvedDomainEntry{
				V4:        append([]string(nil), info.V4...),
				V6:        append([]string(nil), info.V6...),
				UpdatedAt: info.UpdatedAt,
			}
		}
	}

	// Prune stale domains no longer present in any rule (keep cache tidy).
	allRuleDomains := map[string]bool{}
	for _, r := range normCfg.Rules {
		kind, normSrc, _, err := classifySource(r.Src)
		if err == nil && kind == srcDomain {
			allRuleDomains[normSrc] = true
		}
	}
	for k := range nextCache {
		if !allRuleDomains[k] {
			delete(nextCache, k)
		}
	}

	inChain := buildResolvedChain(normCfg.Rules, ChainInput, "", domainInfo)
	fwdChain := buildResolvedChain(normCfg.Rules, ChainForward, "", domainInfo)

	inSlots, err := buildResolvedSlots(normCfg.InputSlots, normCfg.Rules, ChainInput, domainInfo, loc, now)
	if err != nil {
		return nil, nil, err
	}
	fwdSlots, err := buildResolvedSlots(normCfg.ForwardSlots, normCfg.Rules, ChainForward, domainInfo, loc, now)
	if err != nil {
		return nil, nil, err
	}

	plan := &ResolvedPlan{
		Config:            normCfg,
		EffectiveTimezone: effTZ,
		Input:             inChain,
		InputSlots:        inSlots,
		Forward:           fwdChain,
		ForwardSlots:      fwdSlots,
		Domains:           domainInfo,
		Degraded:          degraded,
		Warnings:          DetectShadowWarnings(normCfg.Rules),
	}
	plan.Fingerprint = computePlanFingerprint(plan)
	return plan, nextCache, nil
}

func buildResolvedSlots(slots []TimeSlot, rules []Rule, chain string, domains map[string]DomainResolutionInfo, loc *time.Location, now time.Time) ([]ResolvedSlot, error) {
	if len(slots) == 0 {
		return nil, nil
	}
	out := make([]ResolvedSlot, 0, len(slots))
	for _, sl := range slots {
		wins, err := SlotToUTCWindows(sl, loc, now)
		if err != nil {
			return nil, err
		}
		out = append(out, ResolvedSlot{
			Slot:       sl,
			UTCWindows: wins,
			Chain:      buildResolvedChain(rules, chain, sl.ID, domains),
		})
	}
	return out, nil
}

func resolveOneDomain(ctx context.Context, resolver Resolver, domain string, cached ResolvedDomainEntry, nowStr string) DomainResolutionInfo {
	qctx4, cancel4 := context.WithTimeout(ctx, 8*time.Second)
	ips4, err4 := resolver.LookupIP(qctx4, "ip4", domain)
	cancel4()

	qctx6, cancel6 := context.WithTimeout(ctx, 8*time.Second)
	ips6, err6 := resolver.LookupIP(qctx6, "ip6", domain)
	cancel6()

	v4Fresh := extractAddrs(ips4, true)
	v6Fresh := extractAddrs(ips6, false)

	hardErr4 := isHardDNSError(err4)
	hardErr6 := isHardDNSError(err6)

	info := DomainResolutionInfo{
		Domain:    domain,
		V4:        v4Fresh,
		V6:        v6Fresh,
		UpdatedAt: nowStr,
	}

	var errs []string
	if hardErr4 {
		errs = append(errs, "A: "+err4.Error())
		if len(cached.V4) > 0 {
			info.V4 = append([]string(nil), cached.V4...)
			info.UsedCache = true
		}
	}
	if hardErr6 {
		errs = append(errs, "AAAA: "+err6.Error())
		if len(cached.V6) > 0 {
			info.V6 = append([]string(nil), cached.V6...)
			info.UsedCache = true
		}
	}

	// If fresh lookup yielded nothing at all (e.g., temporary NXDOMAIN/empty)
	// and we have a cached previous resolution, fall back to cache.
	if len(info.V4) == 0 && len(info.V6) == 0 && (len(cached.V4) > 0 || len(cached.V6) > 0) {
		info.V4 = append([]string(nil), cached.V4...)
		info.V6 = append([]string(nil), cached.V6...)
		info.UsedCache = true
		if len(errs) == 0 {
			if err4 != nil {
				errs = append(errs, err4.Error())
			} else if err6 != nil {
				errs = append(errs, err6.Error())
			} else {
				errs = append(errs, "DNS 返回空记录，已回退至上次缓存")
			}
		}
	}
	if len(info.V4) == 0 && len(info.V6) == 0 && len(errs) == 0 {
		if err4 != nil && err6 != nil {
			errs = append(errs, err4.Error())
		} else {
			errs = append(errs, "未解析到任何 A / AAAA 记录")
		}
	}
	if info.UsedCache && cached.UpdatedAt != "" {
		info.UpdatedAt = cached.UpdatedAt
	}
	if len(errs) > 0 {
		info.Error = strings.Join(errs, "; ")
	}
	return info
}

func isHardDNSError(err error) bool {
	if err == nil {
		return false
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) && dnsErr.IsNotFound {
		return false
	}
	return true
}

func extractAddrs(ips []net.IP, wantV4 bool) []string {
	seen := map[netip.Addr]bool{}
	var addrs []netip.Addr
	for _, ip := range ips {
		addr, ok := netip.AddrFromSlice(ip)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		if wantV4 && !addr.Is4() {
			continue
		}
		if !wantV4 && !addr.Is6() {
			continue
		}
		if !seen[addr] {
			seen[addr] = true
			addrs = append(addrs, addr)
		}
	}
	sort.Slice(addrs, func(i, j int) bool { return addrs[i].Less(addrs[j]) })
	out := make([]string, len(addrs))
	for i, a := range addrs {
		out[i] = a.String()
	}
	return out
}

type portRuleKey struct {
	prefix netip.Prefix
	proto  string
}

func buildResolvedChain(rules []Rule, chain, slotID string, domains map[string]DomainResolutionInfo) ResolvedChain {
	var allowV4, allowV6 []netip.Prefix
	var pubTCP, pubUDP []PortRange

	v4Ports := map[portRuleKey][]PortRange{}
	v6Ports := map[portRuleKey][]PortRange{}

	for _, r := range rules {
		if !r.Enabled || r.Chain != chain || r.SlotID != slotID {
			continue
		}
		kind, normSrc, staticPrefix, err := classifySource(r.Src)
		if err != nil {
			continue
		}
		var ranges []PortRange
		if r.Proto != "" && r.Dport != "" {
			ranges, _, err = ParsePortSpec(r.Dport)
			if err != nil {
				continue
			}
		}

		if kind == srcEmpty {
			if r.Proto == "tcp" {
				pubTCP = append(pubTCP, ranges...)
			} else if r.Proto == "udp" {
				pubUDP = append(pubUDP, ranges...)
			}
			continue
		}

		var prefixes4, prefixes6 []netip.Prefix
		switch kind {
		case srcIPv4, srcIPv4CIDR:
			if r.Family != FamilyV6Only {
				prefixes4 = append(prefixes4, staticPrefix)
			}
		case srcIPv6, srcIPv6CIDR:
			if r.Family != FamilyV4Only {
				prefixes6 = append(prefixes6, staticPrefix)
			}
		case srcDomain:
			info := domains[normSrc]
			if r.Family != FamilyV6Only {
				for _, s := range info.V4 {
					if a, err := netip.ParseAddr(s); err == nil && a.Is4() {
						prefixes4 = append(prefixes4, netip.PrefixFrom(a, 32))
					}
				}
			}
			if r.Family != FamilyV4Only {
				for _, s := range info.V6 {
					if a, err := netip.ParseAddr(s); err == nil && a.Is6() {
						if r.V6Prefix > 0 {
							prefixes6 = append(prefixes6, MaskIPv6Prefix(a, r.V6Prefix))
						} else {
							prefixes6 = append(prefixes6, netip.PrefixFrom(a, 128))
						}
					}
				}
			}
		}

		if r.Proto == "" {
			allowV4 = append(allowV4, prefixes4...)
			allowV6 = append(allowV6, prefixes6...)
		} else {
			for _, p := range prefixes4 {
				k := portRuleKey{prefix: p.Masked(), proto: r.Proto}
				v4Ports[k] = append(v4Ports[k], ranges...)
			}
			for _, p := range prefixes6 {
				k := portRuleKey{prefix: p.Masked(), proto: r.Proto}
				v6Ports[k] = append(v6Ports[k], ranges...)
			}
		}
	}

	return ResolvedChain{
		AllowV4:     PruneCoveredPrefixes(allowV4),
		AllowV6:     PruneCoveredPrefixes(allowV6),
		PortRulesV4: flattenPortRules(v4Ports),
		PortRulesV6: flattenPortRules(v6Ports),
		PublicTCP:   MergePortRanges(pubTCP),
		PublicUDP:   MergePortRanges(pubUDP),
	}
}

func flattenPortRules(m map[portRuleKey][]PortRange) []ResolvedPortRule {
	if len(m) == 0 {
		return nil
	}
	out := make([]ResolvedPortRule, 0, len(m))
	for k, rs := range m {
		merged := MergePortRanges(rs)
		for _, r := range merged {
			out = append(out, ResolvedPortRule{
				Prefix: k.prefix,
				Proto:  k.proto,
				Range:  r,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Prefix.Addr() != out[j].Prefix.Addr() {
			return out[i].Prefix.Addr().Less(out[j].Prefix.Addr())
		}
		if out[i].Prefix.Bits() != out[j].Prefix.Bits() {
			return out[i].Prefix.Bits() < out[j].Prefix.Bits()
		}
		if out[i].Proto != out[j].Proto {
			return out[i].Proto < out[j].Proto
		}
		if out[i].Range.Start != out[j].Range.Start {
			return out[i].Range.Start < out[j].Range.Start
		}
		return out[i].Range.End < out[j].Range.End
	})
	return out
}

var reValidIfaceName = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,15}$`)

func isValidIfaceName(name string) bool {
	return reValidIfaceName.MatchString(name)
}

func isAllowedEgressIface(name string) bool {
	if !isValidIfaceName(name) || name == "lo" || name == "nomad" {
		return false
	}
	for _, pfx := range []string{"docker", "veth", "cni", "dummy"} {
		if strings.HasPrefix(name, pfx) {
			return false
		}
	}
	return true
}

func sortStrings(items []string) {
	sort.Strings(items)
}

func sortContainerBridges(items []ContainerBridge) {
	sort.Slice(items, func(i, j int) bool { return items[i].Interface < items[j].Interface })
}

// BindContainerOutbound attaches validated, confirmed container bridge targets
// and default-route egress interfaces to plan and updates its fingerprint.
func BindContainerOutbound(plan *ResolvedPlan, bridges []ContainerBridge, egressIfaces []string) {
	if plan == nil {
		return
	}
	plan.ContainerOutbound = ContainerOutboundPlan{}
	if plan.Config.ForwardEnabled && (plan.Config.AllowContainerOutbound() || plan.Config.AllowSameBridge()) {
		bridgeSet := map[string]bool{}
		var targets []ContainerOutboundTarget
		seenTarget := map[string]int{}
		for _, b := range bridges {
			iface := strings.TrimSpace(b.Interface)
			if !isValidIfaceName(iface) {
				continue
			}
			var v4, v6 []netip.Prefix
			for _, raw := range b.SubnetsV4 {
				if p, err := netip.ParsePrefix(strings.TrimSpace(raw)); err == nil && p.Bits() > 0 && p.Addr().Is4() {
					v4 = append(v4, p.Masked())
				}
			}
			for _, raw := range b.SubnetsV6 {
				if p, err := netip.ParsePrefix(strings.TrimSpace(raw)); err == nil && p.Bits() > 0 && p.Addr().Is6() {
					v6 = append(v6, p.Masked())
				}
			}
			v4 = PruneCoveredPrefixes(v4)
			v6 = PruneCoveredPrefixes(v6)
			if len(v4) == 0 && len(v6) == 0 {
				continue
			}
			bridgeSet[iface] = true
			if idx, exists := seenTarget[iface]; exists {
				targets[idx].SubnetsV4 = PruneCoveredPrefixes(append(targets[idx].SubnetsV4, v4...))
				targets[idx].SubnetsV6 = PruneCoveredPrefixes(append(targets[idx].SubnetsV6, v6...))
			} else {
				seenTarget[iface] = len(targets)
				targets = append(targets, ContainerOutboundTarget{
					Interface: iface,
					SubnetsV4: v4,
					SubnetsV6: v6,
				})
			}
		}
		sort.Slice(targets, func(i, j int) bool { return targets[i].Interface < targets[j].Interface })

		var egress []string
		if plan.Config.AllowContainerOutbound() {
			egressSet := map[string]bool{}
			for _, raw := range egressIfaces {
				iface := strings.TrimSpace(raw)
				if bridgeSet[iface] || !isAllowedEgressIface(iface) || egressSet[iface] {
					continue
				}
				egressSet[iface] = true
				egress = append(egress, iface)
			}
			sort.Strings(egress)
		}
		plan.ContainerOutbound = ContainerOutboundPlan{
			Targets:      targets,
			EgressIfaces: egress,
		}
	}
	plan.Fingerprint = computePlanFingerprint(plan)
}

func computePlanFingerprint(plan *ResolvedPlan) string {
	var b strings.Builder
	fmt.Fprintf(&b, "in=%v|fwd=%v|v6=%s|ra=%v|mld=%v|echo=%v|redir=%v\n",
		plan.Config.InputEnabled, plan.Config.ForwardEnabled,
		plan.Config.IPv6Mode, plan.Config.ICMPv6AcceptRA,
		plan.Config.ICMPv6AcceptMLD, plan.Config.ICMPv6AcceptEcho,
		plan.Config.ICMPv6AcceptRedir,
	)
	if plan.Config.InputEnabled {
		writeChainForHash(&b, "IN", plan.Input)
		writeSlotsForHash(&b, "IN_SLOTS", plan.InputSlots)
	}
	if plan.Config.ForwardEnabled {
		writeChainForHash(&b, "FWD", plan.Forward)
		writeSlotsForHash(&b, "FWD_SLOTS", plan.ForwardSlots)
		if plan.Config.AllowContainerOutbound() {
			b.WriteString("fwd_ctr=1\n")
			for _, e := range plan.ContainerOutbound.EgressIfaces {
				b.WriteString("eg:" + e + "\n")
			}
			for _, t := range plan.ContainerOutbound.Targets {
				b.WriteString("br:" + t.Interface + "\n")
				for _, p := range t.SubnetsV4 {
					b.WriteString("s4:" + FormatPrefix(p) + "\n")
				}
				for _, p := range t.SubnetsV6 {
					b.WriteString("s6:" + FormatPrefix(p) + "\n")
				}
			}
		}
		if plan.Config.AllowSameBridge() {
			b.WriteString("fwd_same_br=1\n")
			for _, t := range plan.ContainerOutbound.Targets {
				b.WriteString("sbr:" + t.Interface + "\n")
				for _, p := range t.SubnetsV4 {
					b.WriteString("s4:" + FormatPrefix(p) + "\n")
				}
				for _, p := range t.SubnetsV6 {
					b.WriteString("s6:" + FormatPrefix(p) + "\n")
				}
			}
		}
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:8])
}

func writeChainForHash(b *strings.Builder, label string, c ResolvedChain) {
	b.WriteString(label + "\n")
	for _, p := range c.AllowV4 {
		b.WriteString("a4:" + FormatPrefix(p) + "\n")
	}
	for _, p := range c.AllowV6 {
		b.WriteString("a6:" + FormatPrefix(p) + "\n")
	}
	for _, pr := range c.PortRulesV4 {
		fmt.Fprintf(b, "p4:%s|%s|%s\n", FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String())
	}
	for _, pr := range c.PortRulesV6 {
		fmt.Fprintf(b, "p6:%s|%s|%s\n", FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String())
	}
	for _, r := range c.PublicTCP {
		b.WriteString("pt:" + r.String() + "\n")
	}
	for _, r := range c.PublicUDP {
		b.WriteString("pu:" + r.String() + "\n")
	}
}

func writeSlotsForHash(b *strings.Builder, label string, slots []ResolvedSlot) {
	if len(slots) == 0 {
		return
	}
	b.WriteString(label + "\n")
	for i, s := range slots {
		fmt.Fprintf(b, "slot:%d\n", i)
		for _, w := range s.UTCWindows {
			fmt.Fprintf(b, "win:%s-%s\n", w.StartStr, w.EndStr)
		}
		writeChainForHash(b, "SCH", s.Chain)
	}
}

// GuardSSHLockout verifies that plan.Input allows clientIP to open new TCP connections
// to sshPort. When INPUT uses daily time slots, at least permanent rules or one slot
// must permit access (0 minutes of access across the entire day is rejected).
func GuardSSHLockout(plan *ResolvedPlan, clientIP string, sshPort int) error {
	if plan == nil || !plan.Config.InputEnabled {
		return nil
	}
	ipStr := strings.TrimSpace(clientIP)
	if ipStr == "" || sshPort <= 0 {
		return nil
	}
	addr, err := netip.ParseAddr(ipStr)
	if err != nil {
		return nil
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return nil
	}
	if addr.Is6() && plan.Config.IPv6Mode == IPv6ModeOff {
		return &auth.Error{
			Status: 400,
			Code:   "ssh_lockout_risk",
			Message: fmt.Sprintf("防锁门拦截：当前控制面通过 IPv6（%s）连接该主机 tcp/%d，但配置关闭了 IPv6（ipv6_mode=off），下发后控制面将无法再次 SSH 连接",
				addr.String(), sshPort),
		}
	}
	permOK, anySlotOK := chainCoversTCP(plan.Input, plan.InputSlots, addr, sshPort)
	if permOK || (len(plan.InputSlots) > 0 && anySlotOK) {
		return nil
	}
	if len(plan.InputSlots) > 0 {
		return &auth.Error{
			Status: 400,
			Code:   "ssh_lockout_risk",
			Message: fmt.Sprintf("防锁门拦截：INPUT 常驻规则与所有时间段均未放行控制面来源 %s 访问 tcp/%d，全天 24 小时均被拦截将导致永久失联。请至少在常驻规则或任一时间段中放行该访问",
				addr.String(), sshPort),
		}
	}
	return &auth.Error{
		Status: 400,
		Code:   "ssh_lockout_risk",
		Message: fmt.Sprintf("防锁门拦截：当前 INPUT 白名单未放行控制面来源 %s 访问 tcp/%d，下发后 NomadDeck 将无法再次 SSH 连接该主机。请放行 tcp/%d 端口或将该来源（或对应域名/网段）加入 INPUT 白名单",
			addr.String(), sshPort, sshPort),
	}
}

// GuardControlPlaneWebLockout verifies that when managing the control-plane host
// itself, plan.Input permits webClientIP to access the NomadDeck Web listen port.
func GuardControlPlaneWebLockout(plan *ResolvedPlan, isControlPlaneHost bool, webClientIP string, controlPlanePort int) error {
	if plan == nil || !plan.Config.InputEnabled || !isControlPlaneHost || controlPlanePort <= 0 {
		return nil
	}
	ipStr := strings.TrimSpace(webClientIP)
	if ipStr == "" {
		return nil
	}
	addr, err := netip.ParseAddr(ipStr)
	if err != nil {
		return nil
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return nil
	}
	if addr.Is6() && plan.Config.IPv6Mode == IPv6ModeOff {
		return &auth.Error{
			Status: 400,
			Code:   "web_lockout_risk",
			Message: fmt.Sprintf("防锁门拦截：当前主机与 NomadDeck 控制面同机，你正通过 IPv6（%s）访问控制面端口 tcp/%d，但配置关闭了 IPv6（ipv6_mode=off），下发后将无法访问控制台",
				addr.String(), controlPlanePort),
		}
	}
	permOK, anySlotOK := chainCoversTCP(plan.Input, plan.InputSlots, addr, controlPlanePort)
	if permOK || (len(plan.InputSlots) > 0 && anySlotOK) {
		return nil
	}
	if len(plan.InputSlots) > 0 {
		return &auth.Error{
			Status: 400,
			Code:   "web_lockout_risk",
			Message: fmt.Sprintf("防锁门拦截：当前主机与 NomadDeck 控制面同机，但常驻规则与所有时间段均未放行来源 %s 访问控制面端口 tcp/%d",
				addr.String(), controlPlanePort),
		}
	}
	return &auth.Error{
		Status: 400,
		Code:   "web_lockout_risk",
		Message: fmt.Sprintf("防锁门拦截：当前主机与 NomadDeck 控制面同机，但 INPUT 白名单未放行当前访问来源 %s 访问控制面端口 tcp/%d，下发后将无法访问 Web 控制台。请放行 tcp/%d 端口（可不填来源 IP，或限定为你的来源 IP/域名）",
			addr.String(), controlPlanePort, controlPlanePort),
	}
}

// GuardControlPlaneSSHLockout ensures that on a control-plane co-located host,
// the current admin's external client IP can still reach the host SSH port.
func GuardControlPlaneSSHLockout(plan *ResolvedPlan, isControlPlaneHost bool, webClientIP string, sshPort int) error {
	if plan == nil || !plan.Config.InputEnabled || !isControlPlaneHost || sshPort <= 0 {
		return nil
	}
	ipStr := strings.TrimSpace(webClientIP)
	if ipStr == "" {
		return nil
	}
	addr, err := netip.ParseAddr(ipStr)
	if err != nil {
		return nil
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return nil
	}
	if addr.Is6() && plan.Config.IPv6Mode == IPv6ModeOff {
		return &auth.Error{
			Status: 400,
			Code:   "ssh_lockout_risk",
			Message: fmt.Sprintf("防锁门拦截：当前主机与控制面同机，你正通过 IPv6（%s）操作，但配置关闭了 IPv6（ipv6_mode=off），下发后将无法通过 IPv6 连接该主机 SSH 端口 tcp/%d",
				addr.String(), sshPort),
		}
	}
	permOK, anySlotOK := chainCoversTCP(plan.Input, plan.InputSlots, addr, sshPort)
	if permOK || (len(plan.InputSlots) > 0 && anySlotOK) {
		return nil
	}
	if len(plan.InputSlots) > 0 {
		return &auth.Error{
			Status: 400,
			Code:   "ssh_lockout_risk",
			Message: fmt.Sprintf("防锁门拦截：当前主机与控制面同机，但常驻规则与所有时间段均未放行来源 %s 访问 SSH 端口 tcp/%d",
				addr.String(), sshPort),
		}
	}
	return &auth.Error{
		Status: 400,
		Code:   "ssh_lockout_risk",
		Message: fmt.Sprintf("防锁门拦截：当前主机与控制面同机，但 INPUT 白名单未放行当前访问来源 %s 访问 SSH 端口 tcp/%d。请放行 tcp/%d 端口（可不填来源 IP，或限定为你的来源 IP/域名）",
			addr.String(), sshPort, sshPort),
	}
}

func chainCoversTCP(perm ResolvedChain, slots []ResolvedSlot, client netip.Addr, port int) (permCovered, anySlotCovered bool) {
	if chainPermitsTCP(perm, client, port) {
		return true, true
	}
	for _, sl := range slots {
		if chainPermitsTCP(sl.Chain, client, port) {
			return false, true
		}
	}
	return false, false
}

// ScheduleLockoutWarnings returns non-blocking warnings when INPUT uses time slots and
// control-plane SSH / co-located Web access is only permitted in some slots (unreachable in gap hours).
func ScheduleLockoutWarnings(plan *ResolvedPlan, sshClientIP string, sshPort int, isCP bool, webClientIP string, cpPort int) []string {
	if plan == nil || !plan.Config.InputEnabled || len(plan.InputSlots) == 0 {
		return nil
	}
	var out []string
	checkTarget := func(ipStr string, port int, label string) {
		ipStr = strings.TrimSpace(ipStr)
		if ipStr == "" || port <= 0 {
			return
		}
		addr, err := netip.ParseAddr(ipStr)
		if err != nil {
			return
		}
		addr = addr.Unmap()
		if addr.IsLoopback() {
			return
		}
		permOK, anySlotOK := chainCoversTCP(plan.Input, plan.InputSlots, addr, port)
		if permOK || !anySlotOK {
			return
		}
		var uncovered []string
		for _, sl := range plan.InputSlots {
			if !chainPermitsTCP(sl.Chain, addr, port) {
				uncovered = append(uncovered, fmt.Sprintf("%s-%s", sl.Slot.Start, sl.Slot.End))
			}
		}
		if len(uncovered) > 0 {
			out = append(out, fmt.Sprintf("%s（%s → tcp/%d）未设为常驻规则，在默认拦截空白时段及未放行时段（%s）期间将无法连通（若需控制面随时可管，请将其设为常驻规则）",
				label, addr.String(), port, strings.Join(uncovered, "、")))
		} else {
			out = append(out, fmt.Sprintf("%s（%s → tcp/%d）未设为常驻规则，在未指定的默认拦截空白时段期间将无法连通（若需控制面随时可管，请将其设为常驻规则）",
				label, addr.String(), port))
		}
	}
	checkTarget(sshClientIP, sshPort, "控制面 SSH 管理")
	if isCP {
		checkTarget(webClientIP, sshPort, "管理员 SSH")
		checkTarget(webClientIP, cpPort, "同机 Web 控制台")
	}
	return out
}

func chainPermitsTCP(c ResolvedChain, client netip.Addr, port int) bool {
	for _, r := range c.PublicTCP {
		if r.Contains(port) {
			return true
		}
	}
	if client.Is4() {
		for _, p := range c.AllowV4 {
			if p.Contains(client) {
				return true
			}
		}
		for _, pr := range c.PortRulesV4 {
			if pr.Proto == "tcp" && pr.Prefix.Contains(client) && pr.Range.Contains(port) {
				return true
			}
		}
		return false
	}
	for _, p := range c.AllowV6 {
		if p.Contains(client) {
			return true
		}
	}
	for _, pr := range c.PortRulesV6 {
		if pr.Proto == "tcp" && pr.Prefix.Contains(client) && pr.Range.Contains(port) {
			return true
		}
	}
	return false
}

// SnapshotFromPlan builds a JSON-serializable snapshot of a resolved plan.
func SnapshotFromPlan(backend string, plan *ResolvedPlan) *AppliedSnapshot {
	if plan == nil {
		return nil
	}
	doms := make(map[string]DomainResolutionInfo, len(plan.Domains))
	for k, v := range plan.Domains {
		doms[k] = v
	}
	snap := &AppliedSnapshot{
		Backend:           backend,
		EffectiveTimezone: plan.EffectiveTimezone,
		Fingerprint:       plan.Fingerprint,
		Input:             chainSnapshotOf(plan.Input),
		Forward:           chainSnapshotOf(plan.Forward),
		Domains:           doms,
	}
	for _, sl := range plan.InputSlots {
		snap.InputSlots = append(snap.InputSlots, SlotSnapshot{
			ID:    sl.Slot.ID,
			Start: sl.Slot.Start,
			End:   sl.Slot.End,
			Label: sl.Slot.Label,
			Chain: chainSnapshotOf(sl.Chain),
		})
	}
	for _, sl := range plan.ForwardSlots {
		snap.ForwardSlots = append(snap.ForwardSlots, SlotSnapshot{
			ID:    sl.Slot.ID,
			Start: sl.Slot.Start,
			End:   sl.Slot.End,
			Label: sl.Slot.Label,
			Chain: chainSnapshotOf(sl.Chain),
		})
	}
	return snap
}

func chainSnapshotOf(c ResolvedChain) ChainSnapshot {
	s := ChainSnapshot{
		AllowV4:     make([]string, 0, len(c.AllowV4)),
		AllowV6:     make([]string, 0, len(c.AllowV6)),
		PortRulesV4: make([]string, 0, len(c.PortRulesV4)),
		PortRulesV6: make([]string, 0, len(c.PortRulesV6)),
		PublicTCP:   make([]string, 0, len(c.PublicTCP)),
		PublicUDP:   make([]string, 0, len(c.PublicUDP)),
	}
	for _, p := range c.AllowV4 {
		s.AllowV4 = append(s.AllowV4, FormatPrefix(p))
	}
	for _, p := range c.AllowV6 {
		s.AllowV6 = append(s.AllowV6, FormatPrefix(p))
	}
	for _, pr := range c.PortRulesV4 {
		s.PortRulesV4 = append(s.PortRulesV4, fmt.Sprintf("%s %s/%s", FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String()))
	}
	for _, pr := range c.PortRulesV6 {
		s.PortRulesV6 = append(s.PortRulesV6, fmt.Sprintf("%s %s/%s", FormatPrefix(pr.Prefix), pr.Proto, pr.Range.String()))
	}
	for _, r := range c.PublicTCP {
		s.PublicTCP = append(s.PublicTCP, r.String())
	}
	for _, r := range c.PublicUDP {
		s.PublicUDP = append(s.PublicUDP, r.String())
	}
	return s
}

// DiffSnapshotIPs computes added and removed resolved IPv4/IPv6 addresses across both chains.
func DiffSnapshotIPs(prev, curr *AppliedSnapshot) (addedV4, removedV4, addedV6, removedV6 []string) {
	prev4 := collectSnapshotIPs(prev, true)
	curr4 := collectSnapshotIPs(curr, true)
	prev6 := collectSnapshotIPs(prev, false)
	curr6 := collectSnapshotIPs(curr, false)
	addedV4, removedV4 = diffStringSet(prev4, curr4)
	addedV6, removedV6 = diffStringSet(prev6, curr6)
	return
}

func collectSnapshotIPs(s *AppliedSnapshot, v4 bool) map[string]bool {
	out := map[string]bool{}
	if s == nil {
		return out
	}
	for _, d := range s.Domains {
		if v4 {
			for _, ip := range d.V4 {
				out[ip] = true
			}
		} else {
			for _, ip := range d.V6 {
				out[ip] = true
			}
		}
	}
	addChain := func(c ChainSnapshot) {
		if v4 {
			for _, a := range c.AllowV4 {
				out[a] = true
			}
			for _, pr := range c.PortRulesV4 {
				if ip, _, ok := strings.Cut(pr, " "); ok {
					out[ip] = true
				}
			}
		} else {
			for _, a := range c.AllowV6 {
				out[a] = true
			}
			for _, pr := range c.PortRulesV6 {
				if ip, _, ok := strings.Cut(pr, " "); ok {
					out[ip] = true
				}
			}
		}
	}
	addChain(s.Input)
	addChain(s.Forward)
	for _, sl := range s.InputSlots {
		addChain(sl.Chain)
	}
	for _, sl := range s.ForwardSlots {
		addChain(sl.Chain)
	}
	return out
}

func diffStringSet(prev, curr map[string]bool) (added, removed []string) {
	for k := range curr {
		if !prev[k] {
			added = append(added, k)
		}
	}
	for k := range prev {
		if !curr[k] {
			removed = append(removed, k)
		}
	}
	sort.Strings(added)
	sort.Strings(removed)
	return
}
