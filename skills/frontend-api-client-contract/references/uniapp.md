## uniapp 落地

`uni.request` 是回调式、不可由 `AbortController` 取消，要用返回的 `RequestTask.abort()`；统一封成 Promise，并用 `uni.addInterceptor` 做鉴权头与 401 处理的**一处**入口：

```ts
// api-client/request.ts
let refreshing: Promise<string> | null = null;
const refreshOnce = () => (refreshing ??= doRefresh().finally(() => { refreshing = null; }));

export function request<T>(o: { url: string; method?: 'GET' | 'POST'; data?: object;
  header?: Record<string, string>; timeoutMs?: number; signal?: { onAbort(cb: () => void): void } }) {
  return new Promise<T>((resolve, reject) => {
    const task = uni.request({
      url: BASE + o.url, method: o.method ?? 'GET', data: o.data,
      header: o.header, timeout: o.timeoutMs ?? 15000,   // 超时在 fail 里 errMsg 含 "timeout"
      success: (r) => (r.statusCode >= 200 && r.statusCode < 300 ? resolve(r.data as T) : reject(toApiError(r))),
      fail: (e) => reject(toNetworkOrTimeout(e)),
    });
    o.signal?.onAbort(() => task.abort());               // RequestTask.abort
  });
}

// main.ts：只在一处挂拦截器
uni.addInterceptor('request', {
  invoke(args) { args.header = { ...args.header, Authorization: `Bearer ${getToken()}` }; },
});
```

401 处理放在封装层（`success` 里判断 `statusCode === 401` 后 `await refreshOnce()` 再重发一次，失败则 `logout()`），**不要**在每个页面里写。幂等键的安全随机源按平台取：

```ts
export function secureRandomUuid(): string {
  // H5 / 部分小程序基座：globalThis.crypto；App(Vue) 与小程序需用基座提供的安全随机 API 或已审核的 polyfill
  const c: any = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  if (c?.getRandomValues) { const b = c.getRandomValues(new Uint8Array(16)); /* 按 RFC4122 v4 格式化 */ return fmtV4(b); }
  throw new Error('Secure random unavailable');   // 不回退 Math.random
}
```

各小程序平台是否提供安全随机源要逐个核实后写进适配表；某平台没有就让该平台的资金类请求直接失败并提示，而不是降级。状态层用 Pinia/Vuex 持有 token 与「正在刷新」的 Promise；与 React 版相同，刷新 Promise 放模块级或 store 内，不放组件。
