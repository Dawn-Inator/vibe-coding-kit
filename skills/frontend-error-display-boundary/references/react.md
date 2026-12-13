## React（Next / React Native）落地

```ts
// api-client/errors.ts
export type ErrorKind = 'network' | 'timeout' | 'unauthenticated' | 'forbidden'
  | 'business' | 'validation' | 'unknown';
export interface ClassifiedError { kind: ErrorKind; code?: number; raw: unknown }

export function classify(e: unknown): ClassifiedError | { kind: 'aborted' } { /* 纯函数 */ }

// ui/format-error.ts —— 唯一展示入口
export function formatUserFacingError(e: unknown, generic: string, locale: Locale): string {
  const c = classify(e);
  switch (c.kind) {
    case 'aborted': return '';
    case 'network': return t('errors.network');
    case 'timeout': return t('errors.timeout');
    case 'unauthenticated': return t('errors.sessionExpired');
    case 'forbidden': return t('errors.forbidden');
    case 'business': case 'validation': {
      const copy = c.code != null ? CURATED[c.code]?.[locale] : undefined;
      if (!copy) report('uncurated_code', { code: c.code, raw: c.raw });  // 原文只进上报
      return copy ?? generic;
    }
    case 'unknown': report('unknown_error', { raw: c.raw }); return generic;
    default: { const _x: never = c; return generic; }
  }
}
```

乐观更新（TanStack Query）：

```ts
useMutation({
  mutationFn: api.post.like,
  onMutate: async (id) => {
    await qc.cancelQueries({ queryKey: ['post', id] });
    const prev = qc.getQueryData(['post', id]);
    qc.setQueryData(['post', id], (p) => ({ ...p, liked: true }));
    return { prev };
  },
  onError: (e, id, ctx) => {
    qc.setQueryData(['post', id], ctx?.prev);                  // 回滚
    toast(formatUserFacingError(e, t('errors.requestFailed'), locale)); // 提示
  },
  onSettled: (_d, _e, id) => qc.invalidateQueries({ queryKey: ['post', id] }),
});
```

RN 里 `toast` 换成项目的 Toast/Snackbar 组件，规则不变。
