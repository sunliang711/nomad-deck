package firewall

import (
	"fmt"
	"net/netip"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

type srcKind int

const (
	srcEmpty srcKind = iota
	srcIPv4
	srcIPv6
	srcIPv4CIDR
	srcIPv6CIDR
	srcDomain
)

var reDomain = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)

func badRequest(format string, args ...any) error {
	return &auth.Error{Status: 400, Code: "invalid_argument", Message: fmt.Sprintf(format, args...)}
}

// FormatPortRange returns "22" for single port or "8000-8100" for an interval.
func (r PortRange) String() string {
	if r.Start == r.End {
		return strconv.Itoa(r.Start)
	}
	return fmt.Sprintf("%d-%d", r.Start, r.End)
}

// IPTablesString returns "22" or "8000:8100" for iptables multiport syntax.
func (r PortRange) IPTablesString() string {
	if r.Start == r.End {
		return strconv.Itoa(r.Start)
	}
	return fmt.Sprintf("%d:%d", r.Start, r.End)
}

// Contains reports whether port falls inside r.
func (r PortRange) Contains(port int) bool {
	return port >= r.Start && port <= r.End
}

// Span returns the number of ports in the inclusive interval.
func (r PortRange) Span() int {
	return r.End - r.Start + 1
}

// ParsePortSpec parses and normalizes a port specification such as "22,443,8000-8100".
func ParsePortSpec(raw string) ([]PortRange, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, "", badRequest("目的端口不能为空")
	}
	parts := strings.Split(s, ",")
	ranges := make([]PortRange, 0, len(parts))
	for _, part := range parts {
		token := strings.TrimSpace(part)
		if token == "" {
			return nil, "", badRequest("端口格式无效：%q", raw)
		}
		if strings.Contains(token, "-") {
			a, b, ok := strings.Cut(token, "-")
			if !ok || strings.Contains(b, "-") {
				return nil, "", badRequest("端口区间格式无效：%q", token)
			}
			start, err := parsePortNum(a)
			if err != nil {
				return nil, "", err
			}
			end, err := parsePortNum(b)
			if err != nil {
				return nil, "", err
			}
			if start > end {
				return nil, "", badRequest("端口区间起始值不能大于结束值：%q", token)
			}
			ranges = append(ranges, PortRange{Start: start, End: end})
		} else {
			p, err := parsePortNum(token)
			if err != nil {
				return nil, "", err
			}
			ranges = append(ranges, PortRange{Start: p, End: p})
		}
	}
	merged := MergePortRanges(ranges)
	return merged, FormatPortRanges(merged), nil
}

func parsePortNum(raw string) (int, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, badRequest("端口号不能为空")
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, badRequest("端口号必须为数字：%q", raw)
		}
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 || n > 65535 {
		return 0, badRequest("端口号必须在 1～65535 之间：%q", raw)
	}
	return n, nil
}

// MergePortRanges sorts and merges overlapping or adjacent inclusive port intervals.
func MergePortRanges(in []PortRange) []PortRange {
	if len(in) == 0 {
		return nil
	}
	cp := append([]PortRange(nil), in...)
	sort.Slice(cp, func(i, j int) bool {
		if cp[i].Start != cp[j].Start {
			return cp[i].Start < cp[j].Start
		}
		return cp[i].End < cp[j].End
	})
	out := []PortRange{cp[0]}
	for _, cur := range cp[1:] {
		last := &out[len(out)-1]
		if cur.Start <= last.End+1 {
			if cur.End > last.End {
				last.End = cur.End
			}
		} else {
			out = append(out, cur)
		}
	}
	return out
}

// FormatPortRanges formats merged port ranges into a canonical comma-separated string.
func FormatPortRanges(ranges []PortRange) string {
	if len(ranges) == 0 {
		return ""
	}
	parts := make([]string, len(ranges))
	for i, r := range ranges {
		parts[i] = r.String()
	}
	return strings.Join(parts, ",")
}

// classifySource parses and normalizes a rule's src field.
func classifySource(raw string) (srcKind, string, netip.Prefix, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return srcEmpty, "", netip.Prefix{}, nil
	}
	if strings.Contains(s, "/") {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			return srcEmpty, "", netip.Prefix{}, badRequest("无效的 CIDR 网段：%q", raw)
		}
		if p.Addr().Is4In6() {
			return srcEmpty, "", netip.Prefix{}, badRequest("不支持 IPv4 映射的 IPv6 地址：%q", raw)
		}
		if p.Bits() == 0 {
			return srcEmpty, "", netip.Prefix{}, badRequest("禁止使用 /0 网段（%q 等同放行整个互联网，请改用公开端口规则）", raw)
		}
		masked := p.Masked()
		if masked.Addr().Is4() {
			return srcIPv4CIDR, masked.String(), masked, nil
		}
		return srcIPv6CIDR, masked.String(), masked, nil
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		if addr.Is4In6() {
			return srcEmpty, "", netip.Prefix{}, badRequest("不支持 IPv4 映射的 IPv6 地址：%q", raw)
		}
		if addr.Is4() {
			return srcIPv4, addr.String(), netip.PrefixFrom(addr, 32), nil
		}
		return srcIPv6, addr.String(), netip.PrefixFrom(addr, 128), nil
	}
	// If it contains a colon, it was a malformed IPv6 literal — reject explicitly
	// instead of falling through to domain validation.
	if strings.Contains(s, ":") {
		return srcEmpty, "", netip.Prefix{}, badRequest("无效的 IPv6 地址：%q", raw)
	}
	domain := strings.TrimSuffix(strings.ToLower(s), ".")
	if len(domain) > 253 || !reDomain.MatchString(domain) {
		return srcEmpty, "", netip.Prefix{}, badRequest("无效的来源（需为合法域名、IPv4、IPv6 或 CIDR）：%q", raw)
	}
	return srcDomain, domain, netip.Prefix{}, nil
}

// ValidateAndNormalizeConfig validates and canonicalizes a Config.
func ValidateAndNormalizeConfig(in Config) (Config, error) {
	cfg := in
	if cfg.Backend == "" {
		cfg.Backend = BackendAuto
	}
	switch cfg.Backend {
	case BackendAuto, BackendNFT, BackendIPTables:
	default:
		return Config{}, badRequest("不支持的防火墙后端：%q", cfg.Backend)
	}
	if cfg.IPv6Mode == "" {
		cfg.IPv6Mode = IPv6ModeOn
	}
	switch cfg.IPv6Mode {
	case IPv6ModeOn, IPv6ModeOff:
	default:
		return Config{}, badRequest("无效的 IPv6 模式：%q（仅支持 on 或 off）", cfg.IPv6Mode)
	}
	cfg.Timezone = strings.TrimSpace(cfg.Timezone)
	if cfg.Timezone != "" {
		if _, normTZ, err := ResolveScheduleLocation(cfg.Timezone); err != nil {
			return Config{}, err
		} else {
			cfg.Timezone = normTZ
		}
	}

	inSlots, err := ValidateAndNormalizeSlots(in.InputSlots, "INPUT")
	if err != nil {
		return Config{}, err
	}
	fwdSlots, err := ValidateAndNormalizeSlots(in.ForwardSlots, "FORWARD")
	if err != nil {
		return Config{}, err
	}
	cfg.InputSlots = inSlots
	cfg.ForwardSlots = fwdSlots

	inSlotIDs := make(map[string]bool, len(inSlots))
	for _, sl := range inSlots {
		inSlotIDs[sl.ID] = true
	}
	fwdSlotIDs := make(map[string]bool, len(fwdSlots))
	for _, sl := range fwdSlots {
		fwdSlotIDs[sl.ID] = true
	}

	if cfg.Rules == nil {
		cfg.Rules = []Rule{}
	}
	seenIDs := make(map[string]bool, len(cfg.Rules))
	normalized := make([]Rule, 0, len(cfg.Rules))
	for i, r := range cfg.Rules {
		nr, err := ValidateAndNormalizeRule(r, i+1)
		if err != nil {
			return Config{}, err
		}
		if nr.SlotID != "" {
			validSlot := (nr.Chain == ChainInput && inSlotIDs[nr.SlotID]) || (nr.Chain == ChainForward && fwdSlotIDs[nr.SlotID])
			if !validSlot {
				return Config{}, badRequest("第 %d 条规则引用的时间段 %q 不存在或不属于 %s 链", i+1, nr.SlotID, strings.ToUpper(nr.Chain))
			}
		}
		if nr.ID == "" || seenIDs[nr.ID] {
			nr.ID = db.NewID()
		}
		seenIDs[nr.ID] = true
		normalized = append(normalized, nr)
	}
	cfg.Rules = normalized
	return cfg, nil
}

// ValidateAndNormalizeRule validates and canonicalizes one rule.
func ValidateAndNormalizeRule(in Rule, rowNum int) (Rule, error) {
	r := in
	r.ID = strings.TrimSpace(r.ID)
	r.SlotID = strings.TrimSpace(r.SlotID)
	r.Chain = strings.ToLower(strings.TrimSpace(r.Chain))
	if r.Chain == "" {
		r.Chain = ChainInput
	}
	if r.Chain != ChainInput && r.Chain != ChainForward {
		return Rule{}, badRequest("第 %d 条规则的链无效：%q（仅支持 input 或 forward）", rowNum, in.Chain)
	}

	kind, normSrc, _, err := classifySource(r.Src)
	if err != nil {
		return Rule{}, badRequest("第 %d 条规则：%s", rowNum, err.Error())
	}
	r.Src = normSrc

	r.Proto = strings.ToLower(strings.TrimSpace(r.Proto))
	r.Dport = strings.TrimSpace(r.Dport)
	if (r.Proto == "") != (r.Dport == "") {
		return Rule{}, badRequest("第 %d 条规则：协议与目的端口必须成对填写", rowNum)
	}
	if r.Proto != "" {
		if r.Proto != "tcp" && r.Proto != "udp" {
			return Rule{}, badRequest("第 %d 条规则：协议仅支持 tcp 或 udp（当前：%q）", rowNum, in.Proto)
		}
		_, normDport, err := ParsePortSpec(r.Dport)
		if err != nil {
			return Rule{}, badRequest("第 %d 条规则：%s", rowNum, err.Error())
		}
		r.Dport = normDport
	}

	r.Family = strings.ToLower(strings.TrimSpace(r.Family))
	if r.Family == "" {
		r.Family = FamilyBoth
	}
	switch r.Family {
	case FamilyBoth, FamilyV4Only, FamilyV6Only:
	default:
		return Rule{}, badRequest("第 %d 条规则：地址家族仅支持 both、v4only 或 v6only", rowNum)
	}

	if kind == srcEmpty {
		if r.Proto == "" || r.Dport == "" {
			return Rule{}, badRequest("第 %d 条规则：来源留空（公开端口）时必须指定协议和目的端口", rowNum)
		}
		if r.Family != FamilyBoth {
			return Rule{}, badRequest("第 %d 条规则：公开端口（无来源）不支持限定 v4only / v6only", rowNum)
		}
		if r.V6Prefix != 0 {
			return Rule{}, badRequest("第 %d 条规则：公开端口（无来源）不支持设置 IPv6 前缀收敛", rowNum)
		}
	} else {
		if (kind == srcIPv4 || kind == srcIPv4CIDR) && r.Family == FamilyV6Only {
			return Rule{}, badRequest("第 %d 条规则：IPv4 来源 %q 不能与 v6only 同时使用", rowNum, r.Src)
		}
		if (kind == srcIPv6 || kind == srcIPv6CIDR) && r.Family == FamilyV4Only {
			return Rule{}, badRequest("第 %d 条规则：IPv6 来源 %q 不能与 v4only 同时使用", rowNum, r.Src)
		}
		if r.V6Prefix != 0 {
			if kind != srcDomain {
				return Rule{}, badRequest("第 %d 条规则：IPv6 前缀收敛仅适用于域名来源（静态网段请直接填写 CIDR）", rowNum)
			}
			if r.V6Prefix < 1 || r.V6Prefix > 128 {
				return Rule{}, badRequest("第 %d 条规则：IPv6 前缀长度必须在 1～128 之间", rowNum)
			}
			if r.Family == FamilyV4Only {
				return Rule{}, badRequest("第 %d 条规则：v6_prefix 不能与 v4only 同时使用", rowNum)
			}
		}
	}

	r.Comment = strings.TrimSpace(r.Comment)
	if len(r.Comment) > 200 {
		r.Comment = r.Comment[:200]
	}
	return r, nil
}

// MaskIPv6Prefix masks an IPv6 address to a CIDR prefix of length bits (1..128).
func MaskIPv6Prefix(addr netip.Addr, bits int) netip.Prefix {
	if bits <= 0 || bits >= 128 {
		return netip.PrefixFrom(addr, 128)
	}
	return netip.PrefixFrom(addr, bits).Masked()
}

// PruneCoveredPrefixes removes duplicate prefixes and any prefix fully covered by a wider prefix.
// This ensures nftables interval sets never fail due to overlapping elements.
func PruneCoveredPrefixes(in []netip.Prefix) []netip.Prefix {
	if len(in) == 0 {
		return nil
	}
	cp := make([]netip.Prefix, 0, len(in))
	for _, p := range in {
		if !p.IsValid() {
			continue
		}
		cp = append(cp, p.Masked())
	}
	sort.Slice(cp, func(i, j int) bool {
		if cp[i].Bits() != cp[j].Bits() {
			return cp[i].Bits() < cp[j].Bits() // widest first
		}
		return cp[i].Addr().Less(cp[j].Addr())
	})
	kept := make([]netip.Prefix, 0, len(cp))
	for _, cand := range cp {
		covered := false
		for _, k := range kept {
			if k.Bits() <= cand.Bits() && k.Contains(cand.Addr()) {
				covered = true
				break
			}
		}
		if !covered {
			kept = append(kept, cand)
		}
	}
	sort.Slice(kept, func(i, j int) bool {
		if kept[i].Addr() != kept[j].Addr() {
			return kept[i].Addr().Less(kept[j].Addr())
		}
		return kept[i].Bits() < kept[j].Bits()
	})
	return kept
}

// FormatPrefix returns bare IP for host prefixes (/32 for IPv4, /128 for IPv6) and CIDR otherwise.
func FormatPrefix(p netip.Prefix) string {
	p = p.Masked()
	if (p.Addr().Is4() && p.Bits() == 32) || (p.Addr().Is6() && p.Bits() == 128) {
		return p.Addr().String()
	}
	return p.String()
}

// DetectShadowWarnings checks whether full-port rules shadow port-scoped rules on the same chain and source.
// Permanent (SlotID == "") full-port rules cover both permanent and slot-scoped rules; slot-scoped full-port
// rules only shadow rules in the same slot.
func DetectShadowWarnings(rules []Rule) []ShadowWarning {
	type key struct {
		chain  string
		slotID string
		src    string
	}
	// Track full-port family coverage per (chain, slotID, src).
	type famMask struct {
		v4 bool
		v6 bool
	}
	fullCov := map[key]famMask{}
	for _, r := range rules {
		if !r.Enabled || r.Src == "" || r.Proto != "" {
			continue
		}
		k := key{chain: r.Chain, slotID: r.SlotID, src: r.Src}
		m := fullCov[k]
		switch r.Family {
		case FamilyV4Only:
			m.v4 = true
		case FamilyV6Only:
			m.v6 = true
		default:
			m.v4 = true
			m.v6 = true
		}
		fullCov[k] = m
	}

	var out []ShadowWarning
	seenWarn := map[string]bool{}
	for _, r := range rules {
		if !r.Enabled || r.Src == "" || r.Proto == "" {
			continue
		}
		// Merge coverage from same slot and permanent ("") rules.
		var cov famMask
		if permCov, ok := fullCov[key{chain: r.Chain, slotID: "", src: r.Src}]; ok {
			cov.v4 = cov.v4 || permCov.v4
			cov.v6 = cov.v6 || permCov.v6
		}
		if r.SlotID != "" {
			if slotCov, ok := fullCov[key{chain: r.Chain, slotID: r.SlotID, src: r.Src}]; ok {
				cov.v4 = cov.v4 || slotCov.v4
				cov.v6 = cov.v6 || slotCov.v6
			}
		}
		if !cov.v4 && !cov.v6 {
			continue
		}
		kind, _, _, err := classifySource(r.Src)
		if err != nil {
			continue
		}
		wantV4 := r.Family != FamilyV6Only && kind != srcIPv6 && kind != srcIPv6CIDR
		wantV6 := r.Family != FamilyV4Only && kind != srcIPv4 && kind != srcIPv4CIDR
		hitV4 := wantV4 && cov.v4
		hitV6 := wantV6 && cov.v6
		if !hitV4 && !hitV6 {
			continue
		}
		var msg string
		chainLabel := strings.ToUpper(r.Chain)
		if (hitV4 || !wantV4) && (hitV6 || !wantV6) {
			msg = fmt.Sprintf("%s 链中来源 %s 已配置全端口放行，端口限定规则 %s/%s 已被完全遮蔽", chainLabel, r.Src, r.Proto, r.Dport)
		} else if hitV4 {
			msg = fmt.Sprintf("%s 链中来源 %s 的 IPv4 已配置全端口放行，%s/%s 仅在 IPv6 上生效", chainLabel, r.Src, r.Proto, r.Dport)
		} else {
			msg = fmt.Sprintf("%s 链中来源 %s 的 IPv6 已配置全端口放行，%s/%s 仅在 IPv4 上生效", chainLabel, r.Src, r.Proto, r.Dport)
		}
		if !seenWarn[msg] {
			seenWarn[msg] = true
			out = append(out, ShadowWarning{Chain: r.Chain, Src: r.Src, Message: msg})
		}
	}
	return out
}
