# web 发布

配置 `target` 为目标标识，`maxAgeMs` 为观测最大年龄（毫秒）；空目标不可验收。

通过 `node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform web --check` 预览配置；随后使用 `delivery platform validate`、`plan`，以及 `check --stage dev --input <项目相对 JSON 路径>`。`demo` 仅为演示。模板在 `templates/delivery/platform/publishing/web.json`。

观测包含 `target`、`stage`、`revision`、毫秒 `observedAt` 和 `checks`；所有检查须为 `ok`：origin, cdn, caddy, tls, route。观测须由真实系统采集并绑定候选版本，示例不代表真实验收。

`execute(config, ctx, adapters, options)` 默认只返回计划。仅 `options.apply: true` 且配置完整、上下文含项目、环境、目标和 40 位提交 SHA 时，调用显式注入的 `authorize` 授权回调；回调收到绑定信息，必须返回 true。适配器还需实现 `preflight`、跨进程共享锁 `acquire`、`deploy`、`readback`、`rollback` 和 `release`。`rollback` 必须核实旧版本恢复才返回 true；失败保留锁以供核对。已验证发布后的解锁失败不会触发回滚。适配器负责调用 Kit release 候选检查、部署和回滚；本模块默认不操作资源，配置与观测勿放密钥。

Web 执行要求 `options.artifactSha256` 为 64 位 SHA-256，依次部署并读回 origin、cdn、caddy；每步读回必须绑定项目、目标、版本、阶段和产物摘要及时间，末步还须通过 TLS、路由等检查。
