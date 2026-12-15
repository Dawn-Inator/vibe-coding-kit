# ALB / CDN 证书

配置 `targets`：`kind` 为 `alb` 或 `cdn`，`id` 是监听器或 CDN 目标，`domain` 是域名；`renewBeforeMs` 是续签提前量。观察输入 `targets` 包含目标标识、域名、证书 ID 和 `expiresAt`（毫秒）。无配置或证据不能通过检查。

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform certificates --check
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input observation.json
```

模板见 `templates/delivery/platform/infrastructure/certificates.json`。`execute(config, request, adapter, ctx)` 默认预览；执行需 `execute: true` 、与上下文一致的 `project` / `stage`，及适配器的 `authorize` 回调明确返回 true。注入适配器实现 `readBinding`、`issue`、`inspectCertificate`、`bind`、`waitForBinding`；签发与域名验证由适配器完成，密钥和凭据不得写入配置。切换失败自动尝试恢复原绑定并回读；回滚未验证时抛出聚合错误，需核查实际绑定。演示不代表云端验收。

当前证书距离到期超过提前量时跳过签发；无法确认当前证书域名、状态或到期时间时拒绝执行。`ctx.now` 必须为有效毫秒时间。

执行时在读取当前证书及新证书之后分别使用适配器 `clock()`（默认 `Date.now`）判断有效期；测试可注入假时钟。计划和观察评估仍使用传入的 `ctx.now`。
