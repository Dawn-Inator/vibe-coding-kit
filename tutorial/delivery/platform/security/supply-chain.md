# 供应链核验

配置 `tools`，每项提供 `name`、固定语义版本 `version` 和允许的平台数组 `platforms`；`artifacts` 每项提供项目相对 `path` 和小写 SHA-256 `sha256`；`sbom` 使用相同字段。输入 `modules.supply-chain.tools` 中提供采集的工具名称、版本和平台。核验读取项目内实际文件并计算 SHA-256，检查 CycloneDX SBOM 的组件名称及版本；路径不得逃逸项目目录。工具采集应来自可信环境，版本字段本身不是签名证明。

可通过模块导出的 `generateSbom([{name,version}])` 生成 CycloneDX 对象，将 JSON 写入项目后通过 `digestFile(root,path)` 计算实际摘要并填入配置。使用 `delivery platform validate`、`delivery platform plan` 和 `delivery platform check --input <项目相对JSON> --revision <完整git-SHA>`；`demo` 不是验收。生成的清单只覆盖调用方提供的组件，需由项目接入实际依赖清单采集。

检查必须在输入顶层提供 `revision`，并从可信候选版本独立传入完全相同的 `--revision <完整git-SHA>`。对照项目时使用独立可信来源的证据及目标提交的干净工作区；SHA 匹配本身不证明证据来源。
