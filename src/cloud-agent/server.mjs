import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile, lstat, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBroker } from './broker.mjs';
import { dispatch, refresh } from './providers.mjs';

export async function startServer(env = process.env) {
  const token = env.KIT_CLOUD_AGENT_TOKEN;
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~+\/-]{32,}={0,2}$/.test(token))
    throw new Error('invalid token');
  const configPath = env.KIT_CLOUD_AGENT_CONFIG,
    directory = env.KIT_CLOUD_AGENT_STATE;
  if (!path.isAbsolute(configPath || '') || !path.isAbsolute(directory || ''))
    throw new Error('absolute paths required');
  if (process.platform !== 'linux') throw new Error('broker server requires Linux');
  async function loadConfig() {
    const st = await lstat(configPath);
    if (
      !st.isFile() ||
      st.isSymbolicLink() ||
      st.size > 262144 ||
      st.mode & 0o022 ||
      (st.uid !== 0 && st.uid !== process.getuid())
    )
      throw new Error('untrusted config');
    return JSON.parse(await readFile(configPath, 'utf8'));
  }
  const config = await loadConfig();
  const broker = createBroker({ config, directory, dispatch, refresh, loadConfig });
  // A persistent exclusive lock prevents two brokers from dispatching from one state store.
  await import('node:fs/promises').then((fs) => fs.mkdir(directory, { recursive: true, mode: 0o700 }));
  const directoryStat = await lstat(directory);
  if (
    !directoryStat.isDirectory() ||
    directoryStat.isSymbolicLink() ||
    directoryStat.mode & 0o077 ||
    (typeof process.getuid === 'function' && directoryStat.uid !== process.getuid())
  )
    throw new Error('untrusted state directory');
  const lock = await open(path.join(directory, '.broker.lock'), 'wx', 0o600);
  try {
    await lock.writeFile(`${process.pid}\n`);
    await lock.close();
  } catch (e) {
    await lock.close().catch(() => {});
    await unlink(path.join(directory, '.broker.lock')).catch(() => {});
    throw e;
  }
  let busy = 0;
  const server = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    const reply = (code, body) => {
      if (!res.headersSent) res.writeHead(code);
      if (!res.writableEnded) res.end(JSON.stringify(body));
    };
    const provided = req.headers.authorization || '';
    const expected = Buffer.from(`Bearer ${token}`);
    const actual = Buffer.from(provided);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return reply(401, { error: 'unauthorized' });
    if (busy >= 32) return reply(503, { error: 'busy' });
    busy++;
    try {
      if (req.method === 'POST' && req.url === '/v1/requests') {
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 65536) return reply(413, { error: 'too large' });
          chunks.push(chunk);
        }
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return reply(200, await broker.submit(data));
      }
      const match =
        req.method === 'GET' && /^\/v1\/requests\/([a-z0-9-]+)\/([a-f0-9-]+)$/.exec(req.url || '');
      if (match) return reply(200, await broker.status(match[1], match[2]));
      return reply(404, { error: 'not found' });
    } catch {
      return reply(400, { error: 'request failed' });
    } finally {
      busy--;
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  const port = Number(env.KIT_CLOUD_AGENT_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    await unlink(path.join(directory, '.broker.lock'));
    throw new Error('invalid port');
  }
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await unlink(path.join(directory, '.broker.lock'));
  };
  const terminate = () => server.close();
  const originalClose = server.close.bind(server);
  server.close = (callback) =>
    originalClose(async (err) => {
      process.removeListener('SIGTERM', terminate);
      process.removeListener('SIGINT', terminate);
      try {
        await release();
      } catch (e) {
        err ||= e;
      }
      if (callback) callback(err);
    });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  } catch (e) {
    await release();
    throw e;
  }
  process.once('SIGTERM', terminate);
  process.once('SIGINT', terminate);
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  startServer().catch(() => {
    process.stderr.write('cloud agent startup failed\n');
    process.exitCode = 1;
  });
