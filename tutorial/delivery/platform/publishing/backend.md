# backend 发布

配置 `target` 为目标标识，`maxAgeMs` 为观测最大年龄（毫秒）；空目标不可验收。灰度还需配置 `maxErrorRate`、`minSamples` 和 `maxTrafficPercent`。

通过 `node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform backend --check` 预览配置；随后使用 `delivery platform validate`、`plan`，以及 `check --stage dev --input <项目相对 JSON 路径>`。`demo` 仅为演示。模板在 `templates/delivery/platform/publishing/backend.json`。

观测包含 `target`、`stage`、`revision`、毫秒 `observedAt` 和 `checks`；所有检查须为 `ok`：health, metrics, traffic, rollback。还需 `samples`、`errorRate`、`trafficPercent`。观测须由真实系统采集并绑定候选版本，示例不代表真实验收。

`execute(config, ctx, adapters, options)` 默认只返回计划。仅 `options.apply: true` 且配置完整、上下文含项目、环境、目标和 40 位提交 SHA 时，调用显式注入的 `authorize` 授权回调；回调收到绑定信息，必须返回 true。适配器还需实现 `preflight`、跨进程共享锁 `acquire`、`deploy`、`readback`、`rollback` 和 `release`。`rollback` 必须核实旧版本恢复才返回 true；失败保留锁以供核对。已验证发布后的解锁失败不会触发回滚。适配器负责调用 Kit release 候选检查、部署和回滚；本模块默认不操作资源，配置与观测勿放密钥。

设置递增 `trafficSteps`，末项等于 `maxTrafficPercent`；逐步部署并读取真实流量比例、样本数、错误率及健康状态，每步失败则回滚。

执行时可注入 `options.clock`（返回毫秒，默认 `Date.now`）；每步读回必须不早于该步部署开始且不晚于读回时刻，并满足最大年龄。验收要求上下文提供与观测一致的完整 40 位提交 SHA。

执行 `delivery platform check` 时须独立传入 `--revision <完整git-SHA>`，与输入顶层 `revision` 一致；从可信候选版本取得，不要从待检查证据中照抄。
