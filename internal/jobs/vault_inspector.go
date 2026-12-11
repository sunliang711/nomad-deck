package jobs

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"nomad-deck/internal/db"
	"nomad-deck/internal/integration"
	"nomad-deck/internal/vault"
)

// NewVaultInspector builds the Service.VaultInspector callback that inspects live
// Nomad-Vault integrations, Vault KV v2 mounts, and KV secret keys.
func NewVaultInspector(d *db.DB, ints *integration.Service, vlt *vault.Service) func(ctx context.Context, clusterID string) ([]VaultIntegrationRef, KVSecretChecker) {
	return func(ctx context.Context, clusterID string) ([]VaultIntegrationRef, KVSecretChecker) {
		if ints == nil {
			return nil, nil
		}
		is, err := ints.List(ctx)
		if err != nil {
			return nil, nil
		}
		clients := map[string]*vault.Client{}
		clientFor := func(vaultID string) *vault.Client {
			if c, ok := clients[vaultID]; ok {
				return c
			}
			if vlt == nil || vaultID == "" {
				clients[vaultID] = nil
				return nil
			}
			c, err := vlt.AdminClient(ctx, vaultID)
			if err != nil {
				clients[vaultID] = nil
				return nil
			}
			clients[vaultID] = c
			return c
		}
		var refs []VaultIntegrationRef
		for _, i := range is {
			if i.SourceClusterID != clusterID || i.Type != integration.TypeNomadVault {
				continue
			}
			ref := VaultIntegrationRef{
				ID:                i.ID,
				Name:              i.Name,
				Status:            i.Status,
				NomadSideEnabled:  i.NomadSideEnabled,
				TargetClusterID:   i.TargetClusterID,
				TargetClusterName: i.TargetCluster,
				ConfigDrifted:     i.ConfigDrifted,
				DriftReasons:      i.DriftReasons,
			}
			if d != nil {
				if dst, err := db.GetCluster(ctx, d.Reader, i.TargetClusterID); err == nil && dst != nil {
					ref.VaultTLSEnabled = dst.TLSEnabled
				}
			}
			if vc := clientFor(i.TargetClusterID); vc != nil {
				if mounts, err := vc.ListMounts(ctx); err == nil {
					ref.KVMountsQueried = true
					for p, m := range mounts {
						if m.Type == "kv" && m.Options["version"] == "2" {
							ref.KVMounts = append(ref.KVMounts, strings.Trim(p, "/"))
						}
					}
				}
			}
			for _, ro := range i.Roles {
				ref.Roles = append(ref.Roles, VaultRoleRef{
					ID:              ro.ID,
					RoleName:        ro.RoleName,
					PolicyName:      ro.PolicyName,
					Status:          ro.Status,
					BoundNamespace:  ro.BoundClaims["nomad_namespace"],
					PolicyMode:      ro.PolicyMode,
					SecretPaths:     ro.SecretPaths,
					CustomPolicyHCL: ro.CustomPolicy,
					TokenPeriod:     ro.TokenPeriod,
				})
			}
			refs = append(refs, ref)
		}
		checker := func(vaultClusterID, mount, path string) (map[string]bool, bool, error) {
			vc := clientFor(vaultClusterID)
			if vc == nil {
				return nil, false, fmt.Errorf("vault client unavailable")
			}
			sec, err := vc.KVRead(ctx, mount, path, true, 0)
			if err != nil {
				if vault.StatusOf(err) == http.StatusNotFound {
					return nil, false, nil
				}
				return nil, false, err
			}
			keys := map[string]bool{}
			if sec != nil {
				for k := range sec.Data {
					keys[k] = true
				}
			}
			return keys, true, nil
		}
		return refs, checker
	}
}
