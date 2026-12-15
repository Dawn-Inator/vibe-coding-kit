# 验收策略

安装或升级时可选择 `--acceptance feedback|integration|release`。不指定时保留既有策略；新项目默认保持原行为：rapid 仅反馈，其余使用正式发布。feedback 在后续环境检查全部模块，不运行架构和正式发布；integration 在此基础上独立执行 release 中配置的集成检查，须启用 release 组件；release 使用正式发布流程。前两种结果仅供反馈，不能作为发布准入。

集成检查必须实际运行并返回有效结果；集成检查按依赖关系并行调度，前置检查失败时后续检查标记为 blocked；不会将失败或跳过标记为通过。每次执行仍需 `--execute yes`；push 或 PR 事件本身不授予部署权限。

程序调用 `planTests(root, options, components)` 可获取与 policy plan 相同的模块、范围及延后清单，不执行测试。正式生产发布仍须独立的发布证据、准入及原有审批。

策略运行结果的 `stages` 是展示投影：execution 表示本次检查执行，acceptance 与 integration 仅在对应正式检查执行后反映结果，admission 仅在实际生成发布准入凭据时为 granted，deployment 不由策略运行执行。反馈通过、PR 和提交前检查可以成功退出，但不会因此授予发布权限。

`gatePassed` 表示本次所选门禁检查通过，`gate` 标识门禁；`admitted` 仅在正式发布准入凭据实际写入时为 true，`admittedFor` 仅在此情况下保留对应门禁。提交前检查、反馈、集成和 PR 即使检查通过也不会产生发布准入。执行状态投影将 succeeded 和 completed 映射为 passed，将 submitted 映射为 queued；未知状态映射为 unknown，不代表成功。
