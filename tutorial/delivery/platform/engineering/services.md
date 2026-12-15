# services

services 包含 id、callers；routes 包含 prefix、service。route 使用最长路径前缀并验证调用方身份；lifecycle 提供启动、就绪、排空与停止转换。authenticatedRoute 要求注入验签函数 verifyIdentity，并检查 issuer、audience、stage、过期时间及可选生效时间，再按主体路由；接入方须配置可信的验签实现并在排空时停止接收请求。底层 route 只接受已认证的调用方。

模板：[services.json](../../../../templates/delivery/platform/engineering/services.json) 给出可直接放入 modules 对应模块的配置示例，必须按实际系统替换。观察数据应来自实际检查；示例不能作为验收凭证。

启用及检查：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform services --check
node .vibe-coding/kit/cli.mjs delivery platform validate --stage dev
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json
node .vibe-coding/kit/cli.mjs delivery platform demo --stage dev
```

观察文件需包含 project、stage、observedAt 和 modules.services；可选 revision。
