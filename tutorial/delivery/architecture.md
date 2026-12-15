# 接入测试架构检查

先读[项目测试架构规范](../../guidance/test-architecture.md)了解分层和所有权，或直接按下面的例子接入。架构检查运行于 Node 26.x，只读取本地文件，不启动测试进程、数据库、网络请求或远端工作流。

## 1. 启用与撤回

在已存在的空目录中，指定 Kit 的真实路径。已有项目把 `/path/to/kit/cli.mjs` 替换为 `.vibe-coding/kit/cli.mjs`。示例文件只在明确选择 `--example yes` 时复制。

```sh
node /path/to/kit/cli.mjs delivery init --project-root . --components quality,architecture,release --example yes
node /path/to/kit/cli.mjs delivery architecture check --project-root .
node /path/to/kit/cli.mjs delivery doctor --project-root .
```

示例应列出订单单测、库存单测、库存契约、客户端单测和两个发布场景，共六个套件。`active` 只表示相关组件已启用。运行测试和查询回执见[离线演练](quickstart.md)。

- 新项目只需要模块验收时选择 `quality,architecture`。启用架构检查需要 quality 的模块清单。release 关闭时，登记的集成文件仍检查归属和存在性，显示 `active: false`，跳过发布命令绑定检查。
- 已启用 quality 和 pool 的项目可以执行下列升级预览。`--components` 应包括所有当前启用的组件。确认计划后去掉 `--check`。不使用示例时，把登记表和质量、发布配置改为实际路径与项目 ID。安装器不会分析现有仓库并自动登记测试。
- 单独检查退出 0 表示登记关系通过，退出 1 表示配置错误或存在阻断项。`delivery doctor` 启用后自动附加 `architecture` 报告，同时仍检查托管模板的原始摘要。项目修改模板后可能出现 `modified`，用独立检查判断架构是否合规，不要为清除提示而覆盖项目配置。
- 停用只移除检查入口和 doctor 联动，保留登记表、测试和已有回执。未启用时不要求登记表。组件不会自动修改 Git Hook、CI 或任何模块的验收判定。

```sh
node .vibe-coding/kit/cli.mjs delivery upgrade --components quality,pool,architecture --project-root . --check
node .vibe-coding/kit/cli.mjs delivery disable --components architecture --project-root .
```

## 2. 把真实模块接入标准目录

以下是一个独立的最小接入示例，只启用 `quality,architecture`，不用复制演练项目。假设 `apps/orders/src/total.mjs` 已导出接收整数分数组的 `total`。先写 `apps/orders/tests/unit/total.test.mjs`。

```js
import assert from 'node:assert/strict';
import { total } from '../../src/total.mjs';

assert.equal(total([125, 375]), 500);
assert.equal(total([]), 0);
console.log(JSON.stringify({ passed: 1, failed: 0, skipped: 0 }));
```

这里两个断言组成一个场景。断言失败会提前退出。真实框架用[计数适配器](reporters.md)从报告读取实际计数，不能在执行前或 finally 中无条件输出成功。

将以下配置放在 `.vibe-coding/delivery/quality.json`。

```json
{
  "version": 1,
  "project": "shop",
  "modules": [{
    "id": "orders",
    "inputs": ["apps/orders/src", "apps/orders/tests"],
    "tasks": [{
      "id": "unit",
      "command": ["node", "apps/orders/tests/unit/total.test.mjs"],
      "requires": ["node"],
      "timeoutMs": 10000,
      "report": "counts"
    }]
  }]
}
```

再填写 `engineering/testing/registry/suites.json`。两个文件只通过 ID 关联。执行命令只在质量清单中维护一次。

```json
{
  "version": 1,
  "project": "shop",
  "scanRoots": ["apps", "engineering/testing"],
  "modules": [{
    "id": "orders",
    "root": "apps/orders",
    "owner": "checkout-team",
    "suites": [{
      "task": "unit",
      "kind": "unit",
      "files": ["apps/orders/tests/unit/total.test.mjs"]
    }]
  }],
  "integrations": []
}
```

运行 `delivery architecture check`，确认 `quality/orders/unit` 对应 L1、正确负责人和文件。此例没有启用证据复用。正式发布前另按[质量](quality.md)和[发布](release.md)要求建立依赖证明。

要增加跨服务下单场景，启用 release，在同项目 `release.json` 的 `integrations` 中定义命令、输入与超时，在登记表的 `integrations` 数组增加如下条目。场景放在模块根目录之外，命令需要明确包含文件或发现目录，输入还须覆盖场景使用的代码和数据。

```json
{"integration":"checkout","kind":"e2e","owner":"checkout-team","files":["engineering/testing/e2e/checkout.spec.ts"]}
```

### 独立验收的共享包

如果 `packages/pricing` 本身也登记为模块，默认它的所有文件都是私有的。维护者可在该模块的登记中增加 `"publicInputs": ["packages/pricing/public"]`。这里用项目相对路径，必须指向自身根目录下实际存在的文件或子目录。提供方的 `inputs` 要覆盖它。订单和库存两个消费者各自将 `packages/pricing/public` 添加到自己的 `inputs`，即可导入其中的公开文件。将 `packages` 加入 `scanRoots`。整个包根目录、未公开的子目录或转引的私有文件仍不能供消费者读取。

## 3. 如何读检查结果

[登记表 Schema](../../schemas/delivery-architecture.schema.json)描述字段。`findings` 中的每项包含 `code`、`path`、`message`，会阻断本次静态检查。`warnings` 供评审核对。报告不会改写已有验收回执。

| 出现的诊断 | 修正方法 |
| --- | --- |
| `invalid-configuration`、`project-mismatch`、`outside-scan`、`overlap` | 检查三个文件中的项目名、字段、所有者、模块根与扫描范围 |
| `unregistered-module`、`missing-module`、`unregistered-command`、`missing-command` | 双向核对模块、任务和发布场景 ID，避免命令或登记孤立 |
| `unregistered-file`、`missing-file`、`empty-file` | 查漏登、改名、被排除的路径和空文件 |
| `duplicate-module`、`duplicate-suite`、`duplicate-file`、`duplicate-command` | 合并同一职责，确保文件唯一归属和命令不重复 |
| `wrong-owner`、`wrong-kind` | 模块的文件留在自己的根下，发布场景放在外部。`tests/<已知类别>/` 应与声明一致 |
| `unwired-file` | 命令参数显式传入登记文件或其发现目录。只写 `npm test` 或使用通配符无法证明关联 |
| `cross-module-input`、`cross-module-import` | 删除对其他模块内部路径的依赖，改用公开契约或提升为跨服务场景 |
| `missing-input`、`missing-path`、`symlink` | 补全任务输入、修复丢失文件或使用项目内真实路径 |
| `identical-content`、`unresolved-reference` | 警告。核对重复文件或静态分析无法解析的引用 |

### 检查边界

- 按 `scanRoots` 扫描，目录必须存在。自动发现常见 `*.test.*`、`*.spec.*` 的 JS/TS 文件、`__tests__` 中的 JS/TS、Python 的 `test_*.py`、`*_test.py`、`test.py`、`tests.py`、Go 的 `*_test.go` 及 `*Test.java`、`*Test.kt`、`*Test.swift`。其他命名显式登记。业务目录不在扫描范围时无法发现遗漏。
- 路径用项目相对路径，禁止绝对路径、反斜线、上跳和符号链接。跳过 `.git`、`.vibe-coding`、`.kit-delivery`、`.venv`、`node_modules`、`__pycache__`、`coverage`、`dist`、`.next`。登记表、单个受检查的源码文件上限为 2 MiB。
- 对 JS/TS 的常见单行字面量相对 import、export、require 以及能映射到项目路径的 Python 导入做静态检查，可沿已扫描文件递归。多行、注释、路径别名、动态计算、包解析、其他语言可能漏报或误报。保留语言原生的依赖边界检查和运行证明。
- 文件路径出现在命令中只说明声明关联。守卫不执行框架收集，不判断断言语义或数据库隔离。零用例、失败、跳过、超时和缺失报告由质量或发布运行器判定。

### 文件分片与并行警告

同一个质量任务可按文件分片；登记表中对应 suite 的 `files` 必须与任务的
`shardFiles` 完全一致，各文件只能出现一次，且全部受模块 `inputs` 覆盖。
`command` 使用一个独立的 `{files}` 参数，由质量运行器替换为该分片的文件路径。
例如已有两个独立的 Node 测试文件时：

```json
{
  "id": "unit",
  "command": ["node", ".vibe-coding/kit/src/quality/counts-adapter.mjs", "node-test", "{files}"],
  "shardFiles": ["apps/orders/tests/unit/total.test.mjs", "apps/orders/tests/unit/tax.test.mjs"],
  "shardCount": 2,
  "requires": ["node"],
  "timeoutMs": 30000,
  "report": "counts"
}
```

把相同两个路径登记到该模块 `unit` suite 的 `files`。文件内容、导入和其他依赖
也要包含在模块输入中。分片不适用于依赖共享进程状态或固定端口的测试；先改为
独立临时资源。框架适配器与 worker 限额见[计数适配器](reporters.md)。

检查器对明显的单 worker 参数（除非任务附有非空 `reason`）、过宽发现或超过
50 个文件的套件、源码中可见的固定端口监听给出 `serial-execution`、
`broad-suite`、`fixed-listener` 警告。这些警告不阻断检查，也不能穷举动态配置
或证明测试安全并行。依赖与独占约束由质量运行器的任务校验负责。

多文件任务设置 `shardCount: 1` 且没有填写非空 `reason` 时，检查器给出
`serial-shards`。发布场景命令中的明显单 worker 参数也会按相同方式给出
`serial-execution`；多个发布场景设置 `maxParallel: 1` 会给出 `serial-release`，
提醒复核全局限制。这些均为提示，不会改变执行配置或阻断检查。
