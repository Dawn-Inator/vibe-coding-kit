# 基础设施对账

配置 `resources`，每项包含 `type`、`id`、`attributes`（期望字段），`allowances` 按环境列出允许不同的属性路径。只比较声明的字段，不输出实际属性值。空配置、重复记录或不完整采集不能通过。

`node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform drift --check`，随后用 `delivery platform validate`、`plan`，以及 `check --stage dev --input <项目相对路径>`。输入外层需包含 project、stage、observedAt、modules；模块内是 `{ "complete": true, "resources": [...] }`。`demo` 仅演示。

模板在 `templates/delivery/platform/infrastructure/drift.json`。可调用 `createAliyunInventory({region})` 构建只读采集器，支持 ecs、rds、slb；本机需自行配置阿里云 CLI 身份与只读权限。`collect(config, ctx, adapter)` 接受注入函数，便于替换或模拟。采集结果经检查、去除敏感字段并包装为输入文件后再检查；不要把云端完整响应直接提交版本库。

默认 `fieldMode: "strict"` 双向比较所选资源类型的全部字段，并报告清单中额外资源；每个期望资源至少声明一个属性。显式设为 `"managed"` 时，仅比较期望中声明的字段，但仍报告额外资源；计划与结果中的 `coverage` 标明范围。阿里云采集按所选类型及区域枚举完整清单，包含意外资源；多账号或多区域需分别采集并明确隔离。`allowances` 仅豁免对应环境的字段差异，不豁免资源缺失或新增。
