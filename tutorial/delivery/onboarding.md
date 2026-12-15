# 首次接入：先选工作方式

Kit 的基础安装和 Delivery 可选能力分开。第一次安装时，AI 应先了解项目需要什么，再执行写入命令；没有交互终端时尤其如此，不能把非交互默认值当成用户的选择。已有项目先检查现有分支、自动化和未提交改动，保留自己的规则。用户明确给出选择时不重复询问。

建议分两轮问，每轮只问必要的小问题，并给推荐：

1. **分支和发布**：小团队快速开发推荐 `rapid`（`dev` 和 `main`，手动反馈）；只用 `main` 选 `single`；使用 `develop` / `main` 选 `dual`；有 dev、stg、prod 阶段选 `standard`；需要生产多可用区规划选 `scale`；已有特殊流程选 `custom`；暂不接入 Delivery 选 `skip`。`rapid` 不产生生产准入，即便在 `main` 也一样。
2. **测试和机器**：是否现在启用测试？默认 `off`；也可选 `local`、`remote` 或 `hybrid`。远程测试推荐阿里云 ECS 上的 GitHub 自托管 Runner；远程或混合模式再询问现有机器还是新机器、远端机器数量、每台并发槽数和共享方式，也可选择其他提供方或不使用 GitHub。混合模式同时包括本机和所选远端机器。只在确有需要时再问 GitHub、自动停机、构建目标、构建机共享、触发事件和网络声明。给出摘要后，按用户已授权的范围执行，无须对每个可逆配置反复确认。

小团队可以从 `rapid` + `off` 开始：先形成清晰的 `dev` / `main` 分支习惯；真正需要测试时再接入项目的测试清单和受影响范围，手动运行以取得反馈。关闭测试不代表检查通过，也不会授予生产发布资格。准备接入时可以先预览：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing off --check
```

查看预览的文件、组件和冲突后，按选定参数应用。非交互的 `delivery setup` 必须提供 `--profile`，去掉 `--check` 即会应用；`--confirm yes` 可跳过终端提问，`--confirm no` 取消。首次安装或初始化使用 `--onboarding rapid` 时，非交互环境不需要再传 `--confirm`。`--profile` 可选 `rapid|single|dual|standard|scale|custom`，`--testing` 可选 `off|local|remote|hybrid`。首次基础安装或首次初始化的 `--onboarding` 还提供 `skip`；安装入口与非交互例子见[安装说明](install.md)。当前项目已安装时，使用 `delivery configure` 预览和调整，不要假定重新运行基础安装会升级或重置项目。

默认方案为 `rapid`、测试 `off`、共享测试机池、每机 2 槽、现有机器、无构建、手动触发、标准测试模式，GitHub 模板和自动停机关闭；`rapid` 默认不生成网络声明，其他方案默认生成。远程或混合模式默认规划 1 台远端机器、`--provider aliyun`、`--github yes` 与 `--executor github`；可显式选择 `--provider custom` 或 `--github no`。构建机池默认独占。实际资源和权限需由项目确认。

以下选择相互独立，选项及其影响以预览结果和配置为准：

| 决策 | 可选值 | 实际责任 |
| --- | --- | --- |
| 测试位置 | `off` / `local` / `remote` / `hybrid` | 接入方定义真实任务、测试数据隔离及权限；远程执行需要对应执行器和受信主机 |
| 执行器 | `--executor local\|github\|coordinator\|cloud-agent` | 需启用测试；GitHub 为手动交接，Coordinator 需 PostgreSQL 控制库和 worker；GitHub 与 Cloud Agent 无需该控制库，后者每次请求需精确授权 |
| 项目标识 | `--project-id <小写ID>` | 生成组件配置与主机权限使用同一标识，检查项目自定义配置的一致性 |
| 远端机器 | `--provider aliyun\|custom`，现有 / 新建，台数及每台槽数 | 推荐阿里云 ECS；Kit 记录意向和配置，不代购或创建机器；本机不计入远端台数 |
| 机池 | `shared` / `dedicated` / `mixed` / `exclusive` | `dedicated` 严格按模块分机；`exclusive` 每机一槽，按任务独占；按资源调整，资源共享不改变模块验收范围 |
| GitHub 与自动停机 | 各自 `yes` / `no` | 远程模式默认生成 GitHub 手动模板；自动停机默认关闭。仍需项目接线、凭证和授权，不能假定 Runner 或停机已启用 |
| 构建 | `android`、`ios`、`web` 的组合，或 `none`；机池可共享或独占 | 引导配方生成模拟产物；项目负责真实工具链、制品存储和签名，模拟产物不能签名或上传 |
| 触发 | `manual` / `push` / `pr` / `mixed` / `pre-commit` | 声明事件后仍需项目自行接入工作流或 hook，并检查分支保护；push 之后的检查不能阻止已发生的推送 |
| 测试强度 | `standard` / `light` / `strict` / `custom` | `light` 是普通策略下的范围选择，不等同于 `rapid`；`custom` 需项目填写并核对 |
| 网络声明 | `yes` / `no` | 声明和离线计划不创建网络，也不证明线上可达 |
| 运维与观测 | `--ops all`、`--ops none` 或逗号分隔模块名 | 按需选择六个模块；生成声明不创建资源、不启动采集。详见[运维指南](ops.md) |

`rapid` 使用 `dev` / `main`，只支持手动、受影响模块的测试反馈；缺少可比较基线时需保守扩大范围。它不执行强制测试、不签发正式发布准入，也不部署。`dual` 是 `develop` / `main` 的另一套策略；不能把两者视为同一个分支预设。正式发布需要项目另行建立并执行自己的证据、审批和部署流程。

例如，已决定在本机接入订单与库存两个测试模块时，可先预览：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing local --modules orders,stock --module-inputs orders=apps/orders,stock=apps/stock --check
```

这里的模块名和路径只是示例，应换成项目实际的小写标识和项目相对源码路径。机器数量不会自动生成模块名。预览无冲突且选择已确定时，可用同一组参数去掉 `--check` 应用；在终端可加 `--confirm yes` 跳过向导提问。初始测试脚本位于 `engineering/testing/modules/<id>/`，是故意失败的占位检查；需要替换成项目真实断言，并把模块输入根目录改成实际代码、测试和共享依赖，才有意义。严格分机的 `dedicated` 布局需要每个模块至少一台测试主机，混合布局至少两台且至少两个模块；混合模式的本机也计入测试主机总数。

配置生成后，先审阅 `.vibe-coding/delivery/onboarding.json`、项目实际任务和所选模板，运行 `delivery doctor`。需要动态测试时，先按[质量指南](quality.md)声明模块与任务；运行时选择受影响的范围和适合的主机，并遵守项目权限。生产、预发布、数据、签名和外部服务各由项目指定负责人和授权，Kit 不会从 dev 自动推断这些权限。参考[测试策略](policy.md)、[机池](pool.md)、[构建](build.md)和[发布](release.md)。

## 小团队完整示例

假设团队已决定先使用 `dev` / `main`，暂不启用测试。先将身份换成当前开发者的真实信息，在干净的已提交 Git 项目根目录安装：

```sh
npx --yes --package=github:Dawn-Inator/vibe-coding-kit vibe-coding-kit install --project-root . --identity-name 'Your Name' --identity-email 'you@example.org' --onboarding rapid
```

检查并按项目流程提交初始化变更。之后若团队决定在本机为两个模块启用手动反馈，先预览，再应用已选配置：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing local --modules orders,stock --module-inputs orders=apps/orders,stock=apps/stock --check
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing local --modules orders,stock --module-inputs orders=apps/orders,stock=apps/stock --confirm yes
node .vibe-coding/kit/cli.mjs delivery doctor --project-root .
```

`orders`、`stock` 是占位模块名。将生成的失败占位脚本替换成真实测试断言，调整模块输入范围和任务命令，并按项目流程提交配置和代码。确需测试时，在干净的 `dev` 或 `main` 检出上手动执行：

```sh
node .vibe-coding/kit/cli.mjs delivery policy run --execute yes --project-root .
```

结果只提供模块反馈；没有配置或运行强制门禁，不产生生产准入，也不会发布。使用远程机器、GitHub 事件、构建或发布前，仍须分别准备、配置并验证对应能力。

## 从 rapid 调整为 standard

已有 `rapid` 项目若需要 dev、stg、prod 的标准策略，使用 `delivery configure` 预览并应用，**不要用 `delivery upgrade` 切换引导方案**。以下示例选择本地测试和网络声明，并保留已有模块；先核对预览中模块、测试位置及其他选择是否符合项目实际。网络声明只是计划，不会创建资源。

```sh
node .vibe-coding/kit/cli.mjs delivery configure --project-root . --profile standard --testing local --topology yes --check
node .vibe-coding/kit/cli.mjs delivery configure --project-root . --profile standard --testing local --topology yes --confirm yes
```

切换后标准策略使用 `develop` 对应 dev 环境；`rapid` 的 `dev` 分支不会自动改名、创建或迁移。由项目维护者按自己的 Git 流程决定并执行分支迁移，审查调用它的工作流、分支保护和其他接线。先将生成的模块与集成占位检查替换成真实断言，完善输入范围、架构归属、制品和发布配置，再按项目的授权执行正式门禁；计划与模板不构成通过证据或部署许可。

## 远程测试接线：ECS 和 GitHub

测试默认仍为关闭；选用远程测试后，可先预览计划：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile standard --testing remote --provider aliyun --github yes --check
```

预览和配置不会购买或启动 ECS、注册 Runner、配置凭据或触发工作流。需要其他执行平台时改选 `--provider custom`；不接 GitHub 时传 `--github no` 并自行配置执行器。建议依次完成以下工作：

1. 确认机器预算、地区和已有资源，项目自行准备受信 ECS、隔离的测试依赖和适用权限。`source=new` 只是规划，不购买机器。确保主机能够取得固定提交并具备项目工具链与 Node 26.x。
2. 按 GitHub 和云平台的实际配置要求，将自托管 Runner 注册到受信仓库或受控 Runner 组；配置标签、允许的仓库与主机、可信代码边界、持久主机锁和机池能力。不要让不可信代码使用带凭据的持久机器。`machine-plan.json` 的 `githubRunners` 提供以主机 ID 为键的 `KIT_TRUSTED_RUNNERS` 测试示例；先替换占位值并审查，再合并到项目的仓库变量。详细变量、标签与主机锁见 [GitHub 接线](github.md)。
3. 检查项目模块、任务、机池和手动工作流模板，替换占位测试，完成 Runner 状态和依赖读回后，再由获授权人员手动触发一次受限范围验证。远程不可用时应报告排队或失败，不自动回退到 GitHub 托管机器。
4. 监控云账单和闲置资源。自动停机默认关闭；选择 `--auto-stop yes` 也仅记录规划。项目须自行配置生命周期适配器、预算和审批，并在停机前确认所有相关任务与租约均已结束。关机后云盘、地址或其他附属资源仍可能计费，具体以实际云资源计费规则为准。

如果旧版 `remote` / `hybrid` 引导配置没有记录提供方，`delivery upgrade` 会保留现状并提示先选择提供方。先按实际情况预览并应用 `custom` 或 `aliyun`，再运行升级。例如，已有自管平台选 `custom`：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --provider custom --check
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --provider custom --confirm yes
node .vibe-coding/kit/cli.mjs delivery upgrade --project-root . --check
```

以上命令沿用原有 GitHub 选择，不因新的远程默认值自动启用它。如确实要启用 GitHub，可在预览并确认后另行使用 `delivery setup --project-root . --github yes`；仍需完成上面的实际接线。核对升级预览后再按项目流程应用。

Runner、控制机与网络不能仅靠模板视为已部署。模块/构建模板默认手动派发；分支策略示例也默认手动，改为 push 或 PR 前必须独立审查事件和权限。相关模板、状态与告警由项目维护。

## 按需接入平台能力

`--platform none|all|<领域或模块ID列表>` 可独立选择平台模块；轻量方案无需启用。先看 [Platform 导航](platform/README.md) 和各模块模板，预览后按项目实际配置适配器和证据。演示不构成真实验收。

## 按项目选用规范

新项目可从[通用规范索引](../standards/README.md)选择测试、运行、安全与协作实践；轻量方案无需一次启用全部能力，标准方案也应先核对实际项目接线。

## 从 rapid 到 standard 再到 scale

三个方案都默认测试关闭；已有项目的后续调整建议用 `delivery configure`。这是拓扑和工作方式的选择，不代表测试通过。`rapid` 使用 dev / main 的轻量手动反馈；`standard` 使用 dev、stg、prod 的常规环境；`scale` 采用 standard 分支规则，并规划生产多可用区、更多隔离资源与韧性目标。`--profile scale` 在持久配置中规范化为 `profile: "standard"` 和 `scale: true`，必须启用 topology；监控只在选择 Ops 的 `monitoring` 时纳入规划，选择不等于采集已接通。

以下依次展示已经完成上一步后如何预览、应用下一步（示例项目根目录为当前目录）：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile rapid --testing off --check
node .vibe-coding/kit/cli.mjs delivery setup --profile rapid --testing off --confirm yes
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --check
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --confirm yes
node .vibe-coding/kit/cli.mjs delivery setup --profile scale --testing off --check
node .vibe-coding/kit/cli.mjs delivery setup --profile scale --testing off --confirm yes
node .vibe-coding/kit/cli.mjs delivery estate plan
node .vibe-coding/kit/cli.mjs delivery estate check
```

审阅每次预览的写入与冲突；项目修改过的受管理文件可能冲突，先保留并比较项目选择，再按项目流程处理，不能假设自动覆盖。需要独立评估另一模型时，可在项目内自有路径准备模型，用 `delivery estate plan --config <项目相对路径>`；`check` 仍会对照现有引导配置，差异须解释并协调。切换方案不会创建网络、机器或云资源，也不会迁移分支和数据。隔离与多可用区会增加资源、网络与运维成本；实际实施前由项目评估容量和费用，准备迁移、读回和回滚方案。操作细节见 [Estate 指南](estate/README.md)。

## 模块、验收与隔离执行

启用测试时，`--modules` 由项目明确提供，`--module-inputs orders=apps/orders,stock=apps/stock` 映射真实输入范围；详见 [模块接入](modules.md)。非 rapid 且启用测试时可选 `--acceptance feedback|integration|release`，默认 `release`；rapid 采用 feedback，测试关闭时不指定该参数。验收级别只定义计划，真实任务和证据仍由项目接入。详见 [测试与验收](test.md)。

可信 main 工作流和隔离执行有不同权限与接线边界；运行不可信代码时应使用隔离方案，详见 [隔离执行](isolated.md)。

## 可选 Cloud Agent

`--cloud-agent yes` 单独启用组件时默认只允许 `host-status`；明确选择 `--executor cloud-agent` 会额外允许 `module-test`。项目可配置多个模块，每次只计划一个模块且须独立 broker 精确授权。先预览并阅读 [Cloud Agent 指南](cloud-agent/README.md)；接线、授权和真实验收由项目负责。

新建 remote/hybrid 默认采用阿里云与 GitHub 手动工作流交接，不自动派发；已有 remote/hybrid 配置若未记录 executor，兼容保留 coordinator，不能假定已切换。切换前预览并审阅现有接线。共享机器的项目 ID、主机绑定、容量、锁及实际隔离需由管理员共同配置，详见 [机池](pool.md)。

## 调整已有项目

`delivery configure` 接收 setup 选项；`--modules a,b` 替换模块列表，或以 `--add-modules x` / `--remove-modules y` 增减（不能和 `--modules` 同用）。同样可切换机器、机池和执行器。先 `--check` 审阅变更及冲突，再以相同参数加 `--confirm yes` 应用；受管理文件存在用户改动时保留并报告，先处理冲突。可用 `delivery rollback --check` 检查可回滚历史，边界见[迁移与回滚](migrations.md)。

`--testing local` 只能使用 local 执行器，但可另选安装 GitHub 模板；remote/hybrid 与执行器的组合见 [测试指南](test.md)。新生成远程机池不内嵌健康证据，管理员须配置 `KIT_POOL_STATE_DIRECTORY` 及可信 lifecycle 适配器，再用 `delivery pool refresh --host <id>` 刷新；参见[机池](pool.md)。
