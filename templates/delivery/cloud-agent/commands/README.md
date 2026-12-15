# 云助手固定命令接入

将三个脚本分别预注册为云助手命令并启用 `EnableParameter`。固定路径 `/opt/node26/bin/node` 和 `/opt/trusted-kit` 由主机管理员安装可信版本；`/etc/kit-cloud-agent/host.env` 是管理员维护、仅可信用户可写的主机配置，提供绝对路径 `KIT_CLOUD_AGENT_ROOT`、`KIT_HOST_LOCK_DIRECTORY`，启用机池时还需提供机池对应的 `KIT_CLOUD_AGENT_HOST_ID`。主机必须有本地服务身份用于业务资源访问。不要从请求传递这些值。

必须用 IAM 限制命令调用者为可信 broker，禁止其他身份调用或修改这三个命令、配置与检出。broker 必须在提交前使用 contract.mjs 严格验证字段；唯一的占位值是 ASCII 项目 ID、UUID、完整小写 SHA 和模块或配方 ID，不允许引号、换行等字符。云助手的模板替换发生在 shell 解析之前，若允许任意调用者绕过 broker 或放宽字段校验，单引号 heredoc 不能抵御注入，禁止启用。主机只接受固定的 operation，JSON 从标准输入进入，不接受原始命令。

部署前必须有且只有一个与项目、dev 和 SHA 匹配的有效 candidate；候选由既有 release check 产生并包含各模块 receipt。生产发布不支持。命令输出仅提供成功状态及请求 ID；需另查可信回执获取详细结果。主机不拉取代码、不切换 ref，拒绝非干净检出。单次调用失败可能需要检查外部状态后再重试。
