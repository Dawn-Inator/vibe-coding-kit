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
