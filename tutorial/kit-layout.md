# Kit 目录与职责

Kit 仓库自身与消费项目中的 `.vibe-coding/kit/` 是同一套内容；后者是固定版本的 submodule，不是需要复制的第二套运行时。父项目 gitlink 决定版本。

```text
Kit 根目录
├── cli.mjs、src/             # CLI 与可复用运行机制
├── schemas/                 # 公开配置与适配器契约
├── skills/、optional/       # 公共技能与可选组件
├── templates/               # 项目接入模板，需审阅并适配
├── tutorial/、guidance/     # 教程与方法
└── tests/                   # Kit 自身测试
```

项目工作区拥有自己的配置、适配器、证据与业务代码；Kit 的 `src/` 由固定 submodule 调用。模板是接入起点，不代表已经部署。云端机器、服务、凭据与实际状态由项目维护，工作区中的计划或示例不会自动创建或改变它们。升级 submodule 不会自动覆盖项目自有配置；迁移时先盘点旧入口和业务约束，把可复用机制交给 Kit、项目规则留在项目适配器中，验证调用与证据后再退役重复入口。

Platform 按 `src/platform/<领域>/<模块ID>.mjs` 组织，指南对应 `tutorial/delivery/platform/<领域>/<模块ID>.md`，模板对应 `templates/delivery/platform/<领域>/<模块ID>.json` 或同名目录。领域名为 `infrastructure`、`security`、`publishing`、`engineering`；模块 ID 使用小写 kebab-case，保持代码、配置、文档和模板同名。完整清单与启用方式见 [Platform 导航](delivery/platform/README.md)。既有 Delivery / Ops 能力与 Platform 并存，项目应根据实际职责选择，不要把空配置、演示数据或模板当成迁移完成的证据。

跨领域实践及项目选用示例见 [通用规范索引](standards/README.md)。规范属于参考文档，实际配置与接入由项目维护。

可选 Estate 模型由项目维护在 `.vibe-coding/delivery/estate.json`，Kit 提供只读规划与检查；参见 [Estate 指南](delivery/estate/README.md)。生成声明、项目配置与实际云资源各有自己的责任边界。

规范内容以 [通用规范索引](standards/README.md)及其页面为真源；skills 提供触发与操作入口，guidance 作为参考。技能选择见 [技能包](skill-bundles.md)，项目迁移见 [Delivery 迁移](delivery/migrations.md)。

Cloud Agent 的项目配置归消费项目，broker 与主机接线由管理员负责；见 [Cloud Agent](delivery/cloud-agent/README.md)。

## 配置来源与派生

项目的 `.vibe-coding/delivery/onboarding.json` 保存 setup 选择，`install.json` 记录受管理文件状态；质量、机池、策略等各组件配置由项目维护，是对应执行的输入。`machine-plan.json` 和拓扑视图是依据选择生成的规划，不等于在线主机或调度凭证；网络以 `network/topology.json` 为主，旧路径仅在文件缺失时虚拟映射。修改后通过 doctor 与对应组件检查发现漂移，不把生成声明当成云端状态。

Core 提供项目初始化和技能；[Delivery](delivery/README.md)组织配置与验收；执行可选 local、GitHub、Coordinator 或 Cloud Agent；[基础设施](delivery/topology.md)与 Estate 负责离线规划。实际云资源、身份、授权和证据由项目与管理员维护。
