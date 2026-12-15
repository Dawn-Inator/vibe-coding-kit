# Cloud Agent：远程操作与一致性

Cloud Agent 是按需启用的 Delivery 组件，让本地和云端会话使用同一项目配置、操作契约和授权判断。它通过受控 HTTPS broker 和固定提供方操作工作，不要求 SSH；这不意味着云端已经部署、鉴权已经接线或任务完成。当前示例与离线检查不构成 live 验收。真实设备、初始凭证和生产审批仍需相应负责人处理；未经授权不得操作生产环境。

## 接入

在项目根目录预览并按项目授权应用：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --cloud-agent yes --check
node .vibe-coding/kit/cli.mjs delivery setup --profile standard --testing off --cloud-agent yes --confirm yes
node .vibe-coding/kit/cli.mjs delivery cloud-agent bootstrap --check
node .vibe-coding/kit/cli.mjs delivery cloud-agent parity
```

审阅 `.vibe-coding/delivery/cloud-agent.json`：仅启用组件时模板默认只允许 `host-status`；明确选择 `--executor cloud-agent` 时生成配置额外允许 `module-test`，但每次仍需 broker 独立精确授权。可配置多个模块，每次测试计划只选择一个。`setup` 使用 `--project-id` 指定项目标识，未指定时默认为 `project`；独立原始模板中的 `demo` 只是占位值，应按项目实际替换。按实际需求选择操作并保持项目和 broker 配置一致；启用操作不是授予执行权限。`bootstrap` 检查 Node 26、干净检出及客户端配置，报告云环境标志；它不安装工具、不部署服务，也不证明远端可用。云会话应在云端自举项目固定版本与必要工具，不依赖开发机在线。管理员需提供受信 HTTPS broker 地址和令牌、固定命令及运行身份；实际目标主机所需密钥须由项目配置受信的主机本地密钥获取机制，bootstrap 本身不拉取或安装密钥，不能通过请求传递或提交仓库。部署、主机脚本及接线见 [部署指南](deployment.md)。

`parity` 是只读清单：覆盖内置操作及 `.vibe-coding/delivery/cloud-parity.json` 明确列入的 npm scripts，区分 cloud、local-only 和有期限的 pending；它不是全仓自动发现、授权或真实能力验收。可加 `--query <文本>` 过滤。项目应自行核对本地与云端的工具、凭证、权限及执行结果，真实设备、初始凭证和生产审批不因清单而变成远程能力。

## 操作通道

| 操作 | 通道 | 请求字段（除 project、requestId 外） |
| --- | --- | --- |
| `host-status` | 阿里云 ECS OpenAPI | 无 |
| `host-test` | ECS 云助手固定命令 | revision、module |
| `host-build` | ECS 云助手固定命令 | revision、recipe |
| `deploy-dev` | ECS 云助手固定命令 | revision |
| `module-test` | GitHub workflow | revision、module、runner |
| `app-build` | GitHub workflow | revision、recipe、runner |

管理员负责审核各[主机命令模板](../../../templates/delivery/cloud-agent/commands/README.md)、runner、项目和主机的信任边界及最小权限；示例 `host-test` 的项目标识须与 `quality.json` 的 project 一致。GitHub 操作须先安装并审核对应 `kit-module.yml` 或 `kit-build.yml` 模板，准备可信 main、授权令牌、受信 runner 与主机锁（见 [GitHub 接线](../github.md)）；没有通用任意命令入口。项目配置和 broker allowlist 均需允许对应操作。除只读 `host-status` 外，每个请求需要 broker 端单独登记完整请求和到期时间的授权；授权绑定 operation、项目、UUID、revision 和相应参数，改动任何字段都需要重新授权。无 `deploy-prod` 操作，不把 dev 授权推断为生产授权。

## 预览、提交与回读

先在目标提交的干净 checkout 上预览。实际使用时，替换示例 UUID、SHA 和模块为真实值；SHA 必须是当前 HEAD 的完整小写 40 位提交。`plan` 只生成请求与摘要，不提交；有副作用的操作先由管理员按相同请求及到期时间完成 broker 授权，再复用同一个 request ID 提交：

```sh
node .vibe-coding/kit/cli.mjs delivery cloud-agent plan --operation host-test --request-id 123e4567-e89b-42d3-a456-426614174000 --revision <完整40位SHA> --module orders
node .vibe-coding/kit/cli.mjs delivery cloud-agent run --operation host-test --request-id 123e4567-e89b-42d3-a456-426614174000 --revision <完整40位SHA> --module orders --execute yes
node .vibe-coding/kit/cli.mjs delivery cloud-agent status --request-id 123e4567-e89b-42d3-a456-426614174000
```

`run` 需要显式 `--execute yes` 和 UUID；重复同一 ID 的相同请求返回已有记录，不同内容会冲突。`status` 查询 broker 记录；当已绑定 provider ID 且处于 submitted 或 running 时，会按该 ID 回读阿里云 `DescribeInvocationResults` 或 GitHub 对应 workflow run。GitHub 返回 204 时没有 run ID，无法由此自动绑定回读；unknown 也不会自动重发。提交成功或取得 provider ID 不代表远端任务成功，仍须独立核对实际产物与验收证据。若超时或状态不明，先核对已有请求及提供方状态，不要以新 ID 盲目重试。即使返回成功也须按项目验收规则核对证据、提交和目标环境；状态记录不授予发布许可。

状态回读依赖 provider ID 与提供方响应，返回的记录不保证无限期新鲜；按项目要求核对实际时间、目标和运行结果。启用操作不等于授权：除只读状态外须匹配未过期的完整请求 grant，详见 [部署与授权](deployment.md)。

`run` 的 `replayed` 标明本次是否读取同一请求 ID 的已有回执：`true` 表示未再次派发，`false` 表示首次提交；旧版服务端未提供该字段时为 `null`，不能推断是否新提交。它是响应信息，不写入持久回执。`stages.execution` 是执行状态投影，与请求返回成功分开；合成构建标为 `simulated`，缺少真实构建证据为 `unknown`。GitHub 返回 204 且没有 run ID 时，状态保持 `submitted`，查询返回 `fresh: false` 和 `refreshError: provider-id-unavailable`，需通过独立可信渠道核对，不能自动重发或当作执行完成。
