# 可选交付组件

初次接入先读[中文引导](onboarding.md)：它帮助开发者和 AI 根据分支、测试位置与机器做选择。Node.js 26.x；组件默认关闭。已有项目保留自己的工作流和发布策略。

| 组件 | 作用与前置条件 | 指南 |
| --- | --- | --- |
| Quality | 项目定义模块、必测任务和结果；本机执行或通过机池放置 | [质量](quality.md) |
| Pool | 按能力配置共享、独占或混合机器 | [机池](pool.md) |
| Coordinator | 使用独立 PostgreSQL 控制库协调可信机器；需要 quality、pool 和固定提交的干净检出 | [协调器](coordinator.md) |
| Policy | 可选分支与事件路由；需要 quality。正式发布还需架构与发布证据 | [策略](policy.md) |
| Architecture | 可选的只读测试归属检查；需要 quality | [架构](architecture.md) |
| Build | 构建配方、产物摘要和存储适配，真实工具链由项目负责 | [构建](build.md) |
| Release | 读取匹配的回执、集成证据和项目要求的制品 | [发布](release.md) |
| Topology | 离线网络声明和检查 | [网络](topology.md) |
| Estate | 按规模规划环境、网络、运行时与韧性，检查声明一致性 | [Estate](estate/README.md) |
| GitHub 模板 | 远程或混合模式默认选择手动模板，可选关闭；项目负责审核和接线 | [GitHub](github.md) |
| Reporters | 对项目已安装的测试框架适配结果数量 | [报告器](reporters.md) |
| Ops | 可选运维声明、证据检查与受控只读采集；六个模块可分别选择 | [运维与观测](ops.md) |
| Platform | 基础设施、安全、发布与工程的 22 个独立可选模块；配置和证据检查不执行云操作 | [平台能力](platform/README.md) |

[安装与恢复](install.md)介绍预览、升级、冲突和停用；[本地演练](quickstart.md)使用合成示例。选择事件、构建或机器只是配置，不自动购买机器、完成签名、部署或接通项目触发器。检查与发布权限仍由项目决定。

按需阅读 [测试与验收](test.md)、[模块输入](modules.md)、[隔离执行](isolated.md)、[迁移](migrations.md)及 [Estate 签名](estate/signatures.md)。可信 main 与隔离执行的权限边界应分别配置。

按需了解 [Cloud Agent](cloud-agent/README.md)：远程操作和权限边界需要管理员配置与独立回读。

Core、Delivery、执行和基础设施的职责与配置来源见 [Kit 目录](../kit-layout.md)；操作的具体权威说明以对应组件指南为准。

已有项目的模块、机器和执行器调整见 [configure 指南](onboarding.md#调整已有项目)；远程主机健康证据和队列预算见 [机池](pool.md)。

主机容量队列默认最多等待 10 分钟，可由管理员设置 `KIT_HOST_QUEUE_TIMEOUT_MS`（毫秒）调整，详见 [机池](pool.md)。结果的 `admitted` 仅表示正式准入，不等于提交、运行或测试通过；相同请求重放按已记录的真实状态解释，不能当作新一次执行。具体状态与回读见 [Cloud Agent](cloud-agent/README.md)。
