# 基础设施初始化编排

`planBootstrap(model, stage, {revision, costCeiling}, adapter)` 只生成预览。模型须通过 estate 校验，演示 `.invalid` 域名不能用于审批。它组合网络、运行时和韧性计划，调用项目注入的只读 `resolve` 将占位符解析为具体资源操作、实际可用区、目标和成本估算。必须审查所有操作及成本，提供不可变镜像等实际值，不得提供密钥。网络、数据、主机、运行时必须存在；开启监控时还需监控操作。

解析结果格式：`{estimatedCost, operations:[{id, phase, target, zoneId, action, desired, expectedStateDigest}]}`。phase 按 network、data、hosts、runtime、monitoring 排序；action 仅 create 或 update。`expectedStateDigest` 使用导出的 `bootstrapStateDigest` 对真实当前状态计算（不存在也须使用一致的 JSON 表达）。适配器应只返回本次目标的可审计具体计划；此工具不配置流量切换、不删除资源、不处理凭据。审批应显示完整计划、版本、成本上限和 digest，并校验费用单位及周期；费用估算来自适配器，平台不会自行核价。

明确获准后调用 `applyBootstrap(preview, {approved:true, digest:preview.digest, revision, costCeiling}, adapter)`。适配器实现 `lock`、`unlock`、`read` 和 `apply`：锁必须跨进程有效；read 返回稳定 JSON，apply 仅执行传入操作并以 `{status:'applied'}` 表示确定成功。锁内先核对全部状态，再逐项核对、按顺序执行并回读；已匹配则跳过。异常或不确定结果立即停止，不自动重试，须人工核对实际状态后重新规划审批。锁和资源的外部并发控制由适配器保证；本模块无法阻止绕过适配器的云端变更。预览和测试均不是云端验收。

预览的 `modelDigest` 绑定已校验的完整模型；revision 必须为 40 或 64 位小写十六进制。计划生成时就要求每项提供有效的预期状态摘要及非空目标。执行前 `adapter.authorize({digest, plan, project, stage, revision})` 必须返回 true：该实现须核验独立审批凭据与完整计划范围，不能仅信调用方传入的布尔值。`read(operation, scope)` 和 `apply(operation, context)` 均收到 project、stage、revision；适配器必须据此限制访问，并在执行前确认实际身份和目标。
