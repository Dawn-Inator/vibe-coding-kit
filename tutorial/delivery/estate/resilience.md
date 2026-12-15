# 韧性规划与验收

`resiliencePlan(model)` 依据已验证的 estate 模型输出各环境的副本和可用区、主机资源分配、RPO/RTO 目标、隔离恢复、替换、蓝绿与金丝雀发布步骤、事故响应流程。开启 `monitoring` 才输出 CloudMonitor 告警模板；阈值是起点，须由运维结合实际指标和通知渠道配置。计划不创建资源、不保证故障后容量，也不等同验收。

`delivery estate verify --input <项目相对 JSON 路径>` 读取证据。顶层含 `project`、由 CLI 绑定当前模型文件内容的 SHA-256 `digest` 和 `stages` 数组。每个配置的环境恰好一项：

```json
{"project":"project","digest":"<当前模型文件 SHA-256>","stages":[{"stage":"dev","observedAt":1700000000000,"dnsTls":[{"hostname":"api.dev.example.invalid","observedAt":1700000000000,"addresses":["192.0.2.1"],"tlsHostname":"api.dev.example.invalid","tlsValid":true,"tlsExpiresAt":1700100000000}],"health":[{"service":"api","host":"api-a","port":8080,"healthy":true,"observedAt":1700000000000}],"recovery":{"stage":"dev","observedAt":1700000000000,"drillId":"drill-1","isolated":true,"cleanupConfirmed":true,"rpoMinutes":30,"rtoMinutes":90,"data":{"db":"shared","cache":"shared","queue":"shared"}}}]}
```

时间均为 Unix 毫秒；所有环境、DNS/TLS、每个服务部署主机和恢复记录均须在过去 24 小时内且不得晚于验收时间。每个公开服务的 `dnsTls` 须包含唯一记录，hostname 为 `<service.id>.<stage.domain>`，提供 DNS 地址、匹配该 hostname 的有效 TLS 及未过期证书；纯私有环境不要求公开探测；每个部署位置须有匹配服务、主机、端口的健康记录。恢复记录须匹配环境及数据部署类型，包含隔离演练与清理确认，实测 RPO/RTO 不得超过模型目标。输入由可信采集器提供，字段本身不证明真实云状态；生产验收应保留独立原始证据。示例时间需更新，且应覆盖模型全部环境。CLI 核验项目和摘要；`verifyResilience` 本身不计算摘要。
