package jobs

import (
	"context"
	"fmt"

	"nomad-deck/internal/db"
)

// CA files NomadDeck places on Nomad nodes that jobs may bind-mount.
const (
	nodeVaultCA  = "/opt/nomad-deck/nomad/etc/nomad.d/tls/vault-ca.crt"
	nodeConsulCA = "/opt/nomad-deck/nomad/etc/nomad.d/tls/consul-ca.crt"
	nodeNomadCA  = "/opt/nomad-deck/nomad/etc/nomad.d/tls/ca.pem"
)

// checkCAMounts verifies that the CA files a job bind-mounts exist on the
// nodes, which depends on cluster TLS and on the applied integrations.
func (r *preflightRun) checkCAMounts(ctx context.Context, groups []groupRequirements) {
	clMeta, _ := db.GetCluster(ctx, r.s.DB.Reader, r.clusterID)
	for _, g := range groups {
		for _, bind := range g.dockerHostBinds {
			switch bind.src {
			case nodeVaultCA:
				r.checkVaultCAMount(bind)
			case nodeConsulCA:
				r.checkConsulCAMount(bind)
			case nodeNomadCA:
				r.checkNomadCAMount(bind, clMeta)
			}
		}
	}
}

func (r *preflightRun) vaultTLSApplied() bool {
	for _, ig := range r.igs {
		if ig.Status == "applied" && ig.NomadSideEnabled && ig.VaultTLSEnabled {
			return true
		}
	}
	return false
}

func (r *preflightRun) checkVaultCAMount(bind dockerBindRef) {
	if len(r.igs) == 0 && r.s.VaultInspector == nil {
		return
	}
	if r.vaultTLSApplied() {
		r.addCheck(PreflightCheck{
			ID:       "ca_mount:vault-ca",
			Kind:     "ca_mount",
			Status:   "ok",
			Title:    "节点 Vault CA 证书已分发",
			TitleEn:  "Vault CA certificate present on nodes",
			Detail:   fmt.Sprintf("已启用带 TLS 的 Nomad-Vault 联动，节点存在 %s。", bind.src),
			DetailEn: fmt.Sprintf("TLS Nomad-Vault integration is active; %s is provisioned on nodes.", bind.src),
		})
		return
	}
	msg := r.add("Task %q 在 docker volumes 挂载了 Vault CA（%s），但当前 Nomad 集群尚未应用带 TLS 的 Nomad-Vault 联动，节点上不存在该文件。", bind.task, bind.src)
	r.addCheck(PreflightCheck{
		ID:        "ca_mount:vault-ca",
		Kind:      "ca_mount",
		Status:    "error",
		Title:     "节点缺少 Vault CA 证书文件",
		TitleEn:   "Vault CA file missing on nodes",
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Task %q mounts Vault CA (%s), but no TLS-enabled Nomad-Vault integration is applied yet.", bind.task, bind.src),
		FixAction: linkFix("/integrations", "前往集群联动", "Open Integrations"),
	})
}

func (r *preflightRun) checkConsulCAMount(bind dockerBindRef) {
	ref := r.consulRef
	if ref == nil && r.s.ConsulInspector == nil {
		return
	}
	if ref != nil && ref.Status == "applied" && ref.NomadSideEnabled && ref.ConsulTLSEnabled {
		r.addCheck(PreflightCheck{
			ID:       "ca_mount:consul-ca",
			Kind:     "ca_mount",
			Status:   "ok",
			Title:    "节点 Consul CA 证书已分发",
			TitleEn:  "Consul CA certificate present on nodes",
			Detail:   fmt.Sprintf("已启用带 TLS 的 Nomad-Consul 联动，节点存在 %s。", bind.src),
			DetailEn: fmt.Sprintf("TLS Nomad-Consul integration is active; %s is provisioned on nodes.", bind.src),
		})
		return
	}
	msg := r.add("Task %q 在 docker volumes 挂载了 Consul CA（%s），但当前 Nomad 集群尚未应用带 TLS 的 Nomad-Consul 联动，节点上不存在该文件。", bind.task, bind.src)
	r.addCheck(PreflightCheck{
		ID:        "ca_mount:consul-ca",
		Kind:      "ca_mount",
		Status:    "error",
		Title:     "节点缺少 Consul CA 证书文件",
		TitleEn:   "Consul CA file missing on nodes",
		Detail:    msg,
		DetailEn:  fmt.Sprintf("Task %q mounts Consul CA (%s), but no TLS-enabled Nomad-Consul integration is applied yet.", bind.task, bind.src),
		FixAction: linkFix("/integrations", "前往集群联动", "Open Integrations"),
	})
}

func (r *preflightRun) checkNomadCAMount(bind dockerBindRef, clMeta *db.Cluster) {
	switch {
	case clMeta == nil:
	case clMeta.TLSEnabled:
		r.addCheck(PreflightCheck{
			ID:       "ca_mount:nomad-ca",
			Kind:     "ca_mount",
			Status:   "ok",
			Title:    "节点 Nomad CA 证书已就绪",
			TitleEn:  "Nomad CA certificate ready on nodes",
			Detail:   fmt.Sprintf("集群已启用 TLS，节点存在 %s。", bind.src),
			DetailEn: fmt.Sprintf("Nomad TLS is enabled; %s is present on nodes.", bind.src),
		})
	default:
		msg := r.add("Task %q 在 docker volumes 挂载了 Nomad CA（%s），但当前集群未启用 TLS，节点上不存在该文件。", bind.task, bind.src)
		r.addCheck(PreflightCheck{
			ID:        "ca_mount:nomad-ca",
			Kind:      "ca_mount",
			Status:    "error",
			Title:     "节点缺少 Nomad CA 证书文件",
			TitleEn:   "Nomad CA file missing on nodes",
			Detail:    msg,
			DetailEn:  fmt.Sprintf("Task %q mounts Nomad CA (%s), but TLS is not enabled on this Nomad cluster.", bind.task, bind.src),
			FixAction: linkFix(r.configURL, "查看集群配置", "Cluster Config"),
		})
	}
}
