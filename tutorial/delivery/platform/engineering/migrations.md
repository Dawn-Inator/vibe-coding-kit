# 迁移检查

配置 `applied` 为已核准历史 ID 顺序，`requireRollback` 控制待应用迁移是否要求回滚文件。输入 `applied` 是实际历史，`appliedChecksums` 是数据库中已应用迁移的 ID 到哈希映射。`migrations` 按 ID 升序提供 id、项目根目录内相对 `path`、文件 SHA-256 `checksum` 和 `compatibility`；待应用迁移须声明 `compatible`，需要回滚时须提供相对 `rollbackPath`。每条迁移均实读非空 SQL 并对比哈希，已应用记录须有匹配的历史哈希；回滚文件须非空且不同于 up 文件。拒绝越界、绝对路径和路径上的符号链接。

运行 `node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json --revision <完整git-SHA>`，输入包含 project、stage、observedAt 和 modules.migrations。配置模板可直接复制到 `platform.json` 的 `modules.migrations`，示例 SQL 在相邻 migrations 目录。项目适配器必须从数据库可靠读取历史哈希，并自行验证 SQL 的语义、兼容性和回滚；此检查不执行 SQL。

检查必须在输入顶层提供 `revision`，并从可信候选版本独立传入完全相同的 `--revision <完整git-SHA>`。对照项目时使用独立可信来源的证据及目标提交的干净工作区；SHA 匹配本身不证明证据来源。
