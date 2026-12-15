# 网络拓扑

新项目的网络清单保存在 `.vibe-coding/delivery/network/topology.json`。`delivery topology check|plan|render|policy` 使用此清单生成离线审阅结果，不创建资源。服务实际规划位置可查看 `delivery estate plan` 的 placement。

旧命令显式指定 `network/fleet.json` 或 `network/aliyun.json` 时，若文件不存在，会虚拟读取 `topology.json`；文件存在时仍读取并校验原文件。直接初始化的原始模板保留供手动使用。

引导选择、组件配置和实际网络各自有不同责任边界，参见 [配置来源](../kit-layout.md#配置来源与派生)；离线视图不能证明实时可达。

拓扑为静态声明，远程主机健康由独立状态目录和可信采集刷新，不内嵌在新生成机池配置中；见 [机池](pool.md)。
