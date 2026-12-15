# 机器群版本与状态

`machines` 每项填写实例 `id`、期望 `generation` 和可接受的 `statuses`。观测输入为 `{ "complete": true, "machines": [{"id":"...","generation":"v1","status":"Running"}] }`；缺失、重复、状态或代际不符均失败。空配置不能验收。

使用 `node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform fleet --check`，再用 `delivery platform validate`、`plan`、`check --stage dev --input <项目相对路径>`；外层提供 project、stage、observedAt、modules。`demo` 仅演示。

模板在 `templates/delivery/platform/infrastructure/fleet.json`。`createAliyunFleetInventory({region})` 通过阿里云 CLI 的 ECS DescribeInstances 只读查询，代际取 `generation` 标签；可注入 `run` 模拟 CLI，或向 `collect` 注入自定义采集器。此流程不启动或唤醒机器。采集结果包装为输入文件并检查敏感信息后使用。

机器群采集范围为配置中列出的实例 ID；其他 ECS 实例不属于该检查的覆盖范围。区域内多余资源应使用 drift 检查。
