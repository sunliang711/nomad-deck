package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/consul"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/nomad"
)

func TestNomadConsulRenderAndOptionACoexistence(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "it.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	keys, _ := crypto.NewKeyringForTest(bytes.Repeat([]byte{7}, 32))
	s := &Service{DB: d, Keys: keys, Audit: &audit.Recorder{DB: d, Log: log}, Log: log}

	now := time.Now()
	cCfg, _ := json.Marshal(consul.Settings{})
	for _, cl := range []*db.Cluster{
		{ID: "n1", Name: "nomad-main", Type: "nomad", Mode: "single", TLSEnabled: true, CACertPEM: "NOMAD-CA", PublicAPIURL: "https://10.0.0.10:4646", CreatedAt: now, UpdatedAt: now},
		{ID: "v1", Name: "vault-main", Type: "vault", Mode: "single", TLSEnabled: true, CACertPEM: "VAULT-CA", PublicAPIURL: "https://10.0.0.11:8200", CreatedAt: now, UpdatedAt: now},
		{ID: "c1", Name: "consul-main", Type: "consul", Mode: "single", TLSEnabled: true, CACertPEM: "CONSUL-CA", ConfigJSON: string(cCfg), CreatedAt: now, UpdatedAt: now},
	} {
		if err := db.InsertCluster(ctx, d.Writer, cl); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.InsertSSHKey(ctx, d.Writer, &db.SSHKey{
		ID: "k1", Name: "default", Algorithm: "ed25519", PublicKey: "p",
		PrivateKeyEncrypted: "ct", Fingerprint: "fp", IsDefault: true, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	for _, h := range []*db.Node{
		{ID: "h1", Name: "node-1", Host: "10.0.0.10", SSHPort: 22, SSHUser: "root", SSHKeyID: "k1", Status: "online", CreatedAt: now, UpdatedAt: now},
		{ID: "h2", Name: "node-2", Host: "10.0.0.20", SSHPort: 22, SSHUser: "root", SSHKeyID: "k1", Status: "online", CreatedAt: now, UpdatedAt: now},
	} {
		if err := db.InsertNode(ctx, d.Writer, h); err != nil {
			t.Fatal(err)
		}
	}
	// Nomad on h1 (colocated with Consul client) and h2 (remote-only Nomad client).
	// Consul server on h1 (Wait: put Consul client on h1 and Consul server on a 3rd host, or server on h1).
	for _, m := range []*db.ClusterNode{
		{ID: "nm1", ClusterID: "n1", ClusterType: "nomad", NodeID: "h1", Role: nomad.RoleServer, APIAddr: "https://10.0.0.10:4646", InstallState: "installed", CreatedAt: now, UpdatedAt: now},
		{ID: "nm2", ClusterID: "n1", ClusterType: "nomad", NodeID: "h2", Role: nomad.RoleClient, APIAddr: "https://10.0.0.20:4646", InstallState: "installed", CreatedAt: now, UpdatedAt: now},
		{ID: "cm1", ClusterID: "c1", ClusterType: "consul", NodeID: "h1", Role: consul.RoleServer, APIAddr: "https://10.0.0.10:8501", AdvertiseAddr: "10.0.0.10", InstallState: "installed", CreatedAt: now, UpdatedAt: now},
	} {
		if err := db.InsertClusterNode(ctx, d.Writer, m); err != nil {
			t.Fatal(err)
		}
	}

	actor := audit.Actor{Name: "tester"}
	if _, err := s.Create(ctx, actor, Input{Name: "nomad-vault", SourceClusterID: "n1", TargetClusterID: "v1"}); err != nil {
		t.Fatalf("create vault integration: %v", err)
	}
	vc, err := s.Create(ctx, actor, Input{Name: "nomad-consul", SourceClusterID: "n1", TargetClusterID: "c1"})
	if err != nil {
		t.Fatalf("create consul integration alongside vault: %v", err)
	}
	if vc.Type != TypeNomadConsul {
		t.Fatalf("expected type %s, got %s", TypeNomadConsul, vc.Type)
	}
	if len(vc.Config.Audience) != 1 || vc.Config.Audience[0] != "consul.io" {
		t.Fatalf("unexpected default consul aud: %+v", vc.Config.Audience)
	}

	// Add role + check redaction + encrypt tokens directly to verify extraFiles coexistence.
	vc, err = s.PutRole(ctx, actor, vc.ID, "", RoleInput{
		RoleName:    "app-reader",
		SecretPaths: []string{"apps/demo"},
		BoundClaims: map[string]string{"nomad_namespace": "default", "nomad_job_id": "demo"},
	})
	if err != nil {
		t.Fatalf("PutRole consul: %v", err)
	}

	srvEnc, _ := keys.EncryptString("srv-secret-tok", db.IntegrationConsulServerTokenAAD(vc.ID))
	cliEnc, _ := keys.EncryptString("cli-secret-tok", db.IntegrationConsulClientTokenAAD(vc.ID))

	vaultInt, err := db.ListIntegrations(ctx, d.Reader, "n1")
	if err != nil || len(vaultInt) != 2 {
		t.Fatalf("expected 2 integrations on n1, got %v (err=%v)", len(vaultInt), err)
	}
	for _, item := range vaultInt {
		item.NomadSideEnabled = true
		item.Status = "applied"
		if item.Type == TypeNomadConsul {
			var cfg Config
			_ = json.Unmarshal([]byte(item.ConfigJSON), &cfg)
			cfg.ConsulServerTokenEncrypted = srvEnc
			cfg.ConsulServerTokenAccessor = "acc-srv"
			cfg.ConsulClientTokenEncrypted = cliEnc
			cfg.ConsulClientTokenAccessor = "acc-cli"
			b, _ := json.Marshal(cfg)
			item.ConfigJSON = string(b)
			_ = db.UpdateIntegrationConfig(ctx, d.Writer, item, now)
		}
		_ = db.UpdateIntegrationState(ctx, d.Writer, item, now)
	}

	vView, err := s.Get(ctx, vc.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !vView.ConsulTokensReady || vView.Config.ConsulServerTokenEncrypted != "" || vView.Config.ConsulClientTokenEncrypted != "" {
		t.Fatalf("encrypted consul tokens must be redacted from view: %+v", vView.Config)
	}

	// Nomad cluster load for extraFiles.
	nomadCl, _ := db.GetCluster(ctx, d.Reader, "n1")
	colocatedFiles, err := s.extraFiles(ctx, nomadCl, &db.ClusterNode{NodeID: "h1", Role: nomad.RoleClient}, 3)
	if err != nil {
		t.Fatal(err)
	}
	if colocatedFiles["60-vault.hcl"] == "" || colocatedFiles["65-consul.hcl"] == "" {
		t.Fatalf("expected both 60-vault.hcl and 65-consul.hcl, got %v", colocatedFiles)
	}
	if !strings.Contains(colocatedFiles["65-consul.hcl"], `address = "127.0.0.1:8501"`) {
		t.Fatalf("expected colocated loopback address, got:\n%s", colocatedFiles["65-consul.hcl"])
	}
	if !strings.Contains(colocatedFiles["65-consul.hcl"], `grpc_address = "127.0.0.1:8503"`) {
		t.Fatalf("expected colocated connect grpc_address, got:\n%s", colocatedFiles["65-consul.hcl"])
	}
	if colocatedFiles["tls/consul-ca.crt"] != "CONSUL-CA" || colocatedFiles["tls/vault-ca.crt"] != "VAULT-CA" {
		t.Fatalf("expected both CA bundles")
	}

	remoteFiles, err := s.extraFiles(ctx, nomadCl, &db.ClusterNode{NodeID: "h2", Role: nomad.RoleClient}, 3)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(remoteFiles["65-consul.hcl"], `address = "10.0.0.10:8501"`) {
		t.Fatalf("expected remote consul server address, got:\n%s", remoteFiles["65-consul.hcl"])
	}
	if strings.Contains(remoteFiles["65-consul.hcl"], "grpc_address") {
		t.Fatalf("remote-only client must not emit local grpc_address, got:\n%s", remoteFiles["65-consul.hcl"])
	}
}

func TestRenderConsulHelpers(t *testing.T) {
	pol := RenderConsulTaskPolicy(RoleSpec{
		Mode:        "explicit",
		SecretPaths: []string{"/apps/web/", "config/shared"},
		CustomHCL:   `service_prefix "api-" { policy = "read" }`,
	})
	if !strings.Contains(pol, `key_prefix "apps/web/"`) || !strings.Contains(pol, `service_prefix "api-"`) {
		t.Fatalf("unexpected task policy: %s", pol)
	}
	sel := RenderConsulBindingSelector(map[string]string{"nomad_job_id": "web", "nomad_namespace": "prod"})
	if sel != `value.nomad_job_id == "web" and value.nomad_namespace == "prod"` {
		t.Fatalf("unexpected selector: %q", sel)
	}
}
