# Cloud Agent 可信服务部署

broker 是独立 Linux 云端服务，使用固定、受管理员控制的 Kit 和 Node 26，不依赖开发机在线。部署模板位于 `templates/delivery/cloud-agent/deploy/`，先由管理员审阅并按环境替换示例路径、域名和资源标识。不要把凭证、实际配置或状态目录提交到仓库，也不要把示例当作已授权或已验收的部署。

## 服务和网络

1. 将可信 Kit 放在云端只读的 `/opt/trusted-kit`，Node 26 放在 `/opt/node26/bin/node`，或同步修改 service 和 hook 中的绝对路径。为 `kit-cloud-agent` 创建专用系统账户。复制 service 到 systemd 系统单元目录，并确保 Kit 路径及其父目录不能被该账户或项目 checkout 篡改。
2. 将 `config.example.json` 复制到 `/etc/kit-cloud-agent/config.json`，配置真实项目和资源；这是外部可信配置，不放 checkout。文件必须为普通文件、不可是符号链接，且不能对 group 或 other 可写；建议 root 拥有、专用组只读、权限 `0640`。`region`、`instanceId`、`commands` 是占位符，须替换；commands 是预先审核的阿里云助手命令 ID，不是 shell 命令。只读 `host-status` 也需要有效的 region 和 instanceId。
3. 安全配置 `/etc/kit-cloud-agent/broker.env`，仅服务账户可读取。参考 `env.example`；`KIT_CLOUD_AGENT_CONFIG` 指向上述配置，`KIT_CLOUD_AGENT_STATE=/var/lib/kit-cloud-agent`，systemd 的 `StateDirectory` 负责创建该目录。token 选择至少 32 个 ASCII 字符，建议使用符合客户端格式的随机字母数字及 `._~+/-`，并通过可信密钥管理注入。GitHub token 和阿里云 AK / STS 字段按所选 provider 注入；不用的字段可留空。不要在日志、命令行或仓库中暴露值。
4. 配置 Caddy 的实际域名、DNS 与可信 HTTPS 证书，代理至本机 `127.0.0.1:8787`。broker 默认只监听这个地址及端口（可用 `KIT_CLOUD_AGENT_PORT` 覆盖，同步更改反代）；禁止直接对公网暴露后端端口。限制访问来源，保护 TLS 私钥及反代配置。确认 Caddy 和服务均运行后，再从云端会话验证证书与连通性。

状态目录为 broker 的持久化记录与互斥锁，必须仅由服务账户访问（`0700`），不得放临时目录或由多台机器共享同一文件系统来绕过单进程约束。正常关闭会释放 `.broker.lock`；异常退出可能留下锁；先确认没有存活 broker、检查并核对所有未完成操作与外部状态，再由管理员处理锁，不能盲目重试。

## 会话与授权

会话侧从可信密钥源设置 `KIT_CLOUD_AGENT_URL=https://<broker域名>` 和与服务一致的 `KIT_CLOUD_AGENT_TOKEN`，为项目准备 `.vibe-coding/delivery/cloud-agent.json`。在云端 Codex 或 Claude 会话中可手动运行：

```sh
/opt/node26/bin/node /opt/trusted-kit/cli.mjs delivery cloud-agent bootstrap --project-root /absolute/path/to/checkout
```

可选 hook `session-bootstrap.example.sh` 通过环境管理器注入 `KIT_PROJECT_ROOT` 后接入会话启动。hook 只执行 bootstrap 自检，不修改 checkout、不触发远端操作；固定路径必须由可信管理员安装和维护，不从仓库中选择可执行文件。bootstrap 检查 Node、checkout 和客户端配置，不证明云端服务可达、远端权限正确或部署成功。

服务端示例仅启用 `host-status`，`grants` 为空。读状态所需云权限也应限定到目标资源；其余动作需管理员同时启用操作、配置最小权限 provider，并对具体请求和到期时间设置独立 grant。固定命令自身必须限制修订、参数、环境及权限；授权回调或凭证存在不代表批准生产部署。敏感资源与生产操作遵循项目的额外授权规则。`grants` 在提交请求时从受信配置运行时重读；其他配置变更须重启服务。按受控运维流程核对结果；疑似超时或未知状态应先查询和核对，不重复提交。


## 精确授权示例

管理员在服务端受信配置中将完整请求加入 `grants`，同时将 `host-test` 加入 `operations` 并接好该固定命令。以下只是格式示例，运行时需替换为同一 `plan` 输出的完整请求及未来有效期；`expiresAt` 必须为 UTC 且带三位毫秒：

```json
{
  "request": {
    "version": 1,
    "project": "demo",
    "operation": "host-test",
    "requestId": "123e4567-e89b-42d3-a456-426614174000",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "module": "orders"
  },
  "expiresAt": "2030-01-01T00:00:00.000Z"
}
```

`demo`、SHA 和 UUID 均为占位值；项目名称须与请求及目标 `quality.json` 的 project 一致。授权匹配整个请求，其他字段变更要重新授权。`grants` 外的配置更改必须重启；重读授权不会将其他配置热更新。参见 [host-test、host-build、deploy-dev 命令模板](../../../templates/delivery/cloud-agent/commands/README.md)，管理员须提供受控检出、固定命令、主机本地密钥获取和实际任务适配；bootstrap 自检不执行这些步骤。

GitHub 两个通道分别依赖已安装并审阅的 `kit-module.yml`、`kit-build.yml`，受信 main、自托管 runner、主机锁、允许列表及有权 dispatch 和读回的凭据；详见 [GitHub 接线](../github.md)。`status` 在有 provider ID 时回读绑定的云助手调用或 GitHub run；GitHub 返回 204 时没有 run ID，需另行核对。未知结果不要自动重发，先核对提供方与实际产物；回读结果本身不替代项目验收。

每次状态查询及提供方回读都只是当时的观察，未能绑定或刷新时不得推断当前健康或成功。身份、授权与结果证据分别审阅；固定配置、项目选择和运行状态的关系见 [目录与配置来源](../../kit-layout.md#配置来源与派生)。
