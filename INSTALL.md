# 安装与项目适配

Vibe Coding Kit 以 Git submodule 固定版本。`install` 把 submodule、项目配置和初始文件接入现有项目；以后用 `prepare` 准备父仓库已固定的版本，用 `check` 只读检查。它不会替项目决定门禁、发布或业务规则。

**首次接入的 AI 助手：在运行实际安装之前，先查看[首次引导](tutorial/delivery/onboarding.md)，用少量问题了解尚未决定的分支方案和测试位置。** 非交互终端也要先通过对话获得选择；已经明确的选择无需重复询问。小团队可以推荐 `rapid` 和测试关闭，或让用户选择稍后配置。安装不会替项目创建机器、接通自动触发器、签名或部署。

需要后端结构检查时，参考 [Python、TypeScript、Go 配置与接入说明](tutorial/06-codebase-architecture/backend-guardrails.md)，配置实际源码范围及语言工具链，再运行 `node .vibe-coding/kit/cli.mjs backend-check --project-root .`。项目自行将检查接入所选门禁。

## 前置条件

- 一个已初始化、已提交且工作区干净的 Git 项目。首次安装会先注册 submodule，再生成项目文件。
- Node.js 26.x、Git；使用下面的 `npx` 命令时还需要 npm。
- 一个真实且可用的提交身份。`--identity-name` 和 `--identity-email` 写入项目配置，供 Kit 的 Git 提交身份检查使用；请用项目实际采用的身份，不要把示例占位符照抄。

Kit 运行时要求 Node.js 26.x。请自行准备并选择此版本；Kit 不会自动全局安装或切换 Node。首次 install/init 在项目没有现有运行时固定配置时创建内容为 `26` 的 `.nvmrc`，已有固定配置予以保留。Kit 升级不会自动修改其他消费项目，需各项目自行评估其运行时。Kit 自身 CI 使用 Node 26 和手动触发，运行器须匹配 `self-hosted`、对应操作系统及 `kit-ci` 标签；不使用 GitHub 托管机器作为自动回退，也不会因本次配置自动启动。

Kit 不需要发布到 npm registry，也没有额外运行时依赖。通过 GitHub 包直接运行 CLI；安装不会提交文件、安装项目业务依赖、部署或创建云资源。

## 一条命令完成首次接入

在项目根目录运行，并将身份替换为项目真实值：

```sh
npx --yes --package=github:Dawn-Inator/vibe-coding-kit vibe-coding-kit install --project-root . --identity-name 'Your Name' --identity-email 'you@example.org'
```

`you@example.org` 仅表示参数格式，必须换成真实、可用的项目提交邮箱。首次接入要求仓库干净；命令运行后会新增 submodule 和生成文件，检查输出并按项目流程提交这些变更。

也可以从已有 Kit checkout 调用同一入口：

```sh
node /path/to/vibe-coding-kit/cli.mjs install --project-root /path/to/project --identity-name 'Your Name' --identity-email 'you@example.org'
```

如需固定经审阅的 tag 或 commit，可加 `--ref <tag-or-commit>`。默认使用 Kit 的远端默认版本；要让多个消费者得到相同内容，应显式固定并审阅版本。

若需复现同一套安装入口与 Kit 运行时版本，可分别固定从 GitHub 取得 CLI 的 commit 和写入 submodule 的 commit：

```sh
npx --yes --package='github:Dawn-Inator/vibe-coding-kit#<approved-cli-sha>' vibe-coding-kit install --project-root . --identity-name 'Your Name' --identity-email 'you@example.org' --ref '<approved-kit-sha>'
```

把两个 SHA 都替换为已审阅的完整 commit，并使用项目真实身份。若两者来自同一 Kit 版本，可填写相同 SHA。

## 安装生成什么

Kit 作为名为 `vibe-coding-kit` 的 submodule 注册在 `.vibe-coding/kit`。父项目提交的 gitlink 是版本真源。首次安装将选定公开 skill 的快照放入项目自有的 `.vibe-coding/skills/`，再从本地源文件生成工具镜像。安装还创建项目配置、加载规则、bootstrap 和 adapter，以及默认的忽略/镜像设置。

首次接入后的项目相关目录如下；只在选择 `extend` 时会出现对应 `EXTENSION.md`，memory 和 history 由项目按需维护，不是安装生成的目录：

```text
.vibe-coding/
├── kit/                         # Kit submodule：src/、skills/、tutorial/、templates/ 等公开内容
├── project.config.json          # 项目自有配置
├── loading.md                   # 加载规则：Kit 受管区块（由 skills sync 同步）+ extra 区块（项目自定义规则）
├── skills/<name>/               # 项目自有 skill 源文件（默认快照）
├── memory/                      # 项目自有，已有内容保留，按需创建
└── history/                     # 项目自有，已有内容保留，按需创建
engineering/automation/vibe-coding/
├── bootstrap.mjs                # 项目自有 submodule 准备入口
└── project-adapter.mjs          # 项目自有生命周期 hooks
engineering/automation/root-layout/check-root-layout.mjs # 项目自有目录边界检查入口
docs/repository-layout.md        # 项目自有根目录职责声明
.agents/skills/                  # 生成的 skill 镜像
.claude/skills/                  # 生成的 skill 镜像
.claude/agents/<role>.md         # 生成的 Claude 编排角色定义（explorer、module-owner、reviewer、sub-planner）
AGENTS.md / CLAUDE.md            # 由 skills:sync 生成的根指令投影
```

默认镜像策略会忽略前两个镜像目录和生成的角色定义；它们及根指令文件都是投影，实际生成范围由 skills 同步配置决定。基础脚手架在首次安装时以 `templates/` 为输入，不会复制成项目里的模板目录；Delivery 升级也会按其受管理文件的规则审阅模板更新；`templates/claude-agents/` 例外，它是 `skills sync` 每次生成角色定义的来源。

默认 `--mirror-policy local` 会把生成的 `.agents/skills/`、`.claude/skills/` 镜像和这四个生成的角色文件留在 Git 之外；项目明确要版本化这些投影时可传 `--mirror-policy tracked`。安装只维护自己标记的 `.gitignore` 区块，会保留其他条目。

`skills sync` 会把 Kit 的 Claude 编排角色（`explorer`、`module-owner`、`reviewer`、`sub-planner`）写入 `.claude/agents/`，每个角色固定模型和工具白名单；`skills check` 会报告漂移。只有带生成标记的文件归 Kit 管理，项目自己的同名 agent 文件不会被覆盖，而是报告为冲突，改名或删除后才会收到 Kit 角色；旧版生成的 `vck-*.md` 会在下次同步时按标记自动删除；在 `skills` 配置里排除 `agent-orchestration-guardrails` 会移除这些角色。派单守卫需要把 `templates/claude-settings-snippet.json` 里 `Agent|Task|mcp__claude-code-remote__create_session` 那一项合并进项目的 `.claude/settings.json`，详见编排 skill 的 `runtime-enforcement` 参考。

项目配置描述项目自身，不是 Kit 的模板真源。默认配置包含 Kit 路径和 URL、adapter 路径、`identity.name` / `identity.email`，以及供项目填写的 `worktrees`、`skills`、`knowledge`、`layout`、`contracts` 配置区域。详见 [配置 schema](schemas/project-config.schema.json)。

首次安装默认生成根目录职责声明和检查入口。初始规则仅覆盖 Kit 接入所需的 `.vibe-coding/`、`docs/` 和 `engineering/`；项目须按实际用途同步扩展文档与入口中的允许列表。运行 `node engineering/automation/root-layout/check-root-layout.mjs` 检查 Git 跟踪的根目录（包括暂存文件），未跟踪或忽略的文件不在检查范围内；该检查不会自动接入 CI 或生命周期门禁。已有项目的其他目录需自行分类。已有同名文件发生冲突时安装会保留文件并报错；升级 Kit 不会自动覆盖或补建已有项目的文件。

如项目已有 `package.json`，安装会合并以下八个脚本；同名脚本已有其他命令时保留原命令并报告冲突。非 JavaScript 项目不会因此得到一个空的 `package.json`，可直接通过 Node 调用 bootstrap 或 CLI。

| 脚本 | 用途 |
| --- | --- |
| `skills:sync` | 准备固定版本并生成 skill 投影 |
| `skills:check` | 准备固定版本并检查 skill 投影 |
| `layout:check` | 检查已跟踪的根目录是否符合项目声明 |
| `worktree:begin` | 创建隔离工作树 |
| `worktree:end` | 完成并落地工作树 |
| `worktree:status` | 查看工作树状态 |
| `worktree:cleanup` | 清理符合条件的工作树 |
| `worktree:sync-primary` | 同步主工作树 |

查看当前 CLI 语法：

```sh
node .vibe-coding/kit/cli.mjs help
```

## 密钥管理选择

密钥管理是独立的显式选择，不是安装前置条件。需要 GitHub 私有密钥仓库时传 `--secrets github`；需要记录 Vault 方案时传 `--secrets vault`。省略 `--secrets` 不会询问、创建秘密仓库、配置 Vault 或启用密钥访问 skill。已有安装命令和配置中的显式 secrets 选择继续兼容；重复安装不会改写已有密钥配置。

`github` 默认使用主仓库的 GitHub owner 和仓库名，在 GitHub 上创建保持平扁结构的私有 `<项目名>-secret-key` 仓库（主项目没有 GitHub origin 时使用当前 `gh` 身份和目录名），并在本地主工作区内克隆为 `secret-key/`（由 `.gitignore` 受管区块 `/secret-key/` 隔离为独立 Git 仓库，**不注册为 Git submodule**）。这样既保持 GitHub 仓库平扁、本地目录整洁，又能避免密钥更新触发主仓 gitlink 变更或被旧代码分支回滚，且在 worktree 模式下仍统一解析主工作区的 `secret-key/`。需要已登录的 GitHub CLI 和相应组织权限；后续可用 `node .vibe-coding/kit/cli.mjs secrets prepare --project-root .` / `secrets check --project-root .`（或 `bootstrap.mjs secrets prepare|check`）校验隔离状态并按需拉取，既有项目的 `../<项目名>-secret-key` 配置继续兼容。仓库文件可供获授权用户直接查看，不强制加密。权限需由项目维护者单独配置。选中后会启用 `secret-repository-access` 技能，供 AI 按项目配置定位并读取所需密钥。

`vault` 仅记录选择，**不会自动部署或配置 Vault**；选中后会启用 `vault-secret-access` 技能，待项目完成 Vault 接入后按项目命令获取密钥。两种方式的运行时接入、访问控制和恢复由项目完成，详见[密钥规范](guidance/environment-and-secrets.md#choose-one-secret-authority)。`--check` 不创建远端仓库；若 GitHub 创建成功但后续安装失败，仓库会保留，检查并手动修复后再继续，不自动删除或接管同名仓库。重复安装不会改变已有配置。

## 选择和适配 skills

重复 `--skill` 指定决策：

```sh
--skill agent-worktree-lifecycle=adopt
--skill bugfix-regression-tests=adopt
--skill my-project-only-skill=local
```

公开 skill 支持 `adopt`、`extend`、`replace:<原因>`、`exclude:<原因>`；`local` 用于项目专属 skill。`extend` 会创建项目自有的 `EXTENSION.md` 起始文件；`replace` 要求已有项目自有的 `SKILL.md` 并提供原因。将选定且未显式指定其他方式的公开 skill 复制为本地快照，并配置为 `replace`；显式 `adopt` 和 `extend` 则继续使用 Kit 中的共享源文件。安装后可在项目自己的 `.vibe-coding/project.config.json` 调整选择。

项目拥有默认快照；修改 `.vibe-coding/skills/` 后运行 `node .vibe-coding/kit/cli.mjs skills sync --project-root .` 更新镜像。Kit 升级不会覆盖或自动更新本地快照；需要时应手动审阅并合并上游修改。skill 不会替项目定义门禁或发布策略。

### loading.md 的两个区块

`.vibe-coding/loading.md` 分为两块，都由标记行界定：

- **Kit 受管区块**（`<!-- BEGIN: kit-managed loading ... -->` 到 `<!-- END: kit-managed loading -->`）：Kit 的共享规则。每次 `skills sync` 都会用固定版本 Kit 中 `templates/loading.md` 的同名区块替换它；不要在这里写项目规则，改了也会在下次同步时被还原。
- **extra 区块**（`<!-- BEGIN: extra ... -->` 到 `<!-- END: extra -->`）：项目自定义规则。`skills sync` 原样保留其内容。项目规则与 Kit 规则不一致时，以项目规则为准。

两个区块之外不能有正文；出现区块外的文字、重复或不成对的标记时，`skills sync` 会在改动任何文件前报错，`skills check` 报告 `loading-layout`。Kit 受管区块落后于固定版本时，`skills check` 报告 `stale: .vibe-coding/loading.md`。生成的 `AGENTS.md`、`CLAUDE.md` 会去掉标记行。

还没有区块标记的旧 loading.md，会在下一次 `skills sync` 时整份放进 extra 区块，并在上方插入 Kit 受管区块。之后请审阅 extra 区块，删掉与 Kit 区块重复或已过时的规则。

## 选择可选组件

可选组件由 [`optional/catalog.json`](optional/catalog.json) 统一登记。当前可选技能源码放在 `optional/skills/`；安装用途类别是 `aliyun`、`lark` 和 `app-store-compliance`，由 catalog 映射到对应组件。完整目录与映射见[可选组件指南](optional/README.md)。新项目默认关闭 skill 类别。交互式首次安装只询问当前可选的类别；非交互安装可重复传入类别覆盖，例如：

```sh
npx --yes --package=github:Dawn-Inator/vibe-coding-kit vibe-coding-kit install --project-root . --identity-name 'Your Name' --identity-email 'you@example.org' --optional lark=on --optional aliyun=off
```

选择组件只接入已随 Kit 提供的技能或插件；它不会隐式登录账号、创建远端仓库、配置云账号或建立业务资源。未选择的类别不会安装或生成对应工具入口。

所有可选类别新项目默认关闭。非交互安装可用重复 `--optional <group>=on|off` 指定选择；类别偏好写入项目配置。

已初始化项目可显式调整类别；未指定的类别沿用配置：

```sh
node .vibe-coding/kit/cli.mjs optional configure --project-root . --optional lark=on
```

需要应用商店提交前检查或拒审修复建议时，可设置 `--optional app-store-compliance=on`，再调用 `$app-store-compliance`。这会安装 Kit 自有审核 skill，按当前 Apple/Google 官方政策核查项目与提交材料，并引用固定版本的上游资料。Kit 不分发上游源码，也不会自动克隆上游、安装扫描依赖或注册全局 hooks。若使用可选的上游扫描工具，需另备适用许可下的 checkout 和 Bash/Python 环境；上游当前采用含商业条件的 OpenRoots Agent License 2.3，与 Kit 自有技能的 MIT 许可分开。详情见[应用商店审核技能说明](optional/README.md#app-store-submission-review)。

类别偏好保存在项目自有 `.vibe-coding/project.config.json` 的 `optional` 对象中。老项目未声明该对象时，Kit 从已经选用或存在的可选 skill 源识别 legacy 选择，并识别可复用的已安装插件；新项目默认值不会覆盖这些现状。首次保存偏好会保留已有 skill 决策与 pack 布局：例如原来只选了 `feishu-bugfix-workflow`，配置 `aliyun=on` 会保留它，但不会自动展开整个 `lark` 类别；之后显式设置 `lark=on` 才启用该类别的完整 skill 集。用户的 exclude 和 local/replace 决策会继续保留；只有 Kit 迁移时生成的 exclude 理由会在显式启用对应类别时清除。禁用类别只清理由 Kit 生成的投影和入口，项目自有文件、历史、凭据与自定义 skill 内容应由项目自行保管。路径冲突会保留现有内容并报告，需人工处理后再配置。

各组件的内容、前置条件和边界见[可选组件指南](optional/README.md)。

## 轻量适配生命周期检查

安装生成的 `engineering/automation/vibe-coding/project-adapter.mjs` 有空 hook map，因此默认没有项目检查，不能视作已配置门禁。项目可在 adapter 中注册 `verifyCandidate`，直接以参数数组调用现有检查程序，例如：

```js
import { spawnSync } from 'node:child_process';

export const adapterContract = {
  schemaVersion: 1,
  hooks: { verifyCandidate: 'verifyProjectCandidate' },
};

export function verifyProjectCandidate(context) {
  const result = spawnSync(
    process.execPath,
    ['scripts/check-candidate.mjs', '--project-root', context.projectRoot],
    { cwd: context.projectRoot, stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Candidate checks failed (exit ${result.status ?? 'unknown'})`);
  return true;
}
```

将示例脚本和参数改成项目已有的检查入口；避免 shell 字符串拼接，使用可执行文件与参数数组。也可逐步配置 `afterCreate`、`beforeCandidate`、`beforePush`、`afterLand`。hook 返回 `false`、`{ ok: false }`、`{ skip: true }` 或抛错会拒绝该阶段；推送前失败会阻止推送。`afterLand` 在推送成功后执行，若它失败，远端变更已经落地，hook 无法撤销。完整契约见 [adapter schema](schemas/adapter.schema.json)。

## 首次选择交付方式

首次安装或初始化时，可用 `--onboarding rapid|single|dual|standard|scale|custom|skip` 选择交付引导；终端向导会协助选择。AI 在非交互环境也应先与用户讨论尚未决定的分支、测试和机器选择，再执行实际安装；用户已经明确的选择无需重复询问。小团队推荐先选 `rapid` 和默认关闭测试：它使用 `dev` / `main`，启用测试后也只是手动反馈，不签发生产准入。

完成基础安装后，在项目根目录预览设置：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing off --check
```

选择远程或混合测试时，默认推荐阿里云 ECS 与 GitHub 手动模板，也可选择其他提供方或关闭 GitHub；测试默认仍为关闭。审阅结果后按需要应用；创建机器、注册自托管 Runner、接入事件、签名和部署均由项目另行完成。分支、机器数量、机池、构建和测试强度的决策见[中文引导](tutorial/delivery/onboarding.md)，手动组件安装和冲突恢复见[安装说明](tutorial/delivery/install.md)。

## 可选运维模块

交付引导可按项目选择运维与观测模块。先使用 `delivery setup --ops ... --check` 预览，再按项目流程决定是否应用；选择模块本身不执行云操作。配置、证据格式和只读采集边界见[运维与观测指南](tutorial/delivery/ops.md)。

## 既有项目、检查与日常准备

成熟项目先评估自身配置、脚本和 adapter。`install --check` 是只读预检：有待创建的注册项或文件、或发现冲突时以非零状态退出；它不会替你解决冲突。若传入 `--optional`，检查会展示拟采用的类别设置，但不写配置、不生成投影，也不启动可选组件安装。首次 `install` 要求干净仓库。文件冲突会在写入前报告并保留已有文件；但 submodule 注册或检出失败可能发生在仓库已变更之后。遇到失败先检查 `.gitmodules`、gitlink 和工作区状态，再按报错处理；不要假设重跑 `install` 会重新初始化。对已注册项目，不带 `--optional` 的 `install` 只检查 Kit 与 skill 投影现状，不会重建文件或升级 Kit；显式传入 `--optional` 会应用类别设置、同步对应投影，并对选中的可选组件执行安装或复用。也可用 `optional configure --check --optional <group>=on|off` 只读预览已初始化项目的类别调整。`prepare` 只准备已固定版本，也不会补做 `init`。

首次 `install` 或对尚未初始化 Kit 的项目首次运行 `init`，会保护已有项目指令与 skill 投影：发现 `AGENTS.md`、`CLAUDE.md` 文件，或 `.agents/skills/`、`.claude/skills/` 目标路径已存在（包括空目录）时，会在初始化写入前拒绝并保留这些内容。已有治理规范或既有 bootstrap/adapter bridge 由项目自行维护；Kit 不会自动搬迁、合并或覆盖它们，也无需删除既有规范来强装。先人工比较来源并决定是否迁移，再选择项目自己的接入方式。

若 `install` 已注册 submodule，但后续固定版本检出或初始化失败，先检查 Git 状态并处理命令报告的脚手架冲突；确认 Kit 已固定且可用后，再按报错给出的 identity 与 options 直接运行该 checkout 的 `node .vibe-coding/kit/cli.mjs init ...`。这是显式的首次初始化，不是重复运行 `install`；确认初始化计划不会覆盖项目文件后再执行。

安装后，典型日常准备和只读检查为：

```sh
node engineering/automation/vibe-coding/bootstrap.mjs prepare
node .vibe-coding/kit/cli.mjs check --project-root .
```

`prepare` 按父仓库 gitlink 检出固定的 Kit 版本，不运行 `install` 或 `init`，也不覆盖项目文件。全新克隆推荐递归取回 submodule；普通 clone 若留下空 submodule，在运行 Kit 命令前在线执行 bootstrap `prepare`。`prepare --offline` 仅在本地已有该精确 commit 时可用；缺失时在线准备。`check` 只读验证当前 Kit checkout 与 gitlink 是否一致，缺项或不一致时非零退出。

已有 LingoFly 式集成的项目应保留自己的 bootstrap 和 adapter 桥接，逐项审查 Kit 可复用能力；不要用首次初始化去替换既有桥接或项目策略。

### 已有 starter-kit 或治理体系的项目迁移

这条路径适用于已经有 loading、skills、根指令或自建桥接的项目。它是人工迁移流程，不是 `install` 的自动升级模式；不要为了让初始化通过而删除项目既有规范。

1. **在项目自己的普通变更分支开始。** 按项目现有流程隔离和评审迁移，先确认工作区状态及未提交改动的归属。
2. **盘点当前真源与调用关系。** 记录现有 loading / 根指令、skills 与扩展、bootstrap/adapter、gate 和 release 入口，以及引用它们的脚本、自动化和测试。标出已有的双门状态机、发布授权和恢复规则，迁移时继续由项目负责。
3. **注册已审阅的固定 Kit submodule。** 如果 `.vibe-coding/kit` 已被旧 checkout 占用，先保留它并人工选定迁移/归档位置；不要直接覆盖。确认目标路径可用后，注册并固定版本。先把选定 SHA 的 gitlink 放入父项目 index，再运行 prepare：

   ```sh
   git submodule add --name vibe-coding-kit https://github.com/Dawn-Inator/vibe-coding-kit.git .vibe-coding/kit
   git -C .vibe-coding/kit fetch --no-tags origin '<approved-ref>'
   git -C .vibe-coding/kit rev-parse --verify --end-of-options 'FETCH_HEAD^{commit}'
   git -C .vibe-coding/kit checkout --detach '<resolved-full-commit-sha>'
   git add -- .vibe-coding/kit
   ```

   检查父项目 index 中的 gitlink 确实指向审阅过的 SHA。此时还不要运行依赖项目配置的 bootstrap。
4. **只补齐缺少的项目文件。** 逐项比较 Kit `templates/` 与项目现状，以模板为参考，手工补建缺少的 `project.config.json`、bootstrap 或 adapter；已有配置要保留并按 [配置 schema](schemas/project-config.schema.json) 合并必要字段，不要覆盖。填写实际 Kit URL/path、项目提交身份与 adapter 路径。对每个公开 skill 都在配置中作出明确选择（`adopt` / `extend` / `replace` / `exclude`；`replace` 和 `exclude` 写明理由）。此时只准备并验证固定 Kit pin，不要生成 skill 或根指令投影：

   ```sh
   node engineering/automation/vibe-coding/bootstrap.mjs prepare
   node .vibe-coding/kit/cli.mjs check --project-root .
   ```

   这些命令要求项目配置、submodule 注册和 bootstrap 已按上文完成。skills composer 要求所有公开 skill 都有决策；不要把未决项默认为采纳。
5. **迁移规则并接通项目已有门禁。** 保留原有 canonical loading，将原来根指令中的有效规则合并进项目自有 `.vibe-coding/loading.md` 的 extra 区块，检查合并结果后，再运行 skill sync/check：

   ```sh
   node .vibe-coding/kit/cli.mjs skills sync --project-root .
   node .vibe-coding/kit/cli.mjs skills check --project-root .
   ```

   这一步才生成根指令与 skill 镜像；确认规则已进入 canonical source 后，才将新生成的 `AGENTS.md` / `CLAUDE.md` 作为项目投影使用。adapter 应调用项目已经在用的 gate 命令，并保留成熟状态机和发布授权；空 hook adapter 是 no-op，不能当作 gate 已就绪。
6. **用有限范围验证，再退役重复入口。** 运行迁移涉及的项目测试和 bounded checks，复核配置/生成 diff，验证 `skills check`、冷克隆后的 submodule hydrate、项目自己的 worktree begin/finish 路径，以及缺失或 dirty kit pin 会被拒绝。只有在调用关系已迁移且对应测试通过后，才在普通提交中退役旧的重复核心实现；未完成迁移的消费者继续使用各自原有桥接。

## 首次创建工作区前提交初始化

初始化文件必须进入用于创建工作区的基线提交：包括 `.gitmodules`、`.vibe-coding/kit` 的 gitlink、
`.vibe-coding/project.config.json`、配置声明的 adapter 和项目 bootstrap，以及选定跟踪的技能源与投影。
只暂存或只在主工作区生成这些文件不够；Git worktree 不会继承另一个工作区的暂存区和未跟踪文件。

`begin` 会在创建分支或目录之前检查实际选定的提交，缺失时拒绝并提示完成初始化提交。若基线使用远程
upstream，还需先把初始化提交推送到该目标分支；本地已经完整而远程仍缺文件也会被拒绝。普通业务文件的
未提交改动不受此检查限制。

## 有意升级 Kit 版本

日常工作不执行 `git submodule update --remote`。升级是项目自己的代码变更：先确认没有未提交的 Kit 子模块修改，在父项目新工作分支中 fetch 并审阅获批的上游 tag/commit，解析为完整 commit SHA，再把子模块 checkout 到该 SHA。然后先将 gitlink 加入父项目暂存区，使父项目 index 成为 `prepare` 的固定版本依据：

```sh
git status --short
git switch -c codex/upgrade-vibe-coding-kit
git -C .vibe-coding/kit fetch origin
git -C .vibe-coding/kit rev-parse --verify --end-of-options '<approved-ref>^{commit}'
git -C .vibe-coding/kit checkout --detach <reviewed-full-commit-sha>
git add .vibe-coding/kit
node engineering/automation/vibe-coding/bootstrap.mjs prepare
node .vibe-coding/kit/cli.mjs check --project-root .
```

将 `<approved-ref>` 替换为已审阅的 tag 或 commit；确认上一条解析出的 SHA 后，把它填到 checkout 命令。之后同步并检查 skills。若项目有 pnpm 脚本，可运行 `pnpm skills:sync` 和 `pnpm skills:check`；否则直接通过 Node 调用固定 checkout：

```sh
node .vibe-coding/kit/cli.mjs skills sync --project-root .
node .vibe-coding/kit/cli.mjs skills check --project-root .
```

再运行项目自己的相关检查，审查 gitlink 与配置 diff，并提交正常升级变更。

升级不会覆盖项目模板、配置、adapter、loading 的 extra 区块、skills 扩展、memory 或 history；`skills sync` 会把 loading 的 Kit 受管区块刷新为新固定版本的内容。新版本的 skill 若需要项目作出新的采纳决定，应先更新项目配置再生成投影；不要仅因模板变化就覆盖项目文件。若需要回退，正常提交上一版 gitlink 并重新 `prepare`、`check`；不要用 reset 或强制改写历史。其他消费者仍固定在各自审阅过的版本。

<a id="compatibility-and-project-policy"></a>

## 项目所有权与兼容范围

Kit checkout 中的 `src/`、`skills/`、`tutorial/`、`schemas/` 是 Kit 提供的可复用内容。消费项目自己维护 `.vibe-coding/project.config.json`、`.vibe-coding/loading.md` 的 extra 区块、本地 skills 与扩展、adapter、bootstrap、memory、history 和项目文档。skill 镜像、根指令文件等是生成投影，应修改其源文件后再用项目工具重生。

基础脚手架模板用于首次生成；后续 `prepare`、skill 同步和 Kit 子模块升级不会自动覆盖项目文件。Delivery 显式升级可提出受管理模板更新和冲突；初始化后生成的配置与 adapter 由项目维护。

Kit 要求 Node.js 26.x 和 Git。Windows worktree 检查使用系统 PowerShell 5.1 及原生进程/文件句柄能力；Kit 不引入 npm 运行时依赖。被系统策略阻止时相关操作会失败关闭。Windows 清理也会拒绝 junction / symlink；若信号排空失败，Kit 会保留恢复锁，确认 Kit 管理的 Git 操作已全部停止前不要移除该锁。

For the optional local delivery example, see the [delivery quickstart](tutorial/delivery/quickstart.md).

### 可选的测试架构检查

先阅读[架构规范](guidance/test-architecture.md)和[接入指南](tutorial/delivery/architecture.md)。已有质量组件的项目升级时保留原组件并加选 `architecture`。新项目可在空目录中按指南安装示例。`delivery architecture check` 只读核对文件归属和执行清单，启用后 `delivery doctor` 会附加检查结果。组件默认关闭。

使用项目自有 Skill 快照时，升级 Kit 后按项目流程同步 `test-gate-router` 入口及 `references/test-architecture.md`，并核对加载规则。仅更新子模块不会改写项目自己维护的快照。

### 可选的分支测试策略

已启用 quality 的项目可以在 `delivery upgrade --components` 中保留原组件并加选 `policy`，先使用 `--check` 预览。architecture 在开发阶段可选，正式发布时必需。新项目可选 `--branch-mode single|dual|standard|custom`、`--test-mode light|standard|strict|custom` 和 `--trigger manual|pre-commit|push|pr|mixed`。未指定时，非交互安装使用标准三环境、标准检查、手动触发。通过 `delivery policy plan --branch develop` 查看分支计划。真实运行、事件接线和生产准入条件见[分支测试策略](tutorial/delivery/policy.md)。

The optional policy uses quality for development and defaults to affected dynamic checks. Architecture is optional in development and required for formal releases; file sharding is opt-in. See [test parallelism guidance](guidance/test-parallelism.md). Kit's own `npm test` defaults to CPU-aware file concurrency capped at four; `KIT_TEST_CONCURRENCY` overrides it, and setting it to `1` on a multi-CPU host requires `KIT_TEST_SERIAL_REASON`.

### 可选 Platform

按需选择基础设施、安全、发布或工程模块，轻量接入可不启用。先读 [Platform 导航](tutorial/delivery/platform/README.md) 和 [目录与迁移关系](tutorial/kit-layout.md)，预览配置后再应用。模板和演示不代表真实资源或验收。

### 按需选择工程规范

基础安装后可按项目规模与风险参考[通用规范索引](tutorial/standards/README.md)；规范不会自动启用组件或改写项目策略。

### 按规模选择环境

`--onboarding scale` 选择三环境和生产多可用区规划，规范化为 standard 加 `scale: true`；测试默认关闭，拓扑必需。先阅读 [三档引导与迁移](tutorial/delivery/onboarding.md#从-rapid-到-standard-再到-scale) 和 [Estate 指南](tutorial/delivery/estate/README.md)，审阅成本和项目接线。

### 技能包

`--skill-bundles core,frontend,backend,mobile,testing,cloud,scale` 可按需选择，也可指定 `all`；首次 rapid 安装默认 `core`。保留既有项目选择与显式排除，详见[技能包指南](tutorial/skill-bundles.md)。

### 可选 Cloud Agent

安装后可按需用 `delivery setup --cloud-agent yes` 预览并接入配置；管理员需完成 broker 与主机接线。见 [Cloud Agent 指南](tutorial/delivery/cloud-agent/README.md)。

测试接入可选择执行器及项目 ID；新远程方案默认 GitHub 手动交接，旧配置保留原有兼容路径。详见 [引导](tutorial/delivery/onboarding.md)。

已有 Delivery setup 可用 `delivery configure` 调整，先预览并审阅用户文件冲突，再按需应用；[引导](tutorial/delivery/onboarding.md#调整已有项目)说明模块、机器与回滚。
