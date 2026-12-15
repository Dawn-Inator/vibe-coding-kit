# 通用工程规范索引

这里汇集可按项目风险和规模选用的设计与实践。规范是接入参考，不会因为阅读或安装 Kit 自动启用检查、部署资源或改变既有项目策略。每项的具体边界、示例与验证方式见对应页面；真实系统、凭据、适配器和验收由项目负责。

## 测试工程

[I01 TestKit](testing.md#i01) · [I02 覆盖率](testing.md#i02) · [I03 数据库测试](testing.md#i03) · [I04 Playwright](testing.md#i04) · [I05 分片](testing.md#i05) · [I06 复用](testing.md#i06) · [I07 隔离](testing.md#i07) · [I08 夹具](testing.md#i08)

## 公共运行组件

[J01 API Client](runtime.md#j01) · [J02 连接池](runtime.md#j02) · [J03 配置](runtime.md#j03) · [J04 数据库保护](runtime.md#j04) · [J05 日志](runtime.md#j05) · [J06 HTTP 契约](runtime.md#j06) · [J07 主题](runtime.md#j07) · [J08 国际化](runtime.md#j08)

## 数据安全

[K01 数据资产](data-security.md#k01) · [K02 注销](data-security.md#k02) · [K03 字段](data-security.md#k03) · [K04 限流](data-security.md#k04) · [K05 数据库授权](data-security.md#k05) · [K06 测试凭证](data-security.md#k06) · [K07 SDK 隐私](data-security.md#k07)

## 协作自动化

[L01 邮件](collaboration.md#l01) · [L02 缺陷](collaboration.md#l02) · [L03 运维](collaboration.md#l03) · [L04 换机](collaboration.md#l04) · [L05 多机](collaboration.md#l05) · [L06 真实验收](collaboration.md#l06) · [L07 沙箱](collaboration.md#l07) · [L08 资源并发](collaboration.md#l08)

## 项目如何选用

新项目可先确定源码归属、基础测试、配置和凭据的边界；小团队或轻量项目从实际需要的条目开始，保留最小可维护流程，逐步补证据和检查。已有项目先盘点当前实现，保留有效机制并选择差距较大的条目；需要跨环境、多人或正式发布时，再按风险采用对应隔离、审计和验收实践。

例如一个新 Web 项目可以先选 [测试隔离](testing.md#i07)、[API Client](runtime.md#j01) 与 [测试凭证](data-security.md#k06)，在项目配置中明确负责人与检查方式；扩大团队后再考虑 [分片](testing.md#i05)、[多机协作](collaboration.md#l05) 和 [真实验收](collaboration.md#l06)。这是选择示例，不是预设门禁或已实现能力。

优先复用 Kit 既有资料：[测试架构](../../guidance/test-architecture.md)、[测试并行](../../guidance/test-parallelism.md)、[环境与密钥](../../guidance/environment-and-secrets.md)、[交付组件](../delivery/README.md)及 [Platform](../delivery/platform/README.md)。具体工具可用性以所固定 Kit 版本和项目接线为准；文档示例、声明与演练均不等于真实验收。

本目录是这些规范内容的唯一维护源；skills 提供按任务触发的入口，`guidance/` 提供参考资料。项目仍自行决定是否采用和如何验证。
