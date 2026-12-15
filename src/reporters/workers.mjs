// The scheduler may bound process-level parallelism by explicitly setting this
// contract. Existing behavior is unchanged when the variable is absent.
export function workerArgs(runner, args, env = process.env) {
  if (env.KIT_DELIVERY_WORKERS === undefined) return [];
  if (env.KIT_DELIVERY_WORKERS !== '1') throw new Error('KIT_DELIVERY_WORKERS must be 1 when set');
  const conflicts = {
    node: /^(--test-concurrency)(?:=|$)/,
    vitest:
      /^(--(?:maxWorkers|minWorkers|max-workers|min-workers|fileParallelism|file-parallelism|poolOptions|pool-options))(?:[.=]|$)/,
    playwright: /^(--workers|-j)(?:=|$)/,
    pytest: /^(--numprocesses|--num-processes|-n)(?:=|$|[0-9])/,
  };
  if (args.some((arg) => conflicts[runner]?.test(arg)))
    throw new Error('Worker settings conflict with KIT_DELIVERY_WORKERS');
  if (runner === 'node') return ['--test-concurrency=1'];
  if (runner === 'vitest') return ['--maxWorkers=1', '--minWorkers=1'];
  if (runner === 'playwright') return ['--workers=1'];
  // pytest core is serial; plugins and project config may introduce concurrency.
  return [];
}
