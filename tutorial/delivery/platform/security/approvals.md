# 运维授权

`actions` 为动作及授权等级 `green` / `purple`，`maxAgeMs` 为凭证最长有效期。输入含 `action`、`target` 和 `receipt`：凭证需绑定项目、环境、动作和目标，提供 id、等级、审批人、签发与过期时间、未撤销及未消费状态；紫色凭证还需 `verified: true`。这些观察字段必须来自可信授权系统，不能由请求方自证。

执行 `node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform approvals --check`，再用 `delivery platform validate`、`plan`、`check --stage dev --input <项目相对路径>`；`demo` 仅供演练。配置样例见 `templates/delivery/platform/security/approvals.json`。

执行动作前调用模块的 `authorize(config,input,ctx,adapter)`。适配器 `consume` 必须在可信存储中原子验证全部绑定、级别、审批身份、时效与撤销状态，单次消费并写审计，成功返回 `{consumed:true,auditId}`；失败抛错或返回空值。仅运行 `evaluate` 不能授权动作；适配器需自行保证并发安全，审计持久性及认证机制。

`authorize` 是异步函数，调用方必须 `await authorize(...)` 并仅在成功获得审计 ID 后执行动作；`consume` 可以是同步或异步函数。时间来源须可信，非法当前时间会拒绝。`consume` 自身仍须以服务端当前时间原子检查时效，不能依赖调用方时钟。
