# 运维与观测

运维组件把项目自己的运行约定写成可检查的声明。六个模块可以分别启用：

```text
项目服务与云资源 → 项目采集或人工观察 → 同环境、带时间的证据
                                           │
项目配置 → validate → plan → check ─────────┤
                                           ▼
                                  模块结论与待核查事项
可选：阿里云 CMS 只读采集 → 监控样本 ──────┘
```

| 模块标识 | 职责 | 边界 |
| --- | --- | --- |
| `monitoring` | 声明资源指标、维度、阈值和时效，检查监控样本 | 指标与阈值是项目决策；计划不创建规则 |
| `logging` | 声明和检查日志采集及关联要求 | 检查提供的证据，不代替实际日志查询 |
| `tracing` | 声明和检查链路关联及覆盖 | 声明不代表真实链路已采集 |
| `alerting` | 声明和检查告警规则与通知链路 | 不自动发送告警或完成通知演练 |
| `operations` | 根据心跳、探测、通知送达及授权审计证据给出建议 | 不执行主机或数据写操作 |
| `cost-governance` | 检查预算、测试与构建主机闲置和租约观察 | 闲置建议不是停止机器的授权，也不调用计费 API |

这六项互不替代。离线检查只判断输入是否满足声明，不能证明云资源存在、信号持续摄入、通知送达或服务真实健康。项目应分别指定信号权威来源、环境边界、责任人、保留期、成本和审批方式。设计借鉴结构化日志、请求关联、敏感信息控制和来源标记等通用原则，不复制其他项目的具体资源、身份或历史配置。

## 接入与选择

在已安装 Kit 的项目根目录先预览，核对分支方案、已启用组件和文件冲突：

```sh
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile standard --testing off --ops all --check
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile standard --testing off --ops monitoring,logging --check
node .vibe-coding/kit/cli.mjs delivery setup --project-root . --profile standard --testing off --ops none --check
```

`all` 选择六项，`none` 不选，逗号列表选择指定模块。检查预览后使用相同选项去掉 `--check`，并按向导确认；非交互执行可显式传 `--confirm yes`。选择只生成项目配置，不开通服务或启动采集。对已启用的项目，使用 `--ops none` 预览并应用后停用运维组件，已保存的项目配置文件包括自定义内容会保留；不会清理云资源。以后重新启用时仍须审阅保留文件和冲突提示，勿通过覆盖丢弃项目修改。具体使用范围见[引导](onboarding.md)与[安装和恢复](install.md)。

项目配置位于 `.vibe-coding/delivery/ops.json`。修改项目标识、环境及所选模块的实际绑定。监控默认的 `region` 和 `rules` 为空；这是未绑定状态，`validate` 可通过，`plan` 会标记 `unbound`，但当前环境没有规则时 `collect` 和 `check` 会失败，不能视作健康。接入时每条规则必须明确 `stage`，并填写区域与非空维度。日志的 `streams` 和链路的 `services` 默认也是空列表，需要按实际服务配置，否则检查会报告未配置。核对地区、指标名称、统计方式、维度、单位、时间窗口、阈值、日志与链路字段、告警路由和预算等；占位值与示例阈值不能直接视作生产配置。只声明真实存在且属于相应环境的资源。敏感凭证不要写入配置、证据文件或命令参数。

以下是只选 `monitoring` 的完整最小配置结构示例，保存为 `.vibe-coding/delivery/ops.json`。地区、实例、指标、维度、周期和阈值均为演示值；项目必须根据实际资源和 CloudMonitor 指标定义替换并核对：

```json
{
  "version": 1,
  "project": "example",
  "stages": ["dev"],
  "maxAgeMs": 300000,
  "modules": {
    "monitoring": {
      "enabled": true,
      "region": "example-region",
      "maxAgeMs": 300000,
      "rules": [
        {
          "id": "host-cpu",
          "stage": "dev",
          "kind": "ecs",
          "namespace": "acs_ecs_dashboard",
          "metric": "CPUUtilization",
          "statistic": "Average",
          "operator": "gte",
          "threshold": 80,
          "dimensions": { "instanceId": "example-host" },
          "period": 60
        }
      ]
    }
  }
}
```

## 验证、计划和证据检查

```sh
node .vibe-coding/kit/cli.mjs delivery ops validate --project-root .
node .vibe-coding/kit/cli.mjs delivery ops plan --project-root . --stage dev
node .vibe-coding/kit/cli.mjs delivery ops check --project-root . --stage dev --input evidence/ops-dev.json
```

`validate` 检查声明，`plan` 输出本环境计划，`check` 根据项目提供的观察值评估所有已选模块。证据文件必须是项目内的相对路径 JSON，不接受绝对路径、越界和符号链接。证据顶层包含 `project`、`stage`、`observedAt` 和按模块名组织的 `modules`；时间使用 Unix 毫秒，项目、环境或时间不匹配、证据过期以及缺少所选模块时均应处理为不可用。默认总证据有效期为 5 分钟，项目可按配置调整；各模块还可能有自己的时效要求。检查结果中的 `findings` 应与实际来源一起复核，不要把无数据解释为健康。

各模块输入的核心字段如下；完整字段和合成数据可参照 `templates/delivery/ops/example.mjs`。时间均为 Unix 毫秒：

| 模块 | `modules` 中的观察值 | 检查范围 |
| --- | --- | --- |
| `monitoring` | `samples`：`ruleId`、`timestamp`、`value` | 当前环境规则各有且仅有一个新鲜数值，按声明的比较符与阈值判断 |
| `logging` | `streams`：标识、`observedAt`、`collectorPresent`、`lastHeartbeatAt`、`eventCount`、`windowMs`、`retentionDays`、`redactionEnabled` | 检查采集器心跳、预期日志、保留期和脱敏声明；流可声明 `expectEvents: false` |
| `tracing` | `services`：标识、`observedAt`、`windowMs`、`connected`、请求总数、链路数、错误数、`p95LatencyMs` | 检查样本量、覆盖率、错误率和延迟阈值 |
| `operations` | `heartbeat`、`delivery`、`probe` 的 `at`/`status`，及 `actions` 授权审计数组 | 给出缺失、过期、失败和授权绑定异常等建议 |
| `cost-governance` | `spend` 的金额、币种、观察时间，及 `hosts` 的角色、状态、租约和闲置观察 | 检查预算和已声明测试/构建机的闲置情况；没有预算也会提示 |
| `alerting` | 同项目、同环境的上次告警 `state`；可另提供外部 `results` 或 `findings` | 汇总其他模块或外部观察，计算去重、升级和恢复通知计划，不在 `check` 中发送 |

单独选择 `--ops alerting` 时，没有其他已选模块提供检查结果，必须在 `modules.alerting.results` 或 `modules.alerting.findings` 中提供项目从外部取得的证据；空对象不能表示健康。比如，以下为字段结构示例，`observedAt` 必须替换成采集时的当前 Unix 毫秒，`example` 和 `external-monitor` 必须与项目及实际来源一致：

```json
{
  "project": "example",
  "stage": "dev",
  "observedAt": 1735689600000,
  "modules": {
    "alerting": {
      "results": {
        "external-monitor": { "ok": true, "findings": [] }
      }
    }
  }
}
```

异常可用 `results` 中的 `ok: false` 和 `findings` 数组，或在 `modules.alerting.findings` 中提供带 `module`、`code` 和可选 `severity` 的异常项。外部模块不能与同次其他模块结果同名，否则会拒绝重复证据。恢复需要同一来源提供 `ok: true` 的新鲜结果以及同项目、同环境的上次 `state`；仅提供空的异常列表、缺失来源或来源仍失败都不能证明恢复。证据时间、来源可信度和完整性由项目负责。

告警模块提供独立的可选飞书发送函数，但默认关闭；启用配置或得到通知计划不等于已经发送。项目若单独接入发送能力，需自行指定可信目标并核对送达；状态只有在所需通知得到确认后才应提交。采集延迟或数据缺失不能作为恢复证据。

仓库提供 `templates/delivery/ops/` 的离线合成演练。在安装了 Kit 的项目中可手动运行：

```sh
node .vibe-coding/kit/templates/delivery/ops/example.mjs
```

它在系统临时目录创建并清理一次性项目，输出正常、异常和模拟恢复三组观察的结果。恢复场景仅模拟先前通知已确认，不会发送通知；三组数据都不连接云，不代表真实环境验证。上线前仍应提供项目自己的信号来源和样本，验证环境隔离、缺失及过期数据、告警恢复与通知送达。

## 可选的 CMS 只读采集

在明确配置了监控区域、规则、资源维度并准备好项目授权的阿里云 CLI 身份后，才运行：

```sh
node .vibe-coding/kit/cli.mjs delivery ops collect --project-root . --stage dev --execute yes
```

采集前也可用相同命令加 `--check` 预览，预览不会采集。该入口只读取配置的当前环境 CloudMonitor 指标，使用 CMS `DescribeMetricList`；它需要启用并配置 `monitoring` 模块。它不会创建告警规则、变更资源或发送通知；CLI、身份和网络由项目自行准备。返回的是监控样本证据，并非六个模块的完整输入；若同时选择其他模块，结果会报告缺少对应证据。其他模块需要项目从各自受信来源另行取得同项目、同环境、时间新鲜的证据，并将它们放到同一证据 JSON 的 `modules` 相应键下；保持采集返回的 `monitoring` 样本，核对顶层 `project`、`stage`、`observedAt` 与各模块自己的时间和查询窗口，再以 `check --input` 检查。只有监控被选择时，可单独使用监控样本；`--ops all` 时不可把仅有监控的采集结果当成完整检查。权限不足、API 错误或无数据应视为采集失败或缺失，不得推断健康。观察值和资源维度可能仍然敏感，保存、传递和复用输出前由项目进行脱敏与访问控制。

## 运行与安全边界

记录稳定的请求或链路关联标识，限制身份和环境访问，按项目规则脱敏日志、错误与观测证据；不要把 token、密钥、请求体、用户或设备标识等直接放入通用证据。输出过滤不是完整的数据脱敏保证。成本治理、告警和运行建议都需要结合最新读回、租约和项目授权做独立决策。停机、部署、修改监控规则、主动通知和数据操作均不由这些检查隐式授权。


项目需要周期检查时，可审阅[systemd 运维检查模板](../../templates/delivery/ops/README.md)。它由项目在受控主机自行配置和启用，只读取另行采集并原子写入的证据文件；定时器不采集数据、不发送消息，也不证明检查已成功。部署前须分别审查服务身份、路径、访问权限、证据时效和主机变更授权。
