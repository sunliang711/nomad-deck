package consul

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

func newUUID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

// ErrBootstrappedElsewhere means ACL bootstrap was already executed outside NomadDeck.
var ErrBootstrappedElsewhere = errors.New("Consul ACL 已被其他方初始化")

const dnsPolicyName = "nomad-deck-dns"

const dnsPolicyRules = `# Managed by NomadDeck
node_prefix "" {
  policy = "read"
}
service_prefix "" {
  policy = "read"
}
query_prefix "" {
  policy = "read"
}
`

func agentPolicyName(nodeName string) string { return "nomad-deck-agent-" + nodeName }

func agentPolicyRules(nodeName string) string {
	return fmt.Sprintf(`# Managed by NomadDeck
node %q {
  policy = "write"
}
agent %q {
  policy = "write"
}
service_prefix "" {
  policy = "read"
}
`, nodeName, nodeName)
}

func (s *Service) prepareSecret(ctx context.Context, cl *Cluster) (string, error) {
	if cl.AdminTokenEncrypted != "" {
		if cl.InitState == db.InitUninitialized {
			if err := db.SetClusterInitState(ctx, s.DB.Writer, cl.ID, db.InitInDoubt, s.DB.Now()); err != nil {
				return "", err
			}
			cl.InitState = db.InitInDoubt
		}
		return s.managementToken(cl)
	}
	secret, err := newUUID()
	if err != nil {
		return "", err
	}
	enc, err := s.Keys.EncryptString(secret, db.ClusterAdminTokenAAD(cl.ID))
	if err != nil {
		return "", err
	}
	if err := db.SetClusterAdminToken(ctx, s.DB.Writer, cl.ID, enc, db.InitInDoubt, s.DB.Now()); err != nil {
		return "", err
	}
	cl.AdminTokenEncrypted, cl.InitState = enc, db.InitInDoubt
	return secret, nil
}

func (s *Service) bootstrapClient(ctx context.Context, cl *Cluster) (*Client, *db.ClusterNode, error) {
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return nil, nil, err
	}
	var last error
	for _, m := range servers(members) {
		c, err := s.client(cl, m, "")
		if err != nil {
			last = err
			continue
		}
		leader, err := c.Leader(ctx)
		if err == nil && leader != "" {
			return c, m, nil
		}
		if StatusOf(err) == http.StatusForbidden {
			return c, m, nil
		}
		if err != nil {
			last = err
		}
	}
	return nil, nil, fmt.Errorf("没有可访问的 Consul Server：%v", last)
}

func isAlreadyBootstrapped(err error) bool {
	if StatusOf(err) == http.StatusForbidden {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "already bootstrapped") || strings.Contains(msg, "bootstrap no longer allowed")
}

// bootstrap runs idempotent ACL bootstrap with a pre-persisted SecretID.
func (s *Service) bootstrap(ctx context.Context, cl *Cluster, log func(string, ...any)) error {
	secret, err := s.prepareSecret(ctx, cl)
	if err != nil {
		return err
	}
	log("Management Token Secret 已加密落库，集群置为 init_in_doubt")
	deadline := time.Now().Add(s.joinTimeout())
	for {
		c, _, cerr := s.bootstrapClient(ctx, cl)
		if cerr == nil {
			if _, berr := c.ACLBootstrap(ctx, secret); berr == nil {
				log("Consul ACL Bootstrap 调用成功")
			} else if isAlreadyBootstrapped(berr) {
				log("Bootstrap 返回已初始化，验证托管 Secret 是否生效")
			} else {
				log("Bootstrap 暂未就绪（%v），重试中", berr)
				goto retry
			}
			tok, terr := c.WithToken(secret).ACLTokenSelf(ctx)
			if terr == nil && tok != nil {
				for _, p := range tok.Policies {
					if p.Name == "global-management" {
						if err := db.SetClusterInitState(ctx, s.DB.Writer, cl.ID, db.InitInitialized, s.DB.Now()); err != nil {
							return err
						}
						cl.InitState = db.InitInitialized
						log("已确认 Management Token 有效（global-management），集群进入 initialized")
						return nil
					}
				}
			}
			if StatusOf(terr) == http.StatusForbidden || StatusOf(terr) == http.StatusUnauthorized {
				return ErrBootstrappedElsewhere
			}
		}
	retry:
		if time.Now().After(deadline) {
			return fmt.Errorf("Consul ACL Bootstrap 确认超时（集群保持 init_in_doubt）")
		}
		if err := sleep(ctx, s.poll()); err != nil {
			return err
		}
	}
}

func (s *Service) bootstrapStep(ctx context.Context, t *ops.Task, clusterID string) error {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	step, err := t.Step("执行 Consul ACL Bootstrap", "")
	if err != nil {
		return err
	}
	err = s.bootstrap(ctx, cl, step.Logf)
	step.Finish(err, nil)
	return err
}

// ensureDNSToken ensures the cluster-wide read-only DNS ACL token exists and returns its secret.
func (s *Service) ensureDNSToken(ctx context.Context, cl *Cluster, api *Client) (string, error) {
	if rec, err := db.GetConsulClusterSecret(ctx, s.DB.Reader, cl.ID); err == nil && rec.DNSTokenEncrypted != "" {
		if tok, err := s.Keys.DecryptString(rec.DNSTokenEncrypted, db.ConsulDNSTokenAAD(cl.ID)); err == nil && tok != "" {
			return tok, nil
		}
	}
	if _, err := api.PutACLPolicy(ctx, ACLPolicy{
		Name:        dnsPolicyName,
		Description: "NomadDeck managed read-only policy for Consul DNS",
		Rules:       dnsPolicyRules,
	}); err != nil {
		return "", fmt.Errorf("create DNS ACL policy: %w", err)
	}
	tok, err := api.CreateACLToken(ctx, ACLToken{
		Description: "NomadDeck Consul DNS token",
		Policies:    []ACLPolicyLink{{Name: dnsPolicyName}},
	})
	if err != nil {
		return "", fmt.Errorf("create DNS ACL token: %w", err)
	}
	enc, err := s.Keys.EncryptString(tok.SecretID, db.ConsulDNSTokenAAD(cl.ID))
	if err != nil {
		return "", err
	}
	if err := db.UpsertConsulClusterSecret(ctx, s.DB.Writer, &db.ConsulClusterSecret{
		ClusterID:         cl.ID,
		DNSTokenAccessor:  tok.AccessorID,
		DNSTokenEncrypted: enc,
		UpdatedAt:         s.DB.Now(),
	}); err != nil {
		return "", err
	}
	return tok.SecretID, nil
}

// ensureMemberToken ensures an ACL agent token exists for member m and returns its secret.
func (s *Service) ensureMemberToken(ctx context.Context, cl *Cluster, api *Client, m *db.ClusterNode) (string, error) {
	if rec, err := db.GetConsulNodeToken(ctx, s.DB.Reader, cl.ID, m.NodeID); err == nil && rec.TokenEncrypted != "" {
		if tok, err := s.Keys.DecryptString(rec.TokenEncrypted, db.ConsulNodeTokenAAD(cl.ID, m.NodeID)); err == nil && tok != "" {
			return tok, nil
		}
	}
	nodeName := memberConfig(m).NodeName
	pname := agentPolicyName(nodeName)
	if _, err := api.PutACLPolicy(ctx, ACLPolicy{
		Name:        pname,
		Description: "NomadDeck managed agent policy for " + nodeName,
		Rules:       agentPolicyRules(nodeName),
	}); err != nil {
		return "", fmt.Errorf("create agent policy for %s: %w", nodeName, err)
	}
	tok, err := api.CreateACLToken(ctx, ACLToken{
		Description: "NomadDeck Consul agent token (" + nodeName + ")",
		Policies:    []ACLPolicyLink{{Name: pname}},
	})
	if err != nil {
		return "", fmt.Errorf("create agent token for %s: %w", nodeName, err)
	}
	enc, err := s.Keys.EncryptString(tok.SecretID, db.ConsulNodeTokenAAD(cl.ID, m.NodeID))
	if err != nil {
		return "", err
	}
	if err := db.UpsertConsulNodeToken(ctx, s.DB.Writer, &db.ConsulNodeToken{
		ClusterID:      cl.ID,
		NodeID:         m.NodeID,
		AccessorID:     tok.AccessorID,
		TokenEncrypted: enc,
		UpdatedAt:      s.DB.Now(),
	}); err != nil {
		return "", err
	}
	return tok.SecretID, nil
}

func (s *Service) memberTokensMap(ctx context.Context, clusterID string) (string, map[string]string) {
	dnsTok := ""
	if rec, err := db.GetConsulClusterSecret(ctx, s.DB.Reader, clusterID); err == nil && rec.DNSTokenEncrypted != "" {
		dnsTok, _ = s.Keys.DecryptString(rec.DNSTokenEncrypted, db.ConsulDNSTokenAAD(clusterID))
	}
	out := map[string]string{}
	if rows, err := db.ListConsulNodeTokens(ctx, s.DB.Reader, clusterID); err == nil {
		for _, r := range rows {
			if tok, err := s.Keys.DecryptString(r.TokenEncrypted, db.ConsulNodeTokenAAD(clusterID, r.NodeID)); err == nil && tok != "" {
				out[r.NodeID] = tok
			}
		}
	}
	return dnsTok, out
}

func (s *Service) pushAgentTokens(ctx context.Context, cl *Cluster, m *db.ClusterNode, mgmtToken, agentToken, dnsToken string) error {
	c, err := s.client(cl, m, mgmtToken)
	if err != nil {
		return err
	}
	if agentToken != "" {
		if err := c.SetAgentToken(ctx, "agent", agentToken); err != nil {
			return fmt.Errorf("set agent token on %s: %w", m.NodeName, err)
		}
	}
	if dnsToken != "" {
		if err := c.SetAgentToken(ctx, "dns", dnsToken); err != nil {
			return fmt.Errorf("set dns token on %s: %w", m.NodeName, err)
		}
	}
	return nil
}

func (s *Service) revokeMemberToken(ctx context.Context, cl *Cluster, m *db.ClusterNode) {
	api, _, err := s.apiClient(ctx, cl, m.ID)
	if err == nil {
		if rec, err := db.GetConsulNodeToken(ctx, s.DB.Reader, cl.ID, m.NodeID); err == nil && rec.AccessorID != "" {
			_ = api.DeleteACLToken(ctx, rec.AccessorID)
		}
		_ = api.DeleteACLPolicyByName(ctx, agentPolicyName(memberConfig(m).NodeName))
	}
	_ = db.DeleteConsulNodeToken(ctx, s.DB.Writer, cl.ID, m.NodeID)
}

// SupplyCredentials records an externally created management token when ACL
// bootstrap left the cluster in init_in_doubt.
func (s *Service) SupplyCredentials(ctx context.Context, actor audit.Actor, clusterID, token string) error {
	token = strings.TrimSpace(token)
	if token == "" {
		return badRequest("Management Token 不能为空")
	}
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	var verified *ACLToken
	var lastErr error
	for _, m := range servers(members) {
		if m.InstallState != "installed" {
			continue
		}
		c, err := s.client(cl, m, token)
		if err != nil {
			lastErr = err
			continue
		}
		tok, err := c.ACLTokenSelf(ctx)
		if err != nil {
			lastErr = err
			continue
		}
		for _, p := range tok.Policies {
			if p.Name == "global-management" {
				verified = tok
				break
			}
		}
		if verified != nil {
			break
		}
		return badRequest("该 Token 不包含 global-management 策略")
	}
	if verified == nil {
		return conflict("verify_failed", "无法用提供的 Token 验证任意 Consul Server：%v", lastErr)
	}
	enc, err := s.Keys.EncryptString(token, db.ClusterAdminTokenAAD(cl.ID))
	if err != nil {
		return err
	}
	if err := db.SetClusterAdminToken(ctx, s.DB.Writer, cl.ID, enc, db.InitInitialized, s.DB.Now()); err != nil {
		return err
	}
	_ = s.Audit.Record(ctx, nil, audit.Event{
		Actor: actor, Action: "cluster.credentials_supply", ResourceType: "cluster",
		ResourceID: cl.ID, ResourceName: cl.Name, Summary: map[string]any{"accessor": verified.AccessorID},
	})
	return nil
}
