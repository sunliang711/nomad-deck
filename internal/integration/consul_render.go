package integration

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"nomad-deck/internal/nomad"
)

// TypeNomadConsul is the Nomad -> Consul ACL + Connect + Workload Identity integration.
const TypeNomadConsul = "nomad_consul"

// ConsulSide contains all settings rendered into Nomad's 65-consul.hcl for one node role.
type ConsulSide struct {
	Address           string
	GRPCAddress       string
	GRPCTLS           bool
	SSL               bool
	VerifySSL         bool
	CAPath            string
	Token             string
	ServiceAuthMethod string
	TaskAuthMethod    string
	Audience          []string
	IdentityTTL       string
	ServerAutoJoin    bool
	ClientAutoJoin    bool
}

// ConsulSideForMember returns the node-role flags for Nomad server, client, or both.
func ConsulSideForMember(base ConsulSide, role string, tls bool, grpcAddr, token string) ConsulSide {
	cs := base
	cs.Token = token
	cs.ServerAutoJoin = nomad.IsServer(role)
	cs.ClientAutoJoin = nomad.IsClient(role)
	if cs.ClientAutoJoin && grpcAddr != "" {
		cs.GRPCAddress = grpcAddr
		cs.GRPCTLS = tls
	} else {
		cs.GRPCAddress = ""
		cs.GRPCTLS = false
	}
	return cs
}

// RenderNomadConsul renders Nomad's 65-consul.hcl integration fragment.
func RenderNomadConsul(c ConsulSide, role string) string {
	var b strings.Builder
	b.WriteString("# Managed by NomadDeck integration - do not edit directly\nconsul {\n")
	fmt.Fprintf(&b, "  address = %q\n", c.Address)
	if c.GRPCAddress != "" {
		fmt.Fprintf(&b, "  grpc_address = %q\n", c.GRPCAddress)
		if c.GRPCTLS && c.CAPath != "" {
			fmt.Fprintf(&b, "  grpc_ca_file = %q\n", c.CAPath)
		}
	}
	if c.SSL {
		b.WriteString("  ssl        = true\n")
		fmt.Fprintf(&b, "  verify_ssl = %t\n", c.VerifySSL)
		if c.CAPath != "" {
			fmt.Fprintf(&b, "  ca_file    = %q\n", c.CAPath)
		}
	} else {
		b.WriteString("  ssl = false\n")
	}
	if c.Token != "" {
		fmt.Fprintf(&b, "  token = %q\n", c.Token)
	}
	if nomad.IsServer(role) {
		if c.ServiceAuthMethod != "" {
			fmt.Fprintf(&b, "  service_auth_method = %q\n", c.ServiceAuthMethod)
		}
		if c.TaskAuthMethod != "" {
			fmt.Fprintf(&b, "  task_auth_method    = %q\n", c.TaskAuthMethod)
		}
		aud := c.Audience
		if len(aud) == 0 {
			aud = []string{"consul.io"}
		}
		ttl := c.IdentityTTL
		if ttl == "" {
			ttl = "1h"
		}
		b.WriteString("  service_identity {\n")
		fmt.Fprintf(&b, "    aud = %s\n", hclStringList(aud))
		fmt.Fprintf(&b, "    ttl = %q\n", ttl)
		b.WriteString("  }\n")
		b.WriteString("  task_identity {\n")
		fmt.Fprintf(&b, "    aud = %s\n", hclStringList(aud))
		fmt.Fprintf(&b, "    ttl = %q\n", ttl)
		b.WriteString("  }\n")
	}
	b.WriteString("  auto_advertise = true\n")
	if nomad.IsServer(role) {
		b.WriteString("  server_auto_join = true\n")
	}
	if nomad.IsClient(role) {
		b.WriteString("  client_auto_join = true\n")
	}
	b.WriteString("}\n")
	return b.String()
}

func hclStringList(xs []string) string {
	quoted := make([]string, len(xs))
	for i, x := range xs {
		quoted[i] = strconv.Quote(x)
	}
	return "[" + strings.Join(quoted, ", ") + "]"
}

// NomadConsulSHA256 digests rendered per-node 65-consul.hcl contents plus Consul's CA PEM.
func NomadConsulSHA256(perNodeHCL []string, caBundle string) string {
	sorted := append([]string(nil), perNodeHCL...)
	sort.Strings(sorted)
	h := sha256.New()
	for _, entry := range sorted {
		h.Write([]byte(entry))
		h.Write([]byte{0})
	}
	h.Write([]byte(strings.TrimSpace(caBundle)))
	return hex.EncodeToString(h.Sum(nil))
}

// NomadServerConsulPolicyName returns the managed Consul ACL policy name for Nomad servers.
func NomadServerConsulPolicyName(integrationID string) string {
	return "nomad-deck-srv-" + authSlug(integrationID)
}

// NomadClientConsulPolicyName returns the managed Consul ACL policy name for Nomad clients.
func NomadClientConsulPolicyName(integrationID string) string {
	return "nomad-deck-cli-" + authSlug(integrationID)
}

// RenderNomadServerConsulPolicy returns the Consul ACL policy HCL required by Nomad servers.
func RenderNomadServerConsulPolicy() string {
	return strings.TrimSpace(`
agent_prefix "" {
  policy = "read"
}

node_prefix "" {
  policy = "write"
}

service_prefix "" {
  policy = "write"
}

acl = "write"
`) + "\n"
}

// RenderNomadClientConsulPolicy returns the Consul ACL policy HCL required by Nomad clients.
func RenderNomadClientConsulPolicy() string {
	return strings.TrimSpace(`
agent_prefix "" {
  policy = "read"
}

node_prefix "" {
  policy = "read"
}

service_prefix "" {
  policy = "write"
}

key_prefix "" {
  policy = "read"
}
`) + "\n"
}

// RenderConsulTaskPolicy renders a Consul ACL Policy HCL for a task workload role.
// For nomad_consul integrations:
//   - mode "explicit": key_prefix "<prefix>" { policy = "read" }
//   - mode "templated": key_prefix "<prefix>" { policy = "write" }
//
// plus optional custom_policy_hcl rules.
func RenderConsulTaskPolicy(r RoleSpec) string {
	var b strings.Builder
	perm := "read"
	if r.Mode == "templated" {
		perm = "write"
	}
	for _, p := range r.SecretPaths {
		prefix := strings.TrimLeft(strings.TrimSpace(p), "/")
		if prefix == "" {
			continue
		}
		fmt.Fprintf(&b, "key_prefix %q {\n  policy = %q\n}\n\n", prefix, perm)
	}
	if strings.TrimSpace(r.CustomHCL) != "" {
		b.WriteString(strings.TrimSpace(r.CustomHCL))
		b.WriteByte('\n')
	}
	return strings.TrimSpace(b.String()) + "\n"
}

// RenderConsulBindingSelector compiles bound_claims into a Consul go-bexpr BindingRule selector.
func RenderConsulBindingSelector(claims map[string]string) string {
	keys := make([]string, 0, len(claims))
	for k := range claims {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("value.%s == %s", k, strconv.Quote(claims[k])))
	}
	return strings.Join(parts, " and ")
}

// RenderConsulAuthMethodConfig renders the Consul JWT AuthMethod Config map.
func RenderConsulAuthMethodConfig(jwksURL, caPEM string, pubKeys []string, jwksMode string, audiences []string) map[string]any {
	if len(audiences) == 0 {
		audiences = []string{"consul.io"}
	}
	cfg := map[string]any{
		"BoundAudiences": audiences,
		"ClaimMappings": map[string]string{
			"nomad_namespace": "nomad_namespace",
			"nomad_job_id":    "nomad_job_id",
			"nomad_task":      "nomad_task",
			"nomad_service":   "nomad_service",
		},
	}
	if jwksMode == "static" {
		cfg["JWTValidationPubKeys"] = pubKeys
		return cfg
	}
	cfg["JWKSURL"] = jwksURL
	if strings.TrimSpace(caPEM) != "" {
		cfg["JWKSCACert"] = caPEM
	}
	return cfg
}

// ConsulJobExample renders an example Nomad job for a Consul task workload role or Connect service.
func ConsulJobExample(r RoleSpec, opt JobExampleOptions) string {
	ns := r.BoundClaims["nomad_namespace"]
	if ns == "" {
		ns = "default"
	}
	job := r.BoundClaims["nomad_job_id"]
	kind := opt.TemplateKind
	if kind == "" {
		kind = "probe"
	}
	kvKey := strings.TrimLeft(strings.TrimSpace(opt.SecretPath), "/")
	if kvKey == "" && len(r.SecretPaths) > 0 {
		kvKey = strings.TrimLeft(strings.TrimSpace(r.SecretPaths[0]), "/")
		if strings.HasSuffix(kvKey, "/") || kvKey == "" {
			kvKey += "config"
		}
	}
	if kvKey == "" {
		kvKey = "apps/demo/message"
	}

	switch kind {
	case "connect":
		if job == "" {
			job = "consul-connect-demo"
		}
		return fmt.Sprintf(`job %q {
  datacenters = ["dc1"]
  namespace   = %q
  type        = "service"

  group "backend" {
    count = 1

    network {
      mode = "bridge"
    }

    service {
      name = "demo-backend"
      port = "5678"

      connect {
        sidecar_service {}
      }
    }

    task "api" {
      driver = "docker"

      config {
        image = "hashicorp/http-echo:1.0"
        args  = ["-listen=:5678", "-text=hello-from-consul-connect"]
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }

  group "frontend" {
    count = 1

    network {
      mode = "bridge"
      port "http" {
        to = 8080
      }
    }

    service {
      name = "demo-frontend"
      port = "8080"

      connect {
        sidecar_service {
          proxy {
            upstreams {
              destination_name = "demo-backend"
              local_bind_port  = 9001
            }
          }
        }
      }
    }

    task "web" {
      driver = "docker"

      config {
        image   = "busybox:1.36"
        command = "/bin/sh"
        args    = ["-c", "echo 'Upstream via Connect at http://127.0.0.1:9001'; while true; do { printf 'HTTP/1.1 200 OK\\r\\n\\r\\n'; wget -qO- http://127.0.0.1:9001 || echo upstream-blocked; } | nc -l -p 8080; done"]
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
`, job, ns)

	case "docker_env", "docker_file":
		if job == "" {
			job = "consul-kv-app"
		}
		return fmt.Sprintf(`job %q {
  datacenters = ["dc1"]
  namespace   = %q
  type        = "service"

  group "app" {
    count = 1

    task "web" {
      driver = "docker"

      identity {
        name = "consul_default"
        aud  = ["consul.io"]
        ttl  = "1h"
        file = true
      }

      config {
        image   = "alpine:3.20"
        command = "/bin/sh"
        args    = ["-c", "test -s /local/consul.env || exit 1; cat /local/consul.env; sleep 3600"]
      }

      template {
        destination = "local/consul.env"
        change_mode = "restart"
        data        = <<EOT
CONSUL_KV_VALUE={{ keyOrDefault %q "missing" }}
EOT
      }

      resources {
        cpu    = 100
        memory = 128
      }
    }
  }
}
`, job, ns, kvKey)

	default:
		if job == "" {
			job = "consul-probe"
		}
		return fmt.Sprintf(`job %q {
  datacenters = ["dc1"]
  namespace   = %q
  type        = "batch"

  group "probe" {
    task "read" {
      driver = "docker"

      identity {
        name = "consul_default"
        aud  = ["consul.io"]
        ttl  = "1h"
        file = true
      }

      config {
        image   = "busybox:1.36"
        command = "/bin/sh"
        args    = ["-c", "test -s \"$NOMAD_SECRETS_DIR/consul_default.jwt\" && test -s local/kv.txt && echo \"consul identity ok; kv=$(cat local/kv.txt)\""]
      }

      template {
        destination = "local/kv.txt"
        data        = <<EOT
{{ keyOrDefault %q "ok" }}
EOT
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
`, job, ns, kvKey)
	}
}
