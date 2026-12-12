package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

func (s *Service) vaultSide(l *loaded, vaultAddr string) VaultSide {
	return VaultSide{Address: vaultAddr, AuthPath: l.AuthPath, Audience: l.cfg.Audience, TTL: l.cfg.IdentityTTL, HasCA: l.dst.TLSEnabled}
}

// onVaultCA rolls the new Vault CA bundle out to the Nomad clusters that
// trust it, and waits for the rollout so Vault only moves its certificates
// once every Nomad node trusts the new CA.
func (s *Service) onVaultCA(ctx context.Context, clusterID string, log func(string, ...any)) error {
	is, err := db.ListIntegrations(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return err
	}
	for _, i := range is {
		if i.TargetClusterID != clusterID || !i.NomadSideEnabled {
			continue
		}
		locks, err := s.Nomad.RolloutLocks(ctx, i.SourceClusterID)
		if err != nil {
			return err
		}
		src := i.SourceClusterID
		task, err := s.Ops.Submit(ctx, ops.Spec{Action: "integration.vault_ca_rollout", TargetType: "cluster", TargetID: src,
			Locks: locks, TriggeredBy: "system:vault-ca-rotation", Params: map[string]any{"integration": i.Name},
			Run: func(ctx context.Context, t *ops.Task) error {
				// Nomad must trust the new Vault CA before Vault moves to it;
				// a single-server cluster restarts briefly for that.
				return s.Nomad.Rollout(ctx, t, src, "下发新的 Vault CA", true)
			}})
		if err != nil {
			return err
		}
		log("联动 %s：已提交 Nomad 侧 vault-ca.crt 滚动下发任务 %s（单 Server 集群会短暂中断），等待完成", i.Name, task.ID)
		if err := s.waitTask(ctx, task.ID); err != nil {
			if ctx.Err() != nil {
				s.Ops.Cancel(task.ID)
			}
			return fmt.Errorf("联动 %s 的 Nomad 侧 Vault CA 下发失败：%w", i.Name, err)
		}
		if err := s.markNomadSHA(ctx, i.ID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) authConfigPreview(l *loaded, jwksURL string) map[string]any {
	cfg := map[string]any{"jwt_supported_algs": []string{"RS256", "EdDSA"}}
	if l.cfg.DefaultRole != "" {
		cfg["default_role"] = l.cfg.DefaultRole
	}
	if l.cfg.JWKSMode == "static" {
		cfg["jwt_validation_pubkeys"] = fmt.Sprintf("<%d 个从 Nomad JWKS 同步的公钥>", len(l.cfg.StaticKeys))
	} else {
		cfg["jwks_url"] = jwksURL
		if l.src.TLSEnabled {
			cfg["jwks_ca_pem"] = "<Nomad 集群 CA 信任链>"
		}
	}
	return cfg
}

// writeAuthConfig writes the JWT auth configuration (jwks_url with the
// Nomad CA, or static public keys merged with the previously published
// ones so tokens signed by a retiring key stay valid until they expire).
func (s *Service) writeAuthConfig(ctx context.Context, l *loaded, log func(string, ...any)) error {
	vc, err := s.Vault.AdminClient(ctx, l.dst.ID)
	if err != nil {
		return err
	}
	jwksURL, _, _, err := s.addresses(ctx, l)
	if err != nil {
		return err
	}
	cfg := map[string]any{"jwt_supported_algs": []string{"RS256", "EdDSA"}, "default_role": l.cfg.DefaultRole}
	if l.cfg.JWKSMode == "static" {
		pems, err := s.resolveStaticPubKeys(ctx, l, jwksURL)
		if err != nil {
			return err
		}
		cfg["jwt_validation_pubkeys"] = pems
		log("已同步 %d 个 Nomad 签名公钥（含保留中的退休公钥）", len(pems))
	} else {
		cfg["jwks_url"] = jwksURL
		if l.src.TLSEnabled {
			cfg["jwks_ca_pem"] = l.src.CACertPEM
		}
	}
	if err := vc.Request(ctx, http.MethodPost, "auth/"+l.AuthPath+"/config", cfg, nil); err != nil {
		return err
	}
	wantCA := ""
	if l.src.TLSEnabled && l.cfg.JWKSMode != "static" {
		wantCA = caSHA256(l.src.CACertPEM)
	}
	if l.cfg.AppliedJWKSURL != jwksURL || l.cfg.AppliedJWKSCASHA256 != wantCA {
		l.cfg.AppliedJWKSURL = jwksURL
		l.cfg.AppliedJWKSCASHA256 = wantCA
		b, _ := json.Marshal(l.cfg)
		l.ConfigJSON = string(b)
		return db.UpdateIntegrationConfig(ctx, s.DB.Writer, l.Integration, s.DB.Now())
	}
	return nil
}
