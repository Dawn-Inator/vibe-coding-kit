# 环境配置一致性

`delivery estate check` 对照 onboarding、机器清单、ops 和网络拓扑检查环境与组件。`estate plan` 和 `render` 的 placement 是从 estate 模型计算的服务、端口、主机和分区视图，不写回拓扑文件。机器计划是执行机参考清单，不代表已发现或部署资源。

新接入以 `network/topology.json` 为唯一网络清单；历史 `fleet.json`、`aliyun.json` 若存在仍检查其内容与拓扑的一致性，缺失则不要求重新生成。机器的身份、槽位和模块与 onboarding、拓扑的引用不一致会报错。该检查是声明之间的静态一致性，实际环境仍需独立核验。
