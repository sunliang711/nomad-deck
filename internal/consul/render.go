package consul

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclsyntax"

	"nomad-deck/internal/sshx"
)

// VersionBinary returns the installed binary path of a version.
func VersionBinary(version string) string { return VersionsDir + "/consul-" + version + "/consul" }

// GenerationDir returns a config generation directory.
func GenerationDir(gen int) string { return ReleasesDir + "/" + strconv.Itoa(gen) }

// GenerateGossipKey returns a 32-byte base64-encoded Serf gossip key.
func GenerateGossipKey() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(b), nil
}

func hostPort(host string, port int) string {
	if strings.Contains(host, ":") && !strings.HasPrefix(host, "[") {
		host = "[" + host + "]"
	}
	return host + ":" + strconv.Itoa(port)
}

func scheme(tls bool) string {
	if tls {
		return "https"
	}
	return "http"
}

// APIAddr returns the node HTTP(S) API address.
func APIAddr(host string, port int, tls bool) string {
	return scheme(tls) + "://" + hostPort(host, port)
}

func quoteList(xs []string) string {
	q := make([]string, len(xs))
	for i, x := range xs {
		q[i] = strconv.Quote(x)
	}
	return "[" + strings.Join(q, ", ") + "]"
}

// NodeConfig is everything needed to render one Consul member's config generation.
type NodeConfig struct {
	Datacenter       string
	NodeName         string
	Role             string
	Advertise        string
	ClusterAdvertise string
	HTTPPort         int
	HTTPSPort        int
	GRPCPort         int
	GRPCTLSPort      int
	ServerPort       int
	SerfLANPort      int
	DNSPort          int
	Generation       int
	Servers          []string
	BootstrapN       int
	GossipKey        string
	TLS              bool
	VerifyHTTPS      bool
	EnableConnect    bool
	UI               UISettings
	Telemetry        bool
	AgentToken       string
	DNSToken         string
	ClusterCustomHCL string
	NodeCustomHCL    string
}

func (c NodeConfig) clusterAdvertise() string {
	if c.ClusterAdvertise != "" {
		return c.ClusterAdvertise
	}
	return c.Advertise
}

// GenerationFile is one file of a config generation.
type GenerationFile struct {
	Name    string
	Content []byte
	Mode    string
	SHA256  string
}

// RenderBase renders 10-base.hcl.
func RenderBase(c NodeConfig) string {
	var b strings.Builder
	cadv := c.clusterAdvertise()
	fmt.Fprintf(&b, "%s\n", ManagedMark)
	fmt.Fprintf(&b, "datacenter     = %q\n", c.Datacenter)
	fmt.Fprintf(&b, "node_name      = %q\n", c.NodeName)
	fmt.Fprintf(&b, "data_dir       = %q\n", DataDir)
	fmt.Fprintf(&b, "bind_addr      = \"0.0.0.0\"\n")
	fmt.Fprintf(&b, "client_addr    = \"0.0.0.0\"\n")
	fmt.Fprintf(&b, "advertise_addr = %q\n", cadv)
	fmt.Fprintf(&b, "log_level      = \"INFO\"\n\n")

	if c.TLS {
		fmt.Fprintf(&b, "ports {\n")
		fmt.Fprintf(&b, "  http     = -1\n")
		fmt.Fprintf(&b, "  https    = %d\n", c.HTTPSPort)
		fmt.Fprintf(&b, "  grpc     = -1\n")
		if c.EnableConnect {
			fmt.Fprintf(&b, "  grpc_tls = %d\n", c.GRPCTLSPort)
		} else {
			fmt.Fprintf(&b, "  grpc_tls = -1\n")
		}
		fmt.Fprintf(&b, "  server   = %d\n", c.ServerPort)
		fmt.Fprintf(&b, "  serf_lan = %d\n", c.SerfLANPort)
		fmt.Fprintf(&b, "  serf_wan = -1\n")
		fmt.Fprintf(&b, "  dns      = %d\n", c.DNSPort)
		fmt.Fprintf(&b, "}\n\n")
		fmt.Fprintf(&b, "addresses {\n  https    = \"0.0.0.0\"\n  grpc_tls = \"127.0.0.1\"\n  dns      = \"127.0.0.1\"\n}\n\n")
	} else {
		fmt.Fprintf(&b, "ports {\n")
		fmt.Fprintf(&b, "  http     = %d\n", c.HTTPPort)
		fmt.Fprintf(&b, "  https    = -1\n")
		if c.EnableConnect {
			fmt.Fprintf(&b, "  grpc     = %d\n", c.GRPCPort)
		} else {
			fmt.Fprintf(&b, "  grpc     = -1\n")
		}
		fmt.Fprintf(&b, "  grpc_tls = -1\n")
		fmt.Fprintf(&b, "  server   = %d\n", c.ServerPort)
		fmt.Fprintf(&b, "  serf_lan = %d\n", c.SerfLANPort)
		fmt.Fprintf(&b, "  serf_wan = -1\n")
		fmt.Fprintf(&b, "  dns      = %d\n", c.DNSPort)
		fmt.Fprintf(&b, "}\n\n")
		fmt.Fprintf(&b, "addresses {\n  http = \"0.0.0.0\"\n  grpc = \"127.0.0.1\"\n  dns  = \"127.0.0.1\"\n}\n\n")
	}

	if c.GossipKey != "" {
		fmt.Fprintf(&b, "encrypt = %q\n\n", c.GossipKey)
	}

	if IsServer(c.Role) {
		fmt.Fprintf(&b, "server           = true\n")
		fmt.Fprintf(&b, "bootstrap_expect = %d\n", c.BootstrapN)
		var join []string
		for _, s := range c.Servers {
			if s != cadv {
				join = append(join, hostPort(s, c.SerfLANPort))
			}
		}
		if len(join) > 0 {
			fmt.Fprintf(&b, "retry_join       = %s\n", quoteList(join))
		}
	} else {
		var join []string
		for _, s := range c.Servers {
			join = append(join, hostPort(s, c.SerfLANPort))
		}
		fmt.Fprintf(&b, "server     = false\n")
		if len(join) > 0 {
			fmt.Fprintf(&b, "retry_join = %s\n", quoteList(join))
		}
	}

	fmt.Fprintf(&b, "\nacl {\n  enabled                  = true\n  default_policy           = \"deny\"\n  down_policy              = \"extend-cache\"\n  enable_token_persistence = true\n}\n")
	return b.String()
}

// RenderConnect renders 20-connect.hcl.
func RenderConnect(c NodeConfig) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\nconnect {\n  enabled = %t\n}\n", ManagedMark, c.EnableConnect)
	return b.String()
}

// RenderTLS renders 30-tls.hcl using Consul's unified tls block.
// grpc.verify_incoming is explicitly false because Nomad Envoy sidecars do
// not present client certificates on the local gRPC TLS listener.
func RenderTLS(c NodeConfig) string {
	dir := GenerationDir(c.Generation)
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n", ManagedMark)
	if !c.TLS {
		fmt.Fprintf(&b, "# TLS is disabled for this non-production cluster (allow_insecure_http).\n")
		return b.String()
	}
	fmt.Fprintf(&b, "tls {\n")
	fmt.Fprintf(&b, "  defaults {\n")
	fmt.Fprintf(&b, "    ca_file         = %q\n", dir+"/tls/ca.pem")
	fmt.Fprintf(&b, "    cert_file       = %q\n", dir+"/tls/agent.pem")
	fmt.Fprintf(&b, "    key_file        = %q\n", dir+"/tls/agent-key.pem")
	fmt.Fprintf(&b, "    verify_incoming = true\n")
	fmt.Fprintf(&b, "    verify_outgoing = true\n")
	fmt.Fprintf(&b, "  }\n")
	fmt.Fprintf(&b, "  https {\n")
	fmt.Fprintf(&b, "    verify_incoming = %t\n", c.VerifyHTTPS)
	fmt.Fprintf(&b, "  }\n")
	fmt.Fprintf(&b, "  grpc {\n")
	fmt.Fprintf(&b, "    verify_incoming = false\n")
	fmt.Fprintf(&b, "  }\n")
	fmt.Fprintf(&b, "  internal_rpc {\n")
	fmt.Fprintf(&b, "    verify_server_hostname = true\n")
	fmt.Fprintf(&b, "  }\n")
	fmt.Fprintf(&b, "}\n")
	return b.String()
}

// RenderTokens renders 35-tokens.hcl. Like the TLS key it is written root:consul
// 0640: the agent runs as the unprivileged consul user and must read it.
func RenderTokens(c NodeConfig) string {
	if c.AgentToken == "" && c.DNSToken == "" {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s\nacl {\n  tokens {\n", ManagedMark)
	if c.AgentToken != "" {
		fmt.Fprintf(&b, "    agent = %q\n", c.AgentToken)
	}
	if c.DNSToken != "" {
		fmt.Fprintf(&b, "    dns   = %q\n", c.DNSToken)
	}
	fmt.Fprintf(&b, "  }\n}\n")
	return b.String()
}

// RenderUI renders 40-ui.hcl.
func RenderUI(c NodeConfig) string {
	return fmt.Sprintf("%s\nui_config {\n  enabled = %t\n}\n", ManagedMark, !c.UI.Disabled)
}

// RenderTelemetry renders 45-telemetry.hcl.
func RenderTelemetry(c NodeConfig) string {
	if !c.Telemetry {
		return fmt.Sprintf("%s\ntelemetry {\n  prometheus_retention_time = \"0s\"\n}\n", ManagedMark)
	}
	return fmt.Sprintf("%s\ntelemetry {\n  prometheus_retention_time = \"60s\"\n  disable_hostname          = true\n}\n", ManagedMark)
}

const maxCustomHCLBytes = 64 << 10

var (
	protectedTopAttrs = map[string]string{
		"data_dir":         "数据目录由 NomadDeck 托管",
		"bind_addr":        "监听地址由 NomadDeck 托管",
		"client_addr":      "客户端监听地址由 NomadDeck 托管",
		"advertise_addr":   "节点通告地址由 NomadDeck 托管",
		"datacenter":       "Datacenter 需在集群创建时指定",
		"node_name":        "节点名称由 NomadDeck 托管",
		"server":           "节点角色由 NomadDeck 托管",
		"bootstrap_expect": "Raft 仲裁数量由集群成员托管",
		"retry_join":       "集群发现列表由 NomadDeck 托管",
		"encrypt":          "Gossip 加密密钥由 NomadDeck 托管（请使用密钥轮换）",
	}
	protectedTopBlocks = map[string]string{
		"tls":       "TLS 证书与校验由 NomadDeck 托管",
		"acl":       "ACL 与 Token 由 NomadDeck 托管",
		"ports":     "端口配置由 NomadDeck 托管",
		"addresses": "监听地址由 NomadDeck 托管",
		"connect":   "Connect 开关由集群配置托管",
		"ui_config": "UI 开关由集群配置托管",
	}
)

// ValidateCustomHCL verifies that a user-supplied custom HCL snippet parses and
// does not override NomadDeck-managed core settings.
func ValidateCustomHCL(name, src string) error {
	trimmed := strings.TrimSpace(src)
	if trimmed == "" {
		return nil
	}
	if len(trimmed) > maxCustomHCLBytes {
		return badRequest("自定义 HCL 内容不能超过 64 KiB")
	}
	file, diags := hclsyntax.ParseConfig([]byte(trimmed), name, hcl.InitialPos)
	if diags.HasErrors() {
		return badRequest("自定义 HCL 语法错误：%s", diags.Error())
	}
	body, ok := file.Body.(*hclsyntax.Body)
	if !ok {
		return badRequest("自定义 HCL 结构无效")
	}
	for attr := range body.Attributes {
		if reason, blocked := protectedTopAttrs[attr]; blocked {
			return badRequest("自定义 HCL 不允许覆盖顶层配置项 %q（%s）", attr, reason)
		}
	}
	for _, blk := range body.Blocks {
		if reason, blocked := protectedTopBlocks[blk.Type]; blocked {
			return badRequest("自定义 HCL 不允许覆盖托管配置块 %q（%s）", blk.Type, reason)
		}
	}
	return nil
}

// ValidateHCL checks that rendered configuration parses.
func ValidateHCL(name, src string) error {
	_, diags := hclsyntax.ParseConfig([]byte(src), name, hcl.InitialPos)
	if diags.HasErrors() {
		return fmt.Errorf("%s: %s", name, diags.Error())
	}
	return nil
}

// RenderFiles renders every HCL fragment of a Consul member.
func RenderFiles(c NodeConfig) ([]GenerationFile, error) {
	files := []GenerationFile{
		{Name: "10-base.hcl", Content: []byte(RenderBase(c)), Mode: "0640"},
		{Name: "20-connect.hcl", Content: []byte(RenderConnect(c)), Mode: "0640"},
		{Name: "30-tls.hcl", Content: []byte(RenderTLS(c)), Mode: "0640"},
		{Name: "40-ui.hcl", Content: []byte(RenderUI(c)), Mode: "0640"},
		{Name: "45-telemetry.hcl", Content: []byte(RenderTelemetry(c)), Mode: "0640"},
	}
	if tok := RenderTokens(c); tok != "" {
		files = append(files, GenerationFile{Name: "35-tokens.hcl", Content: []byte(tok), Mode: "0640"})
	}
	if strings.TrimSpace(c.ClusterCustomHCL) != "" {
		if err := ValidateCustomHCL("90-cluster-custom.hcl", c.ClusterCustomHCL); err != nil {
			return nil, err
		}
		files = append(files, GenerationFile{Name: "90-cluster-custom.hcl", Content: []byte(ManagedMark + "\n" + strings.TrimSpace(c.ClusterCustomHCL) + "\n"), Mode: "0640"})
	}
	if strings.TrimSpace(c.NodeCustomHCL) != "" {
		if err := ValidateCustomHCL("95-node-custom.hcl", c.NodeCustomHCL); err != nil {
			return nil, err
		}
		files = append(files, GenerationFile{Name: "95-node-custom.hcl", Content: []byte(ManagedMark + "\n" + strings.TrimSpace(c.NodeCustomHCL) + "\n"), Mode: "0640"})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name < files[j].Name })
	for i := range files {
		if strings.HasSuffix(files[i].Name, ".hcl") {
			if err := ValidateHCL(files[i].Name, string(files[i].Content)); err != nil {
				return nil, err
			}
		}
	}
	return files, nil
}

// UnitContent is the systemd unit for Consul (always runs as unprivileged consul user).
const UnitContent = ManagedMark + `
[Unit]
Description=HashiCorp Consul (managed by NomadDeck)
Documentation=https://developer.hashicorp.com/consul/docs
Requires=network-online.target
After=network-online.target

[Service]
Type=notify
User=` + RunUser + `
Group=` + RunUser + `
ExecStart=` + BinLink + ` agent -config-dir=` + ConfigLink + `
ExecReload=/bin/kill --signal HUP $MAINPID
KillMode=process
KillSignal=SIGTERM
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
`

// PrepareScript creates the consul system user, directory layout and systemd unit.
func PrepareScript() string {
	return fmt.Sprintf(`set -e
if ! id %[8]s >/dev/null 2>&1; then
  nologin=$(command -v nologin || echo /bin/false)
  useradd --system --home-dir %[1]s --no-create-home --shell "$nologin" %[8]s
fi
install -d -m 0755 -o root -g root %[1]s %[2]s %[3]s %[4]s
install -d -m 0750 -o root -g %[8]s %[5]s
install -d -m 0700 -o %[8]s -g %[8]s %[6]s
cat > %[7]s.nd-tmp <<'ND_UNIT_EOF'
%[9]sND_UNIT_EOF
mv -f %[7]s.nd-tmp %[7]s
chmod 0644 %[7]s
systemctl daemon-reload
echo "host prepared (service user %[8]s)"
`, Base, BinDir, VersionsDir, EtcDir, ReleasesDir, DataDir, UnitFile, RunUser, UnitContent)
}

// ActivateBinaryScript points the binary links at an installed Consul version.
func ActivateBinaryScript(version string) string {
	bin := VersionBinary(version)
	return fmt.Sprintf(`set -e
test -x %[1]s
%[1]s version | head -1
ln -sfn %[1]s %[2]s.nd-tmp && mv -Tf %[2]s.nd-tmp %[2]s
ln -sfn %[2]s %[3]s.nd-tmp && mv -Tf %[3]s.nd-tmp %[3]s
`, bin, BinLink, SystemLink)
}

// SwitchGenerationScript verifies SHA-256 checksums, runs "consul validate",
// sets ownership and atomically switches consul.d, then prunes old generations.
func SwitchGenerationScript(gen int, files []GenerationFile) string {
	dir := GenerationDir(gen)
	var sums strings.Builder
	for _, f := range files {
		fmt.Fprintf(&sums, "%s  %s\n", f.SHA256, f.Name)
	}
	return fmt.Sprintf(`set -e
cd %[1]s
sha256sum -c --quiet - <<'ND_SUMS_EOF'
%[2]sND_SUMS_EOF
chown -R root:%[7]s %[1]s
find %[1]s -type d -exec chmod 0750 {} +
# Validate as the service user so files it cannot read fail here, before the switch.
if command -v runuser >/dev/null 2>&1; then
  runuser -u %[7]s -- %[8]s validate %[1]s >/dev/null
else
  %[8]s validate %[1]s >/dev/null
fi
ln -sfn releases/%[3]d %[4]s.nd-tmp && mv -Tf %[4]s.nd-tmp %[4]s
cd %[5]s
ls -1 | grep -E '^[0-9]+$' | sort -n | head -n -%[6]d | while read -r g; do
  [ "$g" = %[3]d ] || rm -rf -- "%[5]s/$g"
done
readlink %[4]s
`, dir, sums.String(), gen, ConfigLink, ReleasesDir, KeepGenerations, RunUser, BinLink)
}

// ServiceScript runs a systemctl action on consul.service.
func ServiceScript(action string) (string, error) {
	switch action {
	case "start":
		return "systemctl enable consul.service >/dev/null 2>&1 || true\nsystemctl start consul.service\nsystemctl is-active consul.service\n", nil
	case "stop":
		return "systemctl stop consul.service\nsystemctl is-active consul.service || true\n", nil
	case "restart":
		return "systemctl restart consul.service\nsystemctl is-active consul.service\n", nil
	case "reload":
		return "systemctl reload consul.service\nsystemctl is-active consul.service\n", nil
	case "disable":
		return "systemctl disable --now consul.service >/dev/null 2>&1 || true\n", nil
	}
	return "", fmt.Errorf("unknown service action %q", action)
}

// DNSProbeScript checks whether systemd-resolved (with version) or dnsmasq is active.
const DNSProbeScript = `set +e
echo "resolved=$(systemctl is-active systemd-resolved 2>/dev/null || echo inactive)"
echo "systemd_ver=$(systemctl --version 2>/dev/null | awk 'NR==1{print $2}')"
echo "dnsmasq=$(systemctl is-active dnsmasq 2>/dev/null || echo inactive)"
`

// DNSForwardScript configures systemd-resolved or dnsmasq to forward .consul
// queries to 127.0.0.1:<dnsPort> without altering user upstream DNS settings.
func DNSForwardScript(dnsPort int) string {
	return fmt.Sprintf(`set -e
if [ "$(systemctl is-active systemd-resolved 2>/dev/null)" = "active" ]; then
  ver=$(systemctl --version 2>/dev/null | awk 'NR==1{print $2}')
  if [ -n "$ver" ] && [ "$ver" -lt 246 ] 2>/dev/null; then
    echo "systemd_too_old:$ver"
    exit 0
  fi
  install -d -m 0755 /etc/systemd/resolved.conf.d
  cat > %[1]s.nd-tmp <<'ND_DNS_EOF'
%[3]s
[Resolve]
DNS=127.0.0.1:%[4]d
DNSSEC=false
Domains=~consul
ND_DNS_EOF
  mv -f %[1]s.nd-tmp %[1]s
  chmod 0644 %[1]s
  systemctl reload-or-restart systemd-resolved
  echo "configured:systemd-resolved"
elif [ "$(systemctl is-active dnsmasq 2>/dev/null)" = "active" ]; then
  install -d -m 0755 /etc/dnsmasq.d
  cat > %[2]s.nd-tmp <<'ND_DNS_EOF'
%[3]s
server=/consul/127.0.0.1#%[4]d
ND_DNS_EOF
  mv -f %[2]s.nd-tmp %[2]s
  chmod 0644 %[2]s
  systemctl reload-or-restart dnsmasq
  echo "configured:dnsmasq"
else
  echo "skipped:no_supported_resolver"
fi
`, ResolvedDropIn, DnsmasqDropIn, ManagedMark, dnsPort)
}

// DNSRemoveScript removes NomadDeck-managed .consul forwarding drop-ins and
// reloads the active resolver if present.
func DNSRemoveScript() string {
	return fmt.Sprintf(`set +e
if [ -f %[1]s ]; then
  rm -f %[1]s
  if [ "$(systemctl is-active systemd-resolved 2>/dev/null)" = "active" ]; then
    systemctl reload-or-restart systemd-resolved >/dev/null 2>&1 || true
  fi
fi
if [ -f %[2]s ]; then
  rm -f %[2]s
  if [ "$(systemctl is-active dnsmasq 2>/dev/null)" = "active" ]; then
    systemctl reload-or-restart dnsmasq >/dev/null 2>&1 || true
  fi
fi
true
`, ResolvedDropIn, DnsmasqDropIn)
}

// UninstallScript cleanly stops consul.service, restores DNS drop-ins, and
// deletes managed directories.
func UninstallScript() string {
	return DNSRemoveScript() + fmt.Sprintf(`set -e
systemctl disable --now consul.service >/dev/null 2>&1 || true
rm -f %[1]s %[2]s
systemctl daemon-reload >/dev/null 2>&1 || true
rm -rf -- %[3]s
`, UnitFile, SystemLink, Base)
}

// WriteTempScriptQuote wraps script safely when needed.
var _ = sshx.Quote
