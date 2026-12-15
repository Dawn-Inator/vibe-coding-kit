import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validate } from './monitoring.mjs';
const exec = promisify(execFile);

// Only this fixed, read-only CMS action can reach the CLI. Inject ctx.call for offline tests.
async function callCms(args) {
  const { stdout } = await exec('aliyun', args, { shell: false, timeout: 30000, maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout);
}
export async function collect(config, ctx = {}) {
  const monitoring = config?.modules?.monitoring;
  const errors = validate(monitoring);
  if (errors.length) throw new Error(`Invalid monitoring configuration: ${errors.join('; ')}`);
  if (typeof ctx.project !== 'string' || typeof ctx.stage !== 'string' || !Number.isFinite(ctx.now))
    throw new Error('project, stage and numeric now are required');
  const samples = [];
  const selected = monitoring.enabled ? monitoring.rules.filter((r) => r.stage === ctx.stage) : [];
  if (monitoring.enabled && !selected.length)
    throw new Error('No monitoring rules configured for requested stage');
  let next = 0;
  async function worker() {
    while (next < selected.length) {
      const index = next++;
      const rule = selected[index];
      // Restrict the window to at most 100 inclusive points so Length cannot return an old page.
      const windowMs = Math.min(monitoring.maxAgeMs, (rule.period ?? 60) * 99000);
      const args = [
        '--region',
        monitoring.region,
        'cms',
        'DescribeMetricList',
        '--RegionId',
        monitoring.region,
        '--Namespace',
        rule.namespace,
        '--MetricName',
        rule.metric,
        '--Period',
        String(rule.period ?? 60),
        '--StartTime',
        String(ctx.now - windowMs),
        '--EndTime',
        String(ctx.now),
        '--Dimensions',
        JSON.stringify([rule.dimensions]),
        '--Length',
        '100',
      ];
      try {
        const response = await (ctx.call ?? callCms)(args);
        if (
          !response ||
          response.Success === false ||
          (response.Code !== undefined && String(response.Code) !== '200')
        )
          throw new Error('CloudMonitor returned an error');
        const points =
          typeof response.Datapoints === 'string' ? JSON.parse(response.Datapoints) : response.Datapoints;
        if (!Array.isArray(points)) throw new Error('CloudMonitor datapoints missing');
        const number = (value) =>
          (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
          Number.isFinite(Number(value));
        // CMS may return dimensions as an object or as fields on each datapoint.
        // A broad instance query can return multiple disk/device series: never choose
        // the newest point across them and accidentally hide another series.
        const measurementFields = new Set([
          'timestamp',
          'Timestamp',
          'Average',
          'Maximum',
          'Minimum',
          'Sum',
          'Value',
          'SampleCount',
          'Count',
          'Unit',
          'unit',
          'Period',
          'period',
          'Dimensions',
          'dimensions',
        ]);
        const seriesKey = (point) => {
          let explicit = point.Dimensions ?? point.dimensions;
          if (typeof explicit === 'string') {
            try {
              explicit = JSON.parse(explicit);
            } catch {
              return null;
            }
          }
          if (Array.isArray(explicit)) explicit = explicit.length === 1 ? explicit[0] : null;
          if (explicit !== undefined && (!explicit || typeof explicit !== 'object' || Array.isArray(explicit)))
            return null;
          const dimensions = { ...(explicit ?? {}) };
          for (const [key, value] of Object.entries(point)) {
            if (measurementFields.has(key)) continue;
            if (Object.hasOwn(dimensions, key) && dimensions[key] !== value) return null;
            dimensions[key] = value;
          }
          if (!Object.entries(rule.dimensions).every(([key, value]) => dimensions[key] === value)) return null;
          if (Object.values(dimensions).some((value) => typeof value !== 'string' && typeof value !== 'number'))
            return null;
          return JSON.stringify(Object.entries(dimensions).sort(([a], [b]) => a.localeCompare(b)));
        };
        const valid = points;
        if (
          valid.some(
            (point) =>
              !point ||
              typeof point !== 'object' ||
              Array.isArray(point) ||
              !number(point.timestamp) ||
              !Number.isSafeInteger(Number(point.timestamp)) ||
              Number(point.timestamp) <= 0 ||
              !number(point[rule.statistic]),
          )
        )
          throw new Error('CloudMonitor response contains an invalid datapoint');
        const signatures = valid.map(seriesKey);
        if (signatures.some((signature) => signature === null) || new Set(signatures).size > 1)
          throw new Error('CloudMonitor response has ambiguous series');
        valid.sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
        if (
          valid.length > 1 &&
          valid.some(
            (point) =>
              Number(point.timestamp) === Number(valid[0].timestamp) &&
              Number(point[rule.statistic]) !== Number(valid[0][rule.statistic]),
          )
        )
          throw new Error('CloudMonitor response has conflicting latest datapoints');
        if (!valid.length) samples[index] = { ruleId: rule.id, error: 'No usable datapoint' };
        else
          samples[index] = {
            ruleId: rule.id,
            timestamp: Number(valid[0].timestamp),
            value: Number(valid[0][rule.statistic]),
          };
      } catch {
        samples[index] = { ruleId: rule.id, error: 'CloudMonitor read failed or returned invalid data' };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, selected.length) }, () => worker()));
  return { project: ctx.project, stage: ctx.stage, observedAt: ctx.now, modules: { monitoring: { samples } } };
}
