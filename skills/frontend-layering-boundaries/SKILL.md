---
name: frontend-layering-boundaries
description: "Use for frontend implementation or review to check reuse, public entry points, platform adapters, complexity budgets and design tokens."
---

# Frontend Layering & Boundaries

和 [backend-layering](../backend-layering/SKILL.md) 同一思路:前端架构规则如果只靠评审"恰好
注意到",就会在赶工时被绕过。本 skill 把四类规则变成脚本能判定的事实。「基线只减不增」的通用
机制(baseline 文件、更新规则、advisory → strict)见
[backend-governance-ratchets](../backend-governance-ratchets/SKILL.md),这里只讲前端特有部分。

下文路径(`src/features`、`@/lib/platform`)和阈值都是**示例值**,按项目调整;不变量才是重点。

## 先查再复用

新增或修改组件、hook、工具或 adapter 前,先查项目启用的前端复用目录,再搜索相关实现、公开入口、示例和测试。优先复用或扩展已有权威所有者;只有现有能力确实不满足时才新增,并在变更说明中解释具体缺口。相似外观不代表行为、可访问性或平台契约相同;保持 feature 边界和平台 adapter 的归属。

项目可选启用自有目录:默认 `registries/architecture/frontend-components.json` 是人工维护的精选源,由 `contracts.reuseCatalogs` 配置路径;`doc/frontend-components.md` 是带来源标识、确定性生成的非权威视图。代码和类型仍是 API 真源,无需罗列每个私有 TSX。公开能力新增、迁移或退役时同次更新目录;既有未启用项目无需创建目录。启用后用 `reuse-catalog check|regen --project-root <root>` 检查或生成,目录不能替代源码搜索,也不声称自动发现语义重复。详见 [前端契约](../../tutorial/06-codebase-architecture/frontend-contracts.md)。

## 1. 模块只经公开入口互相引用

**为什么**:feature 之间一旦深路径 import(`@/features/order/internal/utils`),内部文件就成了
隐式公共 API,重构一个目录会炸一片调用方。

**规则**
- 每个 feature/模块只有一个公开入口(`index.ts`,uniapp 同理);其他模块、路由/页面层只能 import 入口。
- 基础设施层(`lib/`、`utils/`)不得反向依赖 feature。
- 共享包有**依赖矩阵**:如 `types` → 无依赖;`api-client` → `types`;`ui` → `types`、`tokens`;
  应用 → 任意包;包永不依赖应用。矩阵写成数据,由脚本读各 `package.json` 与 import 校验。

**机器强制**
- ESLint `no-restricted-imports` 拦深路径(快反馈,编辑器内可见);
- 一个独立的架构检查脚本校验依赖矩阵、循环依赖、禁用依赖清单(ESLint 不擅长跨包图);
- 新增 feature 用脚手架生成,默认带 `index.ts`。

### React(Next/RN)落地
```js
// eslint.config.mjs —— 路由层只能碰 feature 入口,lib 层不许碰 feature
{ files: ['src/app/**/*.{ts,tsx}'],
  rules: { 'no-restricted-imports': ['error', { patterns: [
    { group: ['@/features/*/*'], message: 'Import feature public API (index) only.' } ] }] } },
{ files: ['src/lib/**/*.{ts,tsx}'],
  rules: { 'no-restricted-imports': ['error', { patterns: [
    { group: ['@/features', '@/features/**'], message: 'lib must not depend on features.' } ] }] } },
```
Monorepo 另加 `eslint-plugin-boundaries` 或 `dependency-cruiser` 做矩阵/循环检查。

### uniapp 落地
结构相同(`src/features/<name>/index.ts`、`src/pages/**` 只 import 入口)。别名在 `vite.config`/
`tsconfig` 的 `paths` 里配 `@/`,ESLint 规则与上面完全一致(vue 文件需 `vue-eslint-parser`,`files`
加上 `**/*.vue`)。pages.json 中的页面路径不受此规则约束,但页面文件本身受。

## 2. 原生/平台 SDK 收口到 adapter 层

**为什么**:feature 直接调用 `Capacitor.*`、RN 原生模块、`uni.*`/`wx.*`/`plus.*`,会让业务代码绑死
某个运行时,Web/测试环境无法 mock,平台判断散落各处且口径不一(某处漏了 mock 覆盖,e2e 就失效)。

**规则**
- 只有 `platform/`(或 `lib/native/`)下的 adapter 可以 import/调用原生 SDK;对外暴露**带类型的
  最小接口**(`share()`、`getSafeArea()`),并提供 Web/测试 fallback。
- 平台判断(是否原生、哪个平台)只有一个出口函数,feature 不得自己嗅探。

**机器强制**:ESLint 在 `features/**` 里禁 import / 禁全局;adapter 目录豁免。新规则先 `warn`
(advisory),存量清零或进 baseline 后升 `error`。

### React(Next/RN)落地
```js
{ files: ['src/features/**/*.{ts,tsx}'],
  rules: {
    'no-restricted-imports': ['error', { patterns: [
      { group: ['@capacitor/*', 'react-native-*'], message: 'Use a typed adapter from @/lib/platform.' } ] }],
    'no-restricted-globals': ['error', { name: 'Capacitor', message: 'Use platform adapter.' }],
  } }
```
RN 里 `react-native` 本身是框架而非"原生 SDK",只禁第三方原生模块(相机、推送、IAP 等)。

### uniapp 落地
`uni`、`wx`、`plus` 是全局对象,用 `no-restricted-properties` 拦成员访问:
```js
{ files: ['src/features/**/*.{ts,vue}', 'src/pages/**/*.{ts,vue}'],
  rules: { 'no-restricted-properties': ['error',
    { object: 'uni', message: 'Use src/platform adapter (e.g. platform/storage.ts).' },
    { object: 'wx',  message: 'Use src/platform adapter.' },
    { object: 'plus', message: 'Use src/platform adapter.' } ] } }
```
adapter 内部用条件编译(`#ifdef MP-WEIXIN`)隔离多端差异,feature 只看到统一接口。需要放行的
纯 UI API(如 `uni.showToast`)应在 adapter 里包一层,而不是给 feature 开白名单。

## 3. 体积与复杂度

变更模块体积、复杂度或治理基线时查 [增量检查](references/complexity.md)。保留项目棘轮，禁止提高基线来掩盖新增违规。

## 4. 设计令牌

样式沿用项目令牌。引入新字面量、组件主题或改令牌来源时查 [设计令牌约束](references/tokens.md)。

## 提交前检查
- 新 import 是否走了公开入口?新原生调用是否落在 adapter?
- 有没有新增文件超行数、新依赖、新硬编码颜色?若有,是在修 baseline 而不是加进 baseline?
