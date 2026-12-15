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
      const ids = new Set();
      do {
        const data = JSON.parse(
          run([api[0], api[1], '--RegionId', region, '--PageNumber', String(page), '--PageSize', '100']),
        );
        const items = api[2].split('.').reduce((v, k) => v?.[k], data);
        if (
          !data ||
          data.Code ||
          data.code ||
          !Array.isArray(items) ||
          !Number.isSafeInteger(data.TotalCount) ||
          data.TotalCount < 0
        )
          throw new Error('invalid inventory response');
        if (total !== undefined && total !== data.TotalCount) throw new Error('inventory total changed');
        total = data.TotalCount;
        if (items.length !== Math.min(100, Math.max(0, total - (page - 1) * 100)))
          throw new Error('incomplete inventory page');
        for (const item of items) {
          const id = item?.[api[3]];
          if (typeof id !== 'string' || !id || ids.has(id)) throw new Error('invalid or duplicate inventory id');
          ids.add(id);
          output.push({ type, id, attributes: item });
        }
        if (++page > 10001) throw new Error('inventory page limit');
      } while ((page - 1) * 100 < total);
      if (ids.size !== total) throw new Error('incomplete inventory');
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
      machines: result.resources
        .filter((r) => machines.some((m) => m.id === r.id))
        .map((r) => ({
          id: r.id,
          status: r.attributes.Status,
          generation: (r.attributes.Tags?.Tag || []).find((t) => t.TagKey === 'generation')?.TagValue || '',
        })),
    };
  };
}
