# 密钥绑定与同步

配置 `bindings` 中的 `name`、`stage`、`path`、`principal`，`maxAgeMs` 限制同步证据年龄；各环境使用独立路径及身份。观察数据 `records` 包含上述绑定字段、`status`、`sourceVersion`、`syncedVersion`、`syncedAt`、`permissions` 和可选 `expiresAt`，只提交元数据，不提交值。版本不一致、过期、权限不是只读均失败。

执行 `node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --platform secrets --check`，再用 `delivery platform validate`、`plan`、`check --stage dev --input <项目相对路径>`；`demo` 仅供演练。配置样例见 `templates/delivery/platform/security/secrets.json`。

应用集成时从 `src/platform/security/secrets.mjs` 导入 `inject`，提供同步 `read({project,stage,path,principal})` 适配器并将返回值直接交给应用；适配器必须由真实密钥系统验证身份、环境与路径，禁止记录值。模块不连接 Vault，也不实施轮换或写操作；系统需自行实现吊销与生命周期管理，并采集可信元数据供检查。

路径首段必须等于 `dev`、`stg` 或 `prod` 中当前环境，后续段只允许字母、数字、下划线和连字符；空段、点段及跨环境路径均拒绝。`syncVersion(binding, ctx, adapter)` 默认仅返回计划；实际同步必须同时传 `{apply:true, authorized:true}`，并由调用方确认授权。它调用可信适配器 `readSource(request)` 取得 `{value,version,expiresAt}`，再调用 `writeDestination({...request,value,sourceVersion,expiresAt})`，最后通过 `readDestinationMetadata(request)` 回读并核对版本和过期时间。适配器可为异步；值只在进程内传递，返回结果仅含元数据。适配器必须在服务端执行授权、环境隔离和安全写入，回读必须来自目标权威存储；失败可能已发生写入，应核对目标后再重试。不能将示例凭据或值写入配置、日志或观察文件。
