# ECS 生命周期

配置 `instances` 的实例 ID、地域和既有资源池 ID，`idleMs` 是最短空闲毫秒数。观察输入 `instances` 包含同样的标识、`state`、`leaseKnown` 和 `activeLeases`。无配置或观察数据不能通过检查。

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform lifecycle --check
node .vibe-coding/kit/cli.mjs delivery platform plan --stage dev
node .vibe-coding/kit/cli.mjs delivery platform check --stage dev --input observation.json
```

模板见 `templates/delivery/platform/infrastructure/lifecycle.json`。调用导出的 `execute(config, request, adapter, ctx)` 默认为预览。实际执行需 `execute: true` 、与上下文一致的 `project` / `stage`，以及适配器的 `authorize` 回调明确返回 true。适配器需实现 `getInstance`、`start`、`stop`、`waitForState`；停止还需 `withPoolLock` 和 `getLeaseSnapshot`，锁必须阻止新租约直到回调结束，快照必须权威且 30 秒内更新。适配器负责阿里云鉴权、超时和池锁，调用方注入，勿将凭据写入配置。状态回读失败会报错，应人工核对云端状态。

`createAliyunEcsAdapter({ execFile, authorize, withPoolLock, getLeaseSnapshot, waitAttempts, wait })` 提供阿里云 CLI 适配器；注入 Node `child_process.execFile`（测试可注入模拟函数），调用固定 ECS DescribeInstances / StartInstance / StopInstance，使用参数数组且校验标识。注入的 `wait` 应提供有界轮询间隔；CLI 登录和权限由使用者配置。池锁和租约读取必须接入实际资源池，不能用示例替代。

执行时在锁内读取租约之后使用适配器 `clock()`（默认 `Date.now`）判断快照新鲜度与空闲时长；测试可注入假时钟。ECS 状态回读默认最多 10 次、每次间隔一秒，可注入 `wait` 与 1–60 次的 `waitAttempts`。
