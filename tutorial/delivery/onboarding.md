# 首次接入：先选工作方式

Kit 的基础安装和 Delivery 可选能力分开。第一次安装时，AI 应先了解项目需要什么，再执行写入命令；没有交互终端时尤其如此，不能把非交互默认值当成用户的选择。已有项目先检查现有分支、自动化和未提交改动，保留自己的规则。用户明确给出选择时不重复询问。

建议分两轮问，每轮只问必要的小问题，并给推荐：

1. **分支和发布**：小团队快速开发推荐 `rapid`（`dev` 和 `main`，手动反馈）；只用 `main` 选 `single`；使用 `develop` / `main` 选 `dual`；有 dev、stg、prod 阶段选 `standard`；已有特殊流程选 `custom`；暂不接入 Delivery 选 `skip`。`rapid` 不产生生产准入，即便在 `main` 也一样。
2. **测试和机器**：是否现在启用测试？默认 `off`；也可选 `local`、`remote` 或 `hybrid`。远程或混合模式再询问现有机器还是新机器、远端机器数量、每台并发槽数和共享方式。混合模式同时包括本机和所选远端机器。只在确有需要时再问 GitHub、自动停机、构建目标、构建机共享、触发事件和网络声明。给出摘要后，按用户已授权的范围执行，无须对每个可逆配置反复确认。

小团队可以从 `rapid` + `off` 开始：先形成清晰的 `dev` / `main` 分支习惯；真正需要测试时再接入项目的测试清单和受影响范围，手动运行以取得反馈。关闭测试不代表检查通过，也不会授予生产发布资格。准备接入时可以先预览：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing off --check
```

查看预览的文件、组件和冲突后，按选定参数应用。非交互的 `delivery setup` 必须提供 `--profile`，去掉 `--check` 即会应用；`--confirm yes` 可跳过终端提问，`--confirm no` 取消。首次安装或初始化使用 `--onboarding rapid` 时，非交互环境不需要再传 `--confirm`。`--profile` 可选 `rapid|single|dual|standard|custom`，`--testing` 可选 `off|local|remote|hybrid`。首次基础安装或首次初始化的 `--onboarding` 还提供 `skip`；安装入口与非交互例子见[安装说明](install.md)。当前项目已安装时，使用 `delivery setup` 预览和调整，不要假定重新运行基础安装会升级或重置项目。

默认方案为 `rapid`、测试 `off`、共享测试机池、每机 2 槽、现有机器、无构建、手动触发、标准测试模式，GitHub 模板和自动停机关闭；`rapid` 默认不生成网络声明，其他方案默认生成。远程或混合模式默认规划 1 台远端机器。构建机池默认独占。实际资源和权限需由项目确认。

以下选择相互独立，选项及其影响以预览结果和配置为准：

| 决策 | 可选值 | 实际责任 |
| --- | --- | --- |
| 测试位置 | `off` / `local` / `remote` / `hybrid` | 接入方定义真实任务、测试数据隔离及权限；远程执行需要相应主机和协调服务 |
| 远端机器 | 现有 / 新建，台数及每台槽数 | Kit 记录意向和配置，不代购或创建机器；本机不计入远端台数 |
| 机池 | `shared` / `dedicated` / `mixed` | 按机器能力和资源调整部署配置；资源共享不改变模块验收范围 |
| GitHub 与自动停机 | 各自 `yes` / `no` | 模板和意向需要项目接线、凭证与授权；不能假定已启用 Runner 或停机 |
| 构建 | `android`、`ios`、`web` 的组合，或 `none`；机池可共享或独占 | 项目负责真实工具链、制品存储和签名；配置不等于构建或上传 |
| 触发 | `manual` / `push` / `pr` / `mixed` / `pre-commit` | 声明事件后仍需项目自行接入工作流或 hook，并检查分支保护；push 之后的检查不能阻止已发生的推送 |
| 测试强度 | `standard` / `light` / `strict` / `custom` | `light` 是普通策略下的范围选择，不等同于 `rapid`；`custom` 需项目填写并核对 |
| 网络声明 | `yes` / `no` | 声明和离线计划不创建网络，也不证明线上可达 |

`rapid` 使用 `dev` / `main`，只支持手动、受影响模块的测试反馈；缺少可比较基线时需保守扩大范围。它不执行强制测试、不签发正式发布准入，也不部署。`dual` 是 `develop` / `main` 的另一套策略；不能把两者视为同一个分支预设。正式发布需要项目另行建立并执行自己的证据、审批和部署流程。

例如，已决定在本机接入订单与库存两个测试模块时，可先预览：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing local --modules orders,stock --check
```

这里的模块名只是示例，应换成自己的小写标识。预览无冲突且选择已确定时，可用同一组参数去掉 `--check` 应用；在终端可加 `--confirm yes` 跳过向导提问。初始测试脚本位于 `engineering/testing/modules/<id>/`，是故意失败的占位检查；需要替换成项目真实断言，并把模块输入根目录改成实际代码、测试和共享依赖，才有意义。独占布局需要每个模块至少一台测试主机，混合布局至少两台且至少两个模块；混合模式的本机也计入测试主机总数。

配置生成后，先审阅 `.vibe-coding/delivery/onboarding.json`、项目实际任务和所选模板，运行 `delivery doctor`。需要动态测试时，先按[质量指南](quality.md)声明模块与任务；运行时选择受影响的范围和适合的主机，并遵守项目权限。生产、预发布、数据、签名和外部服务各由项目指定负责人和授权，Kit 不会从 dev 自动推断这些权限。参考[测试策略](policy.md)、[机池](pool.md)、[构建](build.md)和[发布](release.md)。

## 小团队完整示例

假设团队已决定先使用 `dev` / `main`，暂不启用测试。先将身份换成当前开发者的真实信息，在干净的已提交 Git 项目根目录安装：

```sh
npx --yes --package=github:Dawn-Inator/vibe-coding-kit vibe-coding-kit install --project-root . --identity-name 'Your Name' --identity-email 'you@example.org' --onboarding rapid
```

检查并按项目流程提交初始化变更。之后若团队决定在本机为两个模块启用手动反馈，先预览，再应用已选配置：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing local --modules orders,stock --check
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing local --modules orders,stock --confirm yes
node .vibe-coding/kit/cli.mjs delivery doctor --project-root .
```

`orders`、`stock` 是占位模块名。将生成的失败占位脚本替换成真实测试断言，调整模块输入范围和任务命令，并按项目流程提交配置和代码。确需测试时，在干净的 `dev` 或 `main` 检出上手动执行：

```sh
node .vibe-coding/kit/cli.mjs delivery policy run --execute yes --project-root .
```

结果只提供模块反馈；没有配置或运行强制门禁，不产生生产准入，也不会发布。使用远程机器、GitHub 事件、构建或发布前，仍须分别准备、配置并验证对应能力。

## 从 rapid 调整为 standard

已有 `rapid` 项目若需要 dev、stg、prod 的标准策略，使用 `delivery setup` 预览并应用，**不要用 `delivery upgrade` 切换引导方案**。以下示例选择本地测试和网络声明，并保留已有模块；先核对预览中模块、测试位置及其他选择是否符合项目实际。网络声明只是计划，不会创建资源。

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile standard --testing local --topology yes --check
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile standard --testing local --topology yes --confirm yes
```

切换后标准策略使用 `develop` 对应 dev 环境；`rapid` 的 `dev` 分支不会自动改名、创建或迁移。由项目维护者按自己的 Git 流程决定并执行分支迁移，审查调用它的工作流、分支保护和其他接线。先将生成的模块与集成占位检查替换成真实断言，完善输入范围、架构归属、制品和发布配置，再按项目的授权执行正式门禁；计划与模板不构成通过证据或部署许可。
