import { normalizeSetup, summary } from './choices.mjs';
import { machinePlan } from './machines.mjs';
import { networkFiles } from './network.mjs';
import { buildFiles } from './build.mjs';
import { testingFiles } from './starter.mjs';
import { makeConfig } from '../ops/index.mjs';
import { createEstate } from '../estate/model.mjs';
import { makeConfig as makePlatformConfig } from '../platform/index.mjs';

import { applyProject } from './project.mjs';

// This is a plan for project-owned configuration. It never contacts a provider or starts jobs.
export function setupPlan(raw) {
  const config = normalizeSetup(raw);
  // An empty selection means automatic module names, while the persisted choice remains empty.
  const effective = config.modules.length ? config : { ...config, modules: undefined };
  const machines = machinePlan(effective);
  const components = [];
  if (config.testing !== 'off') {
    components.push('quality', 'pool', 'policy');
    if (config.executor === 'coordinator') components.push('coordinator');
    const acceptance = config.acceptance ?? (config.profile === 'rapid' ? 'feedback' : 'release');
    if (acceptance === 'integration' || acceptance === 'release') components.push('release');
    if (acceptance === 'release') components.push('architecture');
  }
  if (config.builds.length) components.push('build');
  if (config.topology) components.push('topology', 'estate');
  if (config.ops?.length) components.push('ops');
  if (config.platform?.length) components.push('platform');
  if (config.cloudAgent) components.push('cloud-agent');
  const files = {
    '.vibe-coding/delivery/onboarding.json': config,
  };
  if (config.testing !== 'off' || config.builds.length) {
    const { pool, ...inventory } = machines;
    files['.vibe-coding/delivery/machine-plan.json'] = inventory;
  }
  if (components.includes('quality')) {
    Object.assign(files, testingFiles(effective, machines));
    files['.vibe-coding/delivery/pool.json'] = machines.pool;
  }
  if (config.ops?.length)
    files['.vibe-coding/delivery/ops.json'] = makeConfig(config.ops, config.profile, machines);
  if (config.platform?.length)
    files['.vibe-coding/delivery/platform.json'] = makePlatformConfig(config.platform, config.profile, machines);
  if (config.topology) {
    files['.vibe-coding/delivery/estate.json'] = createEstate(config, machines);
    files['.vibe-coding/delivery/network/topology.json'] = networkFiles(config, machines)['network/topology.json'];
  }
  if (config.builds.length) {
    for (const [path, value] of Object.entries(buildFiles(config, machines)))
      files['.vibe-coding/delivery/' + path] = value;
  }
  const guide = [
    '# 项目交付接入',
    '',
    summary(config),
    '',
    '## 分支与触发方式',
    'dev 是日常开发环境，stg 是预发布验证环境，prod 是正式环境；main 是正式发布分支。分支映射是计划，不会创建或切换分支。',
    `- 触发方式：${config.testing === 'off' ? '测试关闭，不启用测试触发器' : config.trigger}`,
    '- 分支映射保存在 `.vibe-coding/delivery/branch-policy.json`；本指南与已保存选择位于 `.vibe-coding/delivery/`。',
    '',
    '## 机器与构建',
    `- 测试模式：${config.testing}；执行方式：${config.executor ?? '关闭'}；验收：${config.acceptance ?? (config.profile === 'rapid' ? 'feedback' : 'release')}；远程机器 ${config.machines} 台；每机槽位 ${config.slots}；来源 ${config.source}；机池 ${config.pool}。`,
    `- 构建：${config.builds.join(', ') || '无'}；构建机池：${config.buildPool}；自动停机：${config.autoStop ? '已选择，仍需配置适配器' : '关闭'}。`,
    '- 这里只生成配置计划，不创建主机或云服务，不安装 Git 钩子，也不运行工作流、发布或部署。',
    ...(['remote', 'hybrid'].includes(config.testing)
      ? [
          config.provider === 'aliyun'
            ? '- 远程执行采用阿里云 ECS 自托管 Runner 规划；主机、Runner 注册及隔离需要项目自行配置与核验。'
            : '- 远程执行采用自定义自托管 Runner；主机、Runner 注册及隔离需要项目自行配置与核验。',
          '- 仅使用受信自托管 Runner；没有可用的自托管 Runner 时等待或失败，不会回退至 GitHub 托管机器。',
          ['github', 'cloud-agent'].includes(config.executor)
            ? '- GitHub 模板仅允许在 main 手动触发：`kit-control` 控制 Runner 也必须是受信自托管机器。`machine-plan.json` 的 `githubRunners` 按计划主机 ID 给出模块 Runner 标签示例；核对真实主机与标签，并设置 `KIT_TRUSTED_RUNNERS`、`KIT_TRUSTED_REPOSITORIES` 后审核 `.github/workflows/kit-module.yml` 再接线。'
            : '- 未选择 GitHub 模板；如需手动 GitHub 派发，请显式启用并配置受信自托管 Runner 与允许的仓库和标签。',
        ]
      : []),
    '',
    '## 接下来',
    ...(config.executor === 'coordinator' ? ['- Coordinator 仅生成配置，需自行运行及接入受信执行器。'] : []),
    ...(config.cloudAgent ? ['- Cloud Agent 配置位于 `.vibe-coding/delivery/cloud-agent.json`，请先审核并配置项目环境。'] : []),
    ...(config.platform?.length
      ? ['- 平台配置位于 `.vibe-coding/delivery/platform.json`；检查前接入真实配置和观测数据。']
      : []),
    ...(config.ops?.length
      ? [
          `- 运维观测已选择：${config.ops.join('、')}。检查配置位于 \`.vibe-coding/delivery/ops.json\`；可用 delivery ops validate、plan、check 或 collect，执行由操作员手动触发。`,
        ]
      : []),
    ...(config.testing === 'off'
      ? ['- 测试已关闭；之后可再次运行 setup 并明确选择测试模式。']
      : [
          '- 将初始占位测试替换成项目的真实模块、输入和必测任务；占位检查会失败，不能当作验收通过。',
          '- 检查 `.vibe-coding/delivery/quality.json`、`pool.json`、`test-policy.json` 与 `gates.json` 中的项目配置。',
          '- 选择 pre-commit 后，需自行将 `.vibe-coding/delivery/triggers/pre-commit.mjs` 接入现有钩子；选择 push、pr 或 mixed 后，审核 Kit 的 `templates/delivery/policy/workflow.example.yml` 并按项目情况接线到 `.vibe-coding/delivery/triggers/github.mjs`。不会自动安装这些生效中的钩子或推送工作流。',
          '- 正式发布前，按启用情况配置真实架构归属与发布集成检查。',
        ]),
    ...(['remote', 'hybrid'].includes(config.testing) ? ['- 远程主机健康状态保存在可信动态目录 `KIT_POOL_STATE_DIRECTORY`，需先配置健康适配器并对每台主机运行 `delivery pool refresh --host ID`；接线和新鲜证据完成前不调度。旧内嵌健康配置保持兼容。'] : []),
    ...(config.builds.length ? ['- 构建配置位于 `.vibe-coding/delivery/build/`；模板使用模拟构建，web 仅支持静态产物，真实构建需先配置并审核配方。'] : []),
    ...(config.topology ? ['- 网络声明位于 `.vibe-coding/delivery/network/`，不代表资源已部署。', '- 基础设施模型位于 `.vibe-coding/delivery/estate.json`；用 `delivery estate plan` 和 `delivery estate check` 审核，运营人员可通过 `--config <项目相对路径>` 指定自有模型。'] : []),
    ...(config.testing !== 'off' || config.builds.length
      ? ['- 机器计划位于 `.vibe-coding/delivery/machine-plan.json`，请核对容量与归属。']
      : []),
    '- 使用前请检查生成的配置；占位内容不授权任何基础设施变更。',
    '',
  ].join('\n');
  files['.vibe-coding/delivery/ONBOARDING.md'] = guide;
  applyProject(files, machines, config);
  return { config, machines, components, files, summary: summary(config) };
}
