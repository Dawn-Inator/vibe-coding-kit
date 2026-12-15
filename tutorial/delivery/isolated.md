# 一次性隔离反馈

`templates/delivery/policy/isolated-feedback.example.yml` 是可选示例，不自动安装或派发。它只提供 feature、develop 推送和同仓库 PR 的测试反馈，不产生发布或准入证据，也不替代受保护 main 的手动策略。fork PR 不运行。PR 测的是 GitHub 生成的合并 SHA，push 测事件 SHA；不可合并或 SHA 不可用时失败。结果属于运行时的精确 SHA，后续提交需要新结果。

启用前，管理员必须先建设独立的 `kit-isolated-feedback` runner group，注册 `kit-feedback-ephemeral` 标签，并以 GitHub 支持的一次性 runner 模式为每个作业提供全新、销毁后的 VM。隔离不能靠标签或工作流自检实现：限制 runner group 可访问的仓库和工作流，阻止其他工作流借用；禁止使用持久 runner、共享工作目录、缓存、凭据、实例身份、Docker socket、内部网络和生产或可信 runner 主机。限制网络出口、资源与生命周期；作业结束、取消或超时均由外部控制器销毁 VM 并清除注册，不能仅靠作业内清理。仓库与组织必须限制可以修改工作流的人员；分支代码可以修改示例中的检查，因此权限和隔离必须由工作流外强制。无法保证这些条件时不要启用。

将示例复制到目标项目的 `.github/workflows/` 后，按项目审查并替换最后的 `node --test tests/feedback/*.test.mjs`；项目需提供这些测试及预装的 Node 运行环境。示例没有依赖安装、submodule、密钥、部署或远程派发。不要把秘密写入测试、镜像或 runner 环境，所有测试代码都应视为不可信。checkout 使用固定版本 action，仅读仓库并不持久化凭据；私有仓库的短期只读 checkout token 仍由 GitHub 提供，隔离主机与网络配置必须考虑该短期凭据。运行产生的日志也不得输出秘密。

此流程直接在 checkout 中执行反馈命令：checkout 默认处于 detached HEAD，PR 为 merge ref；不要将其改成要求本地分支的 manual policy，或让 PR 的 base main 映射到 release 策略。需要依赖时，应预先构建可信的无凭据 runner 镜像，或另行设计限制网络与依赖来源的流程。模板本身不创建 runner、配置组织权限或证明隔离已生效；管理员应先验证一次性销毁、网络和权限后再接入。
