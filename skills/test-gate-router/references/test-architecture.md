# Author or move a test suite

Start with the project's test policy. For the Kit baseline consult `.vibe-coding/kit/guidance/test-architecture.md` and `.vibe-coding/kit/tutorial/delivery/architecture.md` in the consuming project. In a Kit checkout omit the `.vibe-coding/kit/` prefix. Keep existing project decisions and check whether the optional delivery components are enabled.

## Decide the owner before writing

1. Name the user-visible behavior or engineering invariant, a successful example and a failure example. Find existing suites and shared helpers. For fixes preserve both the local regression and the same-class defense.
2. Assign one owner and one execution ID. Keep unit tests, isolated integrations and fixed-contract tests in the owning module. Move scenarios needing several live implementations to the release integration layer. Tooling and guards can have their own module. Record the layer separately from the runner.
3. Name every input including fixtures, shared utilities, lockfiles and contracts. Identify writable state, the isolation key and cleanup path. Do not use production data or signing credentials. For database work consult the project's database isolation policy.
4. Choose a real assertion at the affected boundary. Make time and randomness reproducible. Keep substitutes at explicit boundaries and fixtures private until their behavior can be shared. Prefer a focused rule over a whole-tree scan.

## Record the decision with the change

For a new family, include the following information in the design or review. Avoid a second permanent manifest.

| Decision | Record |
| --- | --- |
| Scope | Owner, module or cross-service scenario, level, behavior, negative case |
| Inputs | Source, test files, shared contract/version, dependencies, isolation and cleanup |
| Execution | Task ID, discovery path, command authority, requirements, budget and trigger |
| Evidence | Counts, expected failure signal, receipt location and conditions for reuse |
| Cross-file rule | Invariant, counterexample, scan boundary, maintenance owner and retirement condition |

## Wire and verify

- When delivery is enabled, edit `.vibe-coding/delivery/quality.json` for module tasks or `release.json` for integration scenarios. Keep the project ID consistent. Declare all inputs and use a counts adapter. Do not duplicate commands in the registry.
- When architecture is enabled, update `engineering/testing/registry/suites.json` and the affected scan roots. Resolve moved files, removed tasks and command paths in one change. The independent audit is mandatory only for formal release; pre-commit is explicit opt-in. For an authorized audit use `node .vibe-coding/kit/cli.mjs delivery architecture check --project-root .`. Check both findings and warnings. Never enable optional components just to make a check available.
- Verify authorization separately before running tests. When allowed, check discovery and the actual assertions, failure path and isolation. Preserve module receipts across unrelated retries. Report unexecuted checks explicitly. A static audit, disabled integration, zero tests or a batch exit code cannot certify module acceptance.

- Default to parallel execution across modules and independent tasks. Declare actual dependencies and exclusive resource locks with reasons, isolate seeded fixtures and cleanup, bound CPU/memory and avoid nested fan-out. See `.vibe-coding/kit/guidance/test-parallelism.md` for declarations, sharding and mutex limits.
