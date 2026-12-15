# 发布前检查

模板 `templates/delivery/platform/publishing/preflight.json` 的 `checks` 配置检查 ID 和类别：`host`、`database`、`network`、`secrets`、`builder`、`observability` 均至少绑定一个；`maxAgeMs` 是证据最大年龄。计划列出可并行的只读检查，执行由项目适配器完成，不修改资源、不读取密钥明文。

适配器对指定 SHA 并发采集证据并在 `checks` 数组提供 `id`、`category`、`project`、`stage`、`revision`、`observedAt`、`status`、`evidenceDigest`。健康状态须基于实际检查，摘要记录脱敏证据；缺失、超时、错误均不可标为 healthy。评估器不运行远端检查、不验证摘要来源，必须信任并审计采集适配器。

示例：`node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform preflight --check`；`delivery platform demo` 仅演练；真实输入使用 `delivery platform check --stage dev --input evidence.json --revision <完整git-SHA>`，文件须为项目相对路径。

代码接入可调用 `collect(config, ctx, adapters, { concurrency, timeoutMs })`。adapters 按检查 ID 映射异步只读函数，接收上下文、检查配置及 AbortSignal，返回 `{status:'healthy', evidenceDigest:'...'}`。超时、异常、未绑定分别记录 timeout、failed、unavailable，异常内容不会写进证据。并发上限 32；超时会发出取消信号，适配器必须遵守信号并及时停止，否则底层操作可能继续。采集完成后调用 `evaluate`，并确保时钟一致。

执行 `delivery platform check` 时须独立传入 `--revision <完整git-SHA>`，与输入顶层 `revision` 一致；从可信候选版本取得，不要从待检查证据中照抄。
