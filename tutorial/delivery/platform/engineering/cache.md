# cache

namespaces 包含 id、owner、ttlMs、invalidation。createCache 接受 get/set/delete 适配器和时钟；读取检查过期时间，失效操作验证 owner。调用方负责认证 owner 和在数据变更时触发失效。

模板：[cache.json](../../../../templates/delivery/platform/engineering/cache.json) 给出可直接放入 modules 对应模块的配置示例，必须按实际系统替换。观察数据应来自实际检查；示例不能作为验收凭证。

启用及检查：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform cache --check
node .vibe-coding/kit/cli.mjs delivery platform validate --stage dev
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json
node .vibe-coding/kit/cli.mjs delivery platform demo --stage dev
```

观察文件需包含 project、stage、observedAt 和 modules.cache；可选 revision。
