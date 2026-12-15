# Machine pool

The default without `.vibe-coding/delivery/pool.json` is an in-process local allocator with one to four slots, bounded by available CPUs. It starts no machines, contacts no network services, and reads no cloud credentials. To choose a layout, copy one of `templates/delivery/pool/shared.json`, `dedicated.json`, `mixed.json`, or `exclusive.json` into `.vibe-coding/delivery/pool.json` and adjust it. Each sample binds the `demo` project and its `orders`, `stock`, and `client` modules. Dedicated bindings can be edited by changing the host's `modules` and `projects` lists. Mixed routes requests with `isolated-postgres` to the declared database host; the example is only a capacity declaration, not a database installation.

```sh
node cli.mjs delivery pool plan --project-root .
node cli.mjs delivery pool status --project-root .
node cli.mjs delivery pool start --host runner-one --cost 5 --check --project-root .
node cli.mjs delivery pool start --host runner-one --cost 5 --approve start --project-root .
node cli.mjs delivery pool stop --host runner-one --cost 0 --approve stop --project-root .
```

`plan` is read-only. `status` reports only the process running the command; it is not a cross-process lease registry. `refresh` requires a remote host with an operator-supplied `lifecycle.health` adapter and trusted state directory; it does not need start/stop permissions or a cost budget. The optional start and stop commands require the full lifecycle adapter and a cost estimate no greater than `maxCost`. The estimate and budget use the operator's chosen consistent unit. `--check` previews without executing adapters. Start and stop each require their own explicit approval. Nothing starts automatically when work is queued.

## Configuration

The schema is `schemas/delivery-pool.schema.json`. IDs and capabilities use lowercase ASCII letters, digits and hyphens, beginning with a letter and at most 63 characters. Each host declares `environment` (`local` or `remote`), `capabilities`, `slots`, resource capacities (`cpu`, `memoryMb`, `db`, `diskMb`), and allowed `projects` and `modules` (arrays of IDs or `*`). Requirements and resource quantities must fit the host. Unspecified task resources default to one CPU and zero of the other resources. Remote hosts shared across multiple projects or with `*` require `allowCrossProject: true`; the operator must also enforce actual identity, cache, filesystem, and trust-domain isolation outside this scheduler.

Remote placement requires fresh ready health and lease evidence. New generated pool configuration does not embed it: use the protected runtime state directory and refresh described below. Legacy inline `health` is used only when no state directory is configured. Stale, future, non-ready, missing or expired evidence is ineligible. A trusted operator must refresh this evidence; this module does not monitor hosts or renew distributed leases. An expired queued request is rejected. The placement evidence is not a substitute for the coordinator's durable worker lease.

For refresh alone, `lifecycle` may contain only `health`. Start and stop require `maxCost` and all four command arrays `start`, `stop`, `health`, and `leases`. Each runs directly without a shell, with the host ID appended as its last argument. Adapters must return JSON on stdout within 30 seconds: health returns host ID, ready or stopped status, checkedAt, ttlMs and leaseUntil as detailed below; leases returns `{"active":0}` only when it can verify all distributed leases; start returns `{"ok":true}`; stop returns `{"ok":true,"leaseSafe":true}` only after atomically excluding new leases and verifying no active leases as part of stopping. Adapters must fail closed if this cannot be guaranteed. The controller checks leases and health before execution and health after it; a failure or ambiguous readback is an error requiring operator investigation. Adapter execution is trusted operator code, and these checks cannot themselves guarantee atomicity across processes.

## Scheduling API

`createPool(root, {pool})` returns `schedule(request, execute, onWait)` and `status()`. The request contains `project`, `module`, `task`, `runId`, `requires`, optional `resources`, optional `exclusiveResource`, and optional `signal`. A named exclusive resource prevents other tasks using that same name from running concurrently in the same process and project root, across modules; unrelated resource names remain independent. Wildcards and `global` are rejected. `execute(host)` runs once capacity is reserved, and its result or error is returned. Queued abort rejects promptly; once started, cancellation is cooperative through the caller's signal and the reservation remains until `execute` settles. The optional wait callback reports capacity and occupants; observer errors do not affect the work. The allocator rotates among project/module queues and skips queues that cannot fit. Without the opt-in host budget, capacity accounting is in-process; even with it, the budget is host-local and is not OS resource enforcement. For multiple runner identities on the same machine, set the same `physicalHost`, `physicalSlots`, and `physicalResources` on each; conflicting budgets are rejected and their aggregate usage is limited. Across processes the in-memory limits alone do not coordinate; the opt-in host budget coordinates participating processes on one host. Use durable coordinator leases and real worker isolation for multi-host operation.

`eligibleHosts(root, {pool, project, module, requires, resources})` is the synchronous placement matcher for a coordinator. It returns hosts matching bindings, capabilities, resource capacity, and current health/lease evidence, but does not reserve slots. The local scheduler executes only `environment: local` entries; remote matches must be claimed and executed by a remote worker, never by a local callback. The `pool` option may be `shared`, `dedicated`, `mixed`, or `exclusive` only when it matches the installed mode; `local` selects the fallback local allocator. The layout changes placement, not module requirements or acceptance rules. No claim of equivalent outcomes or real cloud operation is made until independently tested.

For trusted worker integrations only, `createPool(root, {pool, assignedHost: {id}})` resolves the ID from the installed configuration on every placement and may execute on that assigned remote host. Supplied host properties never override configuration. Missing configuration, missing host, stale health or lease evidence, wrong binding, capability or capacity reject the request. This API does not authenticate a worker identity or replace the coordinator lease; its caller must establish both. With `assignedHost`, `pool: "local"` means execute on the assigned worker, not the fallback local host.

The optional `src/parallel/index.mjs` API validates task dependencies with `validateTasks(items)` and runs them with `runTasks(items, execute, {signal, limit, onResult})`. Independent tasks can run concurrently; dependencies need a reason, and exclusive tasks also need a named `exclusiveResource` and reason. Failed dependencies block only descendants. Results stay in declaration order, and `onResult` is awaited once per item. These DAG locks are local to a single invocation; use the pool resource lock for concurrent module invocations in one process. Neither is a distributed lock.

### Opt-in host leases and exclusive mode

Set `KIT_HOST_LOCK_DIRECTORY` to the same trusted local lock directory for all cooperating processes on a physical machine to acquire a host budget for each scheduled Quality or Coordinator task. The lease uses one slot and the task's declared CPU, memory, DB and disk resources; capacity configuration and all participants must use the same host lease backend. Without the variable, legacy in-process scheduling remains unchanged. Named exclusive resources are coordinated across participating processes through the same host budget. This is not a distributed lease across machines.

Pool mode `exclusive` permits multiple modules to share hosts over time but limits each physical host to one active task at a time in the process and requests an exclusive host lease when configured. Each configured host's effective task slots become one. Resource capacities, matching and remote worker requirements still apply. In-process accounting and opt-in leases are coordination, not operating-system isolation.

共享主机须由管理员统一配置项目身份与允许列表、物理主机容量和锁目录；调度声明不能代替操作系统隔离。`--project-id` 会用于生成项目绑定，既有项目配置须审阅并保持一致。远程健康与租约证据有时效，过期不可视为在线或可调度。

### 远程运行态

配置绝对路径 `KIT_POOL_STATE_DIRECTORY` 指向管理员预先创建、仅受信执行用户可写的本地目录；该目录与其中状态不入库。配置后，远程主机的内联 `health` 不再作为调度依据；新配置可以省略该字段。`delivery pool refresh --host <id> --check` 只预览，去掉 `--check` 才调用既有 `lifecycle.health` 适配器并原子写入状态。适配器应返回 `{"hostId":"runner-one","status":"ready","checkedAt":毫秒,"ttlMs":毫秒,"leaseUntil":毫秒,"limits":{"slots":1,"resources":{"cpu":1,"memoryMb":1024,"db":0,"diskMb":100}}}`；`limits` 可省略，提供时只允许缩小声明容量。停止状态仍须提供时效字段。主机 ID、静态配置绑定、心跳时效与租约都会检查；缺失、过期、身份不符、刷新中、异常或超出容量均不可调度。操作失败会清除旧的可用状态；崩溃残留的刷新锁需管理员确认并恢复，绝不按时间猜测安全。开始和停止的真实执行也先使旧状态失效，成功后以同一格式回读更新。

不设置目录时保留旧版内联健康兼容；上线前应迁移到受保护目录，规划和 doctor 不运行适配器。设置 `KIT_HOST_QUEUE_TIMEOUT_MS` 可限制共享主机预算等待（1 至 3600000 毫秒），未设置默认 600000 毫秒（10 分钟）；任务取消信号会传入预算协议。运行态只是调度证据，不取代协调器租约、适配器可信性或系统资源隔离。

只读采集不需要 start、stop 或 leases 权限。配置示例（将命令替换为操作员维护的适配器）：

```json
{"lifecycle":{"health":["/opt/project/bin/read-host-health"]}}
```

适配器最后一个参数为主机 ID，输出上一节的健康 JSON。只有执行 start/stop 才要求完整的四个适配器和 `maxCost`。`pool status` 对每个远程主机显示经验证的 `ready`、`stopped`、`stale` 或 `unknown`，并标注 `runtime`/`inline` 来源；仅新鲜证据展示有效容量，不显示适配器原文。任务占用和等待仍只是当前进程视图。
