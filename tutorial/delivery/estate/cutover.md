# 流量切换与主机替换

`planCutover(model, request, initial)` 先校验 estate 模型，生成预览及 SHA-256 摘要。请求包含 `stage`、`service`、`source`、`target`、`revision`、`strategy`（`canary` 或 `blue-green`），canary 还需递增的 `steps`，以 100 结尾。初始快照为 `{version, weights}`，权重整数合计 100，目标初始为 0。摘要覆盖项目、阶段、服务、源和目标、版本、策略、步骤及初始快照；任何变化都需要重新审批。

`executeCutover(model, {...request, execute: true, approvedDigest}, initial, adapter)` 才执行。调用方注入适配器：

- `authorize(digest, intent)` 对精确摘要独立验证审批并返回 true。
- `withLease(intent, callback)` 获取带 fencing token 的独占租约，确保租约过期或丢失后所有写操作被服务端拒绝；回调结束释放。
- `readTraffic(intent, lease)` 返回权威的版本化快照；`writeTraffic(intent, expected, {weights}, lease)` 必须原子比较整个 expected 并写入，版本改变。权重模型只允许整数百分比。
- `health(intent, lease)` 检查目标实际健康和部署版本，返回 `{healthy, target, revision}`。应包含业务健康和观测窗口；每一步后执行。
- `drain(intent, verifiedSnapshot, lease)` 只排空源主机，服务端必须校验快照与租约；`readDrain` 回读 `{source, drained}`。不得删除资源。

操作前先在基础设施中准备目标和所需配置；适配器负责鉴权、超时与提供商具体操作。每次切流均读回，最后再次核对并确认健康后才排空。写入超时先读回，绝不盲目重试；在排空开始前且写入结果确定时，失败仅在当前快照未被其他操作者改变时尝试条件回滚，并返回证据及 `reconciliationRequired`。回滚未验证、排空结果不确定或外部并发变更时应人工核查实际流量与主机状态。演示和模拟测试不是生产验收。

审批摘要还绑定完整模型的哈希，版本必须是 40 位小写 Git SHA，目标须已属于该服务。规模版生产环境在源主机排空后仍须有两个可承载流量的可用区；可预先将同区第三台主机纳入服务，并保持另一可用区有流量。canary 至少包含一个真实中间步骤，整数权重不能因舍入导致无变化或提前全量。写入结果不确定或排空已开始时不自动回滚，必须先核对实际状态；排空可能已经生效，不能贸然把流量切回源主机。
