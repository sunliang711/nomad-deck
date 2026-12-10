# 整体结构重构计划与进度

## 概述

本次重构以提升后续开发效率为目标，只调整代码结构，不改变产品功能。所有改动集中在 `dev` 分支，按阶段推进；每个阶段可独立编译、独立验证，未合入 `main`，未发布版本。

遵循的原则：

- 纯结构调整：接口路径、请求与响应格式、数据库结构、界面外观和提示文案保持不变。
- 搬迁类提交不夹带逻辑修改，便于逐个审阅。
- 每个阶段结束时 `make check` 全部通过，并由 CI 再次验证。
- 合入 `main` 前，按项目验收要求在 PVE 测试机上通过 Web UI 走查主流程。

记录日期：2026-12-09。

## 重构前基线

| 项目 | 重构前 |
| --- | --- |
| Go 业务代码（不含测试） | 约 7.9 万行 |
| `internal/nomad` 包 | 15,922 行，混有 Docker 管理、代理链、卷迁移、节点文件浏览等非 Nomad 本身的功能 |
| nomad 与 vault 两套集群生命周期 | 同名文件平行存在；快照、地址迁移等处有成片重复 |
| API 路由注册 | 284 条路由集中在 `api.go` 的一个函数内，`api.go` 共 475 行 |
| `internal/cron` 包 | 4,064 行，引擎与全部内置任务实现混在一起，依赖 nomad、vault、jobs、integration 等业务包 |
| `server.Open` | 约 160 行顺序组装 |
| 前端代码 | 约 5.8 万行；51 个文件中有 388 处直接书写 `/api/v1/` 路径 |
| 前端接口调用类型 | 355 次调用中 321 次未声明返回类型 |
| CI | 仅在打 tag 时构建发布，不运行测试、vet、类型检查 |

## 阶段总览

| 阶段 | 目标 | 状态 |
| --- | --- | --- |
| 0 | 建立安全网：CI 检查、lint、路由快照测试 | 已完成 |
| 1 | 拆分 `internal/nomad` 中的非 Nomad 功能 | 已完成（范围有调整） |
| 2 | 合并 nomad 与 vault 的重复代码到 `internal/cluster` | 已完成（范围有调整） |
| 3 | API 层整理：路由按领域注册 | 已完成（范围有调整） |
| 4 | 定时任务实现与调度引擎分离；整理启动组装 | 已完成 |
| 5 | 前端接口按领域收拢并补充类型 | 已完成（四批 + 阶段 6 中迁完剩余 20 个文件） |
| 6 | 拆分前端巨型组件，按功能组织目录（含阶段 5 剩余的接口迁移） | 已完成（七个单元，接口迁移全部完成） |

## 各阶段详情

### 阶段 0：安全网

完成内容：

- 新增 CI 工作流：对 `main`、`dev` 的推送和所有 PR 运行 `go vet`、golangci-lint、`go test -race`、前端类型检查、ESLint 与前端单元测试。
- golangci-lint 保守规则集：govet、ineffassign、staticcheck（仅缺陷类检查）、unused、gofmt。
- 前端 ESLint：`react-hooks/rules-of-hooks` 为错误级；`exhaustive-deps` 与 `no-explicit-any` 为警告级，并设置警告数量上限（只降不升）。
- 新增 API 路由快照测试：记录全部路由的方法、路径、权限级别（public / session / session+admin）和处理函数。后续任何路由搬迁都必须保持快照不变。
- 清理静态检查发现的无用代码，统一 gofmt 格式。
- 修复一个本就失败的测试（内置定时任务数量写死）。
- `make lint`、`make check` 一条命令执行 CI 的全部检查。

### 阶段 1：拆分 nomad 包

原方案是把 Docker、代理链、卷迁移整体搬出 nomad 包。分析依赖后发现：

- Docker 管理与 Nomad 生命周期双向耦合：部署 Nomad 时安装 Docker，升级 Docker 时需要排空 Nomad 客户端。
- 代理链与 Nomad 滚动重启、配置下发交织在一起。

整体搬出需要公开数十个内部函数，只会把包内耦合变成包间耦合，因此调整为：

- 新建 `internal/docker`：只放与主机无关的部分，包括配置类型、校验与合并、daemon.json 渲染、安装/巡检/清理脚本生成，以及输出解析。编排逻辑仍留在 nomad 包。
- 新建 `internal/volume`：Docker 卷与 Nomad Host Volume 的导出导入、加密归档、导出票据、节点文件浏览。这部分与 nomad 只有单向依赖，整体迁出；需要的 Nomad 能力通过少量公开方法获取。
- 测试用的进程内 SSH 服务器提到 `internal/sshx/sshxtest`，供多个包共用。

结果：nomad 包由 15,922 行降至约 12,200 行。

### 阶段 2：合并 nomad 与 vault 的重复代码

逐个比较平行文件后，实际相似度如下：

| 文件 | 相似度 | 处理 |
| --- | --- | --- |
| 快照 | 约 51%，含连续 200 余行重复 | 合并 |
| 集群通信地址迁移 | 约 57% | 合并公共步骤 |
| 节点凭据 | 约 63% | 公共部分已在 `nodecredentials` 包，剩余为产品特有逻辑，不再合并 |
| 生命周期、部署 | 26%～28% | 不合并 |

完成内容：

- `cluster.SnapshotStore`：快照目录、新快照回读校验与登记、查询、快照锁、删除、便携归档导出与导入。Vault 额外记录的密钥代际通过回调补充。
- 地址迁移公共步骤：解析集群地址、解析加入节点地址、迁移资格判定、提交迁移任务与审计、等待 Raft 地址生效、成员锁。各产品的检测项与迁移执行过程（Nomad 核对实例副本、Vault 解封）保留在各自包内。

生命周期未合并的原因：两边写法相似但实现差异大；vault 使用自有的节点上下文，合并卸载等流程前需要先把 vault 整体切换到共享的节点上下文，改动面与风险都与收益不相称。

### 阶段 3：API 层整理

完成内容：

- 路由按领域注册：每个 `handlers_*.go` 提供自己的 mount 函数，注册到 session（登录用户）和 admin（管理员）两层路由上。`api.go` 只保留中间件链、公开接口和 mount 调用，由 475 行降至 208 行。路由快照保持不变。
- 作业预检使用的 Vault 检查适配器从 api 包移到 jobs 包。

未做事项：handler 中约 60 处直接查询数据库的代码大多是简单的列表与详情查询，保持现状。改集群名、设置集群代理、系统设置、SMTP 配置几处在 handler 内写库并开事务，目前没有对应的服务可以承接；为此新建服务属于凭空增加抽象，列为后续候选。

### 阶段 4：定时任务与启动组装

完成内容：

- 新建 `internal/cronjobs`：内置任务的全部实现（主机与集群健康巡检及告警节流、Nomad Job 健康巡检、证书临期检查、快照与轮转、代理检测、清理任务）和自定义任务类型，由 `cronjobs.Install` 注册到调度器。
- `internal/cron` 只保留调度引擎、内置任务清单、自定义任务的增删改查和告警存储。依赖由 nomad、vault、jobs、integration、hosts、sshx、cluster、release 等收缩为 audit、auth、db、migration、notify、ops。为此 cron 新增或公开了 `RegisterCustom`、`Seed`、`CurrentTime`、`Location`、`ReplaceJobAlerts`、`OnJobHealthToggle`、`Run.Detail`。
- `server.Open` 提取打开存储与主密钥自检、重启后任务恢复、可信代理解析三个函数，启动时与导入后重复的 Nomad 客户端配置迁移合并为一处。`Open` 由约 160 行降至 93 行，初始化顺序不变。

### 阶段 5：前端接口收拢

后端约 163 个接口的响应是临时拼装的 map，若要从 Go 结构体自动生成 TS 类型，需要先把这些接口改为命名结构体，工作量远超本阶段。经确认采用“手写类型 + 分领域收拢”方案：

- 新建 `web/src/api/`：每个领域一个模块，每个接口一个带类型的函数，路径参数统一编码，响应类型对照后端 handler 编写。
- ESLint 规则禁止在 `src/api/` 以外书写 `/api/v1/` 路径（`src/lib/api.ts` 作为请求客户端本身除外）。尚未迁移的文件列入显式白名单。

第一批（`a7fa8dd`）：

- 迁移领域：运维任务、登录/会话/账号、通知、审计日志、安装包缓存、版本与自更新、系统设置（只读），共涉及 17 个文件。原有的重复局部类型改为引用模块类型。
- 补充类型后发现：自更新结果的 `finished_at` 字段前端一直在读取但类型中缺失，另有几处空值情况此前被 `any` 掩盖，均按原逻辑补齐，运行时行为不变。
- 白名单 41 个文件；ESLint 警告上限由 535 降至 528。

第二批（`e1eba9a`）：

- 新增模块：系统设置（完整：设置写入、控制面代理及同步、SMTP、主密钥）、仪表盘、环境迁移（控制面迁移包与工作负载恢复）、定时任务、灾备配置，以及集群列表、集成列表两个查询（各自领域的其余接口留待后续批次）。
- 迁移文件：系统设置页、SMTP 设置、仪表盘、环境迁移页、工作负载恢复面板、定时任务页，共 6 个，全部移出白名单。
- 工作负载恢复的预检与结果类型改由 `api/migration` 定义，`lib/workloadMigration` 引用之；预检条目按后端实际返回标注 `key` 必有。
- 白名单剩 35 个文件；ESLint 警告上限由 528 降至 521。

第三批（`af0b058`）：

- 新增模块：主机（登记、连通性测试与推送公钥、重置 machine-id 与主机指纹、负载采集、主机代理各层的查看/保存/测试/同步、节点文件浏览）、SSH 密钥、主机防火墙。
- 迁移文件：基础设施页、批量添加主机、主机防火墙页签、主机代理卡片、节点文件浏览，共 5 个，全部移出白名单。
- 主机防火墙页签的响应类型改由 `api/firewall` 提供；表单状态另设 `FirewallDraft`，其中 FORWARD 链的两个可选开关已按默认值补齐。节点文件浏览的局部类型移入 `api/nodes`。
- 主机代理相关路径中的主机 ID 改为统一编码，与其他主机路径一致（主机 ID 不含特殊字符，实际请求不变）。
- 白名单剩 30 个文件；ESLint 警告上限由 521 降至 516。

第四批（`2024eaf`）：

- 新增或扩充模块：集群（详情含成员与 Vault 托管状态、创建、改名、集群通信地址检测与迁移、应急凭据导出、卸载、成员日志流地址）、版本列表（CNI 与 Nomad/Vault）、卷（节点 Host Volume 检查，以及 Docker 卷与 Host Volume 的导出、导出票据、导入路径，由 `lib/volumeTransfer` 移入）、Nomad（为客户端节点添加 Host Volume）。
- 迁移文件：集群通信地址弹窗、创建集群弹窗、集群运维区、命令面板、新建 Host Volume 弹窗、应急凭据弹窗、节点 Host Volume 抽屉、卸载集群弹窗、运维抽屉、卷传输工具，共 10 个，全部移出白名单。
- 集群成员、地址检测结果、Host Volume 的局部类型改为引用模块类型。成员配置只列出界面读取的 `host_volumes`，其余字段保持开放。
- 此前未编码直接拼进路径的集群 ID、主机 ID 改为统一编码（ID 不含特殊字符，实际请求不变）。
- 白名单剩 20 个文件；这批文件本身没有 ESLint 警告，上限保持 516。

当前仍有 233 处直接书写的路径（不含请求客户端自身），分布在 20 个白名单文件中，按领域为 nomad 95、clusters 61、vault 32、integrations 18、nodes 15（Docker 管理、终端等按主机路径挂载的接口），其余为 settings、job-templates、docker、releases。剩余文件集中在 Nomad 页、Vault 页、Job 运行与编排面板、Docker 页、集成页和 Nomad 配置弹窗等大文件。

经确认，这 20 个文件的接口迁移并入阶段 6：拆分某个组件时一并把它的接口调用改为 `src/api/` 函数，并从白名单移除。阶段 5 不再单独分批。

### 阶段 6：前端巨型组件拆分

目标：

- 拆分超大组件，状态逻辑抽到可测试的 reducer 与 hooks。
- 按功能组织目录（`web/src/features/<领域>/`），共享界面组件由 `components/UI.tsx`（约 1,550 行）拆到 `components/ui/`。
- 每个工作单元完成时，其中文件的内联接口路径全部迁入 `src/api/`，移出白名单；单元结束时白名单与 ESLint 警告上限只降不升。

工作单元（按功能分组，行数为当前值；★ 为仍在接口白名单中的文件）：

| 单元 | 文件 | 合计 |
| --- | --- | --- |
| Docker | ★DockerPage 2,178、★DockerManageModal 899、★DockerBatchProgress 65 | 约 3,100 |
| Vault 与集成 | ★IntegrationsPage 1,846、★VaultPage 1,288、★PreflightQuickFixModals 973、★VaultKVWorkbench 265、★VaultKVArchiveModal 125 | 约 4,500 |
| Nomad 集群 | ★NomadConfigModals 2,315、★NomadPage 1,649、★TerminalModal 287、★NomadClientDetailDrawer 138、ClusterOpsSection 1,317 | 约 5,700 |
| Job 运行态 | ★JobRuntimePanel 1,525、★JobCenterPage 1,298、★NomadWorkbench 786、★JobUsagePanel 172 | 约 3,800 |
| Job 编排 | ★VisualJobBuilder 4,608、★JobComposerPanel 1,202、★BuilderQuickAddDialog 238、★JobExportModal 149 | 约 6,200 |
| 主机与系统页 | InfraPage 1,940、HostFirewallTab 1,553、CronPage 1,553、SettingsPage 1,328 | 约 6,400 |
| 共享组件 | UI.tsx 1,548 拆到 `components/ui/` | 约 1,550 |

建议顺序：Docker（文件少、自成一体，用来确定 `features/` 的组织方式）→ Vault 与集成 → Nomad 集群 → Job 运行态 → Job 编排（最大、最后做）。主机与系统页、共享组件不涉及接口迁移，可穿插进行。

组织方式（由 Docker 单元确定，后续单元沿用）：

- 一个功能一个目录 `web/src/features/<领域>/`：路由页面、各页签组件、状态 hooks、纯逻辑工具与该领域专用的类型都放在其中；纯逻辑文件去掉领域前缀（如 `inspect.ts`、`config.ts`、`navigation.ts`），单元测试随之改引用路径。
- 页面文件只保留路由、页头、页签切换和跨页签的弹窗，各页签各自一个组件。
- 页签状态抽成 hooks，但仍由页面持有：现有页面在切换页签时保留巡检结果、表单草稿和勾选，状态下沉到页签组件会在切换时丢失，属于行为变化。
- 拆分 JSX 时从原文件按区块原样截取，组件只负责从 hook 中取出所需变量，避免手工改写引入差异。
- 其他功能需要的公共部分（如 Docker 模式与状态的显示文字）放在独立的小文件中，供跨功能引用。

Docker 单元（`052510f`）：

- `DockerPage` 由 2,178 行拆为约 300 行的路由外壳和十余个组件：宿主机矩阵、顶部统计、主机详情头部与概览、巡检页签（磁盘占用、镜像、容器、数据卷、构建缓存、清理操作栏、上次清理结果、配置差异各一个组件）、集群策略页签（滚动升级卡片、默认模板卡片）。单个文件最大约 480 行。
- 状态抽为 `useInstallBatch`（批量安装总览与矩阵勾选）、`useHostInspect`（巡检、清理选择与任务跟踪）、`useClusterDocker`（选中集群、模板表单、滚动升级、同步状态）。页面加载数据时需要同步修正选中集群，而集群操作又要刷新页面数据，二者通过一个稳定的 reload 包装解开循环依赖，执行时序与拆分前一致。
- `DockerManageModal`（899 行）拆为 `DockerManagePanel`、`DockerConfigFields` 与 `labels`；`lib/dockerBatch`、`dockerConfig`、`dockerInspect`、`dockerNavigation` 移入目录。
- 新增接口模块 `api/docker`（主机引擎、巡检、清理、批量安装、集群同步状态、模板、下发与滚动升级）与 `api/jobs`（Job 列表与详情，供维护风险检查使用）。3 个文件移出白名单（20 → 17），ESLint 警告上限由 516 降至 507。
- 在本机临时实例上走查：宿主机矩阵、切换页签后批量勾选仍保留、主机概览/巡检/配置/拉取代理页签、集群策略页签，以及引用了 Docker 文件的基础设施页和 Nomad 页，浏览器控制台无报错。真实主机上的巡检、清理与升级流程待 PVE 走查。

Vault 与集成单元（`f2e14a5`）：

- `VaultPage`（1,288 行）拆为页面外壳、`useVaultPage` 与 13 个组件：状态与运维区、初始化与密钥托管、Raft 快照、Auth / Policy / KV（ACL Policy 卡片、Auth 方法卡片），以及仲裁门禁、启用 KV 挂载、启用 Auth、扩容节点、快捷登录 UI、临时 Root Token、归档下载 7 个弹窗。KV 工作台、KV 归档弹窗、KV 密钥编辑器与 `lib/vaultKVData`（改名 `kvData`）移入 `features/vault`。
- `IntegrationsPage`（1,846 行）拆为页面外壳、`useIntegrationsPage` 与 11 个组件：六步上手向导、待应用提示、联动详情，以及 Plan 预览、链路体检、示例 Job、新建联动、编辑联动、Role 编辑 6 个弹窗；示例模板与体检阶段名拆为 `constants`，密钥路径存在性检查拆为 `RoleSecretPathStatus`。向导进度与 Role 路径实时预览是纯计算值，移入各自组件。
- 与 Docker 单元的差异：两个页面的状态之间互相引用较多（切换集群时一并重置管理页数据等），未再细分为多个 hook，而是各用一个页面级 hook 承载；hook 中的本地函数与接口函数重名时，接口函数以命名空间方式调用（`integrationsApi.xxx`）。
- 作业体检中的快速修复弹窗（`PreflightQuickFixModals`）属于 Job 编排，本单元只迁移其接口调用，文件位置随 Job 单元调整。
- 新增接口模块 `api/vault`（实时状态、快照列表、密钥托管、Root Token、快捷登录、Auth、Policy、KV），在 `api/clusters` 中补充 Nomad 与 Vault 共用的生命周期接口（部署、升级、证书续期、CA 轮换、体检、状态核对、仲裁门禁、节点服务启停、缩容、扩容、快照、卸载计划），`api/integrations` 补全增删改、Plan、应用、体检与示例 Job，`api/nomad` 增加命名空间列表。5 个文件移出白名单（17 → 12），ESLint 警告上限由 507 降至 506。
- 本机临时实例走查：登记一个未部署的测试 Vault 集群后，Vault 各页签与集成页均正常渲染。走查发现拆分时遗漏了“待应用”提示框的显示条件（无联动时也会出现），已在提交前修正。

拆分中发现并单独修复的问题（`71ccb23`）：Nomad 与 Vault 页面“删除未部署集群”的判断读取实时状态中节点的安装状态，而实时状态不含该字段，导致有成员的集群永远无法走删除分支、总是打开卸载计划。改为读取集群详情中的成员记录；服务端仍会拒绝删除已部署的集群，此时页面照旧转入卸载计划。

Nomad 集群单元（`6ab67f2`）：

- `NomadPage`（1,649 行）移入 `features/nomad`，拆为页面外壳、`useNomadPage` 与 15 个组件：状态与运维区、Raft 快照、治理页签（命名空间与节点池、ACL Policy、ACL Token 与 Role 三个子卡片），以及命名空间/节点池编辑、签发 Client Token、Role 编辑、扩容节点、仲裁门禁、快捷登录 UI、Management Token、Token 明文、归档下载 9 个弹窗。状态仍集中在页面级 hook，与 Vault 页一致。
- `NomadConfigModals`（2,315 行）按内容拆入 `features/nomad`：Client 配置的默认值与转换函数（`clientConfig`）、遥测字段、Client 网络字段、插件与驱动字段、自定义 HCL、集群配置面板、集群代理面板、节点配置弹窗。创建集群弹窗改为从这些文件引用字段组件。
- `ClusterOpsSection`（1,317 行，Nomad 与 Vault 共用）移入 `features/clusters`，拆为 `useClusterOps`（外部属性、本地状态与派生值）、外壳与 8 个部分：集群身份卡片、部署与初始化引导、连接信息与仲裁健康、成员表、运维工具箱，以及移除节点、重命名、根 CA 证书 3 个弹窗。
- `TerminalModal` 与 `NomadClientDetailDrawer` 同时被主机页和 Job 运行态使用，留在 `components/`，只迁移接口调用。
- `api/nomad` 补充 Client 详情、Alloc exec 票据、集群配置与代理、节点配置下发与回滚、Gossip 轮换、实时状态、快照列表、命名空间与节点池、ACL Policy / Role / Token、Management Token、快捷登录；`api/nodes` 增加主机终端票据；`api/clusters` 的升级接口补全参数类型。4 个文件移出白名单（12 → 8），这批文件本身没有 ESLint 警告，上限保持 506。
- 本机临时实例走查：登记一个未部署的测试 Nomad 集群后，状态详情、集群运维（含集群配置、集群代理子页）、Raft 快照、治理三个子页均正常渲染，带 `node` 参数进入页面时节点配置弹窗正常打开，控制台无报错。

Job 运行态单元（`6d2e873`）：

- `JobCenterPage`（1,298 行）移入 `features/jobs`，拆为页面外壳、`useJobCenterPage` 与 6 个组件：集群与页签工具栏、Job 列表筛选、Job 列表（含批量与单行操作）、内置蓝图库、自定义模板、模板预览弹窗。原先位于两次提前返回之后的两个闭包移入 hook，提前返回仍留在外壳中。
- `JobRuntimePanel`（1,525 行）移入 `features/jobs`，拆为 `useJobRuntime` 与 9 个组件：头部与生命周期操作、任务组摘要与扩缩容、Deployment、Allocation 列表、Evaluation 与提交历史，以及 Allocation 抽屉和其中的日志、端口资源与事件、文件浏览 3 个页签。
- `NomadWorkbench`（786 行）只被 Nomad 页使用，连同 Client 详情抽屉移入 `features/nomad`，拆为 `useNomadWorkbench`、工具栏、6 个子视图（Clients、Servers、拓扑容量、存储、Variables、Evaluations）和全局搜索、Variable 编辑 2 个弹窗。`JobUsagePanel` 移入 `features/jobs`，Job 编排面板改为从这里引用。
- `api/jobs` 补充运行态视图、提交历史、启停与清理、扩缩容、回滚、Periodic 触发、Parameterized 派发、编排选项、校验、HCL 解析与模板列表/删除；`api/nomad` 补充 Allocation 详情、资源、文件、日志流、重启与停止、Deployment 操作、工作台视图、搜索、Client 调度与 Drain、CSI 卷注销、Variable 读写删、变更订阅（SSE）路径。Nomad 原样透传的 JSON 统一标为 `NomadJSON`（未逐字段建模，与组件中既有的宽松读取方式一致）；运行态面板读取 Job 详情时也按此宽松类型处理，因为其中兼容了旧的响应结构。4 个文件移出白名单（8 → 4），ESLint 警告上限保持 506。
- 本机临时实例走查：Job 列表、模板库与模板预览（含连接指引）正常；集群未部署，无法产生真实 Job，于是在页面中临时替换 `fetch` 返回一组假的 Job、Allocation 与工作台数据，确认运行态面板各区块、Allocation 抽屉三个页签、工作台六个子视图与 Variable 弹窗均正常渲染，控制台无报错。
- 走查中发现的既有问题（单独修复，`a21cf89`）：再次进入 Job 中心时，页面先用浏览器记住的集群拉取 Job 列表，此时集群列表尚未加载，“未部署”判断不生效，未部署的集群会显示一条 409 报错。改为等所选集群的记录加载完成且已部署后，才请求 Job 列表、编排选项、变更订阅与模板体检。

Job 编排单元（`aa16888`）：

- `VisualJobBuilder`（4,608 行）移入 `features/jobs/builder/`，文件较多，单独设子目录。组件主体原本是一个状态块加五个超大渲染函数，拆法如下：状态与副作用进 `useVisualJobBuilder`；文档加载后共用的选择、导航、快速添加、诊断定位等辅助函数进 `createBuilderWorkspace`；变量、Job、任务组、服务卡片、Task、HCL 结构树六个渲染函数各占一个文件，仍以普通函数形式、传入上下文对象 `BuilderContext` 内联调用，不改成组件，因此 React 的渲染与重建行为不变。常量、通用值编辑器、Docker 字段、分区框各成一个文件；只被编排器使用的快速添加弹窗、模板编辑器、模板诊断一并移入。拆分后最大的 `renderTaskForm` 仍有约 1,000 行、`renderGroupForm` 约 650 行，按表单分区继续细分需要拆开函数内部共享的局部变量，留作后续。
- `JobComposerPanel`（1,202 行）移入 `features/jobs`，拆为 `useJobComposer` 与 7 个组件：工具栏、编辑器、校验 / Plan / 运行操作栏、Plan 预览、提交历史，以及 Compose 导入、Vault 密钥模板 2 个弹窗。hook 中本地的 `validateJob` 与接口函数同名，接口函数以命名空间方式调用（`jobsApi.validateJob`）。
- `JobPreflightPanel`、`JobExportModal`、`ResourceUtilizationPanel` 移入 `features/jobs`；`PreflightQuickFixModals` 拆为 `VaultRoleQuickFixModal`、`VaultKVQuickFixModal` 与共用的 `preflightTypes`。`HostVolumeCreateModal`（Nomad 领域）与 `lib/jobComposer`（全局编排窗口状态，被多个领域使用）保持原位。
- `api/jobs` 补充 Plan、Apply、HCL 树渲染、JSON 与 Compose 转 HCL、编辑源码、保存模板、导出下载，编排选项的返回类型补全 Vault Role 与联动；`listJobs` 增加可取消参数。校验与 Plan 结果标为 `JobOpResult`（组件按需宽松读取，未逐字段建模）。
- 至此所有组件都不再直接书写接口路径（只剩请求客户端 `src/lib/api.ts` 本身），`eslint.config.js` 中的白名单 `legacyInlineApiPaths` 已删除，规则对整个 `src/` 生效。ESLint 警告上限保持 506。
- 本机临时实例走查：新建任务草稿后，可视化编排的 Job、任务组、Task 表单及各分区页签、高级结构树、实时 HCL 预览、原生 HCL 模式、Compose 导入弹窗正常；在页面中临时替换 `fetch`，把集群标为已初始化并返回假的编排选项、校验与 Plan 结果，确认 Vault 密钥模板弹窗、操作栏、Plan 预览与导出弹窗（含选择 Job 列表）正常，控制台无报错。切换到 JSON 模式需要后端调用 Nomad 校验，集群未部署时报错，属预期行为。

阶段 5 遗留的接口迁移至此全部完成。

主机与系统页单元分两步做，先做系统页（`5f4dd22`）：

- `CronPage`（1,553 行）移入 `features/cron`：常量与时间格式化函数拆为 `cronConstants`，状态进 `useCronPage`，组件为任务列表、编辑抽屉（含各类内置任务的专属选项与仅新建时显示的字段）、运行记录抽屉、SafeKeep 灾备配置弹窗。
- `SettingsPage`（1,328 行）移入 `features/settings`：状态进 `useSettingsPage`，组件为设置搜索、页签、编辑器偏好、通用设置组、下载代理（含自定义代理字段与测试报告）、主密钥。只被设置页使用的 `SmtpSettingsTab`、`ReleaseCacheTab` 一并移入。
- 设置搜索的测试原先读取设置页、SMTP 页签、缓存页签三个固定文件，检查每个可搜索设置项的定位锚点都存在；拆分后锚点分散在多个文件中，改为读取 `features/settings` 下全部组件文件。
- 本机临时实例走查：定时任务列表，审计日志清理、主机与集群巡检、Job 中心巡检、SafeKeep 备份四类任务的编辑抽屉及各自专属选项，运行记录，新建任务，SafeKeep 配置弹窗均正常；系统设置八个页签、自定义下载代理字段（只改页面草稿，未保存）与设置搜索正常，控制台无报错。

再做主机页（`137d4db`）：

- `InfraPage`（1,940 行）移入 `features/hosts`，拆为页面外壳、`useInfraPage` 与 15 个组件：主机统计、首台主机引导、主机表格与行内更多操作菜单、SSH 密钥库，主机详情（面包屑与页签切换）及其头部、概览、环境预检、SSH 与节点身份 4 个部分和两个页签共用的预检提醒横幅，以及新增/编辑主机、推送公钥、生成密钥、导入私钥 4 个弹窗。详情各页签从主机记录与探测档案推导的值（资源占用、磁盘汇总、Swap 加密、Docker 状态文字等）原样移入 `hostDetailView`，由详情组件计算一次后传给各页签；列表用的格式化函数拆为 `format`。
- `HostFirewallTab`（1,553 行）移入 `features/hosts/firewall/`，拆为外壳、`useHostFirewall`、纯函数 `rules`（草稿默认值、域名与端口判断、配置克隆、后端名称）与 10 个组件：状态卡片、SSH 与控制面端口保护条、链开关、链说明、规则表格、高级参数、底部保存栏、规则编辑弹窗、Dry-run 预览弹窗。原先位于提前返回之后的两个派生值移入 hook；状态徽标只被状态卡片使用，随之移入。
- 只被主机页使用的 `HostProxyCard`、`HostBatchAddModal` 一并移入；`lib/hostBatch`、`lib/diskMetrics`、`lib/infraNavigation` 移入后改名为 `batch`、`diskMetrics`、`navigation`，引用它们的命令面板、代理字段、Docker 管理面板、Nomad 节点配置弹窗与三个单元测试改引用路径。
- 拆分前后主机相关文件的 ESLint 警告均为 46 条，总数保持 506。
- 本机临时实例走查：首台主机引导，从页面新增一台指向不可达端口的测试主机（保存后探测失败，按原逻辑提示），主机统计与表格、更多操作菜单、推送公钥弹窗，SSH 密钥库与生成、导入弹窗，详情五个页签与编辑主机弹窗；在页面中临时替换 `fetch` 给主机详情加上预检提醒与克隆节点，确认提醒横幅、重新生成节点 ID 按钮、Swap 建议与预检明细正常；防火墙页签只改草稿不保存：切换 FORWARD 规则、开启 FORWARD 与调整容器选项后说明文字随之变化、添加域名规则（前缀越界时提示校验错误）、展开高级参数、Dry-run 预览、放弃改动后恢复，控制台除预期的探测失败外无报错。
- 原样保留的既有问题：预检提醒横幅中有一段 `hostTab === 'proxy'` 时渲染出站代理卡片的分支，而横幅只在概览与环境预检页签显示，这段永远不会渲染，属于无用代码，留待单独清理。

共享组件单元（`eaf8e72`）：

- `components/UI.tsx`（1,548 行）按组件拆到 `components/ui/` 下 16 个文件：`ToggleButtons`（语言与主题切换）、`PageHeader`、`Card`、`Badge`（含状态文字与色调映射、`StatusBadge`、`statusTone`）、`Button`、`Switch`、`InfoTip`（含 `TermLabel`）、`ExternalUrlLink`、`Input`、`SecretInput`（含 `MaskedSecret`）、`Select`、`Feedback`（`ErrorAlert`、`EmptyState`、`LoadingState`）、`Modal`、`PasswordConfirmModal`、`SectionTabs`、`Sparkline`。`components/ui/index.ts` 只重新导出原有的公开名称，内部常量与类型（如色调类型、掩码常量）仍不对外。
- 组件代码按原文件区段原样截取：去掉 import 后按顺序拼接，与原文件逐行一致。组件之间的引用（密码确认弹窗引用按钮、错误提示、弹窗与密码输入框，下拉框与页签引用说明提示，密码输入框引用按钮）改为文件间导入。
- 198 个引用文件各改一行 import，由 `components/UI` 改为 `components/ui`，`UI.tsx` 删除而不保留转发文件：在大小写不敏感的文件系统上，`components/UI` 与 `components/ui` 会因宿主机不同解析到不同文件，删除后若仍有旧写法，tsc 会报大小写不一致的错误（本次即借此发现 `App.tsx` 中一处漏改）。
- ESLint 警告总数保持 506。
- 本机临时实例走查：语言与主题切换，系统设置中可搜索的时区下拉框（过滤与 Esc 关闭）、说明提示、SMTP 页签的开关与密码明文切换，主机终端窗口（可调整大小，方向键缩放生效），重置主机指纹的密码确认弹窗（输错密码时弹窗内显示错误提示），以及仪表盘、主机、Docker、Nomad、Vault、集群联动、Job 中心、定时任务、审计日志、环境迁移、账号、版本各页正常渲染，控制台除上述两次预期的 403 外无报错。

阶段 6 至此完成。

## PVE 实机回归

2026-12-09 在 PVE 测试机上对 `9675c09` 做了实机回归：先用正式版 v2.3.2 初始化并接入主机，再原地切换到 `dev`。覆盖单节点与三节点 Nomad/Vault 部署、Raft 快照恢复、Leader 重选举、Vault 封存与解封、Job 与 Vault 联动、Docker 安装与卷迁移、权限、定时巡检、环境迁移导入，以及 Web 端 13 个主页面和 24 个功能页签。报告列出一个产品问题，其余三项为测试环境限制（Docker Hub 直连超时、Nomad 与 Vault 未配置统一 API 入口、追加虚拟机时 SSH 失败）。

产品问题为既有问题，正式版 v2.3.2 同样复现，已单独修复（`895c0b9`）：

- 现象：给已部署节点添加静态 Host Volume（未勾选自动创建目录）且宿主机目录不存在时，控制面仍写入新配置并重启 Nomad。Nomad 因目录不存在无法启动，约 100 秒后切回上一代配置，期间该节点的 Nomad API 不可用。
- 原因：部署前的预检会检查静态卷目录，但节点已部署后的配置下发路径只为“自动创建”的卷建目录，不检查其余卷的目录。
- 处理：添加 Host Volume、修改节点配置、集群配置滚动下发、部署节点四条路径，在写入配置之前统一执行同一个准备步骤：为勾选自动创建的卷建目录，并检查其余卷的目录存在且为目录。检查不通过时任务直接失败，提示与部署预检一致，并说明节点配置未改动、Nomad 未重启。
- 复测：新版本部署到同一套 PVE 环境，在三节点集群上通过 Web UI（Job 编排器中的“在节点创建 Host Volume”弹窗）操作。目录不存在且未勾选自动创建时，任务在 1 秒内失败并在弹窗中显示原因，三台节点的 Nomad 进程与启动时间不变，节点上未生成配置文件，控制面也未记录该卷；勾选自动创建后任务 27 秒完成，三台节点依次重启，目录与配置均已就位。测试卷 `hv-retest`（`/srv/nd-hv-retest`）保留在该测试集群上。

## 剩余工作与后续候选

| 事项 | 说明 |
| --- | --- |
| 前端组件细化 | 编排器的 Task / 任务组表单可继续按分区细分；预检提醒横幅中的无用分支待清理 |
| handler 内写库逻辑 | 改集群名、集群代理、系统设置、SMTP 配置；待有对应服务时迁入 |
| vault 节点上下文统一 | 切换到共享节点上下文后，才能继续合并卸载等生命周期流程 |
| `CustomPayload` 对 migration 的依赖 | cron 引擎因自定义任务参数中的选择器类型仍依赖 migration 包 |
| 静态检查收紧 | 当前未启用 errcheck（约 380 处）；Vault transit 公钥解析使用的已弃用 API 已在 lint 中单独豁免 |

## 维护约定

- **路由快照**：路由清单固定在 `internal/api/testdata/routes.golden`。有意变更接口后执行 `go test ./internal/api -run TestRouteTable -update-routes` 重新生成。闭包形式的处理函数以生成它的工厂函数命名，避免普通构建与 race 构建之间编号不一致。
- **ESLint 警告上限**：`web/package.json` 中 `--max-warnings` 为当前警告数。消除警告后同步下调。
- **接口路径规则**：`web/eslint.config.js` 禁止在 `src/api/` 与 `src/lib/api.ts` 以外书写 `/api/v1/` 路径，已无例外文件。新代码只能通过 `src/api/` 中的函数调用接口。
- **cron 测试的时序**：调度器结束一次运行时，先写运行记录，再写任务最近状态、审计日志并移出运行中集合。测试读取这些后续状态前，需要等待调度器完成收尾（`waitFinished`、`waitNotRunning`），否则在较慢的 CI 机器上会偶发失败。
- **共享组件路径**：共享界面组件从 `components/ui` 导入（小写目录），不要写成 `components/UI`。
- **前端构建产物**：`internal/ui/dist` 提交在仓库中，前端改动后需重新构建并一并提交。

## 分支与发版状态

- `dev` 上有 33 个重构与修复提交（见文末提交清单）及本文档，全部签名有效。前 18 个与本文档初版已推送；阶段 5 第二至四批 `e1eba9a`、`af0b058`、`2024eaf`，阶段 6 的 `052510f`、`f2e14a5`、`6ab67f2`、`6d2e873`、`aa16888`、`5f4dd22`、`137d4db`、`eaf8e72`，修复 `71ccb23`、`c65b552`、`a21cf89`、`895c0b9` 及对应的文档更新尚未推送。阶段 1 之后的 12 个提交曾因 1Password 签名故障以未签名方式提交，之后已重新签名并强制更新远端；重签前后每个提交的代码树逐一相同。
- `dev` 未打 tag。打 tag 会触发正式发版。
- 本地保留备份分支 `dev-before-resign`，指向重签前的旧提交，确认无误后可删除。
- PVE 实机回归已完成（见“PVE 实机回归”一节），报告中的产品问题已修复并复测。报告列出的覆盖边界仍待实测：实际版本滚动升级、正式发布物的控制面自更新与回滚、SafeKeep 异地灾备、真实邮件投递、CSI 卷、工作负载跨环境迁移、防火墙规则实际下发、浏览器端终端回显、压力与长稳、跨 PVE 故障域演练。

## 提交清单

| 阶段 | 提交 | 说明 |
| --- | --- | --- |
| 0 | `c7a0ca5` | 内置定时任务数量改为从清单推导 |
| 0 | `05f8300` | 统一 gofmt 格式 |
| 0 | `931d4a8` | 删除静态检查发现的无用代码 |
| 0 | `18453d2` | API 路由快照测试 |
| 0 | `218aae6` | CI 检查、golangci-lint、ESLint、`make check` |
| 0 | `e980e32` | 路由快照中闭包处理函数的命名修正 |
| 1 | `ff17952` | 新建 `internal/docker` |
| 1 | `60a9412` | 新建 `internal/volume` |
| — | `1dda6d5` | cron 测试时序修复（等待任务最近状态） |
| 2 | `0657434` | 共享快照存储 |
| 2 | `cddf00a` | 共享地址迁移步骤 |
| 3 | `7bccde3` | import 分组整理 |
| 3 | `6e0ef1f` | 路由按领域注册；Vault 检查适配器移至 jobs |
| — | `97b8a4e` | cron 测试时序修复（重复时间窗） |
| 4 | `ee0dce7` | 新建 `internal/cronjobs` |
| 4 | `20ba442` | 整理 `server.Open` |
| — | `f67c530` | cron 测试时序修复（审计日志） |
| 5 | `a7fa8dd` | 前端接口模块与第一批迁移 |
| 5 | `e1eba9a` | 第二批迁移：系统设置、仪表盘、环境迁移、定时任务与灾备 |
| 5 | `af0b058` | 第三批迁移：主机、SSH 密钥、主机防火墙 |
| 5 | `2024eaf` | 第四批迁移：集群生命周期周边、版本列表、Host Volume |
| 6 | `052510f` | Docker 单元：拆分 Docker 页并迁入 `features/docker` |
| 6 | `f2e14a5` | Vault 与集成单元：拆分 Vault 页与集成页并迁入 `features/vault`、`features/integrations` |
| — | `71ccb23` | 修复：“删除未部署集群”改为读取集群详情中的成员安装状态 |
| — | `c65b552` | 修复：登录页的管理员密码重置提示改为实际可用的命令 |
| 6 | `6ab67f2` | Nomad 集群单元：拆分 Nomad 页、Nomad 配置弹窗与集群运维区，迁入 `features/nomad`、`features/clusters` |
| 6 | `6d2e873` | Job 运行态单元：拆分 Job 中心、Job 运行态面板与 Nomad 工作台，迁入 `features/jobs`、`features/nomad` |
| — | `a21cf89` | 修复：Job 中心等集群列表加载后再请求 Nomad，避免未部署集群显示 409 报错 |
| 6 | `aa16888` | Job 编排单元：拆分可视化编排器与编排面板，迁入 `features/jobs`、`features/jobs/builder`，删除接口路径白名单 |
| 6 | `5f4dd22` | 系统页：拆分定时任务页与系统设置页，迁入 `features/cron`、`features/settings` |
| 6 | `137d4db` | 主机页：拆分基础设施页与主机防火墙页签，迁入 `features/hosts`、`features/hosts/firewall` |
| 6 | `eaf8e72` | 共享组件：`components/UI.tsx` 拆到 `components/ui/`，引用改为小写路径 |
| — | `895c0b9` | 修复：静态 Host Volume 目录不存在时，在写入配置、重启 Nomad 之前终止任务 |
