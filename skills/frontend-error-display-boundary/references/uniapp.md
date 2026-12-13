## uniapp 落地

api-client 封装层（`uni.request` 的 `success`/`fail`）直接产出同一份 `ClassifiedError`：`fail` 里根据 `errMsg`（含 `timeout`、`request:fail`）归 `timeout` / `network`，`success` 里按 `statusCode` 与信封 `code` 归其余几类；`classify` 与 `formatUserFacingError` 可与 React 项目共用同一份纯 TS 源（放进可共享包），只有「如何弹提示」是平台相关的：

```ts
// 页面/store 里只调用统一入口
const msg = formatUserFacingError(err, t('errors.requestFailed'), i18n.global.locale.value);
if (msg) uni.showToast({ title: msg, icon: 'none' });
```

Pinia 里的乐观更新（点赞、置顶、静音）：

```ts
export const usePostStore = defineStore('post', () => {
  const liked = ref<Record<string, boolean>>({});
  async function like(id: string) {
    const prev = liked.value[id];
    liked.value[id] = true;                         // 乐观写入
    try {
      await api.post.like(id);
    } catch (e) {
      liked.value[id] = prev;                       // 回滚
      uni.showToast({ title: formatUserFacingError(e, t('errors.requestFailed'), locale()), icon: 'none' });
    }
  }
  return { liked, like };
});
```

对应的 AST 检查针对「store action 里在 `await` 之前写了状态、`catch` 里没有 toast/showToast」这一形态；Vuex 的 `commit` 同理。`.vue` 与 `.ts` 的 locale 目录要有一份「已支持 locale」的单一来源，curated 齐全性测试读它，而不是另抄一份。
