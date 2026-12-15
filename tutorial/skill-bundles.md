# 技能包

首次 `install` 或 `init` 可传 `--skill-bundles core,frontend,backend,mobile,testing,cloud,scale` 的任意逗号组合，或 `--skill-bundles all`。始终包含 core，按显式必要依赖清单递归包含已选技能链接所需技能；普通文案提及仅属可选阅读，不自动安装。未选公共技能记录为 exclude；现有本地快照与显式 `--skill` 决策优先保留。可选组件仍由 `--optional` 单独控制。

未指定时沿用全部公共技能，保持既有行为；仅全新 `--onboarding rapid` 默认 core，减少初次安装的技能负担。显式 `--skill-bundles all` 可恢复全部。安装器会验证固定版本支持该参数后传入，明确传入该选项而旧版本不兼容时停止并提示更新固定版本；未指定时旧版 rapid 保留原有行为。已初始化项目重复传入此选项时保留已有配置与快照，不重新选包；需要增补技能时按项目配置采用所需技能并运行 `skills sync` 和 `skills check`。
