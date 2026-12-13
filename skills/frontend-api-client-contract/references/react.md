## React（Next / React Native）落地

唯一 api-client 层包一个 `fetch`（RN 同样有 `fetch`；SSR 里注意每请求独立实例，避免 token 串用）：

```ts
// api-client/transport.ts
const isReplaySafe = (method: string, headers: Headers) =>
  method === 'GET' || method === 'HEAD' ||
  (method === 'POST' && !!headers.get('idempotency-key')?.trim());

export function createIdempotencyKey(c: Crypto | undefined = globalThis.crypto): string {
  if (typeof c?.randomUUID !== 'function') throw new Error('Secure random unavailable');
  return c.randomUUID();            // RN 需先注册 polyfill（如 react-native-get-random-values）
}

let refreshing: Promise<string> | null = null;           // 单飞
const refreshOnce = () => (refreshing ??= doRefresh().finally(() => { refreshing = null; }));

export async function request(path: string, init: RequestInit & { timeoutMs?: number } = {}) {
  const method = (init.method ?? 'GET').toUpperCase();
  for (let attempt = 1; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new DOMException('timeout', 'TimeoutError')), init.timeoutMs ?? 15_000);
    init.signal?.addEventListener('abort', () => ctl.abort(init.signal!.reason));
    try {
      let res = await fetch(BASE + path, { ...init, headers: withAuth(init.headers), signal: ctl.signal });
      if (res.status === 401) {                          // 并发 401 共享同一次刷新
        try { await refreshOnce(); } catch { await logout(); throw classify401(); }
        res = await fetch(BASE + path, { ...init, headers: withAuth(init.headers), signal: ctl.signal });
      }
      return res;
    } catch (e) {
      if (attempt < 2 && isReplaySafe(method, new Headers(init.headers)) && isTransientNetwork(e)) continue;
      throw e;
    } finally { clearTimeout(timer); }
  }
}
```

hook 层用 TanStack Query；页面只见 hook：

```ts
export function useWithdraw() {
  return useMutation({
    mutationFn: (v: WithdrawInput) =>
      api.wallet.withdraw(v, { idempotencyKey: createIdempotencyKey() }), // 失败重试时复用同一个 key，见下
  });
}
```

要点：**同一次用户意图的重试复用同一个键**（在 mutation 的 variables 或闭包里生成一次），不要每次重试重新生成，否则幂等失效。TanStack Query 的 `retry` 对 mutation 默认为 0，保持默认，重放只在 api-client 层的受控规则里发生。
