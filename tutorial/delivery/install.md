# 安装、预览与维护 Delivery

Delivery 是可选能力，基础 Kit 安装后仍可选择关闭。先阅读[首次接入引导](onboarding.md)，确定分支方案、测试位置和实际资源。使用 Node.js 26.x；下文假定 Kit 已固定在 `.vibe-coding/kit` 且当前目录为项目根。首次基础安装需先按[安装指南](../../INSTALL.md)完成 Git 与身份预检。

终端首次安装或初始化可以按向导选择；非交互环境中，AI 应在执行实际安装前用对话询问少量必要选项，已有明确指令则沿用。用户决定跳过时选择 `--onboarding skip`。已确定选择后，首次基础安装可传 `--onboarding rapid|single|dual|standard|scale|custom|skip`；`rapid` 是面向小团队的手动反馈方案，不提供生产准入。基础安装的身份参数仍需使用项目当前人类开发者的真实身份。

基础安装完成后，可以只读预览独立的 Delivery 配置：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile rapid --testing off --check
```

审阅输出，确认拟写入文件和冲突；在已授权的范围内去掉 `--check` 应用；非交互执行需提供 `--profile`，不需要 `--confirm`。`--confirm yes` 可跳过交互提问，`--confirm no` 取消。可按需要将 `--profile` 设为 `single|dual|standard|scale|custom`，测试位置设为 `local|remote|hybrid`；`off` 是默认值。具体机器、触发和构建决策见[首次接入引导](onboarding.md)。后续先用预览核对项目已有自定义配置，避免把预设当成现有策略的自动迁移。

如果需要逐组件控制，仍可直接使用以下入口。`--example yes` 仅适用于明确要安装合成演练文件的项目，真实项目按自己的模块替换配置。

```sh
node .vibe-coding/kit/cli.mjs delivery init --project-root . --components quality,pool,release --pool shared --example yes
node .vibe-coding/kit/cli.mjs delivery doctor --project-root .
node .vibe-coding/kit/cli.mjs delivery upgrade --project-root . --check
node .vibe-coding/kit/cli.mjs delivery disable --project-root . --components release
```

引导选择记录在 `.vibe-coding/delivery/onboarding.json`。组件配置位于 `.vibe-coding/delivery/`，安装状态记录于其中的 `install.json`，本地运行数据位于 `.kit-delivery/`。启用组件不执行测试；按组件教程设置项目命令和输入后，再选择适当范围、执行位置和授权。使用 GitHub 模板时，也要自行检查工作流、信任边界、runner、事件和分支保护。工作流与 hook 不是生产审批。

升级保留未冲突的项目自定义；模板和本地文件同时变化时会报告冲突，先人工审阅再处理。`doctor` 区分缺失、冲突与项目自定义；自定义不自动等于故障，结合输出审阅。停用保留配置和回执，只移除被停用组件对应且未修改的 Kit 管理工作流；已修改工作流需先处理，项目自行移除其他接线。安装、升级和停用使用项目根目录的 `.kit-delivery-install.lock`；中断后先确认没有安装程序在运行，再处理遗留锁。`--check` 是预览，实际应用时仍会重新检查。

机器、数据库、网络、签名、制品服务和部署由项目自行准备与授权。配置模板、离线拓扑或本地回执不能证明云资源已创建、可达或已获发布许可。

首次初始化使用脚手架；Delivery 的 `upgrade` 另会审阅受管理模板更新并保留自定义，冲突时不会覆盖。基础 Kit 的 `prepare` 和日常子模块升级不会自动覆盖项目自有文件。详见 [迁移指南](migrations.md)。

启用测试时可指定 `--executor local|github|coordinator|cloud-agent` 和 `--project-id <小写ID>`；执行器与组件约束见[引导](onboarding.md)。既有无 executor 的远程配置按 coordinator 兼容，需显式选择才切换。

已有 setup 项目使用 `delivery configure` 增删模块或调整机器、执行器；先 `--check`，应用须 `--confirm yes`。用户改动的冲突不会强行覆盖；可用 `delivery rollback --check` 查看可回滚记录，参见[迁移与回滚](migrations.md)和[引导](onboarding.md#调整已有项目)。
