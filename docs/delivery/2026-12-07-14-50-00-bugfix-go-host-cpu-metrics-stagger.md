# 主机 CPU 利用率定时巡检虚高修复

## 问题背景

在基础设施页面观察 1 核节点 `aliyun1` 时，每次打开页面看到的 CPU 利用率常在 70% 以上（例如 `76.92%`），而点击「采集实时负载」后立即回落至 1%–5%。

## 根因分析

1. **采样窗口过短**：`commonMetricsSnippet` 仅用 `sleep 0.25` 间隔读取两次 `/proc/stat`。在 100Hz 时钟刻度的 1 核主机上，0.25 秒仅有约 25 个时间片（jiffies），任意 0.2 秒的瞬时任务都会使利用率跳高至 70% 以上。
2. **定时任务整点共振**：`cluster_health_check` 与 `host_firewall_sync` 均按 `*/5 * * * *` 在整点 `:00` 秒并发触发（叠加每 2 分钟的 `vault_auto_unseal_watch` 及宿主机整点 `sysstat`）。`host_firewall_sync` 在 1 核节点上执行 `sudo` 与规则全量导出耗时约 300–480ms，正好落入 `cluster_health_check` 的 0.25 秒采样窗口内。
3. **冗余开销**：`sshx.Client.Run` 在 `ssh_user == "root"` 且 `UseSudo == true` 时仍外包 `sudo -n`；防火墙检测脚本在 `nft -j list ruleset` 已有输出时仍重复执行 `nft list ruleset`。

## 修复方案

- `internal/sshx/probe.go`：将 `/proc/stat` 采样窗口延长为 `sleep 1`，降低短窗口量化误差与瞬时毛刺影响。
- `internal/cron/scheduler.go`：在 `Scheduler.next` 中为高频内置任务增加亚分钟错峰偏移（`host_firewall_sync` +5s、`vault_auto_unseal_watch` +10s、`cluster_health_check` +25s），在保持 Cron 周期与前端预设语义不变的前提下避免同秒并发。
- `internal/sshx/client.go`：拆分 `buildRemoteCommand`，对 `root` SSH 会话跳过多余的 `sudo -n --` 包装。
- `internal/firewall/detect.go`：`inspectScript` 在 `nft -j list ruleset` 非空时跳过重复的 `nft list ruleset`。

## 验证结果

- 新增并运行单元测试：`TestBuildRemoteCommandSkipsSudoForRoot`、`TestMetricsScriptSyntaxAndWindow`、`TestBuiltinCronStaggerOffsets`、`TestInspectScriptSyntaxAndSingleNFTPass`。
- 运行 `go test -short -race ./internal/sshx ./internal/cron ./internal/firewall ./internal/hosts ./internal/api` 与 `go vet ./...`。
- 提交并发布新版本后，在控制面（`10.1.1.29:8555`）及 Web UI 实际验证定时巡检与手动「采集实时负载」结果。
