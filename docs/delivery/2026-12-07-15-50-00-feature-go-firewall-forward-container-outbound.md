# 主机防火墙 FORWARD 空规则生效与容器公网出站放行

## 背景与目标

在主机防火墙中开启 `FORWARD` 链时，若仅希望默认拦截外部发往容器或宿主机转发端口的流量，同时允许容器主动对外访问公网：
- 此前 `checkEmptyAllowlist` 会拦截空的 `FORWARD` 白名单（且 `host_firewall_sync` 定时任务传入 `confirmEmpty=false` 导致定时同步报错），用户被迫添加假规则占位。
- 此前 `forward_gate` / `NOMAD_DECK_FW_FWD` 未放行容器出站流量，导致 `bridge` 网络下的 Docker/Nomad 容器主动出网被拦截。

## 实现范围

- `internal/db/migrations/0024_firewall_forward_container_outbound.sql` & `internal/db/firewalls.go`：为 `node_firewalls` 新增 `forward_allow_container_outbound` 字段（数据库迁移默认值 `0` 以保持已有主机策略不变，应用层新建配置默认 `true`）。
- `internal/firewall/types.go` & `internal/firewall/service.go`：`Config.ForwardAllowContainerOutbound` 采用 `*bool` 区分未传与显式关闭（旧请求省略该字段时保留数据库已保存的值）；`checkEmptyAllowlist` 仅保留对 `INPUT` 空规则的确认提示，允许 `FORWARD` 空规则直接下发与定时同步。
- `internal/firewall/detect.go` & `internal/firewall/resolve.go`：通过 `===ND_FW_CONTAINERS===` 探测主机已确认的 Docker bridge / Nomad CNI 网桥及其子网，以及默认路由出口网卡；经 `BindContainerOutbound` 绑定到执行计划并参与规则指纹计算（关闭时保持原有指纹不变）。
- `internal/firewall/render.go`：当 `FORWARD` 启用且开启容器公网出站时，仅放行已确认容器网桥及子网（`iifname` + `saddr`）经默认路由出口网卡（`oifname`）发往非私有/非链路本地/非 CGNAT 目的地址的流量；在 `nftables` 与 `iptables/ip6tables` 同步生效。
- `web/src/components/HostFirewallTab.tsx`、`internal/api/handlers_firewall.go` & `internal/ui/dist`：在 `FORWARD` 链配置卡片中增加「允许容器主动访问公网」开关并更新提示文案，预览接口传入已探测容器网桥与出口网卡信息。

## 验证结果

- 前端 TypeScript 校验、Vite 生产构建及 238 项前端单测通过。
- 后端单元测试与竞态检查（`TestForwardEmptyAllowlistAndContainerOutbound`、`TestHostFirewallAPIAndRBAC` 及相关包 `go test -short -race -count=1`、`go vet ./...`）通过。
