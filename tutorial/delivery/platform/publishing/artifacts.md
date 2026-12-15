# 发布产物

配置 `requiredArtifacts` 为必需产物 ID，`protectedIds` 为需保留的 ID，`maxAgeMs` 为证据最大年龄（毫秒）；模板为 `templates/delivery/platform/publishing/artifacts.json`。空配置不能通过检查。

接入方只读读取 Kit release 的产物清单和构建回执，独立计算文件 SHA-256 与回执摘要，再提供 `artifacts` 数组：每项含 `id`、`project`、`environment`、`revision`、`sha256`、`contentSha256`、`buildId`、`receiptDigest`、`receiptRevision`、`observedAt`、`retained`、`protected`、`deleted`。摘要必须来自实际文件与回执；该模块只比较输入，不自行读取或验证文件，也不删除产物。清理流程须独立执行并保护列出的 ID。

示例：`node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform artifacts --check`；随后使用 `delivery platform demo` 演练，或用 `delivery platform check --stage dev --input evidence.json --revision <完整git-SHA>` 检查项目相对路径的真实证据。演练不构成验收。

代码接入可用 `inspectKitArtifact(root, id, receiptPath, ctx)` 读取项目内 `.kit-delivery/artifacts/<id>.json`、产物文件和 `.kit-delivery/receipts/<run>/<module>.json`，核对文件摘要和项目、环境、版本，并返回清单与回执摘要。须在可信、无并发恶意修改的工作区使用；它不替代 release 对回执任务完整性和输入新鲜度的校验。调用方还须从可信库存补充 retained、protected、deleted。`planReclamation(config, inventory, now)` 只标记到期且未使用的非保护项供人工复核，不执行删除；库存项应提供 id、retainUntil、inUse，缺失时保留。

执行 `delivery platform check` 时须独立传入 `--revision <完整git-SHA>`，与输入顶层 `revision` 一致；从可信候选版本取得，不要从待检查证据中照抄。
