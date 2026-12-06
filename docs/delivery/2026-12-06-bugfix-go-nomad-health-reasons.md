# Nomad 集群异常原因展示

## 问题与根因

集群状态详情可显示“状态异常”，但节点行只显示 HTTP API 对应的“运行中”，未展示 Client 的失联状态和错误。状态接口未保留 Client 健康检查失败消息，也未返回 Client 节点列表查询错误。

## 实现范围

- `internal/nomad/service.go`：状态响应包含 `health_reasons`，汇总节点健康检查、Raft、Autopilot、Client 节点查询错误及可用 Client 数量。节点 `error` 同时保留 Server 和 Client 错误。查询成功却没有匹配节点时显示未注册；查询失败时保留未知状态，不推断节点不存在。健康检查失败也参与集群异常判定。
- `internal/nomad/api.go`：读取节点状态更新时间与事件。仅对非就绪 Client 额外读取详情，选择时间最新的非空事件；事件请求失败时仍保留已获得的失联原因。
- `web/src/components/ClusterOpsSection.tsx`：状态页显示“异常原因”区域，节点行显示 Client 就绪、失联、断开连接、初始化中、未注册或未知状态，以及错误、状态更新时间和最近事件时间。
- `internal/nomad/status_test.go`：使用隔离的 SQLite 数据库及 HTTP 测试服务验证状态接口。
- `internal/ui/dist`：同步构建产物。

Nomad 连接地址和宿主机防火墙配置不在此次变更范围内。

## 验证

- 13 个状态接口场景：健康、心跳丢失、断开连接、初始化中、未知节点状态、Server/Client 同时异常、节点列表查询失败、未注册、事件读取失败、Raft 查询失败、Autopilot 查询失败、无 Leader、Agent 不可访问。
- `go test -short -race ./internal/nomad ./internal/ui` 通过。
- `go test -short -race ./internal/api` 通过。
- `go vet ./internal/nomad ./internal/api` 通过。
- 前端 TypeScript 检查、生产构建及现有 237 项前端测试通过。
- 将包含改动的控制面部署到 `10.1.1.29` 后，通过 Tabbit 实际页面检查真实 n-aliyun 健康状态：Client 就绪，无异常原因区域。
- 在独立的临时浏览器标签页中模拟状态接口响应，通过页面“刷新”检查 Client down：显示异常原因、节点名、`Node heartbeat missed`、无可用 Client、状态更新时间及事件时间；全页截图检查通过。
- 在同一临时页模拟节点列表 HTTP 403：显示查询失败和 Client 状态未知，不显示未注册。
- 模拟仅改变临时标签页收到的响应，未向集群写入故障；模拟后重新加载恢复真实状态并关闭临时标签页。n-aliyun 在本次页面验收时已恢复健康，失联展示验证属于模拟场景。

## 边界

页面展示 Nomad API 已提供的症状和原始错误。RPC 超时是否由防火墙导致，需要继续检查节点日志和网络，页面不会仅凭超时断言防火墙故障。历史节点事件是诊断依据，不能替代当前健康状态。
