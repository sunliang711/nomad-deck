package firewall

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"strings"
	"sync"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/sshx"
)

// RemoteRunner executes a shell script as root on node n. Overridable in tests.
type RemoteRunner func(ctx context.Context, n *db.Node, script string) (stdout, stderr string, err error)

// Service manages host firewall policies, custom-firewall detection, control-plane
// DNS resolution, and SSH rule synchronization.
type Service struct {
	DB               *db.DB
	Hosts            *hosts.Service
	Audit            *audit.Recorder
	Log              *slog.Logger
	Resolver         Resolver
	Runner           RemoteRunner
	ControlPlanePort int
	// IsControlPlaneHost overrides control-plane co-location detection in tests.
	IsControlPlaneHost func(*db.Node) bool

	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

func (s *Service) isControlPlaneNode(n *db.Node) bool {
	if n == nil {
		return false
	}
	if s.IsControlPlaneHost != nil {
		return s.IsControlPlaneHost(n)
	}
	if s.Hosts != nil {
		return s.Hosts.IsControlPlaneHost(n)
	}
	return false
}

func (s *Service) defaultRecordForNode(n *db.Node) *db.NodeFirewall {
	rec := db.DefaultNodeFirewall(n.ID)
	sshPort := n.SSHPort
	if sshPort <= 0 {
		sshPort = 22
	}
	rules := []Rule{
		{
			ID:      "default-ssh",
			Chain:   ChainInput,
			Src:     "",
			Proto:   "tcp",
			Dport:   fmt.Sprintf("%d", sshPort),
			Family:  FamilyBoth,
			Comment: "主机 SSH 端口（可按需补充来源 IP/域名）",
			Enabled: true,
		},
	}
	if s.isControlPlaneNode(n) && s.ControlPlanePort > 0 && s.ControlPlanePort != sshPort {
		rules = append(rules, Rule{
			ID:      "default-control-plane",
			Chain:   ChainInput,
			Src:     "",
			Proto:   "tcp",
			Dport:   fmt.Sprintf("%d", s.ControlPlanePort),
			Family:  FamilyBoth,
			Comment: "NomadDeck 控制面端口（可按需补充来源 IP/域名）",
			Enabled: true,
		})
	}
	rec.RulesJSON = mustMarshalJSON(rules, "[]")
	return rec
}

func (s *Service) nodeLock(nodeID string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.locks == nil {
		s.locks = map[string]*sync.Mutex{}
	}
	m := s.locks[nodeID]
	if m == nil {
		m = &sync.Mutex{}
		s.locks[nodeID] = m
	}
	return m
}

func (s *Service) runRemote(ctx context.Context, n *db.Node, script string) (string, string, error) {
	if s.Runner != nil {
		return s.Runner(ctx, n, script)
	}
	if s.Hosts == nil {
		return "", "", errors.New("主机 SSH 服务未初始化")
	}
	rctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	c, err := s.Hosts.Connect(rctx, n)
	if err != nil {
		return "", "", &auth.Error{Status: 502, Code: "ssh_failed", Message: "SSH 连接主机失败：" + err.Error()}
	}
	res, err := c.Run(rctx, script, sshx.RunOptions{Sudo: true})
	var stdout, stderr string
	if res != nil {
		stdout = string(res.Stdout)
		stderr = string(res.Stderr)
	}
	if err != nil {
		detail := strings.TrimSpace(stderr)
		if detail == "" {
			detail = strings.TrimSpace(stdout)
		}
		if detail != "" {
			return stdout, stderr, fmt.Errorf("%w: %s", err, detail)
		}
		return stdout, stderr, err
	}
	return stdout, stderr, nil
}

func (s *Service) loadNodeAndRecord(ctx context.Context, nodeID string) (*db.Node, *db.NodeFirewall, error) {
	n, err := db.GetNode(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, nil, &auth.Error{Status: 404, Code: "not_found", Message: "主机节点不存在"}
	}
	if err != nil {
		return nil, nil, err
	}
	rec, err := db.GetNodeFirewall(ctx, s.DB.Reader, nodeID)
	if errors.Is(err, db.ErrNotFound) {
		rec = s.defaultRecordForNode(n)
	} else if err != nil {
		return nil, nil, err
	}
	return n, rec, nil
}

func (s *Service) effectiveTimezone(ctx context.Context, cfg Config) string {
	if tz := strings.TrimSpace(cfg.Timezone); tz != "" {
		return tz
	}
	if s != nil && s.DB != nil && s.DB.Reader != nil {
		var tz string
		if db.GetSettingJSON(ctx, s.DB.Reader, "cron.timezone", &tz) == nil {
			if t := strings.TrimSpace(tz); t != "" {
				return t
			}
		}
	}
	return "UTC"
}

// Get returns the stored firewall configuration and sync status for nodeID.
func (s *Service) Get(ctx context.Context, nodeID, webClientIP string) (*FirewallView, error) {
	n, rec, err := s.loadNodeAndRecord(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	return s.viewForNode(ctx, n, rec, nil, webClientIP), nil
}

// Inspect connects to the host over SSH, detects available backends, custom
// firewall conflicts (excluding Docker rules), current runtime state, and SSH source IP.
func (s *Service) Inspect(ctx context.Context, actor audit.Actor, nodeID string) (*FirewallView, error) {
	lock := s.nodeLock(nodeID)
	lock.Lock()
	defer lock.Unlock()

	n, rec, err := s.loadNodeAndRecord(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	inspect, err := s.inspectRemote(ctx, n)
	if err != nil {
		return nil, err
	}
	rememberSSHClientIP(rec, inspect)

	// Persist detected conflicts so the status stays visible on reload.
	rec.UpdatedAt = s.DB.Now()
	if inspect.CustomDetected {
		rec.ConflictDetailsJSON = mustMarshalJSON(inspect.Conflicts, "[]")
		rec.LastStatus = StatusBlocked
		rec.LastError = formatConflictError(inspect.Conflicts)
	} else {
		rec.ConflictDetailsJSON = "[]"
		if rec.LastStatus == StatusBlocked {
			if rec.Enabled() && inspect.RuntimeBackend != "" {
				rec.LastStatus = StatusActive
			} else if !rec.Enabled() {
				rec.LastStatus = StatusDisabled
			}
			rec.LastError = ""
		}
		if inspect.RuntimeBackend != "" {
			rec.ActiveBackend = inspect.RuntimeBackend
		} else if !rec.Enabled() {
			rec.ActiveBackend = ""
		}
	}
	if err := db.UpsertNodeFirewall(ctx, s.DB.Writer, rec); err != nil {
		return nil, err
	}

	if s.Audit != nil && actor.Name != "" {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "node.firewall_inspect",
			ResourceType: "node",
			ResourceID:   n.ID,
			ResourceName: n.Name,
			Summary: map[string]any{
				"custom_detected": inspect.CustomDetected,
				"docker_only":     inspect.DockerOnly,
				"runtime_backend": inspect.RuntimeBackend,
				"conflicts_count": len(inspect.Conflicts),
			},
		})
	}
	return s.viewForNode(ctx, n, rec, inspect, actor.ClientIP), nil
}

// Preview resolves rules and renders the nftables/iptables output without touching the host.
func (s *Service) Preview(ctx context.Context, nodeID string, cfg Config, sshClientIP string, sshPort int, backendHint, webClientIP string, containerHint ...*InspectResult) (*PreviewResult, error) {
	n, rec, err := s.loadNodeAndRecord(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if cfg.ForwardAllowContainerOutbound == nil {
		cfg.ForwardAllowContainerOutbound = BoolPtr(rec.ForwardAllowContainerOutbound)
	}
	if cfg.ForwardAllowSameBridge == nil {
		cfg.ForwardAllowSameBridge = BoolPtr(rec.ForwardAllowSameBridge)
	}
	cache := parseResolveCache(rec.ResolveCacheJSON)
	effTZ := s.effectiveTimezone(ctx, cfg)
	plan, _, err := ResolveConfigWithTimezone(ctx, cfg, effTZ, cache, s.Resolver, s.DB.Now())
	if err != nil {
		return nil, err
	}
	if len(containerHint) > 0 && containerHint[0] != nil {
		BindContainerOutbound(plan, containerHint[0].ContainerBridges, containerHint[0].EgressIfaces)
	}

	backend := plan.Config.Backend
	if backend == BackendAuto {
		if backendHint == BackendIPTables || backendHint == BackendNFT {
			backend = backendHint
		} else if rec.ActiveBackend == BackendIPTables || rec.ActiveBackend == BackendNFT {
			backend = rec.ActiveBackend
		} else {
			backend = BackendNFT
		}
	}

	var ruleset string
	if !plan.Config.Enabled() {
		ruleset = "# INPUT 与 FORWARD 均未启用，保存后不会在目标主机下发规则。"
	} else if backend == BackendIPTables {
		ruleset, err = RenderIPTablesPreview(plan)
		if err != nil {
			return nil, err
		}
	} else {
		ruleset = RenderNFT(plan)
	}

	if sshPort <= 0 {
		sshPort = n.SSHPort
	}
	isCP := s.isControlPlaneNode(n)
	var risks []string
	if err := GuardSSHLockout(plan, sshClientIP, sshPort); err != nil {
		risks = append(risks, err.Error())
	} else if err := GuardControlPlaneSSHLockout(plan, isCP, webClientIP, sshPort); err != nil {
		risks = append(risks, err.Error())
	}
	if err := GuardControlPlaneWebLockout(plan, isCP, webClientIP, s.ControlPlanePort); err != nil {
		risks = append(risks, err.Error())
	}
	lockoutRisk := strings.Join(risks, "；")
	schedWarnings := ScheduleWarnings(plan, sshClientIP, sshPort, isCP, webClientIP, s.ControlPlanePort, s.DB.Now())

	return &PreviewResult{
		Backend:           backend,
		EffectiveTimezone: plan.EffectiveTimezone,
		Fingerprint:       plan.Fingerprint,
		Ruleset:           ruleset,
		Domains:           plan.Domains,
		Degraded:          plan.Degraded,
		Warnings:          plan.Warnings,
		LockoutRisk:       lockoutRisk,
		ScheduleWarnings:  schedWarnings,
	}, nil
}

// Save validates, saves, and (when enabled) applies the host firewall rules via SSH.
// When both INPUT and FORWARD are disabled, it saves the draft and cleans up any
// active NomadDeck firewall rules on the host.
func (s *Service) Save(ctx context.Context, actor audit.Actor, nodeID string, req SaveRequest) (*FirewallView, error) {
	lock := s.nodeLock(nodeID)
	lock.Lock()
	defer lock.Unlock()

	n, rec, err := s.loadNodeAndRecord(ctx, nodeID)
	if err != nil {
		return nil, err
	}

	// Preserve existing (or default for new host) container forwarding policies when older callers omit the fields.
	if req.Config.ForwardAllowContainerOutbound == nil {
		req.Config.ForwardAllowContainerOutbound = BoolPtr(rec.ForwardAllowContainerOutbound)
	}
	if req.Config.ForwardAllowSameBridge == nil {
		req.Config.ForwardAllowSameBridge = BoolPtr(rec.ForwardAllowSameBridge)
	}

	normCfg, err := ValidateAndNormalizeConfig(req.Config)
	if err != nil {
		return nil, err
	}

	now := s.DB.Now()
	prevEnabled := rec.Enabled()
	prevActiveBackend := rec.ActiveBackend

	// Disabled mode: save draft; clean up remote rules if previously active.
	if !normCfg.Enabled() {
		var inspect *InspectResult
		if prevEnabled || prevActiveBackend != "" {
			if _, _, err := s.runRemote(ctx, n, RenderCleanupScript("all")); err != nil {
				return nil, &auth.Error{Status: 502, Code: "firewall_cleanup_failed", Message: "清理远端防火墙规则失败：" + err.Error()}
			}
			inspect, _ = s.inspectRemote(ctx, n)
			rememberSSHClientIP(rec, inspect)
		}
		applyConfigToRecord(rec, normCfg)
		rec.ActiveBackend = ""
		rec.AppliedFingerprint = ""
		rec.AppliedSnapshotJSON = "{}"
		rec.LastStatus = StatusDisabled
		rec.LastError = ""
		rec.UpdatedAt = now
		if err := db.UpsertNodeFirewall(ctx, s.DB.Writer, rec); err != nil {
			return nil, err
		}
		if s.Audit != nil {
			action := "node.firewall_save"
			if prevEnabled {
				action = "node.firewall_disable"
			}
			_ = s.Audit.Record(ctx, nil, audit.Event{
				Actor:        actor,
				Action:       action,
				ResourceType: "node",
				ResourceID:   n.ID,
				ResourceName: n.Name,
				Summary: map[string]any{
					"rules": len(normCfg.Rules),
				},
			})
		}
		return s.viewForNode(ctx, n, rec, inspect, actor.ClientIP), nil
	}

	// Enabled mode: inspect remote host first (custom firewall check + backend + SSH source).
	inspect, err := s.inspectRemote(ctx, n)
	if err != nil {
		return nil, err
	}
	rememberSSHClientIP(rec, inspect)
	if inspect.CustomDetected {
		rec.ConflictDetailsJSON = mustMarshalJSON(inspect.Conflicts, "[]")
		rec.LastStatus = StatusBlocked
		rec.LastError = formatConflictError(inspect.Conflicts)
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		conflictErr := &auth.Error{
			Status:  409,
			Code:    "custom_firewall_conflict",
			Message: rec.LastError,
		}
		if s.Audit != nil {
			_ = s.Audit.Record(ctx, nil, audit.Event{
				Actor:        actor,
				Action:       "node.firewall_apply",
				ResourceType: "node",
				ResourceID:   n.ID,
				ResourceName: n.Name,
				Summary: map[string]any{
					"reason":    "custom_firewall_conflict",
					"conflicts": inspect.Conflicts,
				},
				Err: conflictErr,
			})
		}
		return nil, conflictErr
	}

	backend, err := chooseBackend(normCfg.Backend, inspect)
	if err != nil {
		return nil, err
	}
	if err := checkTimeSupport(backend, normCfg, inspect); err != nil {
		return nil, err
	}

	prevCache := parseResolveCache(rec.ResolveCacheJSON)
	effTZ := s.effectiveTimezone(ctx, normCfg)
	plan, nextCache, err := ResolveConfigWithTimezone(ctx, normCfg, effTZ, prevCache, s.Resolver, now)
	if err != nil {
		return nil, err
	}
	BindContainerOutbound(plan, inspect.ContainerBridges, inspect.EgressIfaces)

	if err := checkEmptyAllowlist(plan, req.ConfirmEmpty); err != nil {
		return nil, err
	}

	sshPort := inspect.SSHServerPort
	if sshPort <= 0 {
		sshPort = n.SSHPort
	}
	isCP := s.isControlPlaneNode(n)
	if err := GuardSSHLockout(plan, inspect.SSHClientIP, sshPort); err != nil {
		return nil, err
	}
	if err := GuardControlPlaneSSHLockout(plan, isCP, actor.ClientIP, sshPort); err != nil {
		return nil, err
	}
	if err := GuardControlPlaneWebLockout(plan, isCP, actor.ClientIP, s.ControlPlanePort); err != nil {
		return nil, err
	}

	if err := s.applyPlanRemote(ctx, n, backend, plan, inspect); err != nil {
		rec.LastError = err.Error()
		rec.LastStatus = StatusError
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return nil, err
	}

	// Clean up previous backend only AFTER new backend succeeded (zero fail-open window).
	if inspect.RuntimeBackend != "" && inspect.RuntimeBackend != backend {
		_, _, _ = s.runRemote(ctx, n, RenderCleanupScript(inspect.RuntimeBackend))
	}

	snap := SnapshotFromPlan(backend, plan)
	applyConfigToRecord(rec, normCfg)
	rec.ActiveBackend = backend
	rec.ResolveCacheJSON = mustMarshalJSON(nextCache, "{}")
	rec.AppliedSnapshotJSON = mustMarshalJSON(snap, "{}")
	rec.AppliedFingerprint = plan.Fingerprint
	rec.ConflictDetailsJSON = "[]"
	rec.LastError = ""
	if plan.Degraded {
		rec.LastStatus = StatusDegraded
		rec.LastError = "部分域名本次解析失败，已沿用上次缓存地址"
	} else {
		rec.LastStatus = StatusActive
	}
	rec.LastSyncAt = now
	rec.LastAppliedAt = now
	rec.UpdatedAt = now

	if err := db.UpsertNodeFirewall(ctx, s.DB.Writer, rec); err != nil {
		return nil, err
	}

	// Re-inspect lightweight state to reflect fresh runtime info.
	inspect.RuntimeBackend = backend
	inspect.RuntimeInput = normCfg.InputEnabled
	inspect.RuntimeForward = normCfg.ForwardEnabled
	inspect.RuntimeFingerprint = plan.Fingerprint

	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "node.firewall_apply",
			ResourceType: "node",
			ResourceID:   n.ID,
			ResourceName: n.Name,
			Summary: map[string]any{
				"backend":         backend,
				"input_enabled":   normCfg.InputEnabled,
				"forward_enabled": normCfg.ForwardEnabled,
				"fingerprint":     plan.Fingerprint,
				"degraded":        plan.Degraded,
			},
		})
	}
	v := s.viewForNode(ctx, n, rec, inspect, actor.ClientIP)
	v.ScheduleWarnings = ScheduleWarnings(plan, inspect.SSHClientIP, sshPort, isCP, actor.ClientIP, s.ControlPlanePort, now)
	return v, nil
}

// Disable disables both chains and cleans up NomadDeck-managed firewall objects on the host.
func (s *Service) Disable(ctx context.Context, actor audit.Actor, nodeID string) (*FirewallView, error) {
	lock := s.nodeLock(nodeID)
	lock.Lock()
	defer lock.Unlock()

	n, rec, err := s.loadNodeAndRecord(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if _, _, err := s.runRemote(ctx, n, RenderCleanupScript("all")); err != nil {
		return nil, &auth.Error{Status: 502, Code: "firewall_cleanup_failed", Message: "清理远端防火墙规则失败：" + err.Error()}
	}
	now := s.DB.Now()
	rec.InputEnabled = false
	rec.ForwardEnabled = false
	rec.ActiveBackend = ""
	rec.AppliedFingerprint = ""
	rec.AppliedSnapshotJSON = "{}"
	rec.LastStatus = StatusDisabled
	rec.LastError = ""
	rec.UpdatedAt = now
	if err := db.UpsertNodeFirewall(ctx, s.DB.Writer, rec); err != nil {
		return nil, err
	}
	inspect, _ := s.inspectRemote(ctx, n)
	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "node.firewall_disable",
			ResourceType: "node",
			ResourceID:   n.ID,
			ResourceName: n.Name,
		})
	}
	return s.viewForNode(ctx, n, rec, inspect, actor.ClientIP), nil
}

// SyncNode resolves domains for nodeID and applies updates via SSH only when
// resolved IPs changed, remote rules were lost (e.g. host reboot), or force=true.
func (s *Service) SyncNode(ctx context.Context, actor audit.Actor, nodeID string, force bool) (*SyncResult, error) {
	lock := s.nodeLock(nodeID)
	lock.Lock()
	defer lock.Unlock()

	n, rec, err := s.loadNodeAndRecord(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	out := &SyncResult{NodeID: n.ID, NodeName: n.Name}
	if !rec.Enabled() {
		out.Summary = "未启用防火墙，已跳过"
		out.View = s.viewForNode(ctx, n, rec, nil, actor.ClientIP)
		return out, nil
	}

	now := s.DB.Now()
	cfg := configFromRecord(rec)
	prevCache := parseResolveCache(rec.ResolveCacheJSON)
	prevSnap := parseAppliedSnapshot(rec.AppliedSnapshotJSON)
	effTZ := s.effectiveTimezone(ctx, cfg)

	plan, nextCache, err := ResolveConfigWithTimezone(ctx, cfg, effTZ, prevCache, s.Resolver, now)
	if err != nil {
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}
	out.Degraded = plan.Degraded

	if err := checkEmptyAllowlist(plan, false); err != nil {
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}

	inspect, err := s.inspectRemote(ctx, n)
	if err != nil {
		if isSSHConnectError(err) && isIntentionalSSHBlockAt(plan, rec.LastSSHClientIP, n.SSHPort, now) {
			rec.LastSyncAt = now
			rec.UpdatedAt = now
			_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
			out.Summary = "当前处于默认拦截/未放行 SSH 时段，已跳过远程同步"
			out.View = s.viewForNode(ctx, n, rec, nil, actor.ClientIP)
			return out, nil
		}
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}
	rememberSSHClientIP(rec, inspect)
	BindContainerOutbound(plan, inspect.ContainerBridges, inspect.EgressIfaces)

	if inspect.CustomDetected {
		out.Blocked = true
		rec.ConflictDetailsJSON = mustMarshalJSON(inspect.Conflicts, "[]")
		rec.LastStatus = StatusBlocked
		rec.LastError = formatConflictError(inspect.Conflicts)
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		out.Summary = rec.LastError
		out.View = s.viewForNode(ctx, n, rec, inspect, actor.ClientIP)
		return out, &auth.Error{Status: 409, Code: "custom_firewall_conflict", Message: rec.LastError}
	}

	backend, err := chooseBackend(cfg.Backend, inspect)
	if err != nil {
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}
	if err := checkTimeSupport(backend, plan.Config, inspect); err != nil {
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}

	remoteMissing := inspect.RuntimeBackend == "" ||
		(cfg.InputEnabled && !inspect.RuntimeInput) ||
		(cfg.ForwardEnabled && !inspect.RuntimeForward)
	fingerprintChanged := plan.Fingerprint != rec.AppliedFingerprint ||
		inspect.RuntimeFingerprint != plan.Fingerprint ||
		inspect.RuntimeBackend != backend

	if !force && !remoteMissing && !fingerprintChanged {
		rec.ResolveCacheJSON = mustMarshalJSON(nextCache, "{}")
		rec.ConflictDetailsJSON = "[]"
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		if plan.Degraded {
			rec.LastStatus = StatusDegraded
			rec.LastError = "部分域名本次解析失败，已沿用上次缓存地址"
		} else {
			rec.LastStatus = StatusActive
			rec.LastError = ""
		}
		if err := db.UpsertNodeFirewall(ctx, s.DB.Writer, rec); err != nil {
			return out, err
		}
		out.Summary = "解析结果与远端规则均无变化"
		out.View = s.viewForNode(ctx, n, rec, inspect, actor.ClientIP)
		return out, nil
	}

	sshPort := inspect.SSHServerPort
	if sshPort <= 0 {
		sshPort = n.SSHPort
	}
	if err := GuardSSHLockout(plan, inspect.SSHClientIP, sshPort); err != nil {
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}

	if err := s.applyPlanRemote(ctx, n, backend, plan, inspect); err != nil {
		rec.LastStatus = StatusError
		rec.LastError = err.Error()
		rec.LastSyncAt = now
		rec.UpdatedAt = now
		_ = db.UpsertNodeFirewall(ctx, s.DB.Writer, rec)
		return out, err
	}
	if inspect.RuntimeBackend != "" && inspect.RuntimeBackend != backend {
		_, _, _ = s.runRemote(ctx, n, RenderCleanupScript(inspect.RuntimeBackend))
	}

	snap := SnapshotFromPlan(backend, plan)
	added4, rem4, added6, rem6 := DiffSnapshotIPs(prevSnap, snap)
	out.Changed = true
	out.Recovered = remoteMissing && plan.Fingerprint == rec.AppliedFingerprint
	out.AddedV4, out.RemovedV4, out.AddedV6, out.RemovedV6 = added4, rem4, added6, rem6

	rec.ActiveBackend = backend
	rec.ResolveCacheJSON = mustMarshalJSON(nextCache, "{}")
	rec.AppliedSnapshotJSON = mustMarshalJSON(snap, "{}")
	rec.AppliedFingerprint = plan.Fingerprint
	rec.ConflictDetailsJSON = "[]"
	rec.LastSyncAt = now
	rec.LastAppliedAt = now
	rec.UpdatedAt = now
	if plan.Degraded {
		rec.LastStatus = StatusDegraded
		rec.LastError = "部分域名本次解析失败，已沿用上次缓存地址"
	} else {
		rec.LastStatus = StatusActive
		rec.LastError = ""
	}
	if err := db.UpsertNodeFirewall(ctx, s.DB.Writer, rec); err != nil {
		return out, err
	}

	inspect.RuntimeBackend = backend
	inspect.RuntimeInput = cfg.InputEnabled
	inspect.RuntimeForward = cfg.ForwardEnabled
	inspect.RuntimeFingerprint = plan.Fingerprint

	switch {
	case out.Recovered:
		out.Summary = fmt.Sprintf("检测到远端规则缺失（可能已重启），已自动恢复（%s）", backend)
	case len(added4)+len(rem4)+len(added6)+len(rem6) > 0:
		out.Summary = fmt.Sprintf("解析地址有变动并已下发（IPv4 +%d/-%d，IPv6 +%d/-%d，后端 %s）",
			len(added4), len(rem4), len(added6), len(rem6), backend)
	default:
		out.Summary = fmt.Sprintf("防火墙规则已同步（后端 %s）", backend)
	}

	if s.Audit != nil {
		_ = s.Audit.Record(ctx, nil, audit.Event{
			Actor:        actor,
			Action:       "node.firewall_sync",
			ResourceType: "node",
			ResourceID:   n.ID,
			ResourceName: n.Name,
			Summary: map[string]any{
				"backend":    backend,
				"recovered":  out.Recovered,
				"added_v4":   added4,
				"removed_v4": rem4,
				"added_v6":   added6,
				"removed_v6": rem6,
				"degraded":   plan.Degraded,
			},
		})
	}
	out.View = s.viewForNode(ctx, n, rec, inspect, actor.ClientIP)
	return out, nil
}

// SyncAllEnabled iterates all hosts with enabled firewall configs and syncs them.
// Used by the built-in global cron job `host_firewall_sync`.
func (s *Service) SyncAllEnabled(ctx context.Context, logf func(format string, args ...any)) (int, int, int, error) {
	items, err := db.ListEnabledNodeFirewalls(ctx, s.DB.Reader)
	if err != nil {
		return 0, 0, 0, err
	}
	if len(items) == 0 {
		return 0, 0, 0, nil
	}
	actor := audit.ActorCron
	var updated, unchanged, failed int
	var errs []string
	for _, item := range items {
		res, syncErr := s.SyncNode(ctx, actor, item.NodeID, false)
		name := item.NodeID
		if res != nil && res.NodeName != "" {
			name = res.NodeName
		}
		if syncErr != nil {
			failed++
			errs = append(errs, fmt.Sprintf("%s: %s", name, syncErr.Error()))
			if logf != nil {
				logf("✕ %s: %s", name, syncErr.Error())
			}
			continue
		}
		if res.Changed {
			updated++
			if logf != nil {
				logf("↻ %s: %s", name, res.Summary)
				for _, ip := range res.AddedV4 {
					logf("    + IPv4 %s", ip)
				}
				for _, ip := range res.RemovedV4 {
					logf("    - IPv4 %s", ip)
				}
				for _, ip := range res.AddedV6 {
					logf("    + IPv6 %s", ip)
				}
				for _, ip := range res.RemovedV6 {
					logf("    - IPv6 %s", ip)
				}
			}
		} else {
			unchanged++
			if logf != nil {
				logf("✓ %s: %s", name, res.Summary)
			}
		}
	}
	if len(errs) > 0 {
		return updated, unchanged, failed, fmt.Errorf("%s", strings.Join(errs, "；"))
	}
	return updated, unchanged, failed, nil
}

func (s *Service) inspectRemote(ctx context.Context, n *db.Node) (*InspectResult, error) {
	stdout, _, err := s.runRemote(ctx, n, inspectScript)
	if err != nil {
		return nil, err
	}
	return ParseInspectOutput(stdout, s.DB.Now()), nil
}

func (s *Service) applyPlanRemote(ctx context.Context, n *db.Node, backend string, plan *ResolvedPlan, inspect *InspectResult) error {
	var script string
	var err error
	switch backend {
	case BackendNFT:
		script = RenderNFTApplyScript(plan)
	case BackendIPTables:
		script, err = RenderIPTablesApplyScript(plan, inspect.HasIP6Tables)
		if err != nil {
			return err
		}
	default:
		return badRequest("不支持的后端：%q", backend)
	}
	if _, _, err := s.runRemote(ctx, n, script); err != nil {
		return &auth.Error{Status: 502, Code: "firewall_apply_failed", Message: "下发防火墙规则失败：" + err.Error()}
	}
	return nil
}

func chooseBackend(requested string, inspect *InspectResult) (string, error) {
	switch requested {
	case "", BackendAuto:
		if inspect.HasNFT {
			return BackendNFT, nil
		}
		if inspect.HasIPTables && inspect.HasIPSet {
			return BackendIPTables, nil
		}
		return "", badRequest("目标主机未检测到可用防火墙后端（需要 nftables，或 iptables + iptables-restore + ipset）")
	case BackendNFT:
		if !inspect.HasNFT {
			return "", badRequest("目标主机未安装 nft 命令，无法使用 nftables 后端")
		}
		return BackendNFT, nil
	case BackendIPTables:
		if !inspect.HasIPTables || !inspect.HasIPSet {
			return "", badRequest("目标主机缺少 iptables / iptables-restore / ipset，无法使用 iptables 后端")
		}
		return BackendIPTables, nil
	default:
		return "", badRequest("不支持的防火墙后端：%q", requested)
	}
}

func checkTimeSupport(backend string, cfg Config, inspect *InspectResult) error {
	if !cfg.HasTimeSlots() || inspect == nil {
		return nil
	}
	if backend == BackendNFT && inspect.HasNFTTime != nil && !*inspect.HasNFTTime {
		return badRequest("目标主机 nftables 或内核不支持 meta hour 时间段匹配（需要 Linux 5.4+ 与 nftables 0.9.3+）")
	}
	if backend == BackendIPTables && inspect.HasIPTablesTime != nil && !*inspect.HasIPTablesTime {
		return badRequest("目标主机 iptables 缺少 time 匹配模块（xt_time），无法使用分时段策略")
	}
	return nil
}

func isSSHConnectError(err error) bool {
	var aerr *auth.Error
	return errors.As(err, &aerr) && aerr.Code == "ssh_failed"
}

// rememberSSHClientIP records the control plane's SSH source address as seen by
// the host, so a later SSH failure can be checked against the schedule.
func rememberSSHClientIP(rec *db.NodeFirewall, inspect *InspectResult) {
	if rec == nil || inspect == nil {
		return
	}
	if ip := strings.TrimSpace(inspect.SSHClientIP); ip != "" {
		rec.LastSSHClientIP = ip
	}
}

// isIntentionalSSHBlockAt reports whether, at instant now, the plan itself denies
// new SSH connections from the control plane's last known source address
// (neither permanent rules nor the active slot permit it). An unknown or
// loopback source returns false so the failure is reported as a real error.
func isIntentionalSSHBlockAt(plan *ResolvedPlan, sshClientIP string, sshPort int, now time.Time) bool {
	if plan == nil || !plan.Config.InputEnabled || len(plan.InputSlots) == 0 {
		return false
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(sshClientIP))
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return false
	}
	if sshPort <= 0 {
		sshPort = 22
	}
	if chainPermitsTCP(plan.Input, addr, sshPort) {
		return false
	}
	loc, _, err := ResolveScheduleLocation(plan.EffectiveTimezone)
	if err != nil {
		loc = time.UTC
	}
	st := EvalChainScheduleAt(plan.Config.InputSlots, loc, now)
	for _, sl := range plan.InputSlots {
		if sl.Slot.ID == st.ActiveSlotID {
			return !chainPermitsTCP(sl.Chain, addr, sshPort)
		}
	}
	return true
}

// checkEmptyAllowlist guards INPUT against accidental full host lockout when no
// rules are enabled. FORWARD is allowed to remain empty so operators can drop all
// unsolicited forwarding traffic without dummy placeholder rules.
func checkEmptyAllowlist(plan *ResolvedPlan, confirmEmpty bool) error {
	if confirmEmpty {
		return nil
	}
	if plan.Config.InputEnabled && plan.Input.IsEmpty() {
		anySlotHasRules := false
		for _, sl := range plan.InputSlots {
			if !sl.Chain.IsEmpty() {
				anySlotHasRules = true
				break
			}
		}
		if !anySlotHasRules {
			return &auth.Error{
				Status:  400,
				Code:    "empty_allowlist",
				Message: "拒绝下发：INPUT 链解析后白名单为空（常驻规则与所有时间段均没有任何有效 IP/网段或公开端口），启用将阻断全部入站流量",
			}
		}
	}
	return nil
}

func formatConflictError(conflicts []CustomFirewallConflict) string {
	if len(conflicts) == 0 {
		return "检测到目标主机已存在自定义防火墙，已拒绝配置"
	}
	parts := make([]string, 0, min(len(conflicts), 3))
	for i, c := range conflicts {
		if i >= 3 {
			break
		}
		parts = append(parts, fmt.Sprintf("[%s] %s", c.Source, c.Summary))
	}
	more := ""
	if len(conflicts) > 3 {
		more = fmt.Sprintf("（另有 %d 项）", len(conflicts)-3)
	}
	return "目标主机已存在非 Docker / Nomad CNI 自定义防火墙，拒绝接管配置：" + strings.Join(parts, "；") + more
}

func applyConfigToRecord(rec *db.NodeFirewall, cfg Config) {
	rec.InputEnabled = cfg.InputEnabled
	rec.ForwardEnabled = cfg.ForwardEnabled
	rec.ForwardAllowContainerOutbound = cfg.AllowContainerOutbound()
	rec.ForwardAllowSameBridge = cfg.AllowSameBridge()
	rec.Backend = cfg.Backend
	rec.IPv6Mode = cfg.IPv6Mode
	rec.ICMPv6AcceptRA = cfg.ICMPv6AcceptRA
	rec.ICMPv6AcceptMLD = cfg.ICMPv6AcceptMLD
	rec.ICMPv6AcceptEcho = cfg.ICMPv6AcceptEcho
	rec.ICMPv6AcceptRedir = cfg.ICMPv6AcceptRedir
	rec.RulesJSON = mustMarshalJSON(cfg.Rules, "[]")
	sched := StoredSchedule{
		Timezone:     cfg.Timezone,
		InputSlots:   cfg.InputSlots,
		ForwardSlots: cfg.ForwardSlots,
	}
	rec.ScheduleJSON = mustMarshalJSON(sched, "{}")
}

func configFromRecord(rec *db.NodeFirewall) Config {
	cfg := DefaultConfig()
	if rec == nil {
		return cfg
	}
	cfg.InputEnabled = rec.InputEnabled
	cfg.ForwardEnabled = rec.ForwardEnabled
	cfg.ForwardAllowContainerOutbound = BoolPtr(rec.ForwardAllowContainerOutbound)
	cfg.ForwardAllowSameBridge = BoolPtr(rec.ForwardAllowSameBridge)
	if rec.Backend != "" {
		cfg.Backend = rec.Backend
	}
	if rec.IPv6Mode != "" {
		cfg.IPv6Mode = rec.IPv6Mode
	}
	cfg.ICMPv6AcceptRA = rec.ICMPv6AcceptRA
	cfg.ICMPv6AcceptMLD = rec.ICMPv6AcceptMLD
	cfg.ICMPv6AcceptEcho = rec.ICMPv6AcceptEcho
	cfg.ICMPv6AcceptRedir = rec.ICMPv6AcceptRedir
	var rules []Rule
	if json.Unmarshal([]byte(rec.RulesJSON), &rules) == nil && rules != nil {
		cfg.Rules = rules
	}
	if strings.TrimSpace(rec.ScheduleJSON) != "" && rec.ScheduleJSON != "{}" {
		var sched StoredSchedule
		if json.Unmarshal([]byte(rec.ScheduleJSON), &sched) == nil {
			cfg.Timezone = sched.Timezone
			cfg.InputSlots = sched.InputSlots
			cfg.ForwardSlots = sched.ForwardSlots
		}
	}
	return cfg
}

func parseResolveCache(raw string) ResolveCache {
	c := ResolveCache{}
	if strings.TrimSpace(raw) != "" && raw != "{}" {
		_ = json.Unmarshal([]byte(raw), &c)
	}
	return c
}

func parseAppliedSnapshot(raw string) *AppliedSnapshot {
	if strings.TrimSpace(raw) == "" || raw == "{}" {
		return nil
	}
	var s AppliedSnapshot
	if json.Unmarshal([]byte(raw), &s) != nil || s.Fingerprint == "" {
		return nil
	}
	return &s
}

func parseConflicts(raw string) []CustomFirewallConflict {
	out := []CustomFirewallConflict{}
	if strings.TrimSpace(raw) != "" && raw != "[]" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out
}

func (s *Service) viewForNode(ctx context.Context, n *db.Node, rec *db.NodeFirewall, inspect *InspectResult, webClientIP string) *FirewallView {
	v := viewFromRecord(rec, inspect)
	effTZ := s.effectiveTimezone(ctx, v.Config)
	loc, normTZ, err := ResolveScheduleLocation(effTZ)
	if err != nil {
		loc = time.UTC
		normTZ = "UTC"
	}
	v.EffectiveTimezone = normTZ
	now := time.Now()
	if s != nil && s.DB != nil && s.DB.Now != nil {
		now = s.DB.Now()
	}
	v.InputSchedule = EvalChainScheduleAt(v.Config.InputSlots, loc, now)
	v.ForwardSchedule = EvalChainScheduleAt(v.Config.ForwardSlots, loc, now)

	if n != nil {
		v.IsControlPlaneHost = s.isControlPlaneNode(n)
		v.SSHPort = n.SSHPort
		if v.SSHPort <= 0 {
			v.SSHPort = 22
		}
	}
	if v.IsControlPlaneHost && s.ControlPlanePort > 0 {
		v.ControlPlanePort = s.ControlPlanePort
	}
	v.ClientIP = strings.TrimSpace(webClientIP)

	v.LastSSHClientIP = rec.LastSSHClientIP

	if v.Config.Enabled() && v.Config.HasTimeSlots() {
		sshIP := rec.LastSSHClientIP
		sshPort := v.SSHPort
		if inspect != nil {
			if ip := strings.TrimSpace(inspect.SSHClientIP); ip != "" {
				sshIP = ip
			}
			if inspect.SSHServerPort > 0 {
				sshPort = inspect.SSHServerPort
			}
		}
		// Cache-only: building a view must not wait on live DNS lookups.
		if plan, _, err := ResolveConfigWithTimezone(ctx, v.Config, normTZ, parseResolveCache(rec.ResolveCacheJSON), cacheOnlyResolver{}, now); err == nil {
			v.ScheduleWarnings = ScheduleWarnings(plan, sshIP, sshPort, v.IsControlPlaneHost, v.ClientIP, v.ControlPlanePort, now)
		}
	}
	return v
}

func viewFromRecord(rec *db.NodeFirewall, inspect *InspectResult) *FirewallView {
	cfg := configFromRecord(rec)
	v := &FirewallView{
		NodeID:          rec.NodeID,
		Config:          cfg,
		ActiveBackend:   rec.ActiveBackend,
		Status:          rec.LastStatus,
		LastError:       rec.LastError,
		Conflicts:       parseConflicts(rec.ConflictDetailsJSON),
		ResolveCache:    parseResolveCache(rec.ResolveCacheJSON),
		AppliedSnapshot: parseAppliedSnapshot(rec.AppliedSnapshotJSON),
		Warnings:        DetectShadowWarnings(cfg.Rules),
		Inspect:         inspect,
	}
	if v.Status == "" {
		v.Status = StatusDisabled
	}
	if v.Warnings == nil {
		v.Warnings = []ShadowWarning{}
	}
	if !rec.LastSyncAt.IsZero() {
		v.LastSyncAt = db.FormatTime(rec.LastSyncAt)
	}
	if !rec.LastAppliedAt.IsZero() {
		v.LastAppliedAt = db.FormatTime(rec.LastAppliedAt)
	}
	if !rec.UpdatedAt.IsZero() {
		v.UpdatedAt = db.FormatTime(rec.UpdatedAt)
	}
	return v
}

func mustMarshalJSON(v any, fallback string) string {
	b, err := json.Marshal(v)
	if err != nil {
		return fallback
	}
	return string(b)
}
