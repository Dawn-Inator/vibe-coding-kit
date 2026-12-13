---
name: frontend-api-client-contract
description: "Use for client HTTP wrappers, request payloads, authentication refresh, cancellation, retries and endpoint contract tests."
---

# Frontend API Client Contract

适用于任何「前端调后端 HTTP API」的项目。框架无关的是不变量；React 与 uniapp 只是落地方式不同。
后端契约本身的变更纪律见 [`../api-contract-change/SKILL.md`](../api-contract-change/SKILL.md)，本 skill 管客户端这一侧。

## 为什么

案例项目「Nova」的教训（化名，只取结构）：

- 每个页面各自 `fetch`，超时、重试、鉴权头、错误分类各写一遍，改一处漏五处。
- 后端 DTO 拒绝多余字段（返回 422），客户端多塞一个字段，线上才发现。
- 重试把没有幂等键的 POST 重放了第二次，用户被扣两次款。
- 幂等键生成函数在 Web Crypto 不可用时回退到 `Math.random()`。**规则早就写在文档里，但没有任何门禁**，结果三处资金场景代码各自实现了一遍 `Math.random` 回退。可预测的幂等键会碰撞，碰撞等于把别人的请求当成自己的已完成请求。
- 多个并发请求同时拿到 401，各自去刷新 token，刷新令牌被轮换后其余刷新全部失败，用户被莫名登出。

结论：这些都是「写在文档里的约定」会被多人、多 AI 会话慢慢磨掉的类别，必须落成机器检查。

## 规则（不变量）

1. **分层单向**：页面/组件 → hook/store → **唯一** api-client 层 → 由后端 schema 生成的类型。上层不得越级；api-client 层是整个项目里唯一允许触碰底层 HTTP 原语的地方。
2. **业务代码禁止直接调用 HTTP 原语**：`fetch`、`axios`、`XMLHttpRequest`、`uni.request`、`wx.request`、`Taro.request` 等，只能出现在 api-client 包内。
3. **请求体字段 ⊆ schema 声明字段**。后端若 `extra=forbid`，多余字段就是 422；即使后端宽容，也算契约漂移。
4. **只重放安全请求**：自动重试/重放只允许 `GET` / `HEAD`，或带**非空**幂等键的 `POST`。其它方法、空串或纯空白幂等键一律不重放。
5. **每个请求有超时，且可取消**。取消产生的错误与超时、网络错误是三种不同的错误，不能混为一谈（分类见 [`../frontend-error-display-boundary/SKILL.md`](../frontend-error-display-boundary/SKILL.md)）。
6. **幂等键只用密码学安全随机**；无安全随机源时**直接抛错、请求不发出**，**禁止回退 `Math.random`、时间戳、自增计数**。
7. **token 刷新单飞**：并发 401 只触发一次刷新，其余请求排队等同一个结果；刷新失败统一走「清会话 + 登出」，不得每个请求各自处理。
8. 关键端点（鉴权、支付、提现等）有逐端点契约测试：断言 method、path、payload，**用真实调用记录**，不做源码文本匹配。

## 按需读取

新增或调整自动检查时查 [机器校验示例](references/enforcement.md)。已有项目继续执行生效的检查。

React、Next 与 React Native 项目查 [React 实现](references/react.md)。

uniapp 项目查 [uniapp 实现](references/uniapp.md)。
