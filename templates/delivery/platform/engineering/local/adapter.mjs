// Project-owned trusted command map; never populate from untrusted input.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}
function reachable(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(300);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}
export function createLocalAdapter(commands, use, { cwd, readyTimeoutMs = 10000 } = {}) {
  const owned = new Set();
  return {
    isPortFree: portFree,
    async start(service) {
      const argv = commands[service.id];
      if (!Array.isArray(argv) || !argv.length || argv.some((x) => typeof x !== 'string' || !x))
        throw new Error('missing trusted command');
      const child = spawn(argv[0], argv.slice(1), {
        cwd,
        shell: false,
        stdio: 'inherit',
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(service.port) },
      });
      const exit = new Promise((resolve) => {
        child.once('error', (error) => resolve({ error }));
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      owned.add(child);
      return { child, exit };
    },
    async waitReady(handle, service) {
      const deadline = Date.now() + readyTimeoutMs;
      while (Date.now() < deadline) {
        if (handle.child.exitCode !== null || handle.child.signalCode !== null || handle.child.pid == null)
          return false;
        if (await reachable(service.port)) return true;
        await delay(100);
      }
      return false;
    },
    use,
    async stop(handle) {
      if (!owned.delete(handle.child)) throw new Error('not an owned process');
      if (handle.child.exitCode !== null || handle.child.signalCode !== null || handle.child.pid == null) return;
      handle.child.kill('SIGTERM');
      const exited = await Promise.race([handle.exit.then(() => true), delay(3000).then(() => false)]);
      if (!exited) {
        handle.child.kill('SIGKILL');
        await handle.exit;
      }
    },
  };
}
