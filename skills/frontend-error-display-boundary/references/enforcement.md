## 怎么机器强制

- **单元测试（分类）**：对每个 kind 造输入（网络错误、超时、401/403/422、带业务码的信封、乱七八糟的对象），断言输出 kind；业务码优先于信封 message 里恰好出现的「connection」等传输类词汇。
- **单元测试（curated 齐全）**：

  ```ts
  for (const [code, byLocale] of Object.entries(CURATED)) {
    for (const loc of SUPPORTED_LOCALES) {
      expect(byLocale[loc]?.trim(), `${code}/${loc}`).toBeTruthy();
    }
  }
  ```
- **单元测试（不泄露）**：对「未收录 code + 含 SQL/堆栈/英文原文的 message」断言返回的是通用文案，且返回值不包含原文任何片段。
- **lint**：禁止在 JSX/模板里渲染 `error.message`：

  ```js
  'no-restricted-syntax': ['error',
    { selector: "JSXExpressionContainer > MemberExpression[property.name='message'][object.name=/^(e|err|error)$/]",
      message: 'Render formatUserFacingError(error), never error.message.' },
    { selector: "CallExpression[callee.name=/^(toast|showToast)$/] > MemberExpression[property.name='message']",
      message: 'Render formatUserFacingError(error), never error.message.' },
  ]
  ```
  uniapp 的 `.vue` 模板用 `eslint-plugin-vue` 的 `vue/no-restricted-syntax`（或 `vue/no-restricted-v-bind` 视情况）写同样的选择器；`uni.showToast({ title: err.message })` 用 CallExpression 选择器拦。
- **乐观更新 AST 检查**（先 advisory）：用 TypeScript 解析器找 `useMutation({ onMutate, onError })`：
  - `onMutate` 内出现 `setQueryData` / `setQueriesData` 或 `setXxx/patchXxx/toggleXxx` 之类写状态调用；
  - 没有 `onError` → 违规 `missing-onerror`（更严重）；
  - 有 `onError` 但函数体里没有 `toast(...)` 的**真实调用表达式**（或调用同文件内一个自身会 toast 的具名函数）→ 违规 `missing-toast`。
  必须用 AST 而不是正则：正则会被注释里的 `// TODO: toast(...)` 或字符串字面量骗过。脚本带自检探针（构造一个已知违规与一个已知合规样例，确认两者判定正确）。
  - **advisory → hard**：默认只打印、退出码 0（先观察命中面）；加 `--strict` 才以非零退出。升级路径：① 存量清零或记入基线文件（只许减不许增）；② 把 `--strict` 变体接进合并前必跑的静态契约组；③ 把脚本登记进「改了哪些文件就选哪些检查」的选择器，否则它永远不会被触发，等于没有门禁。不要长期停在 advisory。
