# Vibe Coding Kit

Vibe Coding Kit is a versioned set of reusable AI-assisted engineering tools, project templates, skills, and tutorials. It is designed to be consumed by projects with their own architecture, workflow, and release policies.

## 中文快速开始

在一个已提交且工作区干净的 Git 项目根目录，用 Node.js 26.x、Git 和 npm 执行下面命令。请将身份参数替换为项目真实的提交名称和邮箱：

```sh
npx --yes --package=github:Dawn-Inator/vibe-coding-kit vibe-coding-kit install --project-root . --identity-name 'Your Name' --identity-email 'you@example.org'
```

这里的 `you@example.org` 是格式示意，不能原样使用。首次 install/init 在项目没有现有 Node 版本固定配置时生成 `.nvmrc`，内容为 `26`；已有固定配置予以保留。运行 Kit 前由开发者自行准备 Node.js 26.x，安装过程不会全局安装或切换 Node，也不会自动修改其他消费项目。按所选技能包将公开 skill 复制到项目自有的 `.vibe-coding/skills/`，再同步到工具目录；项目可按需调整。新项目默认关闭可选类别；例如可附加 `--optional lark=on`。安装不会因可选组件配置登录账号、创建仓库或云资源。命令将 Kit 注册为 `.vibe-coding/kit` submodule，并生成项目自有配置、接入文件及根目录边界声明和检查入口；项目需按实际情况适配边界。安装不会替项目配置门禁、提交变更或安装业务依赖。完整安装、技能选择、适配和升级步骤见[中文安装与项目适配指南](INSTALL.md)。

### 可选交付配置

首次接入时，AI 应先按[中文引导](tutorial/delivery/onboarding.md)询问分支和测试位置；即使没有交互终端，也先在对话中确认用户尚未决定的选项。小团队可选 `rapid`：`dev` / `main`，测试默认关闭，启用后只做手动的受影响模块反馈，不提供生产准入。首次安装或初始化可传 `--onboarding rapid`，暂不配置可传 `--onboarding skip`。已安装后可先预览：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing off --check
```

测试默认关闭；选择远程或混合测试时推荐阿里云 ECS 上的 GitHub 自托管 Runner，默认选择阿里云与 GitHub 手动模板，也可选其他提供方或关闭 GitHub。预览不运行测试、创建机器、签名或部署；主机注册、权限和触发接线仍由项目负责，详见[远程测试接线](tutorial/delivery/onboarding.md#远程测试接线ecs-和-github)。完整选择与恢复见[交付组件安装说明](tutorial/delivery/install.md)。

## Repository and consumer path

This repository is the public source of the kit. A consuming project checks it out as a Git submodule at `.vibe-coding/kit/`; that path is a consumer convention and is not an extra directory inside this repository. The parent project's gitlink pins the exact kit commit used by that checkout.

The runtime under `src/` is called directly from the pinned checkout. Consumers must not copy the runtime into their own source tree. Files under `templates/` are initial project scaffolding. Initialization copies selected public skills into project-owned `.vibe-coding/skills/` sources and generates tool mirrors. Upgrades do not overwrite or automatically update these snapshots; projects selectively merge upstream changes. Explicit `adopt` and `extend` selections retain shared-source behavior.

## Contents

- [`skills/`](skills/) contains the current reusable skills (backend, frontend, data, workflow and agent-orchestration). Projects select and extend them according to their own needs.
- Apple / Liquid Glass 前端规范：[`glisse`](skills/glisse/SKILL.md) 集成上游 [`0kzh/glisse`](https://github.com/0kzh/glisse) 全部组件规则与 `--lg-*` 主题规范（触发词：`Apple前端` / `液态玻璃`，保留上游 MIT 协议于 [`skills/glisse/LICENSE`](skills/glisse/LICENSE)）。
- [`optional/`](optional/) contains the [`catalog.json`](optional/catalog.json) and sources under [`skills/`](optional/skills/) and [`runner-pool/`](optional/runner-pool/); the [optional components guide](optional/README.md) maps these paths to installation categories.
- 域名与对象存储规范：[`domain-boundary`](skills/domain-boundary/SKILL.md) 提供 `api` / `dev-api` 等命名模板；[`object-storage-layout`](skills/object-storage-layout/SKILL.md) 提供分桶、环境隔离与对象目录规则。
- [`tutorial/`](tutorial/) explains the methods and tradeoffs behind the skills. Tutorial examples are illustrative, not mandatory project policy.
- [分支与测试准入策略](tutorial/delivery/policy.md) 可选启用静态检查、动态测试、阶段准入和提交前或 GitHub 事件适配。默认不触发测试或部署。
- [自动化测试架构规范](guidance/test-architecture.md) 覆盖测试目录、归属、独立验收和发布边界。按[接入指南](tutorial/delivery/architecture.md)启用可选的只读架构检查。
- [`guidance/environment-and-secrets.md`](guidance/environment-and-secrets.md) provides an adoptable baseline for configuration naming, precedence, and secrets.
- [`src/`](src/) contains reusable runtime mechanisms.
- [`schemas/`](schemas/) defines public configuration and adapter contracts.
- [`templates/`](templates/) contains files intended for one-time project initialization.
- [`cli.mjs`](cli.mjs) provides the direct Node entry point for initialization, dependency checks/preparation, skill projection, and worktree commands.

Project source files remain the authority. Generated skill mirrors and generated root instruction files are projections; update their declared source and regenerate them using the project's tooling.

The Kit CLI can be bootstrapped with `npx` from this GitHub repository; the project runtime itself remains in the consuming project's pinned submodule. The Kit is not published to the npm registry and does not require a global install. For repeatable setup, pin both the bootstrap package and installed submodule to an approved commit as described in [INSTALL.md](INSTALL.md).

`install` defaults to keeping generated `.agents/skills/` and `.claude/skills/` mirrors out of Git through a managed `.gitignore` block. Projects that intentionally track those projections can install with `--mirror-policy tracked`. Offline `prepare` requires the registered local submodule module cache to contain the exact pinned commit; a cold checkout must be prepared online first.

Windows worktree process and cleanup checks use the system PowerShell 5.1 and native Windows process/file-handle facilities; the kit adds no npm runtime dependency. See [INSTALL.md](INSTALL.md#compatibility-and-project-policy) for failure and recovery behavior.

## Policy boundary

The kit provides reusable mechanisms and examples. Each consuming project defines its own branches, environments, gate commands, authorization rules, deployment policy, and business constraints through project-owned configuration and adapters. No single project's production or gate policy becomes a default for every consumer. Existing integrations, including the LingoFly bridge, may keep thin project-owned bootstrap and adapter wrappers; the wrapper supplies project policy and delegates reusable operations to the pinned kit.

## Backend architecture checks

`node .vibe-coding/kit/cli.mjs backend-check --project-root .` runs a configured Python,
TypeScript or Go source analyzer and fails on structural boundary violations. Copy the matching
`templates/backend-architecture.<language>.json`, set the project's source roots and import namespaces,
then wire the command into the project's chosen gate. See the [setup, rule scope and limitations](tutorial/06-codebase-architecture/backend-guardrails.md).
Shared ownership rules remain language-independent; transaction, API and event semantics remain
project-aware checks. These source analyzers do not certify every backend contract.

## Code hygiene checks

`node .vibe-coding/kit/cli.mjs hygiene check --project-root .` reports defensive-programming and coupling
smells (nil context and receiver guards, reflection nil probes, scattered `recover`, collapsed errors,
unknown-field rejection, data access from the composition root, `gofmt`, line length) and enforces a
shrink-only baseline. Copy `templates/code-hygiene.json` to `.vibe-coding/code-hygiene.json`; freeze existing
debt with `hygiene write-baseline`. The rules and their rationale are in the
[coding-discipline](skills/coding-discipline/SKILL.md) skill.

## Project lifecycle hooks

The project adapter is a project-owned ES module selected by `.vibe-coding/project.config.json`. The initializer creates a valid adapter with an empty hook map, so a fresh setup uses the kit's default behavior without running project-defined hooks. Projects opt into named exports for `afterCreate`, `beforeCandidate`, `verifyCandidate`, `beforePush`, and `afterLand`; see the [adapter schema](schemas/adapter.schema.json) and [project config schema](schemas/project-config.schema.json).

Hooks run at distinct lifecycle points: `afterCreate` follows worktree creation; `beforeCandidate` runs before finish prepares the candidate; `verifyCandidate` checks the integrated candidate; `beforePush` runs before each push attempt; `afterLand` runs after a successful push. A thrown error, `false`, `{ ok: false }`, or `{ skip: true }` rejects the hook. Failures before the push prevent it. Candidate verification and pre-push hooks must leave the candidate's `HEAD`, working-tree status, and kit pin unchanged. An `afterCreate` failure leaves the created worktree for inspection. An `afterLand` failure is reported after the remote push has succeeded; it cannot undo that push, and the local worktree and branch are preserved for inspection. During `finish`, `verifyCandidate`, `beforePush`, and `afterLand` share the remaining finish-lock hold-time budget, so a slow hook can fail when that budget expires.

## Installation

See [INSTALL.md](INSTALL.md) for the submodule layout, the direct Node CLI, and the distinction between initialization and routine preparation.

## License

Original material authored for this repository by Dawn-Inator is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, copy, modify and share it for noncommercial purposes as the license defines them, such as personal study, research, hobby projects and use by noncommercial organizations.

Commercial use requires a separate written license. To ask about a commercial license, contact [Dawn-Inator on GitHub](https://github.com/Dawn-Inator).

This license applies to versions published on or after 2026-12-09. It does not change the terms of copies of earlier versions that were obtained under the MIT License.

Third-party material is not relicensed and keeps its own notices and terms:

- [`skills/glisse/`](skills/glisse/LICENSE): MIT, Copyright (c) 2026 Kelvin Zhang.
- Lark helper scripts under [`optional/skills/lark/`](optional/skills/lark/) that carry `SPDX-License-Identifier: MIT`: MIT, Copyright (c) 2026 Lark Technologies Pte. Ltd.
- Optional components recorded in [`optional/catalog.json`](optional/catalog.json) with `not-stated-in-imported-files` keep whatever terms their upstream sources apply.

中文说明：本仓库中由 Dawn-Inator 原创的内容，自 2026-12-09 起采用 [PolyForm Noncommercial License 1.0.0](LICENSE)，可免费用于非商业用途；商业使用须另行取得书面授权，请通过 [GitHub](https://github.com/Dawn-Inator) 联系 Dawn-Inator。此前以 MIT 协议发布的版本，已取得的副本仍适用其发布时的协议。第三方内容不随之改变协议，保留各自的声明与条款。

## Environment configuration

`src/env-config/index.mjs` exports `createEnvironmentRenderer` for projects that
keep a shared JSON base and a JSON overlay per environment. The consumer supplies
its own stage names, paths and generated-file banner. Objects merge recursively;
arrays, scalars and null are replaced by the overlay. `render` and `text` read
one environment; `check` returns stale environment names without writing; `regen`
validates all inputs before updating output files. Inputs must be JSON objects;
unsafe prototype keys and unknown stages are rejected. Consumers own secret
storage and must not put secret values into checked-in application files. A selected private secrets repository may contain plaintext values.

`resolveBranchEnvironment` validates a consumer-supplied branch-to-environment
map and resolves a known branch or explicit environment. Conflicting or unknown
inputs fail. The mapping selects configuration only: it grants no deployment
permission and does not verify a release candidate. Projects must keep their own
admission checks and special candidate rules.

See [concurrent worktree delivery](tutorial/delivery/worktree-finish.md) for local metrics, candidate verification, delivery recovery and adaptive scheduling.

The optional local module acceptance example is described in the [delivery quickstart](tutorial/delivery/quickstart.md).

Kit's own `npm test` runs test files with CPU-aware concurrency capped at four by default. Set `KIT_TEST_CONCURRENCY` to a positive integer (maximum 256) to override it. On a multi-CPU host, a full-suite override of `1` requires a nonempty `KIT_TEST_SERIAL_REASON`. See [test parallelism guidance](guidance/test-parallelism.md). The optional delivery policy requires quality for development, defaults to affected dynamic checks, and makes architecture optional in development but mandatory for formal releases; file sharding is opt-in.

## 可选运维与观测

项目可独立选择监控、日志、链路、告警、运行操作和成本治理模块，通过声明、离线证据检查和受控只读采集了解配置与观测缺口。模块默认不启用；启用配置不会创建云资源、接通采集或证明服务健康。详见[运维与观测指南](tutorial/delivery/ops.md)。

## 目录与平台能力

查看 [Kit 目录与迁移关系](tutorial/kit-layout.md) 和 [Platform 22 个可选模块](tutorial/delivery/platform/README.md)。按需启用，默认不创建云资源或执行部署；项目自有适配器和真实证据仍需由项目接入。

## 通用工程规范

[规范索引](tutorial/standards/README.md) 汇集测试、运行组件、数据安全和协作实践，新项目和已有项目均可按需选择。

## 环境规模与拓扑

[三档引导](tutorial/delivery/onboarding.md#从-rapid-到-standard-再到-scale)提供 rapid、standard 和 scale 的渐进路径；[Estate 指南](tutorial/delivery/estate/README.md)解释离线规划、跨配置一致性和切换。默认测试关闭，规划不创建云资源。

## 技能包与测试接入

首次 rapid 安装默认 `core`；可通过 `--skill-bundles core,frontend,backend,mobile,testing,cloud,scale` 选择所需包，或选择 `all`。详见 [技能包](tutorial/skill-bundles.md)、[模块与输入](tutorial/delivery/modules.md)、[测试与验收](tutorial/delivery/test.md)和[隔离执行](tutorial/delivery/isolated.md)。

## Cloud Agent

[Cloud Agent 指南](tutorial/delivery/cloud-agent/README.md)介绍可选接入、远程请求和独立回读；默认不部署云资源或授予生产权限。

## 能力导航

Core 包含技能、工作区与项目初始化；[Delivery](tutorial/delivery/README.md)管理配置与验收；执行方式包括本机、GitHub、Coordinator 和 [Cloud Agent](tutorial/delivery/cloud-agent/README.md)；基础设施声明见 [Topology](tutorial/delivery/topology.md) 与 [Estate](tutorial/delivery/estate/README.md)。具体权威配置与派生文件见[目录说明](tutorial/kit-layout.md)。

已有项目可用 `delivery configure --check` 预览模块、机器与执行器调整；审阅后以 `--confirm yes` 应用。详见[引导](tutorial/delivery/onboarding.md#调整已有项目)。
