# OpenAPI 契约

配置 `requiredOperations` 为 `GET /path` 格式的操作数组，`generatedTypes` 开启类型文本一致性。输入 `before` 和 `after` 为 OpenAPI JSON；开启类型检查时输入 `generatedTypes`。比较会检测操作、响应、schema、属性删除和新增必填项；它不是完整的 OpenAPI 兼容性证明。`generateTypes` 可生成基本对象和原始属性的 TypeScript，遇到其他结构明确报错，请由项目适配器提供完整生成器。

运行 `node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json --revision <完整git-SHA>`。输入需包含顶层 project、stage、observedAt 和 modules.contracts；可先用 `delivery platform demo` 演示。模板可直接复制到 `platform.json` 的 `modules.contracts`；观测输入须由项目生成。

还会比较必选参数的 schema 与已有属性的 schema；任何结构变化均保守报告为变更，可能包含兼容变更。开启生成类型检查时，输入的 `generatedTypes` 必须与生成文本逐字一致。

检查必须在输入顶层提供 `revision`，并从可信候选版本独立传入完全相同的 `--revision <完整git-SHA>`。对照项目时使用独立可信来源的证据及目标提交的干净工作区；SHA 匹配本身不证明证据来源。
