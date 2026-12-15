# 独立压测机

配置 `modules.load`：`machines` 为唯一的压测机 ID；`phases` 按运行顺序列出唯一 `id`、`durationSeconds` 和 `concurrency`；`limits` 设置 `maxErrorRate`（0–1）和 `maxP95Ms`。参考 `templates/delivery/platform/engineering/load.json`，按目标容量调整。默认配置不运行任何资源。

项目可显式导入 `runLoad(config, adapter)`，实现异步 `acquire(id)`、`runPhase(handles, phase)` 和 `release(handle)`。适配器须确保机器隔离、只回收本次获取的资源；若 acquire 在抛错前已创建资源，由适配器清理。执行按阶段顺序进行，失败或成功均逆序尽力回收，回收失败抛 AggregateError。压测目标、授权、采集和成本限制由项目适配器明确控制；工具不会自动连接或部署。

验收 `modules.load.machines` 每项为 `id`、`runId`、`isolated`、`reclaimed`；所有机器须同一 runId。`phases` 每项提供 `id`、`requests`、`errors`、`p95Ms`、`durationSeconds`、`concurrency`；需达到计划时长和并发，错误率与延迟不超过限制。指标需来自真实采集且覆盖各机器；示例仅用于演练。顶层另含 project、stage、observedAt。

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform load --check
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence/load.json
node .vibe-coding/kit/cli.mjs delivery platform demo --stage dev
```

执行需显式调用 `runLoad(config, adapter, { apply: true, stage: 'dev', runId: '唯一运行ID' })`；缺少 apply 或目标不是 dev 时，调用任何适配器之前即拒绝。每阶段的 `runPhase` 返回该阶段所有机器的真实聚合 `requests`、`errors`、`p95Ms`、`durationSeconds`、`concurrency`；百分位必须从合并的样本或可合并直方图计算，不能简单平均各机 p95。`release` 返回实际核验的 `{ isolated, reclaimed }`，完成后返回 `{ input, assessment }`；失败和回收失败均抛错，不伪造成功凭证。适配器内部如并发运行，必须等待所有任务结束后返回或抛错，以便安全回收。
