import { spawnSync } from 'node:child_process';
// Only fixed Describe APIs are exposed. No shell, mutation, or instance start.
const APIs = Object.freeze({
  ecs: ['ecs', 'DescribeInstances', 'Instances.Instance', 'InstanceId'],
  rds: ['rds', 'DescribeDBInstances', 'Items.DBInstance', 'DBInstanceId'],
  slb: ['slb', 'DescribeLoadBalancers', 'LoadBalancers.LoadBalancer', 'LoadBalancerId'],
});
export function createAliyunInventory({
  region,
  run = (args) => {
    const r = spawnSync('aliyun', args, { encoding: 'utf8', timeout: 30000, maxBuffer: 10 * 1024 * 1024 });
    if (r.error || r.status !== 0) throw new Error('aliyun inventory command failed');
    return r.stdout;
  },
} = {}) {
  if (typeof region !== 'string' || !/^[a-z0-9-]+$/.test(region)) throw new Error('region required');
  return ({ resources }) => {
    const output = [];
    for (const type of new Set(resources.map((r) => r.type))) {
      const api = APIs[type];
      if (!api) throw new Error('unsupported inventory type');
      let page = 1,
        total;
      do {
        const data = JSON.parse(
          run([api[0], api[1], '--RegionId', region, '--PageNumber', String(page), '--PageSize', '100']),
        );
        const items = api[2].split('.').reduce((v, k) => v?.[k], data);
        if (!Array.isArray(items) || !Number.isInteger(data.TotalCount) || data.TotalCount < 0)
          throw new Error('invalid inventory response');
        total = data.TotalCount;
        for (const item of items)
          if (resources.some((r) => r.type === type && r.id === item[api[3]]))
            output.push({ type, id: item[api[3]], attributes: item });
        if (!items.length && (page - 1) * 100 < total) throw new Error('incomplete inventory');
        if (++page > 10001) throw new Error('inventory page limit');
      } while ((page - 1) * 100 < total);
    }
    return { complete: true, resources: output };
  };
}
// Generation is an explicit ECS tag; reading metadata never starts an instance.
export function createAliyunFleetInventory(options) {
  const inventory = createAliyunInventory(options);
  return ({ machines, stage }) => {
    const result = inventory({ stage, resources: machines.map((m) => ({ type: 'ecs', id: m.id })) });
    return {
      complete: true,
      machines: result.resources.map((r) => ({
        id: r.id,
        status: r.attributes.Status,
        generation: (r.attributes.Tags?.Tag || []).find((t) => t.TagKey === 'generation')?.TagValue || '',
      })),
    };
  };
}
