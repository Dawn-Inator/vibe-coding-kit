# Platform 接入模板

本目录按 `infrastructure`、`security`、`publishing`、`engineering` 分组，每个模块的 JSON 或同名目录是可审阅的接入起点；对应字段、示例和命令见 [Platform 模块指南](../../../tutorial/delivery/platform/README.md)。按需选择模块，参考模板填入项目自己的配置并接入真实系统；不要把整个模板目录复制为运行时，也不要在 Kit submodule 内修改项目配置。

先用 `delivery setup --platform <领域或模块ID> --check` 预览，再应用选择，审阅项目的 `.vibe-coding/delivery/platform.json`。项目负责提供适配器、受控凭据、真实观测数据及必要权限；不得把密钥值写入模板、配置或证据。配置和计划不会创建云资源、发送消息、部署或签名。使用 `demo` 仅做合成演练，真实检查应使用项目相对路径提供证据，检查通过也需结合项目的审批和实际云端核验。
