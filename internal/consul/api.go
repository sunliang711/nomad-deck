// Package consul drives Consul clusters: HTTP API client, HCL config
// generation, host .consul DNS forwarding, SSH deployment, idempotent ACL
// bootstrap and per-node token provisioning, Raft quorum gate, rolling
// lifecycle, Connect Intentions, KV/Services/ACL management, snapshots and Doctor.
package consul

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/pki"
)

// ClientCert is the optional mTLS client certificate for HTTPS connections.
type ClientCert struct {
	CertPEM string
	KeyPEM  string
}

// Client talks to one Consul node's HTTP(S) API.
type Client struct {
	Addr  string
	Token string
	HTTP  *http.Client
}

// NewClient builds a Consul HTTP API client trusting caBundle.
func NewClient(addr, caBundle, token string, cert *ClientCert, timeout time.Duration) (*Client, error) {
	tr, err := newConsulTransport(addr, caBundle, cert)
	if err != nil {
		return nil, err
	}
	return newClientWithTransport(addr, token, tr, timeout), nil
}

func newConsulTransport(addr, caBundle string, cert *ClientCert) (*http.Transport, error) {
	tr := &http.Transport{
		Proxy:               nil,
		TLSHandshakeTimeout: 10 * time.Second,
		MaxIdleConnsPerHost: 4,
		IdleConnTimeout:     30 * time.Second,
		ForceAttemptHTTP2:   true,
	}
	if strings.HasPrefix(addr, "https://") {
		pool, err := pki.Pool(caBundle)
		if err != nil {
			return nil, err
		}
		cfg := &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
		if cert != nil && cert.CertPEM != "" && cert.KeyPEM != "" {
			kp, err := tls.X509KeyPair([]byte(cert.CertPEM), []byte(cert.KeyPEM))
			if err != nil {
				return nil, fmt.Errorf("parse client certificate: %w", err)
			}
			cfg.Certificates = []tls.Certificate{kp}
		}
		tr.TLSClientConfig = cfg
	}
	return tr, nil
}

func newClientWithTransport(addr, token string, tr *http.Transport, timeout time.Duration) *Client {
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	return &Client{Addr: strings.TrimRight(addr, "/"), Token: token, HTTP: &http.Client{Transport: tr, Timeout: timeout}}
}

type transportCache struct {
	mu  sync.Mutex
	trs map[string]*http.Transport
}

func (c *transportCache) get(addr, caBundle string, cert *ClientCert) (*http.Transport, error) {
	prefix := "http"
	if strings.HasPrefix(addr, "https://") {
		prefix = "https"
	}
	certPEM, keyPEM := "", ""
	if cert != nil {
		certPEM, keyPEM = cert.CertPEM, cert.KeyPEM
	}
	sum := sha256.Sum256([]byte(prefix + "\x00" + caBundle + "\x00" + certPEM + "\x00" + keyPEM))
	key := hex.EncodeToString(sum[:])

	c.mu.Lock()
	if c.trs != nil {
		if tr := c.trs[key]; tr != nil {
			c.mu.Unlock()
			return tr, nil
		}
	}
	c.mu.Unlock()

	tr, err := newConsulTransport(addr, caBundle, cert)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	if c.trs == nil {
		c.trs = map[string]*http.Transport{}
	}
	if existing := c.trs[key]; existing != nil {
		c.mu.Unlock()
		tr.CloseIdleConnections()
		return existing, nil
	}
	for len(c.trs) >= 64 {
		for k, old := range c.trs {
			old.CloseIdleConnections()
			delete(c.trs, k)
			break
		}
	}
	c.trs[key] = tr
	c.mu.Unlock()
	return tr, nil
}

// WithToken returns a copy of Client using another ACL token.
func (c *Client) WithToken(token string) *Client {
	cp := *c
	cp.Token = token
	return &cp
}

// APIError is a non-2xx HTTP response from Consul.
type APIError struct {
	Status int
	Body   string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("consul: HTTP %d: %s", e.Status, e.Body)
}

// StatusOf returns the HTTP status of an APIError (0 otherwise).
func StatusOf(err error) int {
	var ae *APIError
	if errors.As(err, &ae) {
		return ae.Status
	}
	return 0
}

// Request performs a JSON API call against /v1/<path>.
func (c *Client) Request(ctx context.Context, method, path string, body, out any) error {
	var r io.Reader
	if body != nil {
		switch v := body.(type) {
		case io.Reader:
			r = v
		case []byte:
			r = bytes.NewReader(v)
		case string:
			r = strings.NewReader(v)
		default:
			b, err := json.Marshal(v)
			if err != nil {
				return err
			}
			r = bytes.NewReader(b)
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Addr+"/v1/"+strings.TrimLeft(path, "/"), r)
	if err != nil {
		return err
	}
	if c.Token != "" {
		req.Header.Set("X-Consul-Token", c.Token)
	}
	if body != nil {
		if _, ok := body.(io.Reader); !ok {
			req.Header.Set("Content-Type", "application/json")
		}
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &APIError{Status: resp.StatusCode, Body: strings.TrimSpace(string(raw))}
	}
	if out != nil && len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("decode %s: %w", path, err)
		}
	}
	return nil
}

// ---- Agent / Cluster / Raft / Autopilot ----

// AgentSelfInfo summarizes /v1/agent/self.
type AgentSelfInfo struct {
	Config struct {
		Datacenter     string `json:"Datacenter"`
		NodeName       string `json:"NodeName"`
		Server         bool   `json:"Server"`
		Version        string `json:"Version"`
		ConnectEnabled bool   `json:"ConnectEnabled"`
	} `json:"Config"`
	Member struct {
		Name   string            `json:"Name"`
		Addr   string            `json:"Addr"`
		Port   int               `json:"Port"`
		Status int               `json:"Status"`
		Tags   map[string]string `json:"Tags"`
	} `json:"Member"`
}

// AgentSelf returns the local Consul agent's self description.
func (c *Client) AgentSelf(ctx context.Context) (*AgentSelfInfo, error) {
	var out AgentSelfInfo
	if err := c.Request(ctx, http.MethodGet, "agent/self", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// AgentMember is one entry from /v1/agent/members.
type AgentMember struct {
	Name   string            `json:"Name"`
	Addr   string            `json:"Addr"`
	Port   int               `json:"Port"`
	Status int               `json:"Status"` // 1 = alive, 3 = left, 4 = failed
	Tags   map[string]string `json:"Tags"`
}

// AgentMembers lists Serf LAN cluster members.
func (c *Client) AgentMembers(ctx context.Context) ([]AgentMember, error) {
	var out []AgentMember
	return out, c.Request(ctx, http.MethodGet, "agent/members", nil, &out)
}

// SetAgentToken updates one of the agent's ACL tokens ("agent", "dns", "default", ...).
func (c *Client) SetAgentToken(ctx context.Context, kind, token string) error {
	return c.Request(ctx, http.MethodPut, "agent/token/"+url.PathEscape(kind), map[string]string{"Token": token}, nil)
}

// AgentReload instructs the agent to reload its configuration.
func (c *Client) AgentReload(ctx context.Context) error {
	return c.Request(ctx, http.MethodPut, "agent/reload", nil, nil)
}

// AgentLeave gracefully removes the local agent from the cluster.
func (c *Client) AgentLeave(ctx context.Context) error {
	return c.Request(ctx, http.MethodPut, "agent/leave", nil, nil)
}

// Leader returns the current Raft leader RPC address.
func (c *Client) Leader(ctx context.Context) (string, error) {
	var s string
	return s, c.Request(ctx, http.MethodGet, "status/leader", nil, &s)
}

// Peers returns the Raft peers list.
func (c *Client) Peers(ctx context.Context) ([]string, error) {
	var out []string
	return out, c.Request(ctx, http.MethodGet, "status/peers", nil, &out)
}

// RaftServer is one entry in /v1/operator/raft/configuration.
type RaftServer struct {
	ID      string `json:"ID"`
	Node    string `json:"Node"`
	Address string `json:"Address"`
	Leader  bool   `json:"Leader"`
	Voter   bool   `json:"Voter"`
}

// RaftConfiguration returns the current Raft configuration.
func (c *Client) RaftConfiguration(ctx context.Context) ([]RaftServer, error) {
	var out struct {
		Servers []RaftServer `json:"Servers"`
	}
	if err := c.Request(ctx, http.MethodGet, "operator/raft/configuration", nil, &out); err != nil {
		return nil, err
	}
	return out.Servers, nil
}

// RaftRemovePeer removes a server from the Raft peer set by RPC address.
func (c *Client) RaftRemovePeer(ctx context.Context, addr string) error {
	return c.Request(ctx, http.MethodDelete, "operator/raft/peer?address="+url.QueryEscape(addr), nil, nil)
}

// AutopilotServer is one server's entry in /v1/operator/autopilot/state.
// Unlike /operator/autopilot/health it has no Voter or Leader flags: the
// role is in Status (leader, voter, non-voter, staging) and voting
// membership in AutopilotState.Voters.
type AutopilotServer struct {
	ID          string `json:"ID"`
	Name        string `json:"Name"`
	Address     string `json:"Address"`
	NodeStatus  string `json:"NodeStatus"` // the server's Serf health check status
	Version     string `json:"Version"`
	Healthy     bool   `json:"Healthy"`
	Status      string `json:"Status"`
	LastIndex   uint64 `json:"LastIndex"`
	LastContact string `json:"LastContact"`
}

// AutopilotState is returned by /v1/operator/autopilot/state.
type AutopilotState struct {
	Healthy          bool                       `json:"Healthy"`
	FailureTolerance int                        `json:"FailureTolerance"`
	Leader           string                     `json:"Leader"`
	Voters           []string                   `json:"Voters"`
	Servers          map[string]AutopilotServer `json:"Servers"`
}

// HealthyVoters counts the voting servers Autopilot reports healthy.
func (a *AutopilotState) HealthyVoters() int {
	n := 0
	for _, id := range a.Voters {
		if sv, ok := a.Servers[id]; ok && sv.Healthy {
			n++
		}
	}
	return n
}

// Autopilot returns the Autopilot cluster health state.
func (c *Client) Autopilot(ctx context.Context) (*AutopilotState, error) {
	var out AutopilotState
	if err := c.Request(ctx, http.MethodGet, "operator/autopilot/state", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// KeyringResponse is one keyring summary returned by /v1/operator/keyring.
type KeyringResponse struct {
	WAN         bool           `json:"WAN"`
	Datacenter  string         `json:"Datacenter"`
	Keys        map[string]int `json:"Keys"`
	PrimaryKeys map[string]int `json:"PrimaryKeys"`
}

// KeyringList lists active Serf gossip keys across the cluster.
func (c *Client) KeyringList(ctx context.Context) ([]KeyringResponse, error) {
	var out []KeyringResponse
	return out, c.Request(ctx, http.MethodGet, "operator/keyring", nil, &out)
}

// KeyringInstall installs a new gossip key onto the keyring.
func (c *Client) KeyringInstall(ctx context.Context, key string) error {
	return c.Request(ctx, http.MethodPost, "operator/keyring", map[string]string{"Key": key}, nil)
}

// KeyringUse switches the primary gossip encryption key.
func (c *Client) KeyringUse(ctx context.Context, key string) error {
	return c.Request(ctx, http.MethodPut, "operator/keyring", map[string]string{"Key": key}, nil)
}

// KeyringRemove removes an old gossip key from the keyring.
func (c *Client) KeyringRemove(ctx context.Context, key string) error {
	return c.Request(ctx, http.MethodDelete, "operator/keyring", map[string]string{"Key": key}, nil)
}

// ---- ACL ----

// ACLPolicyLink links a policy to a token or role.
type ACLPolicyLink struct {
	ID   string `json:"ID,omitempty"`
	Name string `json:"Name,omitempty"`
}

// ACLRoleLink links a role to a token.
type ACLRoleLink struct {
	ID   string `json:"ID,omitempty"`
	Name string `json:"Name,omitempty"`
}

// ACLServiceIdentity scopes a token or role to a named service.
type ACLServiceIdentity struct {
	ServiceName string   `json:"ServiceName"`
	Datacenters []string `json:"Datacenters,omitempty"`
}

// ACLToken is a Consul ACL token.
type ACLToken struct {
	AccessorID        string               `json:"AccessorID,omitempty"`
	SecretID          string               `json:"SecretID,omitempty"`
	Description       string               `json:"Description,omitempty"`
	Policies          []ACLPolicyLink      `json:"Policies,omitempty"`
	Roles             []ACLRoleLink        `json:"Roles,omitempty"`
	ServiceIdentities []ACLServiceIdentity `json:"ServiceIdentities,omitempty"`
	Local             bool                 `json:"Local,omitempty"`
	ExpirationTime    string               `json:"ExpirationTime,omitempty"`
	CreateTime        string               `json:"CreateTime,omitempty"`
	AuthMethod        string               `json:"AuthMethod,omitempty"`
}

// ACLBootstrap performs one-time ACL bootstrap with an optional pre-chosen secret.
func (c *Client) ACLBootstrap(ctx context.Context, secret string) (*ACLToken, error) {
	var body any
	if secret != "" {
		body = map[string]string{"BootstrapSecret": secret}
	}
	var out ACLToken
	if err := c.Request(ctx, http.MethodPut, "acl/bootstrap", body, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ACLTokenSelf returns metadata for the client's own token.
func (c *Client) ACLTokenSelf(ctx context.Context) (*ACLToken, error) {
	var out ACLToken
	if err := c.Request(ctx, http.MethodGet, "acl/token/self", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ListACLTokens lists all ACL tokens (SecretID redacted by listing endpoint? Wait: Consul returns SecretID when using management token, we redact in views).
func (c *Client) ListACLTokens(ctx context.Context) ([]ACLToken, error) {
	var out []ACLToken
	return out, c.Request(ctx, http.MethodGet, "acl/tokens", nil, &out)
}

// CreateACLToken creates a new ACL token.
func (c *Client) CreateACLToken(ctx context.Context, in ACLToken) (*ACLToken, error) {
	var out ACLToken
	if err := c.Request(ctx, http.MethodPut, "acl/token", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteACLToken deletes an ACL token by AccessorID.
func (c *Client) DeleteACLToken(ctx context.Context, accessorID string) error {
	return c.Request(ctx, http.MethodDelete, "acl/token/"+url.PathEscape(accessorID), nil, nil)
}

// ACLPolicy is a Consul ACL policy.
type ACLPolicy struct {
	ID          string   `json:"ID,omitempty"`
	Name        string   `json:"Name"`
	Description string   `json:"Description,omitempty"`
	Rules       string   `json:"Rules,omitempty"`
	Datacenters []string `json:"Datacenters,omitempty"`
}

// ListACLPolicies lists all ACL policies.
func (c *Client) ListACLPolicies(ctx context.Context) ([]ACLPolicy, error) {
	var out []ACLPolicy
	return out, c.Request(ctx, http.MethodGet, "acl/policies", nil, &out)
}

// GetACLPolicyByName reads an ACL policy by name.
func (c *Client) GetACLPolicyByName(ctx context.Context, name string) (*ACLPolicy, error) {
	var out ACLPolicy
	if err := c.Request(ctx, http.MethodGet, "acl/policy/name/"+url.PathEscape(name), nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// PutACLPolicy creates or updates an ACL policy by name.
func (c *Client) PutACLPolicy(ctx context.Context, p ACLPolicy) (*ACLPolicy, error) {
	var out ACLPolicy
	existing, err := c.GetACLPolicyByName(ctx, p.Name)
	if err == nil && existing != nil && existing.ID != "" {
		p.ID = existing.ID
		if err := c.Request(ctx, http.MethodPut, "acl/policy/"+url.PathEscape(existing.ID), p, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	if err := c.Request(ctx, http.MethodPut, "acl/policy", p, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteACLPolicyByName deletes a named ACL policy.
func (c *Client) DeleteACLPolicyByName(ctx context.Context, name string) error {
	existing, err := c.GetACLPolicyByName(ctx, name)
	if err != nil {
		if StatusOf(err) == http.StatusNotFound {
			return nil
		}
		return err
	}
	return c.Request(ctx, http.MethodDelete, "acl/policy/"+url.PathEscape(existing.ID), nil, nil)
}

// ACLRole is a Consul ACL role.
type ACLRole struct {
	ID                string               `json:"ID,omitempty"`
	Name              string               `json:"Name"`
	Description       string               `json:"Description,omitempty"`
	Policies          []ACLPolicyLink      `json:"Policies,omitempty"`
	ServiceIdentities []ACLServiceIdentity `json:"ServiceIdentities,omitempty"`
}

// ListACLRoles lists all ACL roles.
func (c *Client) ListACLRoles(ctx context.Context) ([]ACLRole, error) {
	var out []ACLRole
	return out, c.Request(ctx, http.MethodGet, "acl/roles", nil, &out)
}

// GetACLRoleByName reads an ACL role by name.
func (c *Client) GetACLRoleByName(ctx context.Context, name string) (*ACLRole, error) {
	var out ACLRole
	if err := c.Request(ctx, http.MethodGet, "acl/role/name/"+url.PathEscape(name), nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// PutACLRole creates or updates an ACL role by name (or ID when r.ID is set).
func (c *Client) PutACLRole(ctx context.Context, r ACLRole) (*ACLRole, error) {
	var out ACLRole
	if r.ID == "" {
		if existing, err := c.GetACLRoleByName(ctx, r.Name); err == nil && existing != nil && existing.ID != "" {
			r.ID = existing.ID
		}
	}
	if r.ID != "" {
		if err := c.Request(ctx, http.MethodPut, "acl/role/"+url.PathEscape(r.ID), r, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	if err := c.Request(ctx, http.MethodPut, "acl/role", r, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteACLRole deletes an ACL role by ID.
func (c *Client) DeleteACLRole(ctx context.Context, id string) error {
	return c.Request(ctx, http.MethodDelete, "acl/role/"+url.PathEscape(id), nil, nil)
}

// DeleteACLRoleByName deletes an ACL role by name if it exists.
func (c *Client) DeleteACLRoleByName(ctx context.Context, name string) error {
	existing, err := c.GetACLRoleByName(ctx, name)
	if err != nil {
		if StatusOf(err) == http.StatusNotFound {
			return nil
		}
		return err
	}
	return c.DeleteACLRole(ctx, existing.ID)
}

// AuthMethod is a Consul ACL auth method (e.g. jwt).
type AuthMethod struct {
	Name        string         `json:"Name"`
	Type        string         `json:"Type"`
	Description string         `json:"Description,omitempty"`
	Config      map[string]any `json:"Config"`
}

// ListAuthMethods lists ACL auth methods.
func (c *Client) ListAuthMethods(ctx context.Context) ([]AuthMethod, error) {
	var out []AuthMethod
	return out, c.Request(ctx, http.MethodGet, "acl/auth-methods", nil, &out)
}

// GetAuthMethod reads one ACL auth method.
func (c *Client) GetAuthMethod(ctx context.Context, name string) (*AuthMethod, error) {
	var out AuthMethod
	if err := c.Request(ctx, http.MethodGet, "acl/auth-method/"+url.PathEscape(name), nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// PutAuthMethod creates or updates an ACL auth method.
func (c *Client) PutAuthMethod(ctx context.Context, m AuthMethod) (*AuthMethod, error) {
	var out AuthMethod
	if err := c.Request(ctx, http.MethodPut, "acl/auth-method/"+url.PathEscape(m.Name), m, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteAuthMethod deletes an ACL auth method.
func (c *Client) DeleteAuthMethod(ctx context.Context, name string) error {
	err := c.Request(ctx, http.MethodDelete, "acl/auth-method/"+url.PathEscape(name), nil, nil)
	if StatusOf(err) == http.StatusNotFound {
		return nil
	}
	return err
}

// BindingRule maps auth method claims to a Consul role or service identity.
type BindingRule struct {
	ID          string `json:"ID,omitempty"`
	Description string `json:"Description,omitempty"`
	AuthMethod  string `json:"AuthMethod"`
	Selector    string `json:"Selector,omitempty"`
	BindType    string `json:"BindType"`
	BindName    string `json:"BindName"`
}

// ListBindingRules lists binding rules for an auth method.
func (c *Client) ListBindingRules(ctx context.Context, authMethod string) ([]BindingRule, error) {
	q := ""
	if authMethod != "" {
		q = "?authmethod=" + url.QueryEscape(authMethod)
	}
	var out []BindingRule
	return out, c.Request(ctx, http.MethodGet, "acl/binding-rules"+q, nil, &out)
}

// PutBindingRule creates or updates a binding rule.
func (c *Client) PutBindingRule(ctx context.Context, r BindingRule) (*BindingRule, error) {
	var out BindingRule
	path := "acl/binding-rule"
	if r.ID != "" {
		path += "/" + url.PathEscape(r.ID)
	}
	if err := c.Request(ctx, http.MethodPut, path, r, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteBindingRule deletes a binding rule by ID.
func (c *Client) DeleteBindingRule(ctx context.Context, id string) error {
	err := c.Request(ctx, http.MethodDelete, "acl/binding-rule/"+url.PathEscape(id), nil, nil)
	if StatusOf(err) == http.StatusNotFound {
		return nil
	}
	return err
}

// ACLLogin exchanges a bearer JWT for a Consul ACL token via an auth method.
func (c *Client) ACLLogin(ctx context.Context, authMethod, bearerToken string) (*ACLToken, error) {
	var out ACLToken
	err := c.Request(ctx, http.MethodPost, "acl/login", map[string]string{
		"AuthMethod":  authMethod,
		"BearerToken": bearerToken,
	}, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// ACLLogout destroys the token returned by ACLLogin.
func (c *Client) ACLLogout(ctx context.Context, secretID string) error {
	return c.WithToken(secretID).Request(ctx, http.MethodPost, "acl/logout", nil, nil)
}

// ---- Catalog / Health ----

// CatalogServices lists service names mapped to their tags.
func (c *Client) CatalogServices(ctx context.Context) (map[string][]string, error) {
	var out map[string][]string
	return out, c.Request(ctx, http.MethodGet, "catalog/services", nil, &out)
}

// ServiceHealthEntry is one instance from /v1/health/service/{name}.
type ServiceHealthEntry struct {
	Node struct {
		ID         string `json:"ID"`
		Node       string `json:"Node"`
		Address    string `json:"Address"`
		Datacenter string `json:"Datacenter"`
	} `json:"Node"`
	Service struct {
		ID      string            `json:"ID"`
		Service string            `json:"Service"`
		Tags    []string          `json:"Tags"`
		Address string            `json:"Address"`
		Port    int               `json:"Port"`
		Kind    string            `json:"Kind"`
		Meta    map[string]string `json:"Meta"`
	} `json:"Service"`
	Checks []HealthCheck `json:"Checks"`
}

// HealthCheck is one Consul check result.
type HealthCheck struct {
	Node        string `json:"Node"`
	CheckID     string `json:"CheckID"`
	Name        string `json:"Name"`
	Status      string `json:"Status"` // passing | warning | critical
	Output      string `json:"Output"`
	ServiceID   string `json:"ServiceID"`
	ServiceName string `json:"ServiceName"`
}

// HealthService returns instances and health checks for one service.
func (c *Client) HealthService(ctx context.Context, name string) ([]ServiceHealthEntry, error) {
	var out []ServiceHealthEntry
	return out, c.Request(ctx, http.MethodGet, "health/service/"+url.PathEscape(name), nil, &out)
}

// ---- KV ----

// KVEntry is one Consul KV item.
type KVEntry struct {
	Key         string `json:"Key"`
	Value       string `json:"Value"` // decoded UTF-8 string in API views, base64 from raw Consul JSON
	Flags       uint64 `json:"Flags"`
	CreateIndex uint64 `json:"CreateIndex"`
	ModifyIndex uint64 `json:"ModifyIndex"`
}

type rawKVEntry struct {
	Key         string `json:"Key"`
	Value       string `json:"Value"`
	Flags       uint64 `json:"Flags"`
	CreateIndex uint64 `json:"CreateIndex"`
	ModifyIndex uint64 `json:"ModifyIndex"`
}

func encodeKVPath(key string) string {
	parts := strings.Split(strings.TrimLeft(key, "/"), "/")
	for i := range parts {
		parts[i] = url.PathEscape(parts[i])
	}
	return strings.Join(parts, "/")
}

// KVKeys lists keys or folder prefixes under prefix using "/" separator.
func (c *Client) KVKeys(ctx context.Context, prefix string) ([]string, error) {
	path := "kv/" + encodeKVPath(prefix) + "?keys&separator=/"
	if strings.TrimLeft(prefix, "/") == "" {
		path = "kv/?keys&separator=/"
	}
	var out []string
	err := c.Request(ctx, http.MethodGet, path, nil, &out)
	if StatusOf(err) == http.StatusNotFound {
		return []string{}, nil
	}
	return out, err
}

// KVListRecursive lists all KV entries under prefix (decoded from base64).
func (c *Client) KVListRecursive(ctx context.Context, prefix string) ([]KVEntry, error) {
	path := "kv/" + encodeKVPath(prefix) + "?recurse"
	if strings.TrimLeft(prefix, "/") == "" {
		path = "kv/?recurse"
	}
	var raw []rawKVEntry
	err := c.Request(ctx, http.MethodGet, path, nil, &raw)
	if StatusOf(err) == http.StatusNotFound {
		return []KVEntry{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := make([]KVEntry, 0, len(raw))
	for _, r := range raw {
		val := ""
		if r.Value != "" {
			b, decErr := base64.StdEncoding.DecodeString(r.Value)
			if decErr == nil {
				val = string(b)
			} else {
				val = r.Value
			}
		}
		out = append(out, KVEntry{Key: r.Key, Value: val, Flags: r.Flags, CreateIndex: r.CreateIndex, ModifyIndex: r.ModifyIndex})
	}
	return out, nil
}

// KVGet fetches a single KV entry.
func (c *Client) KVGet(ctx context.Context, key string) (*KVEntry, error) {
	var raw []rawKVEntry
	if err := c.Request(ctx, http.MethodGet, "kv/"+encodeKVPath(key), nil, &raw); err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return nil, &APIError{Status: http.StatusNotFound, Body: "not found"}
	}
	r := raw[0]
	val := ""
	if r.Value != "" {
		b, err := base64.StdEncoding.DecodeString(r.Value)
		if err != nil {
			val = r.Value
		} else {
			val = string(b)
		}
	}
	return &KVEntry{Key: r.Key, Value: val, Flags: r.Flags, CreateIndex: r.CreateIndex, ModifyIndex: r.ModifyIndex}, nil
}

// KVPut writes a KV entry value.
func (c *Client) KVPut(ctx context.Context, key string, value []byte, flags uint64) error {
	path := "kv/" + encodeKVPath(key)
	if flags > 0 {
		path += fmt.Sprintf("?flags=%d", flags)
	}
	return c.Request(ctx, http.MethodPut, path, bytes.NewReader(value), nil)
}

// KVDelete deletes a KV key (optionally recursively).
func (c *Client) KVDelete(ctx context.Context, key string, recurse bool) error {
	path := "kv/" + encodeKVPath(key)
	if recurse {
		path += "?recurse"
	}
	return c.Request(ctx, http.MethodDelete, path, nil, nil)
}

// ---- Connect Intentions & CA ----

// Intention is a Consul Connect service intention.
type Intention struct {
	ID              string `json:"ID,omitempty"`
	SourceName      string `json:"SourceName"`
	SourceNS        string `json:"SourceNS,omitempty"`
	DestinationName string `json:"DestinationName"`
	DestinationNS   string `json:"DestinationNS,omitempty"`
	SourceType      string `json:"SourceType,omitempty"`
	Action          string `json:"Action"` // allow | deny
	Description     string `json:"Description,omitempty"`
	CreatedAt       string `json:"CreatedAt,omitempty"`
	UpdatedAt       string `json:"UpdatedAt,omitempty"`
}

// ListIntentions returns all Connect service intentions.
func (c *Client) ListIntentions(ctx context.Context) ([]Intention, error) {
	var out []Intention
	return out, c.Request(ctx, http.MethodGet, "connect/intentions", nil, &out)
}

// PutIntention creates or updates an exact source -> destination Connect intention.
func (c *Client) PutIntention(ctx context.Context, in Intention) error {
	if in.SourceType == "" {
		in.SourceType = "consul"
	}
	q := url.Values{}
	q.Set("source", in.SourceName)
	q.Set("destination", in.DestinationName)
	return c.Request(ctx, http.MethodPut, "connect/intentions/exact?"+q.Encode(), map[string]any{
		"SourceType":  in.SourceType,
		"Action":      in.Action,
		"Description": in.Description,
	}, nil)
}

// DeleteIntention deletes an exact source -> destination Connect intention.
func (c *Client) DeleteIntention(ctx context.Context, source, destination string) error {
	q := url.Values{}
	q.Set("source", source)
	q.Set("destination", destination)
	err := c.Request(ctx, http.MethodDelete, "connect/intentions/exact?"+q.Encode(), nil, nil)
	if StatusOf(err) == http.StatusNotFound {
		return nil
	}
	return err
}

// ConnectCARoot is one root certificate returned by /v1/connect/ca/roots.
type ConnectCARoot struct {
	ID          string `json:"ID"`
	Name        string `json:"Name"`
	Active      bool   `json:"Active"`
	NotBefore   string `json:"NotBefore"`
	NotAfter    string `json:"NotAfter"`
	RootCertPEM string `json:"RootCert"`
}

// ConnectCARoots returns the active Connect CA configuration and roots.
type ConnectCARoots struct {
	ActiveRootID string          `json:"ActiveRootID"`
	TrustDomain  string          `json:"TrustDomain"`
	Roots        []ConnectCARoot `json:"Roots"`
}

// GetConnectCARoots queries /v1/connect/ca/roots.
func (c *Client) GetConnectCARoots(ctx context.Context) (*ConnectCARoots, error) {
	var out ConnectCARoots
	if err := c.Request(ctx, http.MethodGet, "connect/ca/roots", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ---- Raft Snapshots ----

// SnapshotSave streams a Consul Raft snapshot from /v1/snapshot to w.
func (c *Client) SnapshotSave(ctx context.Context, w io.Writer) (int64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.Addr+"/v1/snapshot", nil)
	if err != nil {
		return 0, err
	}
	if c.Token != "" {
		req.Header.Set("X-Consul-Token", c.Token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return 0, &APIError{Status: resp.StatusCode, Body: strings.TrimSpace(string(raw))}
	}
	return io.Copy(w, resp.Body)
}

// SnapshotRestore uploads a Consul Raft snapshot to /v1/snapshot.
func (c *Client) SnapshotRestore(ctx context.Context, r io.Reader) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, c.Addr+"/v1/snapshot", r)
	if err != nil {
		return err
	}
	if c.Token != "" {
		req.Header.Set("X-Consul-Token", c.Token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return &APIError{Status: resp.StatusCode, Body: strings.TrimSpace(string(raw))}
	}
	return nil
}
