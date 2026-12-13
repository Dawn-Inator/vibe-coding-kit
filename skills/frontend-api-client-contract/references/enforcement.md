## 怎么机器强制

### 1) Lint：禁止越过 api-client 层

```js
// eslint.config.js（flat config 示意；api-client 包自身 override 为 off）
export default [
  {
    files: ['src/**/*.{ts,tsx,vue}'],
    ignores: ['packages/api-client/**'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'fetch', message: 'Use the api-client layer.' },
        { name: 'XMLHttpRequest', message: 'Use the api-client layer.' },
      ],
      'no-restricted-imports': ['error', { paths: [
        { name: 'axios', message: 'Use the api-client layer.' },
        { name: 'ky', message: 'Use the api-client layer.' },
      ] }],
      'no-restricted-syntax': ['error',
        { selector: "CallExpression[callee.object.name=/^(uni|wx|my|tt|Taro)$/][callee.property.name='request']",
          message: 'Use the api-client layer.' },
        { selector: "CallExpression[callee.object.name=/^(uni|wx)$/][callee.property.name=/^(uploadFile|downloadFile)$/]",
          message: 'Go through the api-client upload helper.' },
        { selector: "MemberExpression[object.name='window'][property.name='fetch']",
          message: 'Use the api-client layer.' },
      ],
    },
  },
];
```

注意别名绕过（`const f = fetch`、`globalThis.fetch`）；有存量时用基线棘轮：基线只许减不许增。

### 2) Lint + 测试：幂等键模块禁止 `Math.random`

```js
{
  files: ['**/*idempoten*.{ts,js}', '**/secure-random*.{ts,js}', '**/payments/**', '**/wallet/**'],
  rules: {
    'no-restricted-syntax': ['error',
      { selector: "MemberExpression[object.name='Math'][property.name='random']",
        message: 'Idempotency keys must use a CSPRNG; never fall back to Math.random.' },
    ],
  },
}
```

仅靠上面的 glob 仍会漏掉「资金场景里自己实现的第四处」。再加一条**整树测试**：扫描全部源码，任何文件里同时出现「idempotency / requestId / nonce 类标识符」与 `Math.random`，即失败；允许名单必须带理由且只减不增。**规则没有门禁等于没有规则**，这一条要接进提交/合并前的必跑集合。

### 3) 测试：payload 与 schema 对齐

用 TypeScript 解析器（只做语法分析，不需要类型检查器）扫描 api-client 里所有 `.post(path, { json: <expr> })`：

- `<expr>` 是对象字面量 → 取其键（含可解析的 spread）；
- 是标识符 → 取所在函数形参的手写接口/类型字面量的属性；
- 引用自动生成类型的不用查（与 schema 同源，不会漂移）；
- 与 OpenAPI 请求 schema 的 `properties` 比较，客户端多出的字段即失败。

无法静态解析的调用**计数并跳过**，同时设一个覆盖率下限（示例：可解析比例不得低于某个阈值），防止守卫悄悄退化成空操作。

### 4) 测试：关键端点逐端点断言

给 http 层注入一个「录制」实现，调用真实的端点工厂函数，断言录下来的 `method`、`path`、`payload`：

```js
const { http, calls } = createRecordingHttp({ ok: true });
const ep = createAuthSecurityEndpoints({ http });
await ep.changePassword({ currentPassword: 'a', newPassword: 'b', changeTicket: 't' });
assert.deepEqual(calls[0], {
  method: 'POST',
  path: 'user/authentication/password/self/update',
  json: { currentPassword: 'a', newPassword: 'b', changeTicket: 't' },
});
```

不要写「读源码文件、正则找路径字符串」的测试：重构、拼接、注释都会骗过它。
