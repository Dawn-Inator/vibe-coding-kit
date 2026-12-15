# 隔离恢复演练

配置 `targets`：每项填写唯一 `id`、`kind`（`rds` 或 `tair`）及隔离环境标识 `isolation`；`maxAgeHours` 限定回执有效期。空配置不能通过检查。

项目注入异步适配器，实现 `createIsolated(target, token)`、`restore(resource,target,token)`、`verify(resource,target,token)`、`cleanup(resource,target,token)` 和 `confirmAbsent(resource,target,token)`，显式授权后调用 `await runDrill(target, adapter, {authorized:true,drillId:'唯一演练编号',target:target.id,sourceId:target.sourceId,kind:target.kind,isolation:target.isolation})`。目标须额外提供源实例 `sourceId`；每次运行自动生成独立所有权 token。创建返回 `{id,ownerToken:token,createdForDrill:true,isolation,isProduction:false}`，ID 不得等于源或目标 ID；恢复返回 `{id}`，验证返回非空 `[{name,ok:true}]`，清理返回 `{id,deleted:true}`，清理后回读返回 `{id:资源ID,absent:true}`。适配器必须从真实资源元数据证明隔离、归属和删除，不能照搬请求声称成功。归属不明时不清理，需人工核对；创建操作若部分成功后抛错，适配器须自行处理并保留回执。不要在回执中放密钥或数据。默认计划不会创建资源。

将返回值放进 `modules.restore.receipts`，配合顶层 project、stage、observedAt 字段，执行 `delivery platform check --input <项目相对路径>`。回执应由可信适配器生成和保存；检查不会独立查询云服务。`delivery platform demo` 仅演示，不是恢复验收。

授权须逐项绑定实际目标、源实例、类型、隔离环境及演练编号；回执记录源实例，检查要求每个目标恰好一份匹配当前源的回执。
