# 统一测试入口

`delivery test` 默认只规划，不执行测试、创建准入凭证或发布；需要启用 quality 和 policy。以 `--branch`、可选 `--base`、`--revision` 预览 manual 策略选出的模块。`--module` 可进一步限定已选中的一个模块，但不能覆盖策略的延后或排除结果；静态检查、发布集成和准入不由此命令代跑。策略、分支及触发器无效时拒绝，不允许通过此入口伪造 push 或 PR 触发。

```sh
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA>
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA> --executor local --execute yes
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA> --executor coordinator --database <测试数据库服务名> --test-db yes --execute yes
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA> --executor github --runner <可信runner键> --execute yes
```

执行要求当前检出干净、分支匹配、HEAD 等于完整 revision；省略分支时执行使用当前分支。local 通过 Quality 执行所选完整模块，返回运行 ID 和回执；`--pool exclusive` 可请求独占资源池（也支持 local、shared、dedicated、mixed），具体约束见 [任务池](pool.md)。coordinator 为各模块提交任务，返回 job 句柄；部分提交失败时返回已提交句柄，勿盲目重复提交，可按 Coordinator 的 submission 键和状态查询处理，详见 [Coordinator](coordinator.md)。远端排队不表示通过。

GitHub 选项只返回手动 workflow 路径和每模块的 revision、module、runner 输入，不发起 API 请求；须核对可信 runner、控制分支及 workflow 的其他前置条件后由授权人员手动触发。执行返回值区分计划、实际运行状态、mixed、partial-submission、manual-handoff 和 no-op；只有具体 Quality 回执能够说明模块测试结果，任何状态都不是发布准入。参见 [策略](policy.md) 与 [质量](quality.md)。

默认执行器优先读取 `onboarding.executor`；显式 `--executor` 优先于安装配置。旧配置未设置 executor 时，remote 或 hybrid 选择 coordinator，local 选择 local；没有 onboarding 时保守选择 local。coordinator 和 cloud-agent 必须已启用对应组件，github 必须在安装配置中启用。测试关闭或安装配置需要重新配置时拒绝运行。规划省略 `--branch` 时尝试读取当前 Git 分支，无法读取则要求显式指定。

远程执行准备分三种：Coordinator 需要按 [准备指南](coordinator.md) 配置专用 PostgreSQL 测试控制库与 `PGSERVICE`、迁移、可信机器和同一 SHA 的干净检出，并启动 worker；GitHub 手动交接与 Cloud Agent 不需要该 Coordinator 控制库，分别按 [GitHub](github.md) 和 [Cloud Agent](cloud-agent/README.md) 完成受信工作流、runner 和授权接线。Kit 不自动创建这些资源。提交最多三个模块同时进行，一个结束后立即补入下一个，每个模块独立返回结果；失败不会取消其他模块，`outcomes` 列出各自句柄或错误。提交结果丢失时须先查询状态再处理，不能将未知结果当成未提交。GitHub 手动输入与 `kit-module.yml` 的 `revision`、`module`、`runner` 一致；该 workflow 还要求可信控制分支及 runner 配置。

兼容性说明：已有 `delivery policy run` 的行为仍按其自身实现本地执行；选用远程测试时使用此 `delivery test` 入口提交任务，不能把任务提交当作 policy 准入。

Cloud Agent 可配置多个模块，但每次计划只选一个模块，并需要独立 broker 精确请求授权。仅启用组件默认只允许 `host-status`；明确在 setup 选择 `--executor cloud-agent` 时生成配置额外允许 `module-test`，不等于授权执行。可选 `--executor cloud-agent --module <模块> --runner <可信runner键> --revision <完整SHA>`。规划复用 `module-test` 的离线计划并生成 request ID；必须在干净的精确检出执行规划。确认后带上规划返回的 `--request-id <UUID> --execute yes` 才会发送，模块、runner、revision 须与原计划一致；请核对返回的 request 与 digest。该入口不会自动发送计划，发送响应也不代表测试通过。Cloud Agent 的授权、状态和请求约束见 [Cloud Agent](cloud-agent/README.md)。

返回的 `stages` 单独表达执行和验收：计划、手动 GitHub 交接为 `not-run`；已排队为 `queued`，部分提交为 `partial`，无法确定的结果为 `unknown`。验收始终 `not-run`，不会赋予发布准入。

重复请求会显示服务端实际状态和 `replayed`，不把历史请求当作新提交。Cloud Agent 根据返回的 `result.state` 映射执行状态；Coordinator 对每个模块保留 job、重放标记和完成时的回执状态。远程模块状态混合时显示 `mixed`，部分请求没有取得句柄时显示 `partial-submission`；未知或失败都不是通过。`stages.execution` 使用统一状态词，例如 `queued`、`running`、`passed`、`failed`、`cancelled`、`unknown`；它仍不表示发布准入。

本地结果的 `moduleResults` 保留每个模块的原始状态和任务详情：测试失败、取消、基础设施错误及排队失败分别查看；例如 `HOST_QUEUE_TIMEOUT` 表示等待主机容量超时，并非断言失败。统一执行状态无法表达的基础设施错误为 `unknown`，原始 `infra` 状态仍保留。多个模块状态不同时为 `partial`。Coordinator 混合 queued、running、passed 时，所有请求均有有效响应则 `ok: true`、状态为 `mixed`；这只表示调用已获得有效结果，并不意味着所有测试或验收通过。

显式 `--executor` 仍可覆盖 local 安装配置选择远程执行器，这是既有约定；选择 coordinator 或 cloud-agent 仍要求对应组件启用，GitHub 要求安装配置启用。远端实际执行还须显式 `--execute yes`，Cloud Agent 还须 request ID；手动 GitHub 交接不会自动派发。配置为 local 本身不会触发远端调用。
