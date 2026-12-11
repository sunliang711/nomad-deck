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
