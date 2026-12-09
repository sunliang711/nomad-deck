package nomad

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"nomad-deck/internal/docker"
	"strings"

	"nomad-deck/internal/db"
	"nomad-deck/internal/netx"
)

// Legacy system switches that made managed hosts use the control-plane proxy.
var legacyHostProxySwitches = []string{netx.SettingUseForDockerPull, netx.SettingUseForNomadArtifact, netx.SettingUseForPkgManager}

// legacyProxy is a stored proxy setting with the AAD of its password.
type legacyProxy struct {
	p   *docker.PullProxy
	aad string
}

var systemProxy = legacyProxy{p: &docker.PullProxy{Mode: "system"}}

// key identifies what a proxy setting resolves to, so that settings stored
// under different owners compare equal ("direct" for none and unset).
func (s *Service) proxyKey(lp legacyProxy) (string, error) {
	p := netx.NormalizeProxyMode(lp.p)
	if p == nil || p.Mode == "none" {
		return "direct", nil
	}
	if p.Mode == "system" {
		return "system\x00" + strings.Join(p.NoProxy, ","), nil
	}
	pass := ""
	if p.PasswordEncrypted != "" {
		var err error
		if pass, err = s.Keys.DecryptString(p.PasswordEncrypted, lp.aad); err != nil {
			return "", err
		}
	}
	return strings.Join([]string{p.Mode, p.URL, p.Username, strings.Join(p.NoProxy, ","), pass}, "\x00"), nil
}

// moveProxy copies a proxy setting to a new owner, re-encrypting its
// password with aad. Direct becomes nil, or {mode: none} when explicit.
func (s *Service) moveProxy(lp legacyProxy, aad string, explicitDirect bool) (*docker.PullProxy, error) {
	p := netx.NormalizeProxyMode(lp.p)
	if p == nil || p.Mode == "none" {
		if explicitDirect {
			return &docker.PullProxy{Mode: "none"}, nil
		}
		return nil, nil
	}
	cp := docker.PullProxy{Mode: p.Mode, NoProxy: append([]string(nil), p.NoProxy...)}
	if p.Mode == "custom" {
		cp.URL, cp.Username = p.URL, p.Username
		if p.PasswordEncrypted != "" {
			plain, err := s.Keys.DecryptString(p.PasswordEncrypted, lp.aad)
			if err != nil {
				return nil, err
			}
			if cp.PasswordEncrypted, err = s.Keys.EncryptString(plain, aad); err != nil {
				return nil, err
			}
		}
	}
	return &cp, nil
}

// pickClusterProxy chooses the value most of the candidates share (ties go
// to the earlier candidate).
func (s *Service) pickClusterProxy(cands ...legacyProxy) (legacyProxy, string, error) {
	keys := make([]string, len(cands))
	for i, c := range cands {
		k, err := s.proxyKey(c)
		if err != nil {
			return legacyProxy{}, "", err
		}
		keys[i] = k
	}
	best, bestCount := 0, 0
	for i := range cands {
		n := 0
		for j := range cands {
			if keys[j] == keys[i] {
				n++
			}
		}
		if n > bestCount {
			best, bestCount = i, n
		}
	}
	return cands[best], keys[best], nil
}

func dockerDefaultsHavePullProxy(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return false
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return false
	}
	_, ok := m["pull_proxy"]
	return ok
}

func dropDockerDefaultsPullProxy(raw json.RawMessage) json.RawMessage {
	var m map[string]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &m) != nil {
		return raw
	}
	delete(m, "pull_proxy")
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}
	return b
}

// MigrateProxyScopes converts the legacy host-side proxy model (system
// switches for Docker pulls, Nomad artifacts and package managers, plus the
// cluster Docker pull proxy and cluster Artifact proxy) into the proxy
// chain: consumer setting, host default outbound proxy, cluster proxy. Each
// cluster gets the proxy most of its inherited values share; hosts whose
// inherited value differs get an explicit consumer setting, so that no host
// changes the proxy it actually uses. It runs at startup and after an
// environment import, and does nothing once no legacy setting remains.
func (s *Service) MigrateProxyScopes(ctx context.Context) error {
	sysUsable := false
	if s.Proxy != nil {
		if cfg, _, err := s.Proxy.Load(ctx); err == nil && cfg != nil && cfg.Host != "" && cfg.Type != "socks5" {
			sysUsable = true
		}
	}
	return s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		legacy := false
		on := map[string]bool{}
		for _, k := range legacyHostProxySwitches {
			var v bool
			err := db.GetSettingJSON(ctx, tx, k, &v)
			if err == nil {
				legacy = true
				on[k] = v && sysUsable
			} else if !errors.Is(err, db.ErrNotFound) {
				return err
			}
		}
		cls, err := db.ListClusters(ctx, tx, "nomad")
		if err != nil {
			return err
		}
		var loaded []*nomadCluster
		for _, c := range cls {
			cl, err := s.loadCluster(ctx, tx, c.ID)
			if err != nil {
				return err
			}
			loaded = append(loaded, cl)
			if cl.Settings.ArtifactProxy != nil || dockerDefaultsHavePullProxy(cl.Settings.DockerDefaults) {
				legacy = true
			}
		}
		if !legacy {
			return nil
		}
		inherit := func(p legacyProxy, switchKey string) legacyProxy {
			if netx.NormalizeProxyMode(p.p) != nil {
				return p
			}
			if on[switchKey] {
				return systemProxy
			}
			return legacyProxy{}
		}
		now := s.DB.Now()
		inCluster := map[string]bool{}
		for _, cl := range loaded {
			var dd docker.Config
			_ = json.Unmarshal(cl.Settings.DockerDefaults, &dd)
			inhD := inherit(legacyProxy{p: dd.PullProxy, aad: db.ClusterPullProxyAAD(cl.ID)}, netx.SettingUseForDockerPull)
			inhA := inherit(legacyProxy{p: cl.Settings.ArtifactProxy, aad: db.ClusterArtifactProxyAAD(cl.ID)}, netx.SettingUseForNomadArtifact)
			inhP := inherit(legacyProxy{}, netx.SettingUseForPkgManager)
			chosen, chosenKey, err := s.pickClusterProxy(inhD, inhA, inhP)
			if err != nil {
				return err
			}
			if netx.NormalizeProxyMode(cl.Settings.Proxy) == nil {
				if cl.Settings.Proxy, err = s.moveProxy(chosen, db.ClusterProxyAAD(cl.ID), false); err != nil {
					return err
				}
			} else if chosenKey, err = s.proxyKey(clusterLayerLegacy(cl)); err != nil {
				return err
			}
			cl.Settings.ArtifactProxy = nil
			cl.Settings.DockerDefaults = dropDockerDefaultsPullProxy(cl.Settings.DockerDefaults)
			b, err := json.Marshal(cl.Settings)
			if err != nil {
				return err
			}
			cl.ConfigJSON = string(b)
			if err := db.UpdateClusterSettings(ctx, tx, cl.Cluster, now); err != nil {
				return err
			}
			members, err := db.ListClusterNodes(ctx, tx, cl.ID)
			if err != nil {
				return err
			}
			for _, m := range members {
				inCluster[m.NodeID] = true
				n, err := db.GetNode(ctx, tx, m.NodeID)
				if errors.Is(err, db.ErrNotFound) {
					continue
				}
				if err != nil {
					return err
				}
				if netx.ParseScopedProxyJSON(n.OutboundProxyJSON) != nil {
					continue // the host default already wins, before and after
				}
				if err := s.pinDockerPull(ctx, tx, n, inhD, chosenKey); err != nil {
					return err
				}
				if err := s.pinPkgProxy(ctx, tx, n, inhP, chosenKey); err != nil {
					return err
				}
				if IsClient(m.Role) {
					mc := memberConfig(m)
					if netx.NormalizeProxyMode(mc.ArtifactProxy) == nil {
						k, err := s.proxyKey(inhA)
						if err != nil {
							return err
						}
						if k != chosenKey {
							if mc.ArtifactProxy, err = s.moveProxy(inhA, db.NodeArtifactProxyAAD(m.ID), true); err != nil {
								return err
							}
							setMemberConfig(m, mc)
							if err := db.UpdateClusterNodeInstall(ctx, tx, m, now); err != nil {
								return err
							}
						}
					}
				}
			}
		}
		// Hosts outside Nomad clusters followed the switches directly.
		nodes, err := db.ListNodes(ctx, tx)
		if err != nil {
			return err
		}
		for _, n := range nodes {
			if inCluster[n.ID] || netx.ParseScopedProxyJSON(n.OutboundProxyJSON) != nil {
				continue
			}
			dockerOn, pkgOn := on[netx.SettingUseForDockerPull], on[netx.SettingUseForPkgManager]
			if dockerOn && pkgOn {
				b, _ := json.Marshal(docker.PullProxy{Mode: "system"})
				if err := db.UpdateNodeProxies(ctx, tx, n.ID, string(b), n.PkgProxyJSON, now); err != nil {
					return err
				}
				continue
			}
			if dockerOn {
				if err := s.pinDockerPull(ctx, tx, n, systemProxy, "direct"); err != nil {
					return err
				}
			}
			if pkgOn {
				if err := s.pinPkgProxy(ctx, tx, n, systemProxy, "direct"); err != nil {
					return err
				}
			}
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM system_settings WHERE key IN (?, ?, ?)`,
			legacyHostProxySwitches[0], legacyHostProxySwitches[1], legacyHostProxySwitches[2])
		return err
	})
}

func clusterLayerLegacy(cl *nomadCluster) legacyProxy {
	return legacyProxy{p: cl.Settings.Proxy, aad: db.ClusterProxyAAD(cl.ID)}
}

// pinDockerPull gives a host without its own pull proxy an explicit one
// when what it used to inherit differs from what it inherits now.
func (s *Service) pinDockerPull(ctx context.Context, tx *sql.Tx, n *db.Node, was legacyProxy, nowKey string) error {
	var dc docker.Config
	_ = json.Unmarshal([]byte(n.DockerConfigJSON), &dc)
	if netx.NormalizeProxyMode(dc.PullProxy) != nil {
		return nil
	}
	k, err := s.proxyKey(was)
	if err != nil || k == nowKey {
		return err
	}
	if dc.PullProxy, err = s.moveProxy(was, db.NodePullProxyAAD(n.ID), true); err != nil {
		return err
	}
	b, err := json.Marshal(dc)
	if err != nil {
		return err
	}
	n.DockerConfigJSON = string(b)
	return db.UpdateNodeDocker(ctx, tx, n.ID, n.DockerMode, n.DockerStatus, n.DockerVersion, n.DockerConfigJSON, s.DB.Now())
}

// pinPkgProxy is pinDockerPull for the package manager proxy.
func (s *Service) pinPkgProxy(ctx context.Context, tx *sql.Tx, n *db.Node, was legacyProxy, nowKey string) error {
	if netx.ParseScopedProxyJSON(n.PkgProxyJSON) != nil {
		return nil
	}
	k, err := s.proxyKey(was)
	if err != nil || k == nowKey {
		return err
	}
	p, err := s.moveProxy(was, db.NodePkgProxyAAD(n.ID), true)
	if err != nil {
		return err
	}
	pkgJSON, err := scopedProxyJSON(p)
	if err != nil {
		return err
	}
	n.PkgProxyJSON = pkgJSON
	return db.UpdateNodeProxies(ctx, tx, n.ID, n.OutboundProxyJSON, pkgJSON, s.DB.Now())
}
