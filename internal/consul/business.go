package consul

import (
	"context"
	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"sort"
	"strings"
)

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
				switch instanceStatus(e.Checks) {
				case "passing":
					sum.Passing++
				case "warning":
					sum.Warning++
				default:
					sum.Critical++
				}
			}
		}
		out = append(out, sum)
	}
	return out, nil
}

// instanceStatus is the worst status among an instance's node and service
// checks; an instance without any check counts as passing.
func instanceStatus(checks []HealthCheck) string {
	status := "passing"
	for _, ch := range checks {
		switch ch.Status {
		case "critical":
			return "critical"
		case "warning":
			status = "warning"
		case "passing":
		default:
			return "critical"
		}
	}
	return status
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
