---
name: frontend-error-display-boundary
description: "Use for client error classification, user-facing error messages, localization and safe fallbacks for API and network failures."
---

# Frontend Error Display Boundary

「错误怎么分类、用户能看到什么」的框架无关规范。locale 缺失时的回退（某语言没有译文怎么办）归
[`../ui-locale-boundary/SKILL.md`](../ui-locale-boundary/SKILL.md)，本 skill 只管「**什么内容允许被展示**」与「**错误先分类再决策**」。
请求侧约束（超时、重放、幂等）见 [`../frontend-api-client-contract/SKILL.md`](../frontend-api-client-contract/SKILL.md)。

## 为什么

案例项目「Nova」的两类事故：

- 后端把业务错误包成 `Error("40104: ticket expired")` 抛给前端，页面直接 `toast(error.message)`，用户看到带数字前缀的英文开发者字符串；更糟时是堆栈片段或 SQL 报错原文，既难看又泄露内部结构。
- 乐观更新（先改 UI/缓存，再等服务端）失败时只回滚、不提示：用户看到开关/数字变了又变回去，不知道发生了什么。更严重的一批连 `onError` 都没有，乐观值永久卡住。

## 规则（不变量）

1. **先分类，后展示**。错误在 api-client 层就被归入**封闭**的 kind 集合，UI 只依赖 kind 与业务码，不解析 `message` 字符串：

   | kind | 含义 | 典型来源 |
   | --- | --- | --- |
   | `network` | 没有拿到响应 | 离线、DNS、TLS、连接被重置 |
   | `timeout` | 超过客户端超时 | 超时定时器 / 平台超时错误 |
   | `unauthenticated` | 未登录或会话失效 | HTTP 401（刷新失败后） |
   | `forbidden` | 已登录但无权限 | HTTP 403 |
   | `business` | 后端业务拒绝，带业务码 | 信封里 `code != 0` |
   | `validation` | 请求参数不合法 | HTTP 422 / 校验码 |
   | `unknown` | 以上都不是 | 兜底，同时上报 |

   用户主动取消（abort）不是错误，单独忽略，不弹提示。分类函数是纯函数，要穷举测试；新增 kind 必须让 `switch` 的 `never` 检查在编译期报红。
2. **业务码只有存在「人工审过的译文」才展示对应文案**（curated 表：`code → { locale → 文案 }`）。没有译文就显示**通用文案**（「请求失败，请稍后重试」之类，由调用方传入）。
3. **后端原始 `message`、堆栈、SQL、请求 id 之外的内部细节一律只进日志/上报，永不直接渲染**。展示前若 `message` 带 `<code>: ` 这类前缀，也不允许「剥前缀后透传」当作兜底，因为剥完的正文仍是未审文案。
4. **curated 表由测试保证每个已支持 locale 都齐全**：表里每个 code 必须在每个 locale 有非空译文；新增 locale 时测试立刻红，逼你补齐，而不是静默回退。
5. **乐观更新必须有失败回滚 + 用户可见提示**：`onMutate` 里写了乐观状态，就必须有 `onError`，且其中既回滚又提示（toast/内联错误）。
6. 唯一展示入口：项目里只允许一个「把错误变成用户文案」的函数，页面不得各自拼文案。

## 按需读取

新增或调整自动检查时查 [机器校验示例](references/enforcement.md)。已有项目继续执行生效的检查。

React、Next 与 React Native 项目查 [React 实现](references/react.md)。

uniapp 项目查 [uniapp 实现](references/uniapp.md)。
