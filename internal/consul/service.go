package consul

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/pki"
	"nomad-deck/internal/release"
)

// Service orchestrates Consul clusters.
type Service struct {
	DB       *db.DB
	Keys     *crypto.Keyring
	Audit    *audit.Recorder
	Hosts    *hosts.Service
	Ops      *ops.Engine
	Releases *release.Provider
	Proxy    *netx.Manager
	DataDir  string
	Log      *slog.Logger

	APITimeout  time.Duration
	PollEvery   time.Duration
	JoinTimeout time.Duration

	InUse      func(ctx context.Context, clusterID string) string
	OnCAChange func(ctx context.Context, clusterID string, log func(string, ...any)) error

	trCache transportCache
}

var (
	errNotFound = &auth.Error{Status: 404, Code: "not_found", Message: "集群不存在"}
	badRequest  = cluster.BadRequest
	conflict    = cluster.Conflict
)

var (
	reClusterName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
	reDatacenter  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	reNodeName    = regexp.MustCompile(`[^A-Za-z0-9_.-]`)
)

func (s *Service) apiTimeout() time.Duration {
	if s.APITimeout > 0 {
		return s.APITimeout
	}
	return 20 * time.Second
}

func (s *Service) poll() time.Duration {
	if s.PollEvery > 0 {
		return s.PollEvery
	}
	return 2 * time.Second
}

func (s *Service) joinTimeout() time.Duration {
	if s.JoinTimeout > 0 {
		return s.JoinTimeout
	}
	return 3 * time.Minute
}

// Remote returns the shared host SSH helper for Consul operations.
func (s *Service) Remote() *cluster.Remote {
	return &cluster.Remote{DB: s.DB, Hosts: s.Hosts, Product: "consul", OpLock: OpLockFile}
}

func (s *Service) loadCluster(ctx context.Context, q db.Querier, id string) (*Cluster, error) {
	c, err := db.GetCluster(ctx, q, id)
	if errors.Is(err, db.ErrNotFound) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	if c.Type != "consul" {
		return nil, badRequest("集群 %s 不是 Consul 集群", c.Name)
	}
	cl := &Cluster{Cluster: c}
	_ = json.Unmarshal([]byte(c.ConfigJSON), &cl.Settings)
	cl.Settings.defaults()
	return cl, nil
}

func (s *Service) saveSettings(ctx context.Context, cl *Cluster) error {
	b, err := json.Marshal(cl.Settings)
	if err != nil {
		return err
	}
	cl.ConfigJSON = string(b)
	return db.UpdateClusterSettings(ctx, s.DB.Writer, cl.Cluster, s.DB.Now())
}

func validPort(p int) bool { return p == 0 || (p > 0 && p < 65536) }

func validAddr(a string) bool {
	if ip := net.ParseIP(strings.Trim(a, "[]")); ip != nil {
		return true
	}
	return regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$`).MatchString(a)
}

func validRole(r string) bool { return r == RoleServer || r == RoleClient }

func nodeName(hostName string) string { return reNodeName.ReplaceAllString(hostName, "-") }

func servers(ms []*db.ClusterNode) []*db.ClusterNode {
	var out []*db.ClusterNode
	for _, m := range ms {
		if IsServer(m.Role) {
			out = append(out, m)
		}
	}
	return out
}

func clients(ms []*db.ClusterNode) []*db.ClusterNode {
	var out []*db.ClusterNode
	for _, m := range ms {
		if IsClient(m.Role) {
			out = append(out, m)
		}
	}
	return out
}

func memberByNode(ms []*db.ClusterNode, nodeID string) (*db.ClusterNode, error) {
	for _, m := range ms {
		if m.NodeID == nodeID {
			return m, nil
		}
	}
	return nil, badRequest("主机不是该集群的成员")
}

func memberLocks(clusterID string, members []*db.ClusterNode) []ops.LockReq {
	return cluster.MemberLocks(clusterID, "consul", members)
}

func (s *Service) requireOperable(cl *Cluster) error {
	if cl.InitState != db.InitInitialized {
		return conflict("not_initialized", "集群尚未完成部署和 ACL 初始化")
	}
	if cl.MaintenanceMode {
		return conflict("maintenance", "集群处于维护模式（%s），请先处理后再操作", cl.MaintenanceReason)
	}
	return nil
}

// CreateCluster registers a Consul cluster, its initial members, CA and gossip key.
func (s *Service) CreateCluster(ctx context.Context, actor audit.Actor, in CreateInput) (*db.Cluster, error) {
	if !reClusterName.MatchString(in.Name) {
		return nil, badRequest("集群名称需为 1～63 位字母、数字、点、下划线或连字符")
	}
	if in.Datacenter == "" {
		in.Datacenter = "dc1"
	}
	if !reDatacenter.MatchString(in.Datacenter) {
		return nil, badRequest("Datacenter 需为 1～63 位小写字母、数字、下划线或连字符")
	}
	if in.PublicAPIURL != "" {
		u, err := url.Parse(in.PublicAPIURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return nil, badRequest("外部 API 地址需为合法的 http(s) URL")
		}
	}
	for _, p := range []int{in.HTTPPort, in.HTTPSPort, in.GRPCPort, in.GRPCTLSPort, in.ServerPort, in.SerfLANPort, in.DNSPort} {
		if !validPort(p) {
			return nil, badRequest("端口号需在 1～65535 之间")
		}
	}
	st := Settings{
		HTTPPort:          in.HTTPPort,
		HTTPSPort:         in.HTTPSPort,
		GRPCPort:          in.GRPCPort,
		GRPCTLSPort:       in.GRPCTLSPort,
		ServerPort:        in.ServerPort,
		SerfLANPort:       in.SerfLANPort,
		DNSPort:           in.DNSPort,
		AllowInsecureHTTP: in.AllowInsecureHTTP,
		VerifyHTTPSClient: in.VerifyHTTPSClient,
		EnableConnect:     in.EnableConnect,
		DNSForwardEnabled: in.DNSForwardEnabled,
		DisableTelemetry:  in.DisableTelemetry,
		UI:                UISettings{Disabled: in.UIDisabled},
	}
	st.defaults()
	portSet := map[int]bool{
		st.ActiveAPIPort(!in.AllowInsecureHTTP): true,
		st.ServerPort:                           true,
		st.SerfLANPort:                          true,
		st.DNSPort:                              true,
	}
	if st.ConnectEnabled() {
		gp := st.ActiveGRPCPort(!in.AllowInsecureHTTP)
		if portSet[gp] {
			return nil, badRequest("Consul 端口不能重复")
		}
		portSet[gp] = true
	}
	if len(portSet) < 4 {
		return nil, badRequest("Consul API、Server RPC、Serf LAN 与 DNS 端口不能重复")
	}

	srvCount := 0
	for _, m := range in.Nodes {
		if !validRole(m.Role) {
			return nil, badRequest("Consul 节点角色需为 server 或 client")
		}
		if IsServer(m.Role) {
			srvCount++
		}
	}
	switch in.Mode {
	case "single":
		if len(in.Nodes) != 1 || srvCount != 1 {
			return nil, badRequest("单机模式需要且只能选择 1 台 Server 主机")
		}
	case "cluster":
		if srvCount < 3 {
			return nil, badRequest("集群模式至少需要 3 台 Server 主机（推荐 3 或 5 台）")
		}
	default:
		return nil, badRequest("mode 需为 single 或 cluster")
	}

	stJSON, _ := json.Marshal(st)
	now := s.DB.Now()
	c := &db.Cluster{
		ID:           db.NewID(),
		Name:         in.Name,
		Type:         "consul",
		Mode:         in.Mode,
		Region:       "global",
		Datacenter:   in.Datacenter,
		TLSEnabled:   !in.AllowInsecureHTTP,
		PublicAPIURL: strings.TrimRight(in.PublicAPIURL, "/"),
		InitState:    db.InitUninitialized,
		ConfigJSON:   string(stJSON),
		HealthStatus: "unknown",
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if c.TLSEnabled {
		caM, err := pki.NewCA("NomadDeck Consul CA "+in.Name, pki.CATTL, now)
		if err != nil {
			return nil, err
		}
		ca, err := pki.ParseCA(caM.CertPEM, caM.KeyPEM)
		if err != nil {
			return nil, err
		}
		c.CACertPEM = caM.CertPEM
		c.CAExpiresAt = caM.NotAfter
		if c.CAKeyEncrypted, err = s.Keys.EncryptString(caM.KeyPEM, db.ClusterCAKeyAAD(c.ID)); err != nil {
			return nil, err
		}
		if in.VerifyHTTPSClient {
			cn := "cli." + in.Datacenter + ".consul"
			cli, err := ca.Issue(pki.Request{CommonName: cn, Hosts: []string{cn, "localhost"}}, now)
			if err != nil {
				return nil, err
			}
			c.ClientCertPEM = cli.CertPEM
			c.ClientCertExpiresAt = cli.NotAfter
			if c.ClientKeyEncrypted, err = s.Keys.EncryptString(cli.KeyPEM, db.ClusterClientKeyAAD(c.ID)); err != nil {
				return nil, err
			}
		}
	}
	gkey, err := GenerateGossipKey()
	if err != nil {
		return nil, err
	}
	if c.GossipKeyEncrypted, err = s.Keys.EncryptString(gkey, db.ClusterGossipKeyAAD(c.ID)); err != nil {
		return nil, err
	}
	err = s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if err := db.InsertCluster(ctx, tx, c); err != nil {
			if errors.Is(err, db.ErrUnique) {
				return conflict("name_taken", "集群名称已存在")
			}
			return err
		}
		seen := map[string]bool{}
		for _, mi := range in.Nodes {
			if seen[mi.NodeID] {
				return badRequest("主机重复")
			}
			seen[mi.NodeID] = true
			if _, err := s.insertMember(ctx, tx, c, st, mi, now); err != nil {
				return err
			}
		}
		return s.Audit.Record(ctx, tx, audit.Event{
			Actor:        actor,
			Action:       "cluster.create",
			ResourceType: "cluster",
			ResourceID:   c.ID,
			ResourceName: c.Name,
			Summary: map[string]any{
				"type": "consul", "mode": in.Mode, "nodes": len(in.Nodes), "servers": srvCount,
				"tls": c.TLSEnabled, "datacenter": in.Datacenter, "connect": st.ConnectEnabled(),
				"dns_forward": st.DNSForward(),
			},
		})
	})
	if err != nil {
		return nil, err
	}
	return db.GetCluster(ctx, s.DB.Reader, c.ID)
}

func (s *Service) insertMember(ctx context.Context, tx *sql.Tx, c *db.Cluster, st Settings, mi MemberInput, now time.Time) (*db.ClusterNode, error) {
	n, err := db.GetNode(ctx, tx, mi.NodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, badRequest("主机 %s 不存在", mi.NodeID)
	}
	if err != nil {
		return nil, err
	}
	if !validRole(mi.Role) {
		return nil, badRequest("主机 %s 的角色需为 server 或 client", n.Name)
	}
	adv := strings.TrimSpace(mi.AdvertiseAddr)
	if adv == "" {
		adv = n.Host
	}
	if !validAddr(adv) {
		return nil, badRequest("主机 %s 的管理地址不合法", n.Name)
	}
	internal := strings.TrimSpace(mi.ClusterAddr)
	if internal != "" && !validAddr(internal) {
		return nil, badRequest("主机 %s 的集群通信地址不合法", n.Name)
	}
	apiPort := st.ActiveAPIPort(c.TLSEnabled)
	m := &db.ClusterNode{
		ID:            db.NewID(),
		ClusterID:     c.ID,
		ClusterType:   "consul",
		NodeID:        n.ID,
		Role:          mi.Role,
		AdvertiseAddr: adv,
		APIAddr:       APIAddr(adv, apiPort, c.TLSEnabled),
		InternalAddr:  internal,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	setMemberConfig(m, MemberConfig{NodeName: nodeName(n.Name)})
	if err := db.InsertClusterNode(ctx, tx, m); err != nil {
		if errors.Is(err, db.ErrUnique) {
			return nil, conflict("node_in_cluster", "主机 %s 已属于另一个 Consul 集群", n.Name)
		}
		return nil, err
	}
	return m, nil
}

// AddMembers adds hosts to an undeployed Consul cluster.
func (s *Service) AddMembers(ctx context.Context, actor audit.Actor, clusterID string, in []cluster.MemberInput) error {
	return s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		cl, err := s.loadCluster(ctx, tx, clusterID)
		if err != nil {
			return err
		}
		if cl.InitState != db.InitUninitialized {
			return conflict("cluster_initialized", "集群已部署，请使用扩容（Join）新增节点")
		}
		now := s.DB.Now()
		for _, raw := range in {
			if cl.Mode == "single" {
				return conflict("single_mode", "单机模式集群只能有一台主机")
			}
			mi := MemberInput{NodeID: raw.NodeID, AdvertiseAddr: raw.AdvertiseAddr, ClusterAddr: raw.ClusterAddr, Role: raw.Role}
			if _, err := s.insertMember(ctx, tx, cl.Cluster, cl.Settings, mi, now); err != nil {
				return err
			}
		}
		return s.Audit.Record(ctx, tx, audit.Event{
			Actor: actor, Action: "cluster.add_nodes", ResourceType: "cluster",
			ResourceID: cl.ID, ResourceName: cl.Name, Summary: map[string]any{"nodes": len(in)},
		})
	})
}

// DeleteUndeployed deletes a Consul cluster that has not been deployed yet.
func (s *Service) DeleteUndeployed(ctx context.Context, actor audit.Actor, clusterID string) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	if cl.InitState != db.InitUninitialized {
		return conflict("cluster_deployed", "集群已部署，请执行集群卸载")
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, m := range members {
		if m.InstallState == "installed" {
			return conflict("cluster_deployed", "集群已有已安装节点，请执行集群卸载")
		}
	}
	return s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		if err := db.DeleteCluster(ctx, tx, clusterID); err != nil {
			return err
		}
		return s.Audit.Record(ctx, tx, audit.Event{
			Actor: actor, Action: "cluster.delete", ResourceType: "cluster", ResourceID: clusterID, ResourceName: cl.Name,
		})
	})
}

// ---- Clients and Credentials ----

func (s *Service) clientCert(cl *Cluster) *ClientCert {
	if !cl.Settings.VerifyHTTPSClient || cl.ClientKeyEncrypted == "" {
		return nil
	}
	key, err := s.Keys.DecryptString(cl.ClientKeyEncrypted, db.ClusterClientKeyAAD(cl.ID))
	if err != nil {
		return nil
	}
	return &ClientCert{CertPEM: cl.ClientCertPEM, KeyPEM: key}
}

func (s *Service) client(cl *Cluster, m *db.ClusterNode, token string) (*Client, error) {
	tr, err := s.trCache.get(m.APIAddr, cl.CACertPEM, s.clientCert(cl))
	if err != nil {
		return nil, err
	}
	return newClientWithTransport(m.APIAddr, token, tr, s.apiTimeout()), nil
}

// AnonClient returns an unauthenticated Consul API client for one member.
func (s *Service) AnonClient(ctx context.Context, clusterID string, m *db.ClusterNode) (*Client, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	return s.client(cl, m, "")
}

func (s *Service) managementToken(cl *Cluster) (string, error) {
	if cl.AdminTokenEncrypted == "" {
		return "", conflict("no_admin_token", "集群尚无托管的 Management Token")
	}
	return s.Keys.DecryptString(cl.AdminTokenEncrypted, db.ClusterAdminTokenAAD(cl.ID))
}

// AdminClient returns an authenticated Consul client on a reachable server.
func (s *Service) AdminClient(ctx context.Context, clusterID string) (*Client, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	c, _, err := s.apiClient(ctx, cl, "")
	return c, err
}

// APIAddrForIntegration returns the remote Consul HTTP(S) address (host:port)
// for a Nomad cluster connecting remotely, and whether TLS is enabled.
func (s *Service) APIAddrForIntegration(ctx context.Context, clusterID string) (string, bool, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return "", false, err
	}
	if cl.PublicAPIURL != "" {
		if u, err := url.Parse(cl.PublicAPIURL); err == nil && u.Host != "" {
			return u.Host, cl.TLSEnabled, nil
		}
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return "", false, err
	}
	for _, m := range servers(members) {
		if m.InstallState == "installed" && m.APIAddr != "" {
			if u, err := url.Parse(m.APIAddr); err == nil && u.Host != "" {
				return u.Host, cl.TLSEnabled, nil
			}
		}
	}
	return "", cl.TLSEnabled, conflict("no_server", "Consul 集群没有可用的 Server 节点")
}

// RevealManagementToken decrypts and returns the cluster's Consul management token.
func (s *Service) RevealManagementToken(ctx context.Context, actor audit.Actor, clusterID string) (string, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return "", err
	}
	tok, err := s.managementToken(cl)
	if err != nil {
		return "", err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.management_token_reveal", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name,
	})
	return tok, nil
}

func (s *Service) apiClient(ctx context.Context, cl *Cluster, except string) (*Client, *db.ClusterNode, error) {
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return nil, nil, err
	}
	tok, err := s.managementToken(cl)
	if err != nil {
		return nil, nil, err
	}
	var last error
	for _, m := range servers(members) {
		if m.InstallState != "installed" || m.ID == except {
			continue
		}
		c, err := s.client(cl, m, tok)
		if err != nil {
			last = err
			continue
		}
		if leader, err := c.Leader(ctx); err == nil && leader != "" {
			return c, m, nil
		} else if err != nil {
			last = err
		}
	}
	return nil, nil, fmt.Errorf("没有可访问且已选出 Leader 的 Consul Server：%v", last)
}

// ---- Live Status ----

func (s *Service) StatusDetail(ctx context.Context, clusterID string) (*StatusReport, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	rep := &StatusReport{HealthStatus: "unknown", Members: []MemberStatus{}}
	if cl.InitState == db.InitUninitialized {
		for _, m := range members {
			rep.Members = append(rep.Members, MemberStatus{
				NodeID: m.NodeID, Name: m.NodeName, NodeName: memberConfig(m).NodeName,
				Role: m.Role, APIAddr: m.APIAddr, ClusterHost: m.ClusterHost(),
				ServiceStatus: m.ServiceStatus, RaftRole: "none", InstalledVersion: m.InstalledVersion,
			})
		}
		return rep, nil
	}

	api, _, apiErr := s.apiClient(ctx, cl, "")
	var leader string
	var raft []RaftServer
	var ap *AutopilotState
	var agentMembers []AgentMember
	var connectProvider string
	if apiErr != nil {
		rep.Error = apiErr.Error()
		rep.HealthReasons = append(rep.HealthReasons, "无法连接 Consul Server API："+apiErr.Error())
	} else {
		leader, _ = api.Leader(ctx)
		rep.Leader = leader
		raft, _ = api.RaftConfiguration(ctx)
		ap, _ = api.Autopilot(ctx)
		agentMembers, _ = api.AgentMembers(ctx)
		if roots, err := api.GetConnectCARoots(ctx); err == nil && len(roots.Roots) > 0 {
			connectProvider = "consul"
		}
		rep.ConnectCA = connectProvider
	}

	serfByName := map[string]int{}
	for _, am := range agentMembers {
		serfByName[am.Name] = am.Status
	}
	apByID := map[string]AutopilotServer{}
	if ap != nil {
		for _, sv := range ap.Servers {
			apByID[sv.ID] = sv
		}
	}

	tok, _ := s.managementToken(cl)
	now := s.DB.Now()
	allActive := true
	for _, m := range members {
		mc := memberConfig(m)
		ms := MemberStatus{
			NodeID: m.NodeID, Name: m.NodeName, NodeName: mc.NodeName, Role: m.Role,
			APIAddr: m.APIAddr, ClusterHost: m.ClusterHost(), InstalledVersion: m.InstalledVersion,
			ServiceStatus: "unknown", RaftRole: "none",
		}
		if c, err := s.client(cl, m, tok); err == nil {
			if self, err := c.AgentSelf(ctx); err == nil {
				ms.ServiceStatus = "active"
				if self.Config.Version != "" {
					ms.InstalledVersion = self.Config.Version
				}
			} else {
				ms.ServiceStatus = "down"
				allActive = false
				rep.HealthReasons = append(rep.HealthReasons, fmt.Sprintf("节点 %s（%s）Consul Agent 不可达：%v", m.NodeName, m.Role, err))
			}
		} else {
			ms.ServiceStatus = "down"
			allActive = false
		}
		if st, ok := serfByName[mc.NodeName]; ok {
			switch st {
			case 1:
				ms.SerfStatus = "alive"
			case 3:
				ms.SerfStatus = "left"
			case 4:
				ms.SerfStatus = "failed"
			default:
				ms.SerfStatus = strconv.Itoa(st)
			}
		}
		if IsServer(m.Role) && raft != nil {
			if sv, ok := raftServerOf(cl, m, raft); ok {
				ms.IsVoter = sv.Voter
				switch {
				case sv.Leader:
					ms.RaftRole = "leader"
				case sv.Voter:
					ms.RaftRole = "voter"
				default:
					ms.RaftRole = "non-voter"
				}
				if av, hasAP := apByID[sv.ID]; hasAP && !av.Healthy {
					rep.HealthReasons = append(rep.HealthReasons, fmt.Sprintf("Server %s Autopilot 健康异常（Serf=%s）", m.NodeName, av.SerfStatus))
				}
			}
		}
		if IsClient(m.Role) && ms.SerfStatus != "" && ms.SerfStatus != "alive" {
			rep.HealthReasons = append(rep.HealthReasons, fmt.Sprintf("Client %s Serf 状态异常（%s）", m.NodeName, ms.SerfStatus))
		}
		m.ServiceStatus, m.RaftRole, m.IsVoter, m.LastSyncedAt = ms.ServiceStatus, ms.RaftRole, ms.IsVoter, now
		_ = db.UpdateClusterNodeState(ctx, s.DB.Writer, m, now)
		rep.Members = append(rep.Members, ms)
	}

	if ap != nil {
		rep.Voters = len(ap.Voters)
		for _, sv := range ap.Servers {
			if sv.Voter && sv.Healthy {
				rep.HealthyVoters++
			}
		}
	}

	switch {
	case apiErr != nil || leader == "":
		rep.HealthStatus = "unreachable"
	case !allActive || (ap != nil && !ap.Healthy) || len(rep.HealthReasons) > 0:
		rep.HealthStatus = "degraded"
	default:
		rep.HealthStatus = "healthy"
	}
	if cl.InitState == db.InitInDoubt {
		rep.HealthStatus = "degraded"
		rep.HealthReasons = append(rep.HealthReasons, "ACL 初始化状态存疑（init_in_doubt），请执行状态核对或补录管理凭据")
	}
	_ = db.SetClusterHealth(ctx, s.DB.Writer, cl.ID, rep.HealthStatus, now)
	return rep, nil
}

// ---- Business Operations: Services / KV / ACL / Intentions ----

// ServiceSummary summarizes one Consul service across the catalog.
type ServiceSummary struct {
	Name        string   `json:"name"`
	Tags        []string `json:"tags"`
	Instances   int      `json:"instances"`
	Passing     int      `json:"passing"`
	Warning     int      `json:"warning"`
	Critical    int      `json:"critical"`
	ConnectKind string   `json:"connect_kind,omitempty"`
}

// ListServices aggregates catalog services with health check counts.
func (s *Service) ListServices(ctx context.Context, clusterID string) ([]ServiceSummary, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	cat, err := c.CatalogServices(ctx)
	if err != nil {
		return nil, err
	}
	checks, _ := c.HealthAny(ctx)
	type counts struct{ passing, warning, critical int }
	bySvc := map[string]*counts{}
	for _, ch := range checks {
		if ch.ServiceName == "" {
			continue
		}
		ct := bySvc[ch.ServiceName]
		if ct == nil {
			ct = &counts{}
			bySvc[ch.ServiceName] = ct
		}
		switch ch.Status {
		case "passing":
			ct.passing++
		case "warning":
			ct.warning++
		case "critical":
			ct.critical++
		}
	}
	names := make([]string, 0, len(cat))
	for name := range cat {
		names = append(names, name)
	}
	sort.Strings(names)
	out := make([]ServiceSummary, 0, len(names))
	for _, name := range names {
		tags := cat[name]
		if tags == nil {
			tags = []string{}
		}
		sum := ServiceSummary{Name: name, Tags: tags}
		if entries, err := c.HealthService(ctx, name); err == nil {
			sum.Instances = len(entries)
			for _, e := range entries {
				if e.Service.Kind != "" && sum.ConnectKind == "" {
					sum.ConnectKind = e.Service.Kind
				}
			}
		}
		if ct := bySvc[name]; ct != nil {
			sum.Passing, sum.Warning, sum.Critical = ct.passing, ct.warning, ct.critical
		}
		out = append(out, sum)
	}
	return out, nil
}

// GetServiceHealth returns detailed instances and checks for one service.
func (s *Service) GetServiceHealth(ctx context.Context, clusterID, name string) ([]ServiceHealthEntry, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.HealthService(ctx, name)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []ServiceHealthEntry{}
	}
	return out, nil
}

// KVListKeys lists keys/prefixes at one directory depth.
func (s *Service) KVListKeys(ctx context.Context, clusterID, prefix string) ([]string, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	keys, err := c.KVKeys(ctx, prefix)
	if err != nil {
		return nil, err
	}
	if keys == nil {
		keys = []string{}
	}
	return keys, nil
}

// KVGet reads one Consul KV entry.
func (s *Service) KVGet(ctx context.Context, clusterID, key string) (*KVEntry, error) {
	if strings.TrimSpace(key) == "" {
		return nil, badRequest("Key 不能为空")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	e, err := c.KVGet(ctx, key)
	if StatusOf(err) == 404 {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: "KV 键不存在"}
	}
	return e, err
}

// KVPut writes a Consul KV entry.
func (s *Service) KVPut(ctx context.Context, actor audit.Actor, clusterID, key, value string, flags uint64) error {
	key = strings.TrimLeft(strings.TrimSpace(key), "/")
	if key == "" || strings.HasSuffix(key, "/") {
		return badRequest("Key 不能为空且不能以 / 结尾")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if err := c.KVPut(ctx, key, []byte(value), flags); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.kv_put", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"key": key, "bytes": len(value)},
	})
}

// KVDelete deletes a Consul KV entry (or prefix if recurse=true).
func (s *Service) KVDelete(ctx context.Context, actor audit.Actor, clusterID, key string, recurse bool) error {
	key = strings.TrimLeft(strings.TrimSpace(key), "/")
	if key == "" {
		return badRequest("Key 不能为空")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if err := c.KVDelete(ctx, key, recurse); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.kv_delete", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"key": key, "recurse": recurse},
	})
}

// ListPolicies lists ACL policies.
func (s *Service) ListPolicies(ctx context.Context, clusterID string) ([]ACLPolicy, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.ListACLPolicies(ctx)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []ACLPolicy{}
	}
	return out, nil
}

// GetPolicy reads an ACL policy by name.
func (s *Service) GetPolicy(ctx context.Context, clusterID, name string) (*ACLPolicy, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	p, err := c.GetACLPolicyByName(ctx, name)
	if StatusOf(err) == 404 {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: "ACL Policy 不存在"}
	}
	return p, err
}

// PutPolicy creates or updates an ACL policy.
func (s *Service) PutPolicy(ctx context.Context, actor audit.Actor, clusterID string, p ACLPolicy) error {
	if strings.TrimSpace(p.Name) == "" {
		return badRequest("Policy 名称不能为空")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if _, err := c.PutACLPolicy(ctx, p); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.acl_policy_put", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"policy": p.Name},
	})
}

// DeletePolicy deletes an ACL policy by name.
func (s *Service) DeletePolicy(ctx context.Context, actor audit.Actor, clusterID, name string) error {
	if name == "global-management" || name == "builtin/global-read-only" {
		return badRequest("不允许删除内置策略 %s", name)
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if err := c.DeleteACLPolicyByName(ctx, name); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.acl_policy_delete", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"policy": name},
	})
}

// ListRoles lists ACL roles.
func (s *Service) ListRoles(ctx context.Context, clusterID string) ([]ACLRole, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.ListACLRoles(ctx)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []ACLRole{}
	}
	return out, nil
}

// PutRole creates or updates an ACL role.
func (s *Service) PutRole(ctx context.Context, actor audit.Actor, clusterID string, r ACLRole) (*ACLRole, error) {
	if strings.TrimSpace(r.Name) == "" {
		return nil, badRequest("Role 名称不能为空")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.PutACLRole(ctx, r)
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.acl_role_put", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"role": out.Name, "id": out.ID},
	})
	return out, nil
}

// DeleteRole deletes an ACL role by ID.
func (s *Service) DeleteRole(ctx context.Context, actor audit.Actor, clusterID, id string) error {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if err := c.DeleteACLRole(ctx, id); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.acl_role_delete", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"id": id},
	})
}

// ListTokens lists ACL tokens with SecretID redacted.
func (s *Service) ListTokens(ctx context.Context, clusterID string) ([]ACLToken, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.ListACLTokens(ctx)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []ACLToken{}
	}
	for i := range out {
		out[i].SecretID = ""
	}
	return out, nil
}

// CreateToken creates a new ACL token and returns it once (with SecretID).
func (s *Service) CreateToken(ctx context.Context, actor audit.Actor, clusterID string, in ACLToken) (*ACLToken, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.CreateACLToken(ctx, in)
	if err != nil {
		return nil, err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.acl_token_create", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"accessor": out.AccessorID, "description": out.Description},
	})
	return out, nil
}

// DeleteToken deletes an ACL token by AccessorID (refusing built-in anonymous token or current management token).
func (s *Service) DeleteToken(ctx context.Context, actor audit.Actor, clusterID, accessor string) error {
	if accessor == "00000000-0000-0000-0000-000000000002" {
		return badRequest("不允许删除内置 anonymous Token")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if self, err := c.ACLTokenSelf(ctx); err == nil && self.AccessorID == accessor {
		return badRequest("不允许删除控制面正在使用的 Management Token")
	}
	if err := c.DeleteACLToken(ctx, accessor); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.acl_token_delete", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"accessor": accessor},
	})
}

// ListIntentions lists Connect service intentions.
func (s *Service) ListIntentions(ctx context.Context, clusterID string) ([]Intention, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out, err := c.ListIntentions(ctx)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []Intention{}
	}
	return out, nil
}

// PutIntention creates or updates an exact Connect service intention.
func (s *Service) PutIntention(ctx context.Context, actor audit.Actor, clusterID string, in Intention) error {
	in.SourceName = strings.TrimSpace(in.SourceName)
	in.DestinationName = strings.TrimSpace(in.DestinationName)
	if in.SourceName == "" || in.DestinationName == "" {
		return badRequest("源服务和目标服务不能为空")
	}
	if in.Action != "allow" && in.Action != "deny" {
		return badRequest("动作需为 allow 或 deny")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if err := c.PutIntention(ctx, in); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.intention_put", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"source": in.SourceName, "destination": in.DestinationName, "action": in.Action},
	})
}

// DeleteIntention removes an exact Connect service intention.
func (s *Service) DeleteIntention(ctx context.Context, actor audit.Actor, clusterID, source, destination string) error {
	if strings.TrimSpace(source) == "" || strings.TrimSpace(destination) == "" {
		return badRequest("源服务和目标服务不能为空")
	}
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return err
	}
	if err := c.DeleteIntention(ctx, source, destination); err != nil {
		return err
	}
	return s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.intention_delete", ResourceType: "cluster", ResourceID: clusterID,
		Summary: map[string]any{"source": source, "destination": destination},
	})
}

// ConnectCARoots returns the cluster's Connect CA roots.
func (s *Service) ConnectCARoots(ctx context.Context, clusterID string) (*ConnectCARoots, error) {
	c, err := s.AdminClient(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	return c.GetConnectCARoots(ctx)
}

// UIAccess returns the native Consul UI URL and an audited short-lived or management token note.
func (s *Service) UIAccess(ctx context.Context, actor audit.Actor, clusterID string) (string, string, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return "", "", err
	}
	if cl.Settings.UI.Disabled {
		return "", "", conflict("ui_disabled", "Consul 原生 UI 未启用")
	}
	uiURL := cl.PublicAPIURL
	if uiURL == "" {
		members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
		if err != nil {
			return "", "", err
		}
		for _, m := range servers(members) {
			if m.InstallState == "installed" && m.APIAddr != "" {
				uiURL = m.APIAddr
				break
			}
		}
	}
	if uiURL == "" {
		return "", "", conflict("no_endpoint", "没有可用的 Consul UI 地址")
	}
	tok, err := s.managementToken(cl)
	if err != nil {
		return "", "", err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "consul.ui_access", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: cl.Name,
	})
	return strings.TrimRight(uiURL, "/") + "/ui/", tok, nil
}
