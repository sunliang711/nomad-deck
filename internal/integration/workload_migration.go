package integration

import (
	"context"
	"errors"
	"net/http"
	"strings"
)

// CheckMigrationTrust verifies that Vault's target JWT mount trusts this Nomad cluster.
func (s *Service) CheckMigrationTrust(ctx context.Context, id string) error {
	l, err := s.load(ctx, id)
	if err != nil {
		return err
	}
	if !l.NomadSideEnabled {
		return errors.New("目标联动尚未向 Nomad 下发 Vault 配置")
	}
	jwksURL, _, _, err := s.addresses(ctx, l)
	if err != nil {
		return err
	}
	vc, err := s.Vault.AdminClient(ctx, l.dst.ID)
	if err != nil {
		return err
	}
	mounts, err := vc.ListAuth(ctx)
	if err != nil || mounts[l.AuthPath+"/"].Type != "jwt" || !strings.Contains(mounts[l.AuthPath+"/"].Description, ownerTag(l.ID)) {
		return errors.New("目标 JWT 挂载尚未就绪或不属于目标联动")
	}
	var cfg struct {
		Data struct {
			JWKSURL   string   `json:"jwks_url"`
			JWKSCAPEM string   `json:"jwks_ca_pem"`
			PubKeys   []string `json:"jwt_validation_pubkeys"`
		} `json:"data"`
	}
	if err := vc.Request(ctx, http.MethodGet, "auth/"+l.AuthPath+"/config", nil, &cfg); err != nil {
		return errors.New("无法读取目标 JWT 信任配置")
	}
	if l.cfg.JWKSMode != "static" {
		if cfg.Data.JWKSURL != jwksURL || l.src.TLSEnabled && strings.TrimSpace(cfg.Data.JWKSCAPEM) != strings.TrimSpace(l.src.CACertPEM) {
			return errors.New("目标 JWT 挂载的 JWKS 地址或 CA 与目标 Nomad 不一致")
		}
		return nil
	}
	doc, err := s.fetchJWKS(ctx, l, jwksURL)
	if err != nil {
		return errors.New("无法读取目标 Nomad 签名公钥")
	}
	keys, err := JWKSToPEM(doc)
	if err != nil || len(keys) == 0 {
		return errors.New("目标 Nomad 未发布有效签名公钥")
	}
	trusted := make(map[string]bool, len(cfg.Data.PubKeys))
	for _, key := range cfg.Data.PubKeys {
		trusted[strings.TrimSpace(key)] = true
	}
	for _, key := range keys {
		if !trusted[strings.TrimSpace(key)] {
			return errors.New("目标 JWT 挂载缺少目标 Nomad 签名公钥")
		}
	}
	return nil
}
