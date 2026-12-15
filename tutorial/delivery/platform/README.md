# Platform 平台能力

Platform 是 Delivery 的可选组件，四个领域共 22 个模块可独立启用。轻量项目可以不选；已有 Delivery、Ops 和项目发布系统继续各司其职。模块依据配置和输入证据进行离线校验与规划；项目负责采集真实证据、接入适配器、权限和执行。空配置可规划，但缺少绑定或证据不能通过检查。

## 模块导航

### 基础设施（`infrastructure`）

[drift](infrastructure/drift.md) | [fleet](infrastructure/fleet.md) | [lifecycle](infrastructure/lifecycle.md) | [certificates](infrastructure/certificates.md)

### 安全（`security`）

[secrets](security/secrets.md) | [restore](security/restore.md) | [approvals](security/approvals.md) | [supply-chain](security/supply-chain.md)

### 发布（`publishing`）

[web](publishing/web.md) | [mobile](publishing/mobile.md) | [backend](publishing/backend.md) | [versioning](publishing/versioning.md) | [artifacts](publishing/artifacts.md) | [preflight](publishing/preflight.md)

### 工程（`engineering`）

[services](engineering/services.md) | [contracts](engineering/contracts.md) | [migrations](engineering/migrations.md) | [providers](engineering/providers.md) | [cache](engineering/cache.md) | [local](engineering/local.md) | [load](engineering/load.md) | [debt](engineering/debt.md)

## 启用与使用

在消费项目根目录先预览，再根据预览结果应用。`none` 不启用，`all` 选择全部；也可用逗号组合领域和模块 ID，例如 `infrastructure,web`。

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform web --check
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform web --confirm yes
node .vibe-coding/kit/cli.mjs delivery platform validate
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform demo --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence/platform.json --revision <完整git-SHA>
```

配置位于项目 `.vibe-coding/delivery/platform.json`，结构为 `{version: 1, project, profile, stages, modules: {模块ID: 配置}}`。真实输入文件使用项目相对路径，结构为 `{project, stage, observedAt, revision?, modules: {模块ID: 观测数据}}`；不属于 publishing、supply-chain、contracts、migrations、debt 的模块，监测运行态且不涉及 SHA 时，可同时省略输入顶层 `revision` 和命令行 `--revision`，结果为 `scope: runtime`。任何证据一旦声明 `revision`，都必须独立传入完全匹配的 `--revision <完整git-SHA>`，结果为 `scope: revision`；选择任意 publishing 模块或 supply-chain、contracts、migrations、debt 时，两端均必须提供并匹配。SHA 应由可信候选版本独立取得，而非从证据照抄。字段与具体规则见各模块指南。对照项目时使用独立可信来源的证据及目标提交的干净工作区；SHA 匹配本身不证明证据来源。项目应检查证据来源、时间和环境，并避免将密钥写入配置或证据。

`demo` 使用临时合成数据，帮助理解流程，不生成验收凭证；`check` 的结论取决于提供的证据，不能替代真实部署、云端状态核验或项目审批。模板的使用及责任边界见[模板说明](../../../templates/delivery/platform/README.md)。

## 各环境完整替换配置

`stageModules` 按模块整体替换 `modules` 的对应配置，不做字段合并。覆盖的环境必须在 `stages` 中，模块必须先在 `modules` 启用。以下 `web` 的每个覆盖均包含完整配置；未覆盖的环境使用 `modules.web`：

```json
{
  "version": 1,
  "project": "project",
  "profile": "standard",
  "stages": ["dev", "stg", "prod"],
  "modules": {"web": {"target": "web-default", "maxAgeMs": 300000}},
  "stageModules": {
    "dev": {"web": {"target": "web-dev", "maxAgeMs": 300000}},
    "prod": {"web": {"target": "web-prod", "maxAgeMs": 60000}}
  }
}
```

将目标替换为项目自己的非敏感标识。可运行 [临时项目完整演练](../../../templates/delivery/platform/example.mjs)：从 rapid 切换 standard，演示 22 个模块，再以不同环境的合成证据展示成功和失败。它只用于说明，不是验收证据。
