# 统一版本

启用：`node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform versioning --check`。配置参见 `templates/delivery/platform/publishing/versioning.json`：`version` 为三段数字，`build` 为正整数，`targets` 为唯一目标名称。

导入 `generate(version, build, targets)` 生成各目标一致的版本数据，交给项目适配器写入前端、后端和移动构建配置；函数本身不写文件。通过 `delivery platform plan --stage dev` 查看预期，使用 `delivery platform check --stage dev --input <项目相对路径> --revision <完整git-SHA>` 验证采集到的 `modules.versioning.targets`，其每个目标值包含 `version` 和 `build`。缺目标或版本不一致均失败；演示数据不是实际验收证据。

执行 `delivery platform check` 时须独立传入 `--revision <完整git-SHA>`，与输入顶层 `revision` 一致；从可信候选版本取得，不要从待检查证据中照抄。
