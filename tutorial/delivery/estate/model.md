# 统一环境模型

`createEstate(config, machines)` 根据 onboarding 的 profile 生成纯 JSON 模型，不访问机器或云。测试机清单 `machines` 不表示生产主机，因此不会被转换为部署主机；请依据真实容量编辑模型。支持 rapid、single、dual、standard、custom；仅 standard 可设置 `scale: true`。默认地址、域名和主机均为示例，需要替换后再接入实际部署。

模型的顶层字段为 `version`、`project`、`tier`、`stages`、`monitoring`。每个阶段包含 `id`、网络 `cidr`、分区 `zones`、主机 `hosts`、服务 `services`、`domain`、`egress`、数据配置 `data` 和分钟单位的 `rpoMinutes`、`rtoMinutes`。服务资源值按每个部署主机计，`hosts` 列明实例所在主机。所有字段均必填，禁止额外字段。

示例：

```js
import { createEstate, validateEstate } from './src/estate/model.mjs';
const model = createEstate({ profile: 'standard', scale: true });
const errors = validateEstate(model);
if (errors.length) throw new Error(errors.join('\n'));
```

rapid 默认单区、共享数据及 SNAT；standard 默认按阶段隔离网段；scale 的生产环境示例为双区部署、独立数据服务和更短恢复目标。这些是声明而非部署凭证，也不代表资源已经存在。校验检查网段包含与重叠、主机与分区引用、服务端口冲突、CPU 和内存总量；scale 生产环境的每项服务必须跨至少两个分区。实际部署还须由接入方核对云资源、容量和恢复能力。

如提供 `ops` 数组，`monitoring` 仅在数组包含 `monitoring` 时启用；未提供时使用 tier 默认值。CIDR 必须是 RFC 1918 私网内的规范网络地址，前缀范围为 /16 至 /28。阶段域名不能重复，生成的内部 DNS 和候选池名称也必须有效且不冲突。rapid 必须包含 dev 和 prod，scale 必须包含 dev、stg 和 prod。
