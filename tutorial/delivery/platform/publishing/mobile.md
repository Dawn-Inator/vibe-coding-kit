# 移动端发布

启用：`node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform mobile --check`。配置模板在 `templates/delivery/platform/publishing/mobile.json`；`apps` 每项包含应用 `id`、`platform`（android 或 ios）、发布 `channel`，不包含凭据。

`delivery platform plan --stage dev` 仅列出构建、签名、上传、分发、查询审核步骤。项目可导入 `execute(config, ctx, adapters, {apply:true})` 并显式注入 `build`、`sign`、`upload`、`distribute`、`reviewStatus` 异步函数；各函数接收先前步骤结果与上下文并返回 `{ok:true,...}`。例如 build 适配器调用项目已接入的 Kit build 能力，签名与商店凭据由适配器自行安全获取。任一步失败立即停止；默认不执行。适配器负责权限、重试、幂等和密钥保护，返回值不应含密钥。

检查时通过 `delivery platform check --stage dev --input <项目相对路径> --revision <完整git-SHA>` 提供 observations，其中 `modules.mobile.apps` 每项包括相同的 id/platform/channel、version、build、`artifactDigest`（sha256 前缀与 64 位小写十六进制）、`signed`、`signer`、`uploadId`、`rolloutPercent`、`reviewStatus`（approved 或 not-required）。状态须由商店适配器采集；计划与演示不是实际发布证明。

只查询审核状态时，调用 `queryReview(config, ctx, adapter)`；它只调用传入的只读查询适配器，每项使用平台、应用 ID 和渠道定位，不会构建或发布。查询结果包含 pending、in-review、approved、rejected 或 not-required，不会原样返回适配器响应。

执行发布须明确传入 `ctx.project`、`ctx.stage`、`ctx.version`、`ctx.build`，并提供 `authorization`，其中四字段须与上下文一致，`targets` 包含每个目标的 `平台:应用ID:渠道`。调用示例：`execute(config, ctx, adapters, {apply:true, authorization})`。签名适配器返回签名后 `artifactDigest` 和 `signer`，上传适配器接收签名后的摘要。分发适配器返回递增的累计百分比 `batches`（例如 `[5, 10, 25]`），最终值作为当前灰度比例；无效或倒退的批次失败。结果只保留检查所需字段；适配器仍须确保这些字段不含秘密。此授权对象是调用方声明，不代替项目自己的身份与审批验证。

执行 `delivery platform check` 时须独立传入 `--revision <完整git-SHA>`，与输入顶层 `revision` 一致；从可信候选版本取得，不要从待检查证据中照抄。
