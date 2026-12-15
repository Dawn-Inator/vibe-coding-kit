# Estate 环境规划

Estate 按 rapid、standard、scale 提供离线环境模型、网络、运行时和韧性规划。`scale` 沿用 standard 分支和 dev、stg、prod，生产规划跨可用区；引导配置记录为 `profile: standard`、`scale: true`，且必须启用 topology。测试默认关闭；仅选中 Ops `monitoring` 时规划对应监控。规模和隔离可能增加资源及运维成本，由项目评估。

- [模型与三档](model.md)
- [网络规划](network.md)
- [运行时规划](runtime.md)
- [韧性与证据](resilience.md)
- [命令与配置路径](cli.md)
- [安装配置一致性](consistency.md)
- [迁移切换与回滚](cutover.md)

在项目根目录先以 `delivery setup --profile scale --testing off --check` 预览，再按已有授权应用；完整 rapid → standard → scale 示例见[首次引导](../onboarding.md#从-rapid-到-standard-再到-scale)。项目自有的受管理配置发生冲突时，保留现有文件并审阅差异；可通过 `delivery estate plan --config <项目相对路径>` 评估另一模型，`check` 仍会检查其与已安装配置的一致性。切换前须制定迁移、验证和回滚方案。

`setup` 依照选择生成唯一权威视图 `network/topology.json`；`aliyun.json` 与 `fleet.json` 为虚拟别名，并非三份独立配置。原始网络模板只是通用起点。声明和计划不会创建云资源、执行部署或证明运行状态；真实接线、隔离、监控、成本和获授权的云端验收由项目负责。模型摘要与检查结果也不能代替真实证据。

## 多服务 scale 示例

[示例模型](../../../templates/delivery/estate/scale.example.json) 为 dev、stg 使用共享机器和数据资源，prod 使用两个可用区：公开的 api 与私有 worker 分别部署在独立机器，且每个服务跨区；每台主机留有 CPU 与内存余量。域名、地址、身份和资源都只是占位规划，需按实际项目审阅。默认计划只预览，不安装、发送、创建资源或部署。查看 [bootstrap 接入说明](bootstrap.md)，替换镜像、私网绑定及身份引用后，由项目按授权实施。

从消费项目根目录将示例复制到项目自有路径，生成只读计划并检查：

```sh
mkdir -p examples
cp .vibe-coding/kit/templates/delivery/estate/scale.example.json examples/estate-scale.json
node .vibe-coding/kit/cli.mjs delivery estate plan --config examples/estate-scale.json > estate-plan.json
node .vibe-coding/kit/cli.mjs delivery estate check --config examples/estate-scale.json
```

若项目已通过 setup 接入，引导配置应选择 `--profile scale --ops monitoring`，使 `monitoring: true` 与所选 Ops 一致；先用 `--check` 预览，再根据结果应用，保留其他已选择的模块。检查同时核对其余已安装配置，选择 monitoring 本身不能保证通过。独立模型在未安装引导配置时不做此对照；监控计划不是实际告警。若选择关闭监控，应将示例模型 `monitoring` 改为 `false` 并使引导选择一致。

以下从完整计划提取 prod 的文本与 JSON 片段；这些文件仍是含占位符的预览，部署前须独立审核、绑定和验证：

```sh
jq -r '.network.stages[] | select(.stage == "prod") | .caddyfile' estate-plan.json > Caddyfile.preview
jq '.runtime.stages[] | select(.stage == "prod") | .hosts[] | select(.host == "api-a") | .compose' estate-plan.json > compose.preview.json
jq '.network.terraformVariables.environments.prod.extra_subnets' estate-plan.json > extra-subnets.preview.json
jq '.resilience.stages[] | select(.stage == "prod") | .alerts' estate-plan.json > cloudmonitor.preview.json
```

这些片段不提供凭据、真实域名或生产准入。项目须验证实际 DNS、TLS、资源容量、监控接线和回滚能力，并防止模板占位值进入真实部署。

生成物签名和可信验证边界见 [签名说明](signatures.md)。
