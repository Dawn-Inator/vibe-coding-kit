# 分支、静态检查、动态测试与准入

先确定项目在哪个阶段需要什么证据，再决定在哪里执行。Kit 的 `policy` 组件默认关闭。单独启用 `quality` 或 `release` 不会开启分支规则，Kit 仓库自己的 Actions 也保持手动触发。

## 1. 一图看懂

```text
触发事件 + 分支名
        │
        ├─ 未启用、分支未知、匹配冲突或环境不一致 ─▶ 拒绝
        ▼
分支 → 环境与阶段 → 本阶段应执行的检查
        ├─ 只读预览 policy plan ─▶ 列明范围，不签发准入
        ▼
明确执行 policy run
        ├─ 可选静态检查 ─▶ 项目显式启用的架构审计、类型检查和 lint
        ├─ 动态检查 ─▶ 项目指定的运行检查、完整的选中模块
        │                  ├─ 订单通过 ─▶ 保存订单回执
        │                  └─ 库存失败 ─▶ 只修复和重试库存
        ▼
正式发布阶段 ─▶ 核验同一提交的模块回执和制品，执行契约与 E2E
        ├─ 失败 ─▶ 阻断候选，保留模块回执
        ├─ PR ─▶ 仅反馈当前 PR 的检查结果
        └─ 手动或 push ─▶ 保存分支准入记录
                              ▼
                 单独审批部署 → 核对读回 → 可选冒烟
```

## 2. 标准三环境策略

下表是新组件的可选预设。开发阶段默认不运行架构审计；可在阶段中设置 `architecture: true` 显式启用。正式发布阶段必须运行架构审计，旧配置未写该项时也默认开启。项目可追加 lint、类型检查、迁移文件校验等命令。动态测试会执行被测代码。L0–L3 描述保护对象，轻重描述资源开销，三者互相独立。重型全仓类型检查仍属静态，纯函数单测可以是轻量动态测试。

| 分支或事件 | 环境 | 阶段 | 标准预设的动态范围 | 失败影响 |
| --- | --- | --- | --- | --- |
| 已映射分支的 `pre-commit` | 继承分支 | `precommit` | 无，仅允许轻量静态检查 | 已接入钩子时阻止本次提交 |
| `feature/*` | dev | `feedback` | 受影响的完整模块 | 当前开发反馈失败 |
| `*/develop` | dev | `landing` | 受影响的完整模块 | 个人集成检查失败 |
| `develop` | dev | `develop` | 受影响的完整模块 | 共享开发检查失败 |
| `gate/staging` | stg | `candidate` | 全部模块独立验收 | 候选模块验收未齐 |
| `staging` | stg | `staging` | 全部模块、跨服务契约、E2E、制品核验 | 不生成预发布准入 |
| `main` | prod | `production` | 全部模块、跨服务契约、E2E、正式制品核验 | 不生成生产准入 |
| 已部署的正式版本 | 读回记录绑定的环境 | `smoke` | 接入方配置的只读冒烟 | 报告异常，人工核对和决定恢复措施 |

分支只代表项目阶段。`gate/staging` 仍在本地或项目分配的执行器上检查，不连接 stg，也不负责创建或冻结 Git 分支。引擎要求实际执行的检出版本在前后保持一致。GitHub push 发生在推送之后，只能报告检查结果。要阻止合并，需在仓库保护规则中要求对应的 PR 检查。要在推送前阻止写入，在项目的 `beforePush` 或 `verifyCandidate` 适配器中核对精确提交和检查结果。不要把本地可跳过的钩子当作远端保护。

## 3. 安装与预览

在一个已经存在的空目录中运行下列命令。`KIT` 指向 Kit 检出目录，消费项目一般使用 `.vibe-coding/kit`。仅在演练目录使用 `--example yes`。

```sh
KIT=/path/to/vibe-coding-kit
node "$KIT/cli.mjs" delivery init --project-root . --components quality,architecture,release,policy --branch-mode standard --test-mode standard --trigger manual --example yes
node "$KIT/cli.mjs" delivery policy check --project-root .
node "$KIT/cli.mjs" delivery policy plan --branch develop --project-root .
node "$KIT/cli.mjs" delivery policy plan --branch main --project-root .
```

`check` 验证策略引用并列出路由。`plan` 可以在非 Git 示例目录预览，不运行项目命令。`admitted: false` 表示没有获得执行准入。`delivery doctor` 同时报告安装摘要、架构和策略状态，修改托管模板后可能显示 `modified`，用单独的 `policy check` 查看配置是否合法。

逐组件安装的已有项目用 `delivery upgrade --components ... --check` 预览，保留原有启用项，再去掉 `--check` 应用。通过 onboarding 的 `rapid` 切换 `standard` 应用 `delivery setup`，保留模块并先预览，见[引导切换步骤](onboarding.md#从-rapid-调整为-standard)。`policy` 要求启用 `quality`。未启用 release 或 architecture 时非发布阶段仍可用，正式阶段显示 `available: false` 并拒绝运行。`delivery disable --components policy` 停用策略，文件与回执保留。项目自行移除已接线的钩子、工作流和分支保护引用。禁用策略后 Delivery 恢复原有发布检查，管理停用权限和审查策略文件变更是接入方的职责。

| 安装参数 | 选择及效果 |
| --- | --- |
| `--branch-mode` | `rapid` 只映射 dev、main 并提供手动测试反馈；`single` 只映射 main，`dual` 映射 develop、main，`standard` 使用上表，`custom` 生成待配置分支模板 |
| `--test-mode` | `light` 将 feedback、landing 与 develop 设为 affected-light，只执行受影响的轻量完整模块，含重任务的模块整体推迟，`standard` 使用上表，`strict` 对 feedback 与 landing 运行受影响的全部模块、develop 运行所有模块，`custom` 生成待配置阶段模板 |
| `--trigger` | `manual` 默认手动。`pre-commit`、`push`、`pr` 各追加一种事件，`mixed` 全部追加。事件白名单与实际触发器分开配置 |

首次安装选择 policy 时，终端会询问未提供的选项。非交互默认使用 standard、standard、manual。自定义模板含 `configured: false`，填写并审核后设为 true。升级保留既有选择，模板和本地内容同时改变会报告冲突。手工修改配置后以项目 JSON 为准。

### Rapid：手动业务测试反馈

`--branch-mode rapid --test-mode standard --trigger manual` 将 `dev` 映射到 dev、`main` 映射到 prod。这里的 prod 是分支对应的环境标签，不是部署动作。仅在显式启用 `quality,policy` 并手动执行时，按受影响范围运行完整模块业务测试；没有可比较的基线时保守运行全部模块。该预设不运行静态检查或架构审计，也不产生正式发布证据、审批豁免或部署。即使全部模块通过，结果仍是 `feedbackOnly: true`、`admitted: false`。正式发布仍需独立启用并满足正式发布策略。

Rapid 仅接受 manual 和 standard；配置中的路由、事件及反馈阶段经过严格校验。修改路由、加入触发器或改成发布阶段会被拒绝。它与普通 `dual` 策略分开，不改变普通策略对生产环境的发布证据要求。新项目引导可在不启用测试时先不安装 quality 和 policy，之后再选择此预设。

## 4. 三份配置和执行规则

文件都在 `.vibe-coding/delivery/`。模块测试命令继续由 `quality.json` 管理，集成场景由 `release.json` 管理。机器分配仍归 `pool.json`。

- [branch-policy.json](../../templates/delivery/policy/branch-policy.json) 把分支映射到环境和阶段。匹配时先查完整名称，通配符 `*` 只占一个完整路径段。例如 `feature/cart` 匹配，`feature/shop/cart` 不匹配，`feature/develop` 同时匹配两条规则会被拒绝，可增加精确规则消歧。`--environment` 只能用来核对。Schema 见[分支配置](../../schemas/delivery-branch-policy.schema.json)。
- [test-policy.json](../../templates/delivery/policy/test-policy.json) 维护事件、轻量任务 ID、自定义项目检查和冒烟 ID。预设只有 `unit` 和 `contract` 作为轻量任务 ID，项目应按实际成本调整。affected-light 遇到含重任务的模块时整体推迟，列入 `deferred`，不会生成不完整的模块回执。standard 使用 affected，运行受影响模块的全部任务。Schema 见[测试配置](../../schemas/delivery-test-policy.schema.json)。
- [gates.json](../../templates/delivery/policy/gates.json) 为每个阶段定义模块范围 `scope`、附加检查 `checks`、是否要求整版证据 `release`。`none` 不执行模块，`affected-light` 仅受影响的轻量完整模块，其他受影响模块整体推迟，`affected` 运行所有受影响模块，`all` 覆盖所有模块。非 dev 普通阶段必须为 all，prod 必须执行整版验收。Schema 见[阶段配置](../../schemas/delivery-gates.schema.json)。

手动执行受影响范围时可传 `--base <完整40位祖先提交>`；预览还要传 `--revision <完整40位候选提交>`，不会自动读取检出。实际手动运行未指定基线时执行全部模块，避免漏掉先前尚未验证的提交。push 使用事件的 before，PR 使用目标分支 base SHA 到合并提交；实际执行这两类事件时禁止通过 `--base` 覆盖事件基线（预览仍可指定）。缺失、无效或不可比较的基线会保守运行全部模块。按 Git 变更路径与各模块 `inputs` 求交：公共输入选中所有使用方，存在无法归属的路径则运行全部模块，已成功比较但没有变更路径时不选模块。项目必须完整声明输入。静态架构检查只覆盖已登记范围，不能证明动态依赖完整。

### 加入项目检查

下例是 `test-policy.json` 的 `checks` 数组。要在 develop 执行这两项，把 `gates.json` 中 `gates.develop.checks` 设为 `["syntax","api-probe"]`。路径由项目提供。仅声明检查不会启动命令。

```json
[
  {"id":"syntax","type":"static","weight":"light","command":["node","--check","apps/orders/src/total.mjs"],"timeoutMs":10000},
  {"id":"api-probe","type":"dynamic","weight":"heavy","command":["node","engineering/testing/orchestration/api-probe.mjs"],"timeoutMs":30000}
]
```

附加检查按阶段显式选入，`weight` 供预览和提交前约束使用，不会自动过滤开发阶段主动配置的重检查。命令直接执行，不经过 Shell。标准输入为计划 JSON，冒烟命令接收部署读回。仅传递系统路径、Windows 系统目录和临时目录环境变量。静态检查需退出 0。动态检查还必须在最后一行输出真实的通过、失败和跳过计数，例如 `{"passed":3,"failed":0,"skipped":0}`。零用例、跳过、失败、缺失或超时均不能放行。仅执行经过审核的命令，类别声明不能把任意代码限制成只读操作。

## 5. 触发器与执行

实际执行使用项目根目录和可信检出。分支与版本从 Git 读取，手工传入的值只能用于核对。除提交前检查外，要求准确提交、干净工作区和一致的策略文件。手动运行带 `--execute yes` 的命令会执行项目代码。仅在项目授权时使用。

```sh
node "$KIT/cli.mjs" delivery policy run --project-root . --execute yes
node "$KIT/cli.mjs" delivery policy run --project-root . --execute yes --artifact ARTIFACT-ID --runs '{"orders":"r-orders","stock":"r-stock","client":"r-client"}'
```

第二条用于正式阶段，替换为真实制品和同一提交的回执 ID。也可用单个 `--run-id`。已有回执由发布引擎重新核验，仍执行整版场景。未传回执时运行选中模块。项目自定义检查失败会阻断该阶段，独立模块仍执行并收集回执，不改写已有回执。批次运行中一个模块失败，其他模块继续。失败时先定位 `blockedAt` 或 `error`，独立重试后用 `--runs` 组合各模块证据。

- **提交前**。选择相应触发方式后，把 `node .vibe-coding/delivery/triggers/pre-commit.mjs` 加入现有 Git pre-commit 钩子，并透传失败退出码。检查要求工作区与暂存区一致，存在部分暂存、未跟踪文件、冲突或备用索引会拒绝。不会自动暂存文件。
- **GitHub 事件**。先在受信仓库审查[工作流示例](../../templates/delivery/policy/workflow.example.yml)。示例默认仅在受信 `main` 上手动触发，使用带 `self-hosted`、`linux`、`kit-policy` 标签的可信自托管 Runner，并直接运行手动策略命令。调整为 push 或 PR 前须审查分支、事件、权限、依赖和成本，并按项目接入 `.vibe-coding/delivery/triggers/github.mjs`。Kit 不会自动装入活跃策略工作流、改写 Git 钩子或回退到 GitHub 托管机器。原有 `--github yes` 的模块和构建模板仍仅手动派发。
- **手动模板制品**。标准策略的 `main` 属于正式发布阶段，派发时必须填写可信 `artifact` ID；`rapid` 非发布反馈阶段留空。Runner 管理员须事先在工作区外准备受信制品库，并在 Runner 服务环境设置 `KIT_POLICY_ARTIFACT_STORE` 为该目录的规范绝对路径。目录须为实际目录、由 Runner 用户拥有且不可由组或其他用户写入；路径不得经过符号链接。按如下布局存放不可变清单及文件：

  ```text
  KIT_POLICY_ARTIFACT_STORE/
  ├── artifacts/<artifact-id>.json
  └── files/<artifact-id>.<扩展名>
  ```

  清单中的 `id`、`revision`、`sha256` 和 `file` 必须分别匹配输入 ID、派发提交、文件摘要和 `.kit-delivery/files/<artifact-id>.<扩展名>` 路径。模板在检出后校验这些内容并将清单及文件复制到工作区的 `.kit-delivery/`，再交由策略和发布检查核验项目、目标环境及候选证据。若路径、身份、摘要或文件不符合要求，步骤失败；已有同名目标也不会覆盖。管理员仍须保证来源可信，摘要本身不能证明来源，模板不会自行创建或远程下载制品。详见[发布指南](release.md)。
- **可信来源**。push 核对事件、分支引用和提交，PR 使用同仓库合并提交并按目标分支规划。拒绝 fork、未知事件、版本错配和 `pull_request_target`。PR 不生成部署准入记录。不要在有生产凭据或持久自托管机器上执行不可信代码。由项目保护策略、工作流和 Kit 版本，外部环境变量不能作为不可伪造的身份凭据。正式阶段需由受信上游提供同版本制品和清单，GitHub 适配器从 `KIT_POLICY_ARTIFACT` 读取本地制品 ID。

## 6. 准入、部署与冒烟

完整覆盖所有模块的阶段通过后，`admittedFor` 指明准入范围。affected 或 affected-light 只检查了部分模块（包括空选择或推迟模块）时，成功结果为 `ok: true, admitted: false, feedbackOnly: true`，并分别列出 `checkedModules` 和 `unverifiedModules`；它只代表本次变更反馈，不代表未检查模块已通过。GitHub 适配器将该结果标为 change feedback only 并以成功退出；任何检查失败仍返回非零。预览和提交前检查不产生正式回执。正式手动或 push 阶段成功时，`.kit-delivery/gates/` 记录分支、环境、提交、策略摘要、Kit 门禁执行代码摘要和候选证据摘要。外部 Kit 目录中的策略、架构检查、验收或发布代码发生变化时，要重新运行正式阶段。启用 policy 后，经 Delivery CLI 实际执行非 dev 的 `release deploy` 还要匹配这份记录。发布仍需原有候选、部署适配器、审批和读回校验。dev 只额外核对分支与环境。`deploy --check` 是预览，不能证明获得准入。

部署完成后，可在 `test-policy.json` 的 `smoke` 中引用单独配置的动态检查 ID，再执行 `delivery policy smoke --deployment .kit-delivery/deployments/FILE.json --execute yes`。它先核对正式部署记录、候选和读回，再把读回传给接入方的探针。探针须仅有只读权限，失败不会自动重发、切流或回滚。恢复流程见[发布指南](release.md)。

策略记录和回执依赖受信工作区与受保护的存储。多机器需要完整转交候选、准入记录、模块回执和制品。直接调用底层库、独立部署工具或修改项目自己的策略文件不属于这个 CLI 的强制边界。

自定义检查可设置 `dependsOn`、`execution: "parallel" | "exclusive"`、`exclusiveResource` 和 `reason`。依赖和独占必须说明原因，独占必须指定资源 ID。依赖必须存在于同一阶段，可以跨静态与动态检查；冒烟检查单独校验依赖。组内并行、失败只阻断后继，其他检查继续。`test-policy.json` 可选 `maxParallel`（1–32），省略时使用 CPU 感知默认值。静态和动态自定义检查共用 `maxParallel`，并与模块测试共用本进程的机池槽位、CPU 和独占资源；每项自定义检查申请一个 CPU 槽。自定义检查以项目名和模块 ID `policy` 匹配本地机池，因此自定义或独占机池须在所需本地主机的 `modules` 中允许 `policy`（或 `*`），并匹配项目名；没有合适主机时检查失败。池中的远程主机需要远程 worker，不会被本地命令冒用。跨进程的资源隔离仍由执行环境负责。
