## 3. 体积/复杂度棘轮

**为什么**:文件、函数、依赖是"温水煮青蛙"式增长,没有硬上限就没人会主动拆。

**规则与强制**(阈值均为示例值)
| 维度 | 示例上限 | 工具 |
| --- | --- | --- |
| 单文件行数 | 400 行 | 脚本统计 / ESLint `max-lines` |
| 圈复杂度 | 15 | ESLint `complexity` |
| 每个 `package.json` 的依赖数 | 每个包一个预算 | 脚本读取 `dependencies` 等字段 |
| 死代码(无引用的文件/导出/依赖) | 0 新增 | `knip` 一类工具 |

- 超限的存量文件登记进 baseline(记录当前值);之后**只允许降、不允许升**,新文件不得进 baseline。
- 依赖预算降到新低后,同一提交里把预算数字下调(棘轮收紧);有意增长必须在预算旁注明理由。
- 死代码工具先 report-only 跑出存量 baseline,再切到"只拦新增"模式;不要一上来要求清零。
- 禁用依赖清单(已被内部封装替代的库,如直接的日期库/HTTP 库)同样由脚本检查。

### React(Next/RN)落地
`knip.json` 配 `entry`(Next 的 `app/**`、`pages/**`)与 `project`;Next/Metro 的约定入口要显式声明,
否则会误报。`eslint` 的 `max-lines` 设 `skipComments: true`。

### uniapp 落地
`knip` 的 `entry` 要包含 `src/main.ts`、`src/pages.json` 中列出的页面与 `manifest.json`(页面靠
pages.json 注册,而不是 import,不声明会全部被判死代码)。`.vue` 文件行数统计包含
`<template>`+`<script>`+`<style>` 全部,与 React 的单文件口径保持可比。
