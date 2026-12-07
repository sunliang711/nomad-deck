package cluster

import (
	"context"
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/sshx"
)

// HostAddr is one IPv4 address configured on a host interface.
type HostAddr struct {
	Iface string
	IP    net.IP
	Net   *net.IPNet
}

// HostAddrs is the IPv4 view of a host used to choose its intra-cluster
// address.
type HostAddrs struct {
	NodeID    string
	Name      string
	Advertise string
	Addrs     []HostAddr
	// DefaultSrc is the source address of the default IPv4 route.
	DefaultSrc string
}

// LocalAddrsScript lists global IPv4 addresses and the default route
// source. `ip route get` resolves the route only and sends nothing.
const LocalAddrsScript = `ip -4 -o addr show scope global 2>/dev/null; echo '#route'; ip -4 route get 1.1.1.1 2>/dev/null || true`

// virtualIfacePrefixes are container, bridge and overlay interfaces that
// never carry intra-cluster traffic.
var virtualIfacePrefixes = []string{"docker", "br-", "veth", "cni", "nomad", "virbr", "flannel", "cali", "vxlan", "kube",
	"cilium", "lxc", "podman", "lo"}

func virtualIface(name string) bool {
	for _, p := range virtualIfacePrefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// ParseHostAddrs parses LocalAddrsScript output.
func ParseHostAddrs(out string) ([]HostAddr, string) {
	var addrs []HostAddr
	var src string
	inRoute := false
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if line == "#route" {
			inRoute = true
			continue
		}
		f := strings.Fields(line)
		if inRoute {
			for i := 0; i+1 < len(f); i++ {
				if f[i] == "src" {
					src = f[i+1]
				}
			}
			continue
		}
		// "2: ens18    inet 10.2.59.252/16 brd ... scope global ens18"
		if len(f) < 4 || f[2] != "inet" {
			continue
		}
		iface, _, _ := strings.Cut(f[1], "@")
		if virtualIface(iface) {
			continue
		}
		ip, ipnet, err := net.ParseCIDR(f[3])
		if err != nil || ip.To4() == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
			continue
		}
		addrs = append(addrs, HostAddr{Iface: iface, IP: ip.To4(), Net: ipnet})
	}
	return addrs, src
}

// ProbeHostAddrs collects the IPv4 view of a host over SSH.
func ProbeHostAddrs(ctx context.Context, h *hosts.Service, n *db.Node, advertise string) (*HostAddrs, error) {
	if h == nil {
		return nil, fmt.Errorf("SSH is not available")
	}
	c, err := h.Connect(ctx, n)
	if err != nil {
		return nil, fmt.Errorf("SSH %s: %w", n.Name, err)
	}
	return ProbeHostAddrsWith(ctx, c, n, advertise)
}

// ProbeHostAddrsWith collects the IPv4 view of a host on an open session.
func ProbeHostAddrsWith(ctx context.Context, c *sshx.Client, n *db.Node, advertise string) (*HostAddrs, error) {
	res, err := c.Run(ctx, LocalAddrsScript, sshx.RunOptions{})
	if err != nil {
		return nil, fmt.Errorf("读取 %s 的网卡地址失败：%w", n.Name, err)
	}
	addrs, src := ParseHostAddrs(string(res.Stdout))
	return &HostAddrs{NodeID: n.ID, Name: n.Name, Advertise: advertise, Addrs: addrs, DefaultSrc: src}, nil
}

// Has reports whether ip is configured on a (non-virtual) interface.
func (h *HostAddrs) Has(ip string) bool {
	p := net.ParseIP(ip)
	if p == nil {
		return false
	}
	for _, a := range h.Addrs {
		if a.IP.Equal(p) {
			return true
		}
	}
	return false
}

// Candidates lists the host addresses, the default route source first.
func (h *HostAddrs) Candidates() []string {
	out := make([]string, 0, len(h.Addrs))
	for _, a := range h.ordered() {
		out = append(out, a.IP.String())
	}
	return out
}

func (h *HostAddrs) ordered() []HostAddr {
	out := append([]HostAddr(nil), h.Addrs...)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].IP.String() == h.DefaultSrc && out[j].IP.String() != h.DefaultSrc
	})
	return out
}

// ChooseSingle picks the intra-cluster address of a one-host cluster: the
// advertise address when it is configured locally, else the default route
// source, else the first local address. "" means keep the advertise
// address (no usable local IPv4).
func ChooseSingle(h *HostAddrs) string {
	if h.Has(h.Advertise) {
		return h.Advertise
	}
	if c := h.Candidates(); len(c) > 0 {
		return c[0]
	}
	return ""
}

// ChooseShared picks intra-cluster addresses for several hosts: their
// advertise addresses when every host has its own configured locally,
// else one address per host inside a subnet all hosts share. nil means
// no shared subnet (keep the advertise addresses).
func ChooseShared(hs []*HostAddrs) map[string]string {
	if len(hs) == 0 {
		return nil
	}
	out := map[string]string{}
	local := true
	for _, h := range hs {
		if !h.Has(h.Advertise) {
			local = false
		}
		out[h.NodeID] = h.Advertise
	}
	if local {
		return out
	}
	for _, cand := range hs[0].ordered() {
		pick := map[string]string{hs[0].NodeID: cand.IP.String()}
		ok := true
		for _, h := range hs[1:] {
			found := ""
			for _, a := range h.ordered() {
				if cand.Net.Contains(a.IP) && a.Net.Contains(cand.IP) {
					found = a.IP.String()
					break
				}
			}
			if found == "" {
				ok = false
				break
			}
			pick[h.NodeID] = found
		}
		if ok && distinct(pick) {
			return pick
		}
	}
	return nil
}

func distinct(m map[string]string) bool {
	seen := map[string]bool{}
	for _, v := range m {
		if seen[v] {
			return false
		}
		seen[v] = true
	}
	return true
}

// ChooseJoin picks the intra-cluster address of a host joining members
// whose intra-cluster hosts are peers: a local address whose subnet holds
// every peer. ok is false when no local subnet reaches all peers.
func ChooseJoin(h *HostAddrs, peers []string) (string, bool) {
	var ips []net.IP
	for _, p := range peers {
		ip := net.ParseIP(p)
		if ip == nil {
			return "", false
		}
		ips = append(ips, ip)
	}
	for _, a := range h.ordered() {
		all := true
		for _, ip := range ips {
			if !a.Net.Contains(ip) || a.IP.Equal(ip) {
				all = false
				break
			}
		}
		if all {
			return a.IP.String(), true
		}
	}
	return "", false
}

// ProbeTCPScript connects from a host to ip on each port (3 s each) and
// prints "<port> ok" or "<port> fail".
func ProbeTCPScript(ip string, ports []int) string {
	var b strings.Builder
	for _, p := range ports {
		target := "/dev/tcp/" + ip + "/" + strconv.Itoa(p)
		fmt.Fprintf(&b, "if timeout 3 bash -c %s 2>/dev/null; then echo '%d ok'; else echo '%d fail'; fi\n",
			sshx.Quote("exec 3<>"+target), p, p)
	}
	return b.String()
}

// ParseProbe parses ProbeTCPScript output.
func ParseProbe(out string) map[int]bool {
	res := map[int]bool{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		p, err := strconv.Atoi(f[0])
		if err != nil {
			continue
		}
		res[p] = f[1] == "ok"
	}
	return res
}

// AddrCheck is one item of an intra-cluster address check.
type AddrCheck struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail"`
}

// AddrCheckResult is the outcome of checking whether a cluster can move
// its intra-cluster traffic to another address.
type AddrCheckResult struct {
	// Eligible is false when the cluster cannot be migrated at all (the
	// reason is in Reason); checks are then not run.
	Eligible   bool        `json:"eligible"`
	Reason     string      `json:"reason,omitempty"`
	Node       string      `json:"node,omitempty"`
	NodeID     string      `json:"node_id,omitempty"`
	Advertise  string      `json:"advertise_addr,omitempty"`
	Current    string      `json:"current"`
	Target     string      `json:"target"`
	Candidates []string    `json:"candidates"`
	Checks     []AddrCheck `json:"checks"`
	// OK is true when every check passed and the target differs from the
	// current address.
	OK bool `json:"ok"`
}

// AddrMigrateInput starts an intra-cluster address migration.
type AddrMigrateInput struct {
	Target string `json:"target"`
}

func orNone(s string) string {
	if s == "" {
		return "无"
	}
	return s
}

// ResolveClusterHosts chooses the intra-cluster address of members that
// have none yet (a new deployment): one host uses its local address,
// several hosts use addresses in a subnet they share (or the subnet of the
// members whose address was set by hand), otherwise the advertise address
// is kept. It returns the chosen address per member ID.
func ResolveClusterHosts(ctx context.Context, h *hosts.Service, q db.Querier, members []*db.ClusterNode,
	log func(string, ...any)) (map[string]string, error) {
	var pending []*db.ClusterNode
	var fixed []string
	for _, m := range members {
		if m.InternalAddr == "" {
			pending = append(pending, m)
		} else {
			fixed = append(fixed, m.InternalAddr)
		}
	}
	out := map[string]string{}
	if len(pending) == 0 {
		return out, nil
	}
	var list []*HostAddrs
	for _, m := range pending {
		n, err := db.GetNode(ctx, q, m.NodeID)
		if err != nil {
			return nil, err
		}
		ha, err := ProbeHostAddrs(ctx, h, n, m.AdvertiseAddr)
		if err != nil {
			return nil, err
		}
		log("%s 网卡 IPv4 地址：%s（默认路由源地址 %s）", n.Name, orNone(strings.Join(ha.Candidates(), "、")), orNone(ha.DefaultSrc))
		list = append(list, ha)
	}
	choice := map[string]string{}
	switch {
	case len(members) == 1:
		choice[list[0].NodeID] = ChooseSingle(list[0])
	case len(fixed) > 0:
		for _, ha := range list {
			if a, ok := ChooseJoin(ha, fixed); ok {
				choice[ha.NodeID] = a
			}
		}
	default:
		if c := ChooseShared(list); c != nil {
			choice = c
		}
	}
	for _, m := range pending {
		a := choice[m.NodeID]
		if a == "" {
			a = m.AdvertiseAddr
			log("%s 没有可用的本机内网地址（或与其他成员不在同一网段），集群通信使用管理地址 %s", m.NodeName, a)
		} else {
			log("%s 集群通信地址：%s（管理地址 %s）", m.NodeName, a, m.AdvertiseAddr)
		}
		out[m.ID] = a
	}
	return out, nil
}

// ResolveJoinHost chooses the intra-cluster address of a member joining
// peers. Peers that talk over their advertise addresses keep doing so;
// otherwise the new host needs a local address in the peers' subnet.
func ResolveJoinHost(ctx context.Context, h *hosts.Service, q db.Querier, peers []*db.ClusterNode, m *db.ClusterNode,
	log func(string, ...any)) (string, error) {
	var hostsOf []string
	legacy := true
	for _, x := range peers {
		hostsOf = append(hostsOf, x.ClusterHost())
		if x.ClusterHost() != x.AdvertiseAddr {
			legacy = false
		}
	}
	if legacy {
		log("集群成员使用管理地址通信（%s），新节点同样使用管理地址 %s", orNone(strings.Join(hostsOf, "、")), m.AdvertiseAddr)
		return m.AdvertiseAddr, nil
	}
	n, err := db.GetNode(ctx, q, m.NodeID)
	if err != nil {
		return "", err
	}
	ha, err := ProbeHostAddrs(ctx, h, n, m.AdvertiseAddr)
	if err != nil {
		return "", err
	}
	log("%s 网卡 IPv4 地址：%s", n.Name, orNone(strings.Join(ha.Candidates(), "、")))
	a, ok := ChooseJoin(ha, hostsOf)
	if !ok {
		return "", Conflict("no_shared_subnet", "%s 没有与集群成员（%s）同网段的地址，无法通过内网加入；请在扩容时手动填写集群通信地址",
			n.Name, strings.Join(hostsOf, "、"))
	}
	log("集群通信地址：%s（与 %s 同网段）", a, strings.Join(hostsOf, "、"))
	return a, nil
}

// CheckSingleTarget runs the host side of a single-node address check:
// SSH, local addresses, the target (picked when empty) and TCP probes from
// the host to target on ports. It fills res and returns false when the
// host could not be inspected.
func CheckSingleTarget(ctx context.Context, h *hosts.Service, q db.Querier, m *db.ClusterNode, target string, ports []int,
	validAddr func(string) bool, res *AddrCheckResult) (bool, error) {
	res.Eligible, res.Node, res.NodeID, res.Advertise, res.Current = true, m.NodeName, m.NodeID, m.AdvertiseAddr, m.ClusterHost()
	n, err := db.GetNode(ctx, q, m.NodeID)
	if err != nil {
		return false, err
	}
	if h == nil {
		res.Add("SSH 连接主机", false, "SSH 不可用")
		return false, nil
	}
	c, err := h.Connect(ctx, n)
	if err != nil {
		res.Add("SSH 连接主机", false, "%v", err)
		return false, nil
	}
	ha, err := ProbeHostAddrsWith(ctx, c, n, m.AdvertiseAddr)
	if err != nil {
		res.Add("读取主机网卡地址", false, "%v", err)
		return false, nil
	}
	res.Candidates = ha.Candidates()
	target = strings.TrimSpace(target)
	if target == "" {
		if target = ChooseSingle(ha); target == "" {
			target = m.AdvertiseAddr
		}
	}
	res.Target = target
	switch {
	case target == m.AdvertiseAddr:
		res.Add("目标地址", validAddr(target), "目标为管理地址 %s（与控制面访问使用同一地址）", target)
	case ha.Has(target):
		res.Add("目标地址在本机网卡上", true, "%s 配置在本机网卡上，同机通信不经过网关", target)
	default:
		res.Add("目标地址在本机网卡上", false, "%s 不是本机网卡地址（可选：%s）", target, orNone(strings.Join(res.Candidates, "、")))
	}
	res.Add("目标地址与当前地址不同", target != res.Current, "当前集群通信地址 %s", res.Current)
	if validAddr(target) {
		got := map[int]bool{}
		if r, err := c.Run(ctx, ProbeTCPScript(target, ports), sshx.RunOptions{}); err == nil {
			got = ParseProbe(string(r.Stdout))
		}
		for _, p := range ports {
			detail := "3 秒内无法建立 TCP 连接"
			if got[p] {
				detail = "连接成功"
			}
			res.Add("本机连接 "+net.JoinHostPort(target, strconv.Itoa(p)), got[p], "%s", detail)
		}
	}
	return true, nil
}

// Add appends a check.
func (r *AddrCheckResult) Add(name string, ok bool, format string, args ...any) {
	r.Checks = append(r.Checks, AddrCheck{Name: name, OK: ok, Detail: fmt.Sprintf(format, args...)})
}

// Finish sets OK from the checks.
func (r *AddrCheckResult) Finish() {
	r.OK = r.Eligible && len(r.Checks) > 0
	for _, c := range r.Checks {
		if !c.OK {
			r.OK = false
		}
	}
}

// Failed lists the failed checks.
func (r *AddrCheckResult) Failed() string {
	var out []string
	for _, c := range r.Checks {
		if !c.OK {
			out = append(out, c.Name+"（"+c.Detail+"）")
		}
	}
	return strings.Join(out, "；")
}

// PeersJSONScript writes a Raft peers.json naming one voter (id at addr)
// into dir, owned by owner.
func PeersJSONScript(dir, id, addr, owner string) string {
	peers := fmt.Sprintf(`[{"id":%q,"address":%q,"non_voter":false}]`, id, addr)
	return fmt.Sprintf("set -e\ntest -d %[1]s\numask 077\nprintf '%%s\\n' %[2]s > %[3]s\nchown %[4]s %[3]s\n",
		sshx.Quote(dir), sshx.Quote(peers), sshx.Quote(dir+"/peers.json"), owner)
}
