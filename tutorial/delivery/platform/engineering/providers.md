# providers

providers 包含 id、timeoutMs、retries、backoffMs。callProvider 接受可注入 transport、wait 和 fallback；transport 必须遵守 AbortSignal，只有显式 retryable 或超时才重试。仅对幂等请求启用重试。

模板：[providers.json](../../../../templates/delivery/platform/engineering/providers.json) 给出可直接放入 modules 对应模块的配置示例，必须按实际系统替换。观察数据应来自实际检查；示例不能作为验收凭证。

启用及检查：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform providers --check
node .vibe-coding/kit/cli.mjs delivery platform validate --stage dev
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json
node .vibe-coding/kit/cli.mjs delivery platform demo --stage dev
```

观察文件需包含 project、stage、observedAt 和 modules.providers；可选 revision。
