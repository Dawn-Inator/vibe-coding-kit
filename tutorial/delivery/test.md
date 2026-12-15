# 统一测试入口

`delivery test` 默认只规划，不执行测试、创建准入凭证或发布；需要启用 quality 和 policy。以 `--branch`、可选 `--base`、`--revision` 预览 manual 策略选出的模块。`--module` 可进一步限定已选中的一个模块，但不能覆盖策略的延后或排除结果；静态检查、发布集成和准入不由此命令代跑。策略、分支及触发器无效时拒绝，不允许通过此入口伪造 push 或 PR 触发。

```sh
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA>
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA> --executor local --execute yes
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA> --executor coordinator --database <测试数据库服务名> --test-db yes --execute yes
node .vibe-coding/kit/cli.mjs delivery test --branch develop --revision <完整40位SHA> --executor github --runner <可信runner键> --execute yes
```

执行要求当前检出干净、分支匹配、HEAD 等于完整 revision；省略分支时执行使用当前分支。local 通过 Quality 执行所选完整模块，返回运行 ID 和回执；`--pool exclusive` 可请求独占资源池（也支持 local、shared、dedicated、mixed），具体约束见 [任务池](pool.md)。coordinator 为各模块提交任务，返回 job 句柄；部分提交失败时返回已提交句柄，勿盲目重复提交，可按 Coordinator 的 submission 键和状态查询处理，详见 [Coordinator](coordinator.md)。远端排队不表示通过。

GitHub 选项只返回手动 workflow 路径和每模块的 revision、module、runner 输入，不发起 API 请求；须核对可信 runner、控制分支及 workflow 的其他前置条件后由授权人员手动触发。执行返回值区分 planned、completed、failed、submitted、partial-submission、manual-handoff 和 no-op；只有具体 Quality 回执能够说明模块测试结果，任何状态都不是发布准入。参见 [策略](policy.md) 与 [质量](quality.md)。

默认执行器读取安装配置：local 选择 local；remote 或 hybrid 选择 coordinator（不会自动启动本机工作器）；旧版没有 onboarding 的安装默认 local。可用 `--executor` 显式覆盖；coordinator 必须已启用，github 必须在安装配置中启用。测试关闭或安装配置需要重新配置时拒绝运行。规划省略 `--branch` 时尝试读取当前 Git 分支，无法读取则要求显式指定。

远程执行前，按 [Coordinator 准备指南](coordinator.md) 准备专用测试控制数据库与 `PGSERVICE`、迁移、可信机器和同一 SHA 的干净检出，再启动合适的 worker；Kit 不自动创建这些资源。提交最多三个模块同时进行，每个模块独立返回结果；失败不会取消其他模块，`outcomes` 列出各自句柄或错误。提交结果丢失时须先查询状态再处理，不能将未知结果当成未提交。GitHub 手动输入与 `kit-module.yml` 的 `revision`、`module`、`runner` 一致；该 workflow 还要求可信控制分支及 runner 配置。

兼容性说明：已有 `delivery policy run` 的行为仍按其自身实现本地执行；选用远程测试时使用此 `delivery test` 入口提交任务，不能把任务提交当作 policy 准入。
