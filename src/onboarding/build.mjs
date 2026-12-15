// Onboarding describes selected synthetic builds; host assignments are a plan, not a scheduler.
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const PLATFORMS = ['android', 'ios', 'web'];
const RECIPES = {
  android: [
    { id: 'android-apk', app: 'project-android', platform: 'android', format: 'apk' },
    { id: 'android-aab', app: 'project-android', platform: 'android', format: 'aab' },
  ],
  ios: [
    { id: 'ios-archive', app: 'project-ios', platform: 'ios', format: 'archive' },
    { id: 'ios-ipa', app: 'project-ios', platform: 'ios', format: 'ipa' },
  ],
  web: [{ id: 'web-bundle', app: 'project-web', platform: 'web', format: 'bundle' }],
};

export function buildFiles(config, machines) {
  if (!config || !Array.isArray(config.builds) || config.builds.some((platform) => !PLATFORMS.includes(platform)))
    throw new Error('Invalid build platform selection');
  if (new Set(config.builds).size !== config.builds.length) throw new Error('Duplicate build platform');
  if (!['shared', 'dedicated'].includes(config.buildPool)) throw new Error('Invalid build pool');
  if (!machines || !Array.isArray(machines.buildHosts)) throw new Error('Invalid build host inventory');
  if (!config.builds.length) return {};

  const hosts = machines.buildHosts;
  const seen = new Set();
  for (const host of hosts) {
    if (
      !host ||
      !ID.test(host.id || '') ||
      !ID.test(host.physicalHost || '') ||
      !Array.isArray(host.platforms) ||
      host.platforms.some((platform) => !PLATFORMS.includes(platform)) ||
      typeof host.shared !== 'boolean' ||
      typeof host.os !== 'string' ||
      !host.os ||
      seen.has(host.id)
    )
      throw new Error('Invalid build host');
    seen.add(host.id);
  }
  const assignments = config.builds.map((platform) => {
    const compatible = hosts.filter(
      (host) =>
        host.platforms.includes(platform) &&
        host.shared === (config.buildPool === 'shared') &&
        (platform !== 'ios' || host.os === 'macos'),
    );
    if (!compatible.length) throw new Error(`No compatible planned host for ${platform}`);
    return { platform, hostIds: compatible.map((host) => host.id) };
  });
  const recipes = config.builds.flatMap((platform) =>
    RECIPES[platform].map((recipe) => ({
      ...recipe,
      channel: 'internal',
      environment: 'dev',
      mode: 'synthetic',
    })),
  );
  return {
    'build/recipes.json': { version: 1, project: 'project', recipes },
    'build/assignments.json': {
      version: 1,
      pool: config.buildPool,
      synthetic: true,
      note: 'Planning only: no machine is provisioned or scheduled. All recipes produce synthetic bytes; no signing, upload or external service is configured.',
      hosts: hosts
        .filter((host) => assignments.some((assignment) => assignment.hostIds.includes(host.id)))
        .map((host) => ({
          id: host.id,
          physicalHost: host.physicalHost,
          platforms: host.platforms.filter((platform) => config.builds.includes(platform)),
          shared: host.shared,
          os: host.os,
        })),
      assignments,
    },
  };
}
