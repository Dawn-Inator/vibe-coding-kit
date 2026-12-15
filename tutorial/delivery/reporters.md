# Structured test counts adapters

These adapters run trusted project tools and print exactly one final JSON line
`{"passed":N,"failed":N,"skipped":N}` for a quality task with `report: "counts"`.
The command returns nonzero for a failing subprocess, failed or skipped tests,
flaky Playwright tests, zero passes, missing/invalid reports or output limits.
When the adapter cannot obtain evidence, it prints zero counts and returns
nonzero; zero is never evidence of success. The caller must check the exit code.

Examples in a project root (adjust test paths to your project):

```sh
node .vibe-coding/kit/src/reporters/cli.mjs pytest tests/unit
node .vibe-coding/kit/src/reporters/cli.mjs vitest tests/unit
node .vibe-coding/kit/src/reporters/cli.mjs playwright tests/e2e
```

In `quality.json`, a task may use, for example:

```json
{"id":"unit","command":["node",".vibe-coding/kit/src/reporters/cli.mjs","vitest","tests/unit"],"requires":["node"],"timeoutMs":30000,"report":"counts"}
```

Pytest uses `python3 -m pytest` and JUnit XML; the project supplies Python and
pytest. Vitest and Playwright use the project's `node_modules/.bin` executable
and their JSON reporters. Install and pin these tools yourself. Node's built-in
`--test` adapter is at `.vibe-coding/kit/src/quality/counts-adapter.mjs`; follow
that adapter's usage for Node tests. The adapter does not use a shell; arguments
are passed as individual argv entries. Reporter, output and config override
flags are rejected to preserve the report destination. The project and its test
configuration are trusted code and are not sandboxed.

Both combined process output and the report file are bounded at 4 MiB. Excess
output fails the adapter. Reports are written to a private temporary directory
and removed after execution. Process logs are not retained; run the test tool
separately when diagnostic logs are needed. The outer quality runner owns the
timeout and process lifecycle. Playwright's flaky count is treated as failed;
skips remain visible and block passing even if the underlying runner exits zero.
These adapters are not substitutes for integration environment, coverage,
security or toolchain equivalence checks.

When a trusted scheduler explicitly sets `KIT_DELIVERY_WORKERS=1`, the Node
adapter passes `--test-concurrency=1`, Vitest passes `--maxWorkers=1` and
`--minWorkers=1`, and Playwright passes `--workers=1`. Conflicting worker flags
are rejected rather than silently overriding the scheduler. With the variable
absent, existing runner behavior is unchanged. Only the value `1` is supported.
Pytest core runs serially; plugin/configured parallelism is not constrained by
this switch, so configure those plugins separately and review project settings.
`KIT_DELIVERY_WORKERS` is a process-level limit, not isolation of fixed ports,
shared databases or other external resources.

For file-level shards, see the exact `shardFiles`, `shardCount` and `{files}`
recipe in [the architecture tutorial](architecture.md). The adapter runs once
for each file shard; the quality runner aggregates and validates its evidence.
