# 迁移检查

配置 `applied` 为已核准历史 ID 顺序，`requireRollback` 控制是否要求回滚路径。输入 `applied` 为实际历史，`migrations` 按 ID 升序提供 id、SHA-256 checksum、compatibility 和 rollback。检查历史前缀、顺序、重复、兼容性声明和回滚路径；调用方须自行计算校验和并验证实际 SQL 与回滚，声明本身不是执行证明。

运行 `node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json`，输入包含 project、stage、observedAt 和 modules.migrations。模板可直接复制到 `platform.json` 的 `modules.migrations`；观测输入由项目适配器生成。

可选字段 `path` 和 `rollbackPath` 是项目根目录内相对路径；提供时检查非空普通文件、拒绝路径越界和各级符号链接，并将 SQL 文件 SHA-256 与 `checksum` 比较。传入 `appliedChecksums`（ID 到历史哈希）可检查已应用迁移的哈希漂移。未提供文件路径时只检查声明，不代表验证过文件；适配器必须可靠地从数据库读取历史哈希。文件检查是本地静态检查，不执行 SQL。
