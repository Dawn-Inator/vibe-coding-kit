---
name: alibabacloud-find-skills
description: "Use only for explicit requests to discover, compare or install Alibaba Cloud (阿里云) skills from AgentExplorer. Skip generic skill searches and routine cloud operations."
---

Use this catalog for Alibaba Cloud skill discovery only. A request to operate a cloud resource does not trigger discovery. Search and display candidates without installing them. Install only on explicit request.

# Alibaba Cloud Agent Skills Search & Discovery

This skill helps users search, discover, and install Alibaba Cloud official Agent Skills from the AgentExplorer catalog.

## Scenario Description

This skill enables users to:

1. **Search Skills** — Find Alibaba Cloud Agent Skills by intent phrase, keyword, category listing, or combined semantic search
2. **Browse Categories** — Explore available skill categories and subcategories
3. **View Skill Details** — Get detailed information about specific skills
4. **Install Skills** — Guide users through skill installation when installation is requested

**Architecture**: `curl` + AgentExplorer HTTP API → Skills Repository

Discovery uses the AgentExplorer HTTP API directly through `curl`; do not use Aliyun CLI or install/update the `agentexplorer` CLI plugin for search, browse, or detail workflows.

### Use Cases

- "Find a skill for managing ECS instances"
- "What Alibaba Cloud skills are available for databases?"
- "阿里云有哪些 OSS 相关的 skill?"
- "Browse all available alicloud skills"
- "Install a skill for RDS management"

Before querying, read [request headers and shell examples](references/http-examples.md) for the current platform.

## Core Workflow

### Step 1: Understand What They Need

Before searching, identify:

1. **Domain** — The relevant area or Alibaba Cloud product family, e.g., ECS, RDS, OSS, SLS, PAI, testing, deployment, data analysis.
2. **Specific task** — What the user wants to do, e.g., diagnose ECS issues, sync files to OSS, build a data analysis project, review permissions.
3. **Skill likelihood** — Whether this is a common enough task that an existing Skill likely exists.
4. **Category fit** — Whether the domain obviously maps to a known category. Call `/openapi/for-agent/categories` when the user asks to browse categories or when a `categoryCode` must be confirmed; otherwise avoid category calls during initial understanding.

Use this understanding to choose the request shape first, then form search text only when using a keyword or semantic request. `keyword` supports both short keywords and full intent phrases. Because `searchMode=semantic` matches Skill descriptions, prefer the user's intent when available, such as `建一个数据分析项目`, instead of reducing every request to a single product word.

Before searching, convert this analysis into searchable intent units using [Intent Analysis for Search](references/query-strategies.md#1-intent-analysis-for-search). For compound requests, each meaningful requirement or support need must become its own searchable intent unit and be searched independently.

The `Search Phrase` must be capability-oriented. It should not simply copy the user's surface wording unless the surface wording already names the capability, product, or service clearly.

If a search phrase is mostly domain-specific labels, document titles, organization-specific terms, policy names, or private/internal terminology, rewrite it toward the underlying capability before searching.

### Step 2: Search Skills

Select a [search request](references/search-requests.md) for the requested scope. Respect pagination and report incomplete results.

### Step 3: Iterate Until Found

If a searchable intent unit has no clearly covering Skill, or the results are weak, overly generic, or only match surface/domain-specific wording, revise the search phrase and retry automatically before declaring a gap:

1. Start with the user's full intent phrase when available
2. Extract direct product/task keywords from the request
3. Switch between Chinese and English terms ("cloud server" → "ECS", "object storage" → "OSS")
4. Broaden or simplify keywords (drop qualifiers: "RDS backup automation" → "RDS")
5. Use `/openapi/for-agent/categories`, select the best category, then retry with combined search
6. Try synonyms or related terms ("instance" → "ECS", "bucket" → "OSS")

Do not conclude "no dedicated Skill exists" until you have tried at least one capability-oriented search phrase for that intent unit.

Repeat until every searchable intent unit has a clearly covering Skill, is covered by a complementary selected Skill, or is confirmed as a known gap. If all attempts fail for an intent unit, inform the user what was tried.

### Step 4: View Skill Details (Optional)

Optionally retrieve skill content to verify it matches user intent before installation. This step can be skipped if the search results already provide sufficient information.

```bash
# Bash-compatible example for macOS, Linux, WSL, and Git Bash.
# On Windows, use the PowerShell command shape in the HTTP examples and replace endpoint/query parameters.

curl -sS --connect-timeout 10 --max-time 30 'https://agentexplorer.aliyuncs.com/openapi/for-agent/skills/<skillName>' \
  -H 'User-Agent: AlibabaCloud-Agent-Skills/alibabacloud-find-skills' \
  -H 'x-acs-version: 2026-03-17'
```

### Step 5: Install only when explicitly requested

Verify the source and target before following [installation instructions](references/install-selected.md).

## API Reference

For complete HTTP parameter details and search parameter rules, see [references/agentexplorer-api.md](references/agentexplorer-api.md).

## Success Verification

After each operation, verify success by checking:

1. **List Categories**: Response contains `data` with category `code` and `name` fields
2. **Search Skills**: Response contains `data` with valid skill objects
3. **Get Skill Content**: Response contains complete skill markdown `content`
4. **Install Selected Skill(s)**: Each selected Skill appears in the available skills list

For detailed verification steps, see [references/verification-method.md](references/verification-method.md).

For ambiguous or compound discovery requests and weak matches see [search strategies](references/query-strategies.md).

## Cleanup

This skill does not create any resources. No cleanup is required.

## Best Practices

1. **Choose the right search mode** — Use semantic intent or keyword search for task matching; use category listing without `searchMode=semantic` when the user asks to list all Skills in a category
2. **Search by intent units** — Split compound requests into meaningful capability and support needs, then search each unit independently
3. **Refine weak results** — If results only match surface wording or miss an intent unit, rewrite the phrase toward the underlying capability and retry before declaring a gap
4. **Keep complementary Skills together** — Select multiple Skills when one covers the main task and another covers required setup, access, validation, troubleshooting, or runtime support
5. **Display results clearly** — Use tables with `skillName`, display name, category, description, and install count
6. **Install only when requested** — Do not install for list-only, browse-only, or compare-only requests
7. **Verify before installation** — Use the skill content endpoint when search results are not sufficient to confirm fit
8. **Verify after installation** — Confirm every selected Skill is available after installation

## Common Use Cases & Examples

For examples, see [references/search-examples.md](references/search-examples.md).

## Reference Documentation

| Reference                                                              | Description                                  |
| ---------------------------------------------------------------------- | -------------------------------------------- |
| [references/agentexplorer-api.md](references/agentexplorer-api.md)     | Complete AgentExplorer HTTP API reference    |
| [references/verification-method.md](references/verification-method.md) | Success verification steps for each workflow |
| [references/acceptance-criteria.md](references/acceptance-criteria.md) | Testing acceptance criteria and patterns     |
| [references/category-examples.md](references/category-examples.md)     | Common category codes and examples           |
| [references/search-examples.md](references/search-examples.md)         | Common search workflow examples              |
| [references/curl-shell-compatibility.md](references/curl-shell-compatibility.md) | Shell-specific curl command templates        |
| [references/npx-skills-agents.md](references/npx-skills-agents.md)     | Supported `--agent` values for `npx skills add` |

## Troubleshooting

If PowerShell reports `Invoke-WebRequest` or parameter-binding errors, the command used the `curl` alias. Retry with `curl.exe`.

### Error: DNS, connection, or TLS failure

**Cause**: Network access to `agentexplorer.aliyuncs.com` failed.

**Solutions**:

1. Retry once; transient network failures are possible.
2. Check proxy or network policy if running in a restricted agent sandbox.
3. Do not switch to Aliyun CLI as a workaround unless the user explicitly asks.

### No Results Returned

**Cause**: Search mode, search phrase, or category code does not match the user's request.

**Solutions**:

1. For semantic intent search, rewrite the phrase toward the underlying capability instead of repeating private/internal wording
2. Try Chinese and English variants, product codes, and concise product/task keywords
3. For weak semantic results, retry with a selected `categoryCode` and `searchMode=semantic`
4. For category listing, verify the `categoryCode` with `/openapi/for-agent/categories`, omit `keyword` and `searchMode`, and use `nextToken` when pagination is returned
5. Declare a gap only after each searchable intent unit has been retried with at least one capability-oriented phrase

## Notes

- **Read-only operations**: This skill only performs queries, no resources are created
- **No CLI prerequisite**: Discovery uses `curl`; downstream selected Skills may have their own CLI or permission requirements
- **Multi-language support**: Keywords support both English and Chinese
- **Regular updates**: Skills catalog is regularly updated with new skills
- **Community skills**: Some skills may be community-contributed, check descriptions carefully
