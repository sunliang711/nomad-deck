# 主机防火墙 FORWARD 空规则生效与容器主动出站放行

## 背景与目标

在主机防火墙中开启 `FORWARD` 链时，若仅希望默认拦截外部发往容器或宿主机转发端口的流量，同时允许容器主动对外发起访问：
- 此前 `checkEmptyAllowlist` 会拦截空的 `FORWARD` 白名单（且 `host_firewall_sync` 定时任务传入 `confirmEmpty=false` 导致定时同步报错），用户被迫添加假规则占位。
- 此前 `forward_gate` / `NOMAD_DECK_FW_FWD` 未放行容器网桥出站流量，导致 `bridge` 网络下的 Docker/Nomad 容器主动出网被拦截。

## 实现范围

- `internal/db/migrations/0024_firewall_forward_container_outbound.sql` & `internal/db/firewalls.go`：为 `node_firewalls` 新增 `forward_allow_container_outbound` 字段（默认 `1`/`true`）。
- `internal/firewall/types.go` & `internal/firewall/service.go`：`Config` 新增 `forward_allow_container_outbound`（默认 `true`）；`checkEmptyAllowlist` 仅保留对 `INPUT` 空规则的确认提示，允许 `FORWARD` 空规则直接下发与定时同步。
- `internal/firewall/resolve.go`：将 `ForwardEnabled && ForwardAllowContainerOutbound` 纳入规则指纹计算。
- `internal/firewall/render.go`：当 `FORWARD` 启用且开启容器出站时，在 `nftables`（`iifname "docker*" / "br-*" / "nomad" / "cni*" return`）与 `iptables/ip6tables`（`-i docker+ / br-+ / nomad / cni+ -j RETURN`）的 `FORWARD` 链放行容器网桥发起的出站流量。
- `web/src/components/HostFirewallTab.tsx` & `internal/ui/dist`：在 `FORWARD` 链配置卡片中增加「允许容器主动出站」开关，并更新容器转发与空规则提示文案及前端构建产物。

## 验证结果

- 前端 TypeScript 校验、Vite 生产构建及前端测试。
- 后端单元测试与竞态检查（`TestForwardEmptyAllowlistAndContainerOutbound` 及相关包 `go test -short -race`、`go vet ./...`）。
