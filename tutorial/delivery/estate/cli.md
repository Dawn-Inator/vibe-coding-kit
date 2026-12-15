# Estate 命令

`delivery estate plan|check|render|verify` 默认读取项目内 `.vibe-coding/delivery/estate.json`；用 `--config 相对路径` 可选择其他模型，路径必须在项目内且不能经过符号链接。命令只读取，不创建资源。

- `plan` 校验模型，输出网络、运行时、韧性计划和模型的 SHA-256 摘要。摘要按对象键排序，数组顺序保留。
- `render` 输出文字拓扑和服务在主机上的位置。
- `check` 校验模型并检查现有 setup 配置是否一致。
- `verify --input 证据.json` 还核对证据中的 `project` 和 `digest`，并验证韧性证据。证据路径同样必须是项目内相对路径，须由实际检查收集；演示数据不是验收凭据。

CLI 输出 JSON，可重定向保存，例如 `node .vibe-coding/kit/cli.mjs delivery estate plan > estate-plan.json`。用 `jq -r '.diagram' estate-render.json` 可导出 render 的纯文本图，先将 `render` 输出保存为 `estate-render.json`；也可用 `jq '.network' estate-plan.json` 单独导出网络视图。保留完整输出中的摘要以绑定实际证据。

不认识的参数会使命令失败；`--input` 仅供 verify 使用。check 和 verify 同样生成所有计划，以便拒绝无法规划的模型；错误信息不会包含原始 JSON 内容。

verify 要求 `source` 为 `observed`、非空 `collector`，拒绝示例域名、文档地址和模拟标记；默认 `.invalid` 配置需先替换成真实目标。声明不证明证据来源，须保留可信采集原始记录。
