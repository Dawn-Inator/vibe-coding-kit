# 可选证据签名

项目可在 `.vibe-coding/delivery/trust.json` 明确启用可信采集器签名。不存在配置时允许无签名证据；有签名但未配置可信公钥时拒绝。有配置时必须签名，配置损坏、密钥撤销、过期或签名无效均拒绝。配置结构见 [信任配置 schema](../../../schemas/delivery-trust.schema.json)。

配置 `version: 1`、项目名 `project`、最大年龄 `maxAgeMs`，以及 `keys` 列表。每项包含唯一 `id`、精确匹配证据 `collector` 的身份、公钥 PEM `publicKey`、允许的 `stages`、毫秒时间戳 `validFrom` / `validUntil` 和布尔 `revoked`。允许阶段必须覆盖证据中的全部模型阶段；签发时间和各阶段 `observedAt` 均须在新鲜度范围内。轮换时配置新公钥并撤销旧公钥；配置分发及保护由项目自行负责。

采集端从 `src/estate/signatures.mjs` 导入 `signEvidence(input, privateKey, keyId, issuedAt)`，传入内存中的 Ed25519 私钥和已完成的证据对象，得到附有 `signature` 的对象；不要在项目、配置、日志或证据中保存私钥。应使用采集器自身的安全密钥管理机制，保护私钥及采集身份。验收端调用 `verifySignature(root, model, input, now)`，返回错误数组；它验证项目、采集器、授权阶段、模型摘要、签名和有效期。签名覆盖去除 `signature` 后完整证据的规范化 SHA-256 摘要，以及密钥 ID、签发时间和版本。采集后修改任何字段都会导致签名失效。

签名只证明持钥采集器签发了内容，不证明数据真实或服务健康；仍需执行 estate 的其他证据和健康检查。无联网、密钥生成、私钥存储或云资源操作。
