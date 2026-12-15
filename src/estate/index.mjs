import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { digest } from './digest.mjs';
export { canonical } from './digest.mjs';
import { validateEstate } from './model.mjs';
import { networkPlan } from './network.mjs';
import { runtimePlan } from './runtime.mjs';
import { resiliencePlan, verifyResilience } from './resilience.mjs';
import { checkConsistency } from './consistency.mjs';
import { verifySignature } from './signatures.mjs';

function readJson(root, name) {
  if (typeof root !== 'string' || !isAbsolute(root) || typeof name !== 'string' || !name || isAbsolute(name))
    throw new Error('路径必须是项目内相对路径');
  const base = resolve(root),
    target = resolve(base, name),
    rel = relative(base, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw new Error('路径超出项目目录');
  let current = base;
  if (lstatSync(current).isSymbolicLink()) throw new Error('项目目录不能是符号链接');
  for (const part of rel.split(sep)) {
    current = resolve(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error('路径不能包含符号链接');
  }
  if (!lstatSync(target).isFile()) throw new Error('路径不是普通文件');
  return JSON.parse(readFileSync(target, 'utf8'));
}
function diagram(model) {
  const lines = [`项目 ${model.project} (${model.tier})`];
  for (const stage of model.stages) {
    lines.push(`└─ ${stage.id}  ${stage.domain}  ${stage.cidr}  出网: ${stage.egress}`);
    for (const zone of stage.zones) {
      lines.push(`   ├─ ${zone.id}  ${zone.cidr}`);
      for (const host of stage.hosts.filter((h) => h.zone === zone.id)) {
        const services = stage.services
          .filter((s) => s.hosts.includes(host.id))
          .map((s) => `${s.id}:${s.port}${s.public ? ' (公开)' : ''}`);
        lines.push(
          `   │  └─ ${host.id}  ${host.cpu} CPU / ${host.memoryMb} MB  → ${services.join(', ') || '无服务'}`,
        );
      }
    }
    lines.push(
      `   └─ 数据: DB ${stage.data.db}, 缓存 ${stage.data.cache}, 队列 ${stage.data.queue}；RPO ${stage.rpoMinutes} 分钟 / RTO ${stage.rtoMinutes} 分钟`,
    );
  }
  return lines.join('\n');
}
export function run(root, action, options = {}) {
  try {
    if (!['plan', 'render', 'check', 'verify'].includes(action))
      return { ok: false, errors: ['未知 estate 操作'] };
    const allowed = new Set([
      'command',
      'positional',
      'skill',
      'optional',
      'projectRoot',
      'offline',
      'config',
      'input',
    ]);
    if (Object.keys(options).some((key) => !allowed.has(key))) return { ok: false, errors: ['不支持的参数'] };
    if (
      (options.skill && (!Array.isArray(options.skill) || options.skill.length)) ||
      (options.optional && (!Array.isArray(options.optional) || options.optional.length))
    )
      return { ok: false, errors: ['不支持的参数'] };
    if (
      options.positional &&
      (!Array.isArray(options.positional) ||
        options.positional.length !== 2 ||
        options.positional[0] !== 'estate' ||
        options.positional[1] !== action)
    )
      return { ok: false, errors: ['不支持的位置参数'] };
    if (options.input !== undefined && action !== 'verify')
      return { ok: false, errors: ['--input 仅用于 verify'] };
    const model = readJson(root, options.config ?? '.vibe-coding/delivery/estate.json');
    const errors = validateEstate(model);
    if (errors.length) return { ok: false, errors };
    const modelDigest = digest(model);
    const placement = model.stages.map((stage) => ({ stage: stage.id, services: stage.services.map((service) => ({ id: service.id, port: service.port, public: service.public, hosts: service.hosts.map((id) => ({ id, zone: stage.hosts.find((host) => host.id === id).zone })) })) }));
    const network = networkPlan(model),
      runtime = runtimePlan(model),
      resilience = resiliencePlan(model);
    if (action === 'plan') return { ok: true, errors: [], digest: modelDigest, placement, network, runtime, resilience };
    if (action === 'render') return { ok: true, errors: [], digest: modelDigest, placement, diagram: diagram(model) };
    errors.push(...checkConsistency(root, model));
    if (action === 'verify') {
      if (!options.input) errors.push('verify 需要 --input');
      else {
        const input = readJson(root, options.input);
        if (input.digest !== modelDigest) errors.push('证据摘要与配置不匹配');
        if (input.project !== model.project) errors.push('证据项目与配置不匹配');
        errors.push(...verifyResilience(model, input));
        errors.push(...verifySignature(root, model, input));
      }
    }
    return { ok: errors.length === 0, errors, digest: modelDigest };
  } catch {
    return { ok: false, errors: ['estate 文件读取、解析或计划生成失败；请检查文件路径和模型'] };
  }
}
