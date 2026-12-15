# 测试模块与机器

测试模块表示代码与测试范围，机器表示执行容量；机器数量不会生成模块，未命名时仅有 `app`。显式选择模块后，可用 `--module-inputs orders=apps/orders,stock=apps/stock` 指定项目内相对路径；映射附加到测试根目录，不替代它。只使用明确提供的路径，不按目录猜测模块；未映射范围无法可靠归属时应保守选择全部模块。初始测试是故意失败的占位，须替换成真实断言。

`shared` 共享机器槽位；`dedicated` 按模块绑定，机器数至少等于模块数；`mixed` 要求至少两个机器和两个明确模块；`exclusive` 可服务多个模块，但每机仅一个并发槽位，同一时刻最多一个任务。规划不代表机器已部署或具备隔离环境。

非 rapid 且启用测试时，`--acceptance feedback` 只生成模块反馈测试，`integration` 另生成集成测试入口，`release`（默认）还生成发布验收所需的架构注册表。默认测试关闭；这些选择不会自动运行测试或证明发布就绪。详见 [质量指南](quality.md)与[接入指南](onboarding.md)。

分支与验收范围由方案及 acceptance 一起决定：非 rapid 的 feedback / integration 在非 dev 环境也仅提供反馈 / 集成验证，不是正式发布验收；release 需要项目完整证据和授权。分支映射与限制见 [引导](onboarding.md)及[策略](policy.md)。

已有项目可用 `delivery configure --modules a,b` 替换清单，或 `--add-modules x` / `--remove-modules y` 增减；替换和增减选项不能混用。先 `--check`，审阅无冲突后用 `--confirm yes` 应用，见[引导](onboarding.md#调整已有项目)。
