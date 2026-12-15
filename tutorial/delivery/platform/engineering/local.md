# 本地服务

在 `.vibe-coding/delivery/platform.json` 的 `modules.local` 配置 `services`：每项包含唯一 `id`、依赖 ID 数组 `dependsOn`、唯一 TCP `port`。计划按拓扑分波启动、逆序停止；循环、缺失依赖和端口冲突均拒绝。模板位于 `templates/delivery/platform/engineering/local.json`。

项目可显式导入 `runLocal(config, adapter)`：适配器提供异步 `isPortFree(port)`、`start(service)`、`waitReady(handle, service)`、`use(handles)` 和 `stop(handle)`。`start` 必须只返回本次创建的进程句柄；启动失败前若已创建资源，适配器负责清理。`stop` 不得按端口杀其他进程。端口检查和绑定之间仍有竞争，启动器须处理绑定失败并清理。失败时按逆序尽力清理，清理失败抛出 AggregateError。

验收输入 `modules.local.services` 为数组，每项提供 `id`、`port`、`instanceId`、`ready`、`owned`、`portAvailableBeforeStart`、`cleanupVerified`；后三类布尔值必须由实际采集得出。不要把示例数据作为验收凭证。顶层输入另含 project、stage、observedAt。

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform local --check
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input evidence/local.json
node .vibe-coding/kit/cli.mjs delivery platform demo --stage dev
```

同一依赖波次以内按 `runLocal(config, adapter, { concurrency: 4 })` 有界并发，失败后等待该批所有启动结束，再按实际取得句柄的逆序清理。示例适配器在 `templates/delivery/platform/engineering/local/adapter.mjs`：项目显式传入可信命令数组映射和 `use` 回调，例如 `createLocalAdapter({ api: ['node', 'server.mjs'] }, async handles => { /* 开发操作 */ }, { cwd: '/absolute/project' })`。它不使用 shell，只检查并探测 `127.0.0.1`，只终止自己启动的子进程；应用必须实际遵守注入的 `HOST` 和 `PORT`，且应自行管理所派生的子进程。端口可达不等同业务健康，生产项目应替换 `waitReady` 以校验实际健康端点。
