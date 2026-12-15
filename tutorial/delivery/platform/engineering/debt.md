# 技术债棘轮

配置 `baseline` 为类别到非负整数的映射，输入 `counts` 为同名当前计数。任何新增类别或计数增长都会失败，缺失和无效计数也会失败；采集器应使用稳定规则并保留一致的统计范围。

例如 baseline 为 `{"lint":2}`，counts 为 `{"lint":1}` 时通过。运行 `node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence.json --revision <完整git-SHA>`，输入包含 project、stage、observedAt 和 modules.debt。模板可直接复制到 `platform.json` 的 `modules.debt`；请按项目实际基线调整，并由采集器生成观测输入。

检查必须在输入顶层提供 `revision`，并从可信候选版本独立传入完全相同的 `--revision <完整git-SHA>`。对照项目时使用独立可信来源的证据及目标提交的干净工作区；SHA 匹配本身不证明证据来源。
