## 4. 设计 token 单一字面量源

**为什么**:颜色/间距字面量散落在业务样式里,主题切换(暗色、品牌升级)就变成全仓库搜索替换。

**规则**
- 字面量值(`#7c3aed`、`16px`)只出现在 token 源文件;其余一律引用 token。
- 语义层(`--color-surface`)引用原始层(primitives);暗色主题只是同一语义名在另一 scope 的重新赋值,
  且只有一处定义。
- 业务代码不得硬编码颜色/间距;新增视觉值先加 token。

**机器强制**:stylelint 禁字面量 + 脚本校验 token 文件的 import 顺序与"谁能定义字面量"。

### React(Next/RN)落地
Web:CSS 变量(`:root` + `[data-theme='dark']`)或 TS token 对象,stylelint:
```json
{ "rules": { "color-no-hex": true, "declaration-property-value-disallowed-list": { "/^(color|background|border)/": ["/^rgba?\\(/", "/^hsla?\\(/"] } },
  "overrides": [{ "files": ["packages/tokens/**"], "rules": { "color-no-hex": null } }] }
```
React Native 没有 CSS:token 是 TS 对象,用 ESLint `no-restricted-syntax` 匹配样式里的字面量
`/^#[0-9a-f]{3,8}$/i`(规则只作用于 `StyleSheet.create` 与 `style=` 附近,避免误伤普通字符串)。

### uniapp 落地
变量定义在 `uni.scss`(全局注入),页面 `<style lang="scss">` 只写 `$color-primary` 等变量;
stylelint 同样启用 `color-no-hex`,`uni.scss` 通过 overrides 豁免。小程序不支持部分 CSS 变量特性,
所以 SCSS 变量是主路径;若同时需要运行时换肤再叠一层 CSS 变量,但字面量仍只在 token 源。

### advisory → hard 升级路径
1. **advisory**:规则 `warn`/脚本默认 exit 0,只打印命中,记录存量数量;
2. **baseline**:存量进 baseline 文件,新增命中才失败("只拦新增");
3. **hard**:存量清零(或明确豁免清单),规则升 `error`、baseline 删除。
每一步都应在 PR 里可见,且新增的检查脚本要有"自检探针"(故意写坏的样例必须被报出),避免检查
脚本自己坏了而恒绿。升级节奏与门禁分级见 [backend-governance-ratchets](../../backend-governance-ratchets/SKILL.md)。
