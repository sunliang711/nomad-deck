package integration

import (
	"context"
	"strings"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

// integrationKind is what differs between integration types: the product
// on the target side and how Nomad is wired to it. Service keeps the shared
// lifecycle (records, roles, locks, tasks, audit) and hands each
// type-specific step to the kind of the integration.
type integrationKind interface {
	// targetAddr is the target address the Nomad side uses, with a warning
	// when it falls back to a single node.
	targetAddr(l *loaded, members []*db.ClusterNode) (addr, warning string)
	// drift lists why the applied configuration no longer matches the clusters.
	drift(ctx context.Context, l *loaded, jwksURL, targetAddr string) []string
	// nomadFiles adds this integration's Nomad config fragments for one member.
	nomadFiles(ctx context.Context, l *loaded, m *db.ClusterNode, gen int, out map[string]string) error
	// nomadSHA is the digest of the Nomad-side configuration it should hold.
	nomadSHA(ctx context.Context, l *loaded) (string, error)
	// writeAuth writes the JWT auth configuration on the target.
	writeAuth(ctx context.Context, l *loaded, log func(string, ...any)) error
	// pushNomadCA writes a new Nomad CA into the target's JWT auth configuration.
	pushNomadCA(ctx context.Context, l *loaded, log func(string, ...any)) error
	plan(ctx context.Context, l *loaded) (*Plan, error)
	apply(ctx context.Context, t *ops.Task, l *loaded, in ApplyInput) error
	// teardown removes the Nomad side and the target objects, then the record.
	teardown(ctx context.Context, t *ops.Task, l *loaded, in ApplyInput) error
	// deleteRole removes an applied role from the target.
	deleteRole(ctx context.Context, l *loaded, r *db.IntegrationRole) error
	doctor(ctx context.Context, actor audit.Actor, l *loaded, in DoctorInput) (*cluster.DoctorReport, error)
	jobExample(sp RoleSpec, opt JobExampleOptions) string
}

// kindMeta is the static description of an integration type.
type kindMeta struct {
	targetType      string // cluster type on the target side
	label           string // target product name in messages
	audience        string // default workload identity audience
	authPathPrefix  string // default auth path is this plus the source cluster slug
	supportsConnect bool   // has the Consul Connect example job
	// validateRolePaths checks a role's policy mode and paths.
	validateRolePaths func(in *RoleInput) error
	newKind           func(s *Service) integrationKind
}

var kinds = map[string]kindMeta{
	TypeNomadVault: {targetType: "vault", label: "Vault", audience: "vault.io", authPathPrefix: "jwt-nomad-",
		validateRolePaths: validateVaultRolePaths,
		newKind:           func(s *Service) integrationKind { return vaultKind{s} }},
	TypeNomadConsul: {targetType: "consul", label: "Consul", audience: "consul.io", authPathPrefix: "nomad-consul-",
		supportsConnect: true, validateRolePaths: validateConsulRolePaths,
		newKind: func(s *Service) integrationKind { return consulKind{s} }},
}

// metaOf describes an integration type; records of an unknown type are
// handled as Vault integrations, the original and default type.
func metaOf(typ string) kindMeta {
	if m, ok := kinds[typ]; ok {
		return m
	}
	return kinds[TypeNomadVault]
}

func (s *Service) kind(typ string) integrationKind { return metaOf(typ).newKind(s) }

// typeForTarget is the integration type that targets a cluster type.
func typeForTarget(clusterType string) string {
	for typ, m := range kinds {
		if m.targetType == clusterType {
			return typ
		}
	}
	return ""
}

func defaultAuthPathFor(typ, srcName string) string {
	p := metaOf(typ).authPathPrefix + authSlug(srcName)
	if len(p) > 63 {
		p = strings.TrimRight(p[:63], "-_")
	}
	return p
}
