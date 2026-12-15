import { createInterface } from 'node:readline/promises';
import { expandSelection, groups } from '../platform/catalog.mjs';
import { profileIds, branchLines } from '../profiles.mjs';

const profiles = profileIds;
const testings = ['off', 'local', 'remote', 'hybrid'];
const triggers = ['manual', 'push', 'pr', 'mixed', 'pre-commit'];
const modes = ['standard', 'light', 'strict', 'custom'];
const platforms = ['android', 'ios', 'web'];
const opsModules = ['monitoring', 'logging', 'tracing', 'alerting', 'operations', 'cost-governance'];
function parseOps(value) {
  if (value === undefined || value === '' || value === 'none') return [];
  const items =
    value === 'all' ? [...opsModules] : typeof value === 'string' ? value.split(',').map((x) => x.trim()) : value;
  if (!Array.isArray(items) || items.some((x) => !opsModules.includes(x)) || new Set(items).size !== items.length)
    throw new Error('ops must be none, all, or unique supported module IDs');
  return [...items];
}
function choice(value, allowed, name) {
  if (!allowed.includes(value)) throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
}
function bool(value, fallback, name) {
  if (value === undefined) return fallback;
  if (value === true || value === 'yes') return true;
  if (value === false || value === 'no') return false;
  throw new Error(`${name} must be yes or no`);
}
function number(value, fallback, min, max, name) {
  if (value === undefined) return fallback;
  if (
    !(typeof value === 'number' && Number.isInteger(value)) &&
    !(typeof value === 'string' && /^[0-9]+$/.test(value))
  )
    throw new Error(`${name} must be an integer`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return n;
}
export function normalizeSetup(raw = {}) {
  const selectedProfile = choice(raw.profile ?? 'rapid', profiles, 'profile');
  const scale = selectedProfile === 'scale' || (selectedProfile === 'standard' && raw.scale === true);
  const profile = scale ? 'standard' : selectedProfile;
  const testing = choice(raw.testing ?? 'off', testings, 'testing');
  const remote = testing === 'remote' || testing === 'hybrid';
  const machines = number(raw.machines, remote ? 1 : 0, remote ? 1 : 0, remote ? 64 : 0, 'machines');
  const source = choice(raw.source ?? 'existing', ['existing', 'new'], 'source');
  const pool = choice(raw.pool ?? 'shared', ['shared', 'dedicated', 'mixed', 'exclusive'], 'pool');
  const slots = number(raw.slots, pool === 'exclusive' ? 1 : 2, 1, 32, 'slots');
  if (pool === 'exclusive' && slots !== 1) throw new Error('exclusive pool requires one slot');
  let modules = raw.modules ?? [];
  if (typeof modules === 'string') modules = modules.trim() ? modules.split(',').map((x) => x.trim()) : [];
  if (
    !Array.isArray(modules) ||
    modules.some(
      (x) => typeof x !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(x) || ['global', 'policy'].includes(x),
    ) ||
    new Set(modules).size !== modules.length
  )
    throw new Error('modules must contain unique safe lowercase IDs, excluding global and policy');
  let moduleInputs = raw.moduleInputs ?? {};
  if (typeof moduleInputs === 'string') {
    const pairs = moduleInputs.trim() ? moduleInputs.split(',').map(x => x.trim().split('=')) : [];
    if (pairs.some(p => p.length !== 2) || new Set(pairs.map(p => p[0])).size !== pairs.length) throw new Error('moduleInputs must contain unique module=path pairs');
    moduleInputs = Object.fromEntries(pairs);
  }
  if (!moduleInputs || typeof moduleInputs !== 'object' || Array.isArray(moduleInputs) || Object.entries(moduleInputs).some(([id, path]) => !modules.includes(id) || typeof path !== 'string' || !path || path.split('/').some(part => !/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part) || part === '.' || part === '..'))) throw new Error('moduleInputs require named modules and safe project-relative paths');
  const acceptance = raw.acceptance === undefined ? undefined : choice(raw.acceptance, ['feedback', 'integration', 'release'], 'acceptance');
  if (acceptance !== undefined && (profile === 'rapid' || testing === 'off')) throw new Error('acceptance requires non-rapid testing');
  const hosts = testing === 'local' ? 1 : testing === 'hybrid' ? machines + 1 : machines;
  if (testing !== 'off' && pool === 'dedicated' && modules.length > hosts)
    throw new Error('dedicated pool needs at least one host per named module');
  if (testing !== 'off' && pool === 'mixed' && (hosts < 2 || modules.length < 2))
    throw new Error('mixed pool needs at least two hosts and, if named, two modules');
  const github = bool(raw.github, remote || ['github', 'cloud-agent'].includes(raw.executor), 'github');
  if (testing === 'off' && raw.executor !== undefined) throw new Error('executor requires testing');
  const executor = testing === 'off' ? undefined : choice(raw.executor ?? (remote ? (github ? 'github' : 'coordinator') : 'local'), ['local', 'github', 'coordinator', 'cloud-agent'], 'executor');
  if (testing === 'local' && executor !== 'local') throw new Error('local testing requires local executor');
  if (executor === 'local' && !['local', 'hybrid'].includes(testing)) throw new Error('local executor requires local or hybrid testing');
  if (['github', 'cloud-agent'].includes(executor) && !github) throw new Error('executor requires github');
  const projectId = raw.projectId;
  if (projectId !== undefined && (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(projectId))) throw new Error('invalid projectId');
  const provider = remote ? choice(raw.provider ?? 'aliyun', ['aliyun', 'custom'], 'provider') : undefined;
  const autoStop = bool(raw.autoStop, false, 'autoStop');
  if (autoStop && !remote) throw new Error('autoStop requires remote or hybrid testing');
  let builds = raw.builds ?? [];
  if (typeof builds === 'string')
    builds = builds === 'none' || builds === '' ? [] : builds.split(',').map((x) => x.trim());
  if (
    !Array.isArray(builds) ||
    builds.some((x) => !platforms.includes(x)) ||
    new Set(builds).size !== builds.length
  )
    throw new Error('builds must contain unique android, ios, web or none');
  const buildPool = choice(raw.buildPool ?? 'dedicated', ['shared', 'dedicated'], 'buildPool');
  if (builds.length && buildPool === 'shared' && testing === 'off')
    throw new Error('shared builds require a test host');
  const trigger = choice(raw.trigger ?? 'manual', triggers, 'trigger');
  const testMode = choice(raw.testMode ?? 'standard', modes, 'testMode');
  if (profile === 'rapid' && (trigger !== 'manual' || testMode !== 'standard'))
    throw new Error('rapid requires manual trigger and standard testing');
  if (testing === 'off' && (trigger !== 'manual' || testMode !== 'standard' || modules.length))
    throw new Error('testing off requires manual trigger, standard mode and no modules');
  if (testing === 'off' && !builds.length && github) throw new Error('GitHub templates require testing or builds');
  const topology = bool(raw.topology, profile !== 'rapid', 'topology');
  if (scale && !topology) throw new Error('scale requires topology enabled');
  const cloudAgent = bool(raw.cloudAgent, false, 'cloudAgent');
  if (executor === 'cloud-agent' && !cloudAgent) throw new Error('cloud-agent executor requires cloudAgent');
  const ops = parseOps(raw.ops);
  return {
    profile,
    ...(cloudAgent ? { cloudAgent: true } : {}),
    ...(scale ? { scale: true } : {}),
    testing,
    ...(executor ? { executor } : {}),
    ...(projectId ? { projectId } : {}),
    machines,
    source,
    pool,
    slots,
    modules: [...modules],
    ...(Object.keys(moduleInputs).length ? { moduleInputs: { ...moduleInputs } } : {}),
    ...(acceptance && acceptance !== 'release' ? { acceptance } : {}),
    github,
    autoStop,
    builds: [...builds],
    buildPool,
    trigger,
    testMode,
    topology,
    ops,
    platform: expandSelection(raw.platform),
    ...(remote ? { provider } : {}),
  };
}
export function summary(c) {
  const acceptance = c.acceptance ?? (c.profile === 'rapid' ? 'feedback' : 'release');
  const lines = ['分支 → 环境', ...branchLines(c.profile, acceptance).map(x => `  ${x}`)];
  if (c.testing === 'off') lines.push('测试：关闭；不强制执行测试，也不安装测试触发器。');
  else {
    const timing = {
      manual: '手动',
      push: '手动，或接线后的推送',
      pr: '手动，或接线后的拉取请求',
      mixed: '手动，或接线后的提交前、推送、拉取请求',
      'pre-commit': '手动，或接线后的提交前',
    }[c.trigger];
    const scope = { feedback: '仅模块反馈', integration: '模块及集成检查', release: '模块、集成及发布架构检查' }[acceptance];
    lines.push(
      `测试：${timing}时按配置运行；验收 ${acceptance}（${scope}），执行方式 ${c.executor}。没有变更基线时保守选择全部模块。`,
      `测试执行：本机 ${['local', 'hybrid'].includes(c.testing) ? 1 : 0} 台，远程 ${c.machines} 台；${c.pool}，每机 ${c.slots} 槽；模块 ${c.modules.join('、') || '默认 app'}。`,
    );
    if (c.modules.length) lines.push('模块路径未映射时，变更范围无法可靠归属，将保守选择全部模块。');
    if (['pre-commit', 'mixed'].includes(c.trigger))
      lines.push('提交前仅在配置了额外轻量静态检查时运行该检查；选择事件本身不会安装钩子。');
    if (['push', 'pr', 'mixed'].includes(c.trigger))
      lines.push('推送或拉取请求需另行接线；事件许可本身不会启用自动运行。');
    if (c.machines)
      lines.push(
        `远程机器来源：${c.source}；提供方 ${c.provider ?? 'aliyun'}；自动停机${c.autoStop ? '仅规划，需另行配置' : '关闭'}。${(c.provider ?? 'aliyun') === 'aliyun' ? 'ECS 自托管 Runner，不回退到 GitHub 托管 Runner。' : '使用自管执行器，不回退到 GitHub 托管 Runner。'}`,
      );
    lines.push('初始测试为占位任务，需替换为项目真实测试。');
  }
  if (c.builds.length)
    lines.push(
      `构建：${c.builds.join('、')}；${c.buildPool === 'shared' ? '共享测试机器' : `独立构建机器 ${c.builds.length} 台（每平台一台）`}${c.builds.includes('ios') ? '；iOS 需要 macOS' : ''}。模板提供模拟构建；web 仅限静态产物，真实构建需配置配方。`,
    );
  if (c.github) lines.push('GitHub：拟安装手动工作流模板；Runner 需要另行配置和授权。');
  if (c.ops?.length) lines.push(`运维模块：${c.ops.join('、')}；仅生成声明和配置，不创建资源，也不启用自动修复。`);
  if (c.platform?.length) lines.push(`平台模块：${c.platform.join('、')}；仅生成配置，不自动执行。`);
  if (c.scale) lines.push('规模方案：沿用 standard 分支规则，并启用拓扑声明。');
  if (c.cloudAgent) lines.push('Cloud Agent：生成项目接入配置；执行需要单独授权和配置。');
  if (['coordinator', 'cloud-agent'].includes(c.executor) && (!c.projectId || c.projectId === 'project')) lines.push('共享 Coordinator 或 Cloud Agent 应改用唯一项目 ID（--project-id）；当前默认 project 可能与其他项目冲突。');
  if (c.topology) lines.push('网络拓扑：拟生成声明，实际网络需要独立配置与核验。');
  lines.push('确认后只生成所选配置与模板，不创建或启动机器、不接线 Git 钩子、不运行测试或部署。');
  return lines.join('\n');
}
export async function chooseSetup(root, options = {}) {
  void root;
  if (options.confirm === 'no') return null;
  const noninteractive =
    Boolean(options.check) || options.confirm === 'yes' || !process.stdin.isTTY || !process.stdout.isTTY;
  if (noninteractive && !options.profile) throw new Error('Non-interactive setup requires --profile');
  const raw = {};
  for (const key of [
    'profile',
    'scale',
    'testing',
    'executor',
    'projectId',
    'machines',
    'provider',
    'source',
    'pool',
    'slots',
    'modules',
    'moduleInputs',
    'acceptance',
    'github',
    'autoStop',
    'builds',
    'buildPool',
    'trigger',
    'testMode',
    'topology',
    'ops',
    'platform',
    'cloudAgent',
  ])
    if (options[key] !== undefined) raw[key] = options[key];
  if (noninteractive) {
    const result = normalizeSetup(raw);
    if (options.confirm !== undefined && !['yes', 'no'].includes(options.confirm))
      throw new Error('confirm must be yes or no');
    return result;
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(
      '方案：rapid 为 dev/main 小团队手动流程；single 为 main；dual 为 develop/main；standard 为 develop→dev、staging→stg、main→prod 常规流程；scale 沿用 standard 并启用拓扑；custom 可编辑。dev 用于开发反馈，stg 用于候选验证，prod 用于正式发布。\n测试在手动执行或选定事件触发时运行；越全面、机器越多，耗时和成本可能越高。测试默认关闭；需要远程执行时推荐 remote（ECS 自托管，无 GitHub 托管回退）。\n共享机器节省资源，独占机器隔离更强；混合模式按角色分配。GitHub 模板仅按选择安装，自动化默认关闭。iOS 构建需要 macOS。自动停机仅生成规划，不操作资源。\n',
    );
    const validators = {
      profile: (v) => choice(v, profiles, 'profile'),
      testing: (v) => choice(v, testings, 'testing'),
      executor: (v) => choice(v, ['local', 'github', 'coordinator', 'cloud-agent'], 'executor'),
      projectId: (v) => { if (!/^[a-z][a-z0-9-]{0,62}$/.test(v)) throw Error('项目 ID 无效'); },
      machines: (v) => number(v, 1, 1, 64, 'machines'),
      provider: (v) => choice(v, ['aliyun', 'custom'], 'provider'),
      slots: (v) => number(v, 2, 1, 32, 'slots'),
      source: (v) => choice(v, ['existing', 'new'], 'source'),
      pool: (v) => choice(v, ['shared', 'dedicated', 'mixed', 'exclusive'], 'pool'),
      buildPool: (v) => choice(v, ['shared', 'dedicated'], 'buildPool'),
      trigger: (v) => choice(v, triggers, 'trigger'),
      testMode: (v) => choice(v, modes, 'testMode'),
      acceptance: (v) => choice(v, ['feedback', 'integration', 'release'], 'acceptance'),
      github: (v) => bool(v, false, 'github'),
      autoStop: (v) => bool(v, false, 'autoStop'),
      topology: (v) => bool(v, false, 'topology'),
      cloudAgent: (v) => bool(v, false, 'cloudAgent'),
      ops: (v) => parseOps(v),
      platform: (v) => expandSelection(v),
      moduleInputs: (v) => { if (v && v.split(',').some(x => !/^[a-z][a-z0-9-]*=[a-zA-Z0-9_][a-zA-Z0-9._/-]*$/.test(x))) throw Error('映射无效'); },
      builds: (v) => {
        const items = v === 'none' || !v ? [] : v.split(',').map((x) => x.trim());
        if (items.some((x) => !platforms.includes(x)) || new Set(items).size !== items.length)
          throw Error('平台无效或重复');
      },
      modules: (v) => {
        const items = v ? v.split(',').map((x) => x.trim()) : [];
        if (
          items.some((x) => !/^[a-z][a-z0-9-]{0,62}$/.test(x) || ['global', 'policy'].includes(x)) ||
          new Set(items).size !== items.length
        )
          throw Error('模块 ID 无效或重复');
      },
    };
    async function ask(key, label, fallback) {
      if (raw[key] !== undefined) return;
      for (;;) {
        const answer = (await prompt.question(`${label} [${fallback}]: `)).trim() || fallback;
        try {
          validators[key](answer);
          raw[key] = answer;
          return;
        } catch (error) {
          process.stdout.write(`输入无效：${error.message}，请重试。\n`);
        }
      }
    }
    await ask('profile', '方案 rapid / single / dual / standard / scale / custom', 'rapid');
    await ask('testing', '测试：off 关闭 / local 本机 / remote 远程（推荐）/ hybrid 两者', 'off');
    if (raw.testing !== 'off') {
      const remote = ['remote', 'hybrid'].includes(raw.testing);
      await ask('github', '安装 GitHub 手动工作流模板 yes / no', remote ? 'yes' : 'no');
      const enabled = raw.github === true || raw.github === 'yes';
      const available = raw.testing === 'local' ? ['local'] : raw.testing === 'remote'
        ? (enabled ? ['github', 'coordinator', 'cloud-agent'] : ['coordinator'])
        : (enabled ? ['local', 'github', 'coordinator', 'cloud-agent'] : ['local', 'coordinator']);
      const fallback = remote ? (enabled ? 'github' : 'coordinator') : 'local';
      validators.executor = (v) => choice(v, available, 'executor');
      if (available.length > 1) await ask('executor', `执行方式 ${available.join(' / ')}`, fallback);
      else if (raw.executor === undefined) raw.executor = available[0];
    }
    if (raw.testing === 'remote' || raw.testing === 'hybrid') {
      await ask('machines', '远程测试机器数量 1–64', '1');
      await ask('provider', '远程提供方 aliyun（ECS）/ custom', 'aliyun');
      await ask('source', '机器来源 existing / new', 'existing');
      await ask('autoStop', '生成自动停机规划（不执行）yes / no', 'no');
    }
    if (raw.testing !== 'off') {
      await ask('pool', '测试机器分配 shared / dedicated / mixed / exclusive', 'shared');
      await ask('slots', '每机并发槽位 1–32', raw.pool === 'exclusive' ? '1' : '2');
      await ask('modules', '模块 ID（逗号分隔，留空使用 app）', '');
      if (typeof raw.modules === 'string' ? raw.modules.trim() : raw.modules?.length) await ask('moduleInputs', '模块路径映射（如 orders=apps/orders，留空表示未映射）', '');
    }
    await ask('builds', '构建平台 android、ios（需 macOS）、web，逗号分隔；none 不启用', 'none');
    if (raw.builds !== 'none' && raw.builds !== '' && !(Array.isArray(raw.builds) && !raw.builds.length))
      await ask('buildPool', '构建机器 shared / dedicated', 'dedicated');
    if (raw.testing !== 'off' && raw.profile !== 'rapid') {
      process.stdout.write(
        '触发时机：manual 手动；push 推送；pr 拉取请求；mixed 混合；pre-commit 提交前。请按团队成本与反馈需求选择。\n',
      );
      await ask('acceptance', '验收范围 feedback / integration / release', 'release');
      await ask('trigger', '触发 manual / push / pr / mixed / pre-commit', 'manual');
      await ask(
        'testMode',
        '强度：standard 完整受影响模块 / light 推迟重型模块 / strict 扩大范围 / custom 自定义',
        'standard',
      );
    }
    if (
      raw.testing !== 'off' ||
      (raw.builds !== 'none' && raw.builds !== '' && !(Array.isArray(raw.builds) && !raw.builds.length))
    )
      await ask(
        'github',
        '安装 GitHub 手动工作流模板（Runner 在受信机器执行任务）yes / no',
        (['remote', 'hybrid'].includes(raw.testing) || ['github', 'cloud-agent'].includes(raw.executor)) ? 'yes' : 'no',
      );
    await ask('topology', '启用网络拓扑声明 yes / no', raw.profile === 'rapid' ? 'no' : 'yes');
    process.stdout.write(
      raw.profile === 'rapid'
        ? '运维建议：小团队可先选 monitoring、alerting；默认不启用。\n'
        : '运维建议：可按环境选择 monitoring、logging、tracing、alerting、operations、cost-governance；默认不启用。\n',
    );
    await ask('ops', '运维模块 none / all / 逗号分隔的模块名（不创建资源或自动修复）', 'none');
    const platformLabels = {
      infrastructure: '基础设施',
      security: '安全',
      publishing: '发布',
      engineering: '工程',
    };
    process.stdout.write(
      '平台能力默认关闭；可选择整个领域，也可只选单个模块。轻量版建议按需选择，暂不需要时选 none。\n',
    );
    for (const [group, ids] of Object.entries(groups))
      process.stdout.write(`  ${platformLabels[group]} ${group}: ${ids.join('、')}\n`);
    await ask('platform', '平台模块 none / all / 领域或模块 ID（逗号分隔）', 'none');
    await ask('cloudAgent', '启用 Cloud Agent 项目配置 yes / no（默认关闭）', raw.executor === 'cloud-agent' ? 'yes' : 'no');
    let result;
    for (;;) {
      try {
        result = normalizeSetup(raw);
        break;
      } catch (error) {
        process.stdout.write(`配置不兼容：${error.message}。可修改未通过命令行指定的字段，或取消。\n`);
        const key = (
          await prompt.question('输入要修改的字段名（如 pool、modules、machines、buildPool），回车取消: ')
        ).trim();
        if (!key) return null;
        if (!Object.hasOwn(validators, key) || options[key] !== undefined) {
          process.stdout.write('字段不可修改，请重试。\n');
          continue;
        }
        delete raw[key];
        await ask(
          key,
          `重新输入 ${key}`,
          key === 'ops' || key === 'platform'
            ? 'none'
            : key === 'modules'
              ? ''
              : key === 'provider'
                ? 'aliyun'
                : key === 'machines'
                  ? '1'
                  : key === 'pool'
                    ? 'shared'
                    : key === 'buildPool'
                      ? 'dedicated'
                      : key === 'slots'
                        ? '2'
                        : key === 'builds'
                          ? 'none'
                          : key === 'profile'
                            ? 'rapid'
                            : key === 'testing'
                              ? 'off'
                              : key === 'acceptance'
                                ? 'release'
                                : key === 'trigger'
                                ? 'manual'
                                : key === 'testMode'
                                  ? 'standard'
                                  : key === 'source'
                                    ? 'existing'
                                    : 'no',
        );
      }
    }
    process.stdout.write(`\n${summary(result)}\n`);
    for (;;) {
      const answer = (await prompt.question('确认此配置？输入 yes 才继续，直接回车取消: ')).trim();
      if (answer === 'yes') return result;
      if (answer === 'no' || answer === '') return null;
      process.stdout.write('请输入 yes、no，或直接回车取消。\n');
    }
  } finally {
    prompt.close();
  }
}
