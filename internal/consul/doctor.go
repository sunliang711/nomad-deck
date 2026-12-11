package consul

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/release"
	"nomad-deck/internal/sshx"
)

const doctorScript = `printf 'active=%s\n' "$(systemctl is-active consul.service 2>/dev/null)"
printf 'user=%s\n' "$(systemctl show consul.service -p User --value 2>/dev/null)"
printf 'binary=%s\n' "$(readlink -f ` + BinLink + ` 2>/dev/null)"
printf 'version=%s\n' "$(` + BinLink + ` version 2>/dev/null | head -1)"
printf 'config=%s\n' "$(readlink ` + ConfigLink + ` 2>/dev/null)"
if ` + BinLink + ` validate ` + ConfigLink + ` >/dev/null 2>&1; then printf 'validate=ok\n'; else printf 'validate=fail\n'; fi
printf 'unit_managed=%s\n' "$(head -1 ` + UnitFile + ` 2>/dev/null)"
printf 'data_use=%s\n' "$(df -P ` + DataDir + ` 2>/dev/null | awk 'NR==2{gsub("%","",$5); print $5}')"
printf 'resolved=%s\n' "$(systemctl is-active systemd-resolved 2>/dev/null || echo inactive)"
printf 'resolved_dropin=%s\n' "$([ -f ` + ResolvedDropIn + ` ] && echo 1 || echo 0)"
printf 'dnsmasq=%s\n' "$(systemctl is-active dnsmasq 2>/dev/null || echo inactive)"
printf 'dnsmasq_dropin=%s\n' "$([ -f ` + DnsmasqDropIn + ` ] && echo 1 || echo 0)"
`

// Doctor checks hosts, systemd service, consul user, binaries, config
// generations, TLS, ACL management token, Raft/Autopilot, Connect CA and .consul DNS.
func (s *Service) Doctor(ctx context.Context, clusterID string) (*cluster.DoctorReport, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, err
	}
	rep := &cluster.DoctorReport{Cluster: cl.Name, RanAt: time.Now().UTC(), Checks: []cluster.Check{}}
	add := func(node, name, status, msg, hint string) {
		rep.Checks = append(rep.Checks, cluster.Check{Node: node, Name: name, Status: status, Message: msg, Hint: hint})
	}
	now := time.Now()
	var raft []RaftServer
	var ap *AutopilotState

	if cl.InitState == db.InitInitialized {
		api, _, err := s.apiClient(ctx, cl, "")
		if err != nil {
			add("", "api", "FAIL", err.Error(), "检查 Server 状态与 Management Token")
		} else {
			tok, err := api.ACLTokenSelf(ctx)
			hasMgmt := false
			if err == nil && tok != nil {
				for _, p := range tok.Policies {
					if p.Name == "global-management" {
						hasMgmt = true
						break
					}
				}
			}
			if err != nil || !hasMgmt {
				add("", "management_token", "FAIL", fmt.Sprintf("Management Token 不可用：%v", err), "通过凭据补录提供有效 Token")
			} else {
				add("", "management_token", "OK", "Management Token 有效（global-management）", "")
			}
			raft, _ = api.RaftConfiguration(ctx)
			if ap, err = api.Autopilot(ctx); err != nil {
				add("", "raft", "FAIL", "无法读取 Autopilot 健康状态："+err.Error(), "")
			} else {
				status := "OK"
				if !ap.Healthy || (len(servers(members)) > 1 && ap.FailureTolerance < 1) {
					status = "WARN"
				}
				add("", "raft", status, fmt.Sprintf("Raft %d 台 Server，健康=%v，可容忍故障数 %d", len(ap.Servers), ap.Healthy, ap.FailureTolerance), "")
			}
			if cl.Settings.ConnectEnabled() {
				if roots, err := api.GetConnectCARoots(ctx); err != nil || roots == nil || len(roots.Roots) == 0 {
					add("", "connect_ca", "FAIL", fmt.Sprintf("Consul Connect CA 未就绪：%v", err), "检查 Server connect.enabled 配置")
				} else {
					add("", "connect_ca", "OK", fmt.Sprintf("Connect CA 已就绪（%d 个根证书，TrustDomain=%s）", len(roots.Roots), roots.TrustDomain), "")
				}
			}
		}
	} else {
		add("", "init", "WARN", "集群初始化状态："+cl.InitState, "")
	}

	tok, _ := s.managementToken(cl)
	for _, m := range members {
		name := m.NodeName
		mc := memberConfig(m)
		func() {
			sctx, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			_, c, err := s.Remote().Connect(sctx, m.NodeID)
			if err != nil {
				add(name, "ssh", "FAIL", err.Error(), "检查主机网络与 SSH 凭据")
				return
			}
			r, err := c.Run(sctx, doctorScript, sshx.RunOptions{Sudo: true})
			if err != nil {
				add(name, "ssh", "FAIL", err.Error(), "")
				return
			}
			kv := parseKV(string(r.Stdout))
			if kv["active"] == "active" {
				add(name, "service", "OK", "consul.service 运行中", "")
			} else {
				add(name, "service", "FAIL", "consul.service 状态为 "+kv["active"], "查看节点日志并启动服务")
			}
			if kv["user"] == RunUser {
				add(name, "run_user", "OK", "以 "+RunUser+" 低权限用户运行", "")
			} else {
				add(name, "run_user", "FAIL", fmt.Sprintf("运行用户为 %q，应为 %s", kv["user"], RunUser), "重新部署以恢复托管的 systemd 单元")
			}
			if !strings.HasPrefix(kv["unit_managed"], ManagedMark) {
				add(name, "unit", "WARN", "systemd 单元不是 NomadDeck 托管版本", "")
			}
			if kv["binary"] == VersionBinary(m.InstalledVersion) {
				add(name, "binary", "OK", kv["version"], "")
			} else {
				add(name, "binary", "WARN", fmt.Sprintf("当前二进制 %s 与登记版本 %s 不一致", kv["binary"], m.InstalledVersion), "")
			}
			gen := mc.ConfigGeneration
			switch {
			case kv["config"] != "releases/"+strconv.Itoa(gen):
				add(name, "config_generation", "FAIL", fmt.Sprintf("consul.d 指向 %q，登记代际为 %d", kv["config"], gen), "重新下发配置或切回登记代际")
			case kv["validate"] != "ok":
				add(name, "config_generation", "FAIL", fmt.Sprintf("配置代际 %d 未通过 consul validate", gen), "")
			default:
				add(name, "config_generation", "OK", fmt.Sprintf("配置代际 %d 生效且通过校验", gen), "")
			}
			if use, err := strconv.Atoi(kv["data_use"]); err == nil && use >= 85 {
				add(name, "data_disk", "WARN", fmt.Sprintf("数据目录分区使用率 %d%%", use), "清理或扩容")
			}
			if cl.Settings.ConnectEnabled() {
				gp := cl.Settings.ActiveGRPCPort(cl.TLSEnabled)
				if _, err := c.Run(sctx, fmt.Sprintf("timeout 2 bash -c '</dev/tcp/127.0.0.1/%d' >/dev/null 2>&1", gp), sshx.RunOptions{}); err == nil {
					add(name, "connect_grpc", "OK", fmt.Sprintf("本机 Connect gRPC 端口 %d 监听正常", gp), "")
				} else {
					add(name, "connect_grpc", "FAIL", fmt.Sprintf("本机 Connect gRPC 端口 %d 不可达", gp), "确认 enable_connect 已启用且服务正常运行")
				}
			}
			// Check .consul DNS (8600) and host resolver drop-in.
			dnsCheckCmd := fmt.Sprintf(`if command -v dig >/dev/null 2>&1; then dig +short +time=2 +tries=1 @127.0.0.1 -p %d consul.service.consul; elif command -v getent >/dev/null 2>&1; then getent hosts consul.service.consul; fi`, cl.Settings.DNSPort)
			if cl.Settings.DNSForward() {
				switch {
				case kv["resolved"] == "active" && kv["resolved_dropin"] == "1":
					add(name, "dns_forward", "OK", fmt.Sprintf("systemd-resolved 已托管 .consul -> 127.0.0.1:%d", cl.Settings.DNSPort), "")
				case kv["dnsmasq"] == "active" && kv["dnsmasq_dropin"] == "1":
					add(name, "dns_forward", "OK", fmt.Sprintf("dnsmasq 已托管 .consul -> 127.0.0.1#%d", cl.Settings.DNSPort), "")
				default:
					add(name, "dns_forward", "WARN", "宿主机未激活 systemd-resolved/dnsmasq 转发分片", "执行集群配置更新以重新应用 DNS 转发，或确认宿主机 DNS 服务已启用")
				}
			}
			if dres, derr := c.Run(sctx, dnsCheckCmd, sshx.RunOptions{}); derr == nil && strings.TrimSpace(string(dres.Stdout)) != "" {
				add(name, "dns_lookup", "OK", ".consul 域名解析正常（"+strings.Fields(string(dres.Stdout))[0]+"）", "")
			}
		}()

		if cl.TLSEnabled {
			switch left := m.CertExpiresAt.Sub(now); {
			case m.CertExpiresAt.IsZero():
				add(name, "tls_cert", "WARN", "没有证书到期记录", "")
			case left <= 0:
				add(name, "tls_cert", "FAIL", "节点证书已过期", "执行证书续期")
			case left < 30*24*time.Hour:
				add(name, "tls_cert", "WARN", fmt.Sprintf("节点证书将在 %d 天后到期", int(left.Hours()/24)), "执行证书续期")
			default:
				add(name, "tls_cert", "OK", "证书有效至 "+m.CertExpiresAt.UTC().Format("2006-01-02"), "")
			}
		}
		if c, err := s.client(cl, m, tok); err == nil {
			if self, err := c.AgentSelf(ctx); err != nil {
				add(name, "api", "FAIL", "API 不可达："+err.Error(), "")
			} else {
				ver := self.Config.Version
				add(name, "api", "OK", "版本 "+ver, "")
				if ver != "" && release.CompareVersions(ver, release.MinVersions["consul"]) < 0 {
					add(name, "version", "FAIL", "版本低于支持下限 "+release.MinVersions["consul"], "")
				}
			}
		}
		if IsServer(m.Role) && raft != nil {
			sv, ok := raftServerOf(cl, m, raft)
			healthy := false
			if ap != nil {
				for _, h := range ap.Servers {
					if ok && h.ID == sv.ID {
						healthy = h.Healthy
					}
				}
			}
			if ok && healthy {
				add(name, "raft_member", "OK", "Raft 成员健康（"+sv.Address+"）", "")
			} else {
				add(name, "raft_member", "FAIL", fmt.Sprintf("Server %s 未进入健康 Raft 状态", name), "")
			}
		}
		_ = net.JoinHostPort
	}

	ok, warn, fail := 0, 0, 0
	for _, chk := range rep.Checks {
		switch chk.Status {
		case "OK":
			ok++
		case "WARN":
			warn++
		case "FAIL":
			fail++
		}
	}
	rep.Summary = fmt.Sprintf("通过 %d，警告 %d，失败 %d", ok, warn, fail)
	return rep, nil
}
