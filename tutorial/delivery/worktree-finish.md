# Concurrent worktree delivery

## Rollout

Use Node 26. Keep the existing adapter and collect a baseline in the consumer.

```sh
node .vibe-coding/kit/cli.mjs worktree metrics --since 7d
```

The shared Git state directory retains up to 500 local finish records. Branch labels are hashed.
Duration and phase summaries are in milliseconds. Repeated phase visits are summed per run.
Incomplete and unreadable records are counted separately. Lock time covers work inside the shared
finish lock, including inline delivery and cleanup. A timing record never grants acceptance.
Compare equivalent changes and compare the time to a confirmed downstream revision separately.

### Verify outside the shared lock

In the consumer's existing project configuration set `worktrees.verifyOutsideLock` to true.
Ensure all active clients support the mode and that concurrent checks have isolated outputs,
databases, credentials and ports. The project must bound expensive concurrent jobs. Keep all
mandatory candidate checks. The adapter must accept an immutable Git object id as
`verifyCandidate.context.remoteRef` and `baseSha`. Use `remoteTrackingRef` for display.
Review hooks that previously relied on serialization or resolved a moving branch themselves.

For a single cross-worktree verification lane set `worktrees.serializeVerification` to true.
This queues expensive verification locally before fetching the base. The verification lane
is released before joining the landing queue. Its hold budget starts when the lane is acquired.
Queue waiting and adapter execution retain their separate limits. It can overlap delivery of an earlier
revision. Measure its wait separately in verificationQueue. Existing clients must upgrade
before they can participate in this coordination.

A per-worktree lease protects preparation. Finish integrates and validates a candidate, then
acquires the shared lock to check the target, run final admission and push the verified SHA.
If the target moved, it leaves the shared lock and starts a new round, up to five rounds.
A conflicting rebase, changed candidate or ambiguous push requires inspection. Never force push.
The current implementation re-runs the full project verifier on replan. No test result is
automatically imported from disk. With this setting alone, afterLand still runs under the shared lock.

### Optional delivery queue

Only enable `worktrees.queuedDelivery` together with outside verification, a trusted v2
adapter and either a scheduled worker or `worktrees.awaitDelivery`. Use a single host and a shared per-repository Git state directory
on local storage. Different clones, hosts and independent pushers do not share this queue.
Do not use this mode for projects requiring every remote update to be discovered across hosts,
or without a safe policy for main advancing during delivery. Use protected target branches.
The queue records one tip per managed push. Each revision is delivered by default.

With `worktrees.awaitDelivery: true`, finish confirms the push and durable job under the
shared lock, then releases it. The original process keeps the per-worktree lease, waits
for earlier deliveries and drains through its own job from the verified checkout. This
allows another finish to land during delivery. The project must support earlier jobs
with its current policy. Waiting for another worker is bounded by the configured lock
budget. Each hook retains its own timeout. Compare the separate `delivery` phase with
`lockHeldMs`. A failed worker leaves the checkout for inspection. An interrupted
process needs recovery by the next finish or the explicit worker below.

For projects where only the latest live tip may publish, additionally enable
`worktrees.allowSuperseded: true`. The adapter may return `{ supersededBy: sha }`
only after verifying that all previous effects are settled and a later tip is authoritative.
Kit requires a later ready job for that target, live remote ancestry and a transactional
recheck. The old job becomes `superseded`, excluded from completed jobs. Finish reports
`landed_superseded` and cleans its checkout. This is source success only. Verify the
successor's receipts before release. Uncertain effects require explicit reconciliation.
Use the same upgraded Kit on all clients. Older readers see these jobs as uncertain.
Drain and inspect the queue before disabling this mode or rolling back.

The adapter exports schemaVersion 2 with named handlers for all four of these hooks in addition
to its existing checks. Keep each handler in the project's trusted adapter module.

| Hook | Required behavior |
| --- | --- |
| planDelivery | Pure, fast decision before push. Return the string queue or inline. Missing or invalid responses block push. |
| afterLand | Synchronous fallback for inline plans and configurations with queueing off. |
| executeDelivery | Check the configured canonical destination and read the exact landed head from Git. Persist idempotent per-target receipts and return done only after remote confirmation. |
| reconcileDelivery | Read actual external state after a failure or interruption. Return done if confirmed, retry if repeating the effect is safe, or unknown to block. |

From a trusted maintained checkout with the same common Git directory run these commands.

```sh
node .vibe-coding/kit/cli.mjs worktree delivery
node .vibe-coding/kit/cli.mjs worktree delivery --execute yes --remote origin --base main
```

The first command lists jobs. The second drains a bounded snapshot and exits nonzero on a
blocked job. Arrange recurring invocation in the project's existing trusted executor. No daemon
is installed. Use a stable worker checkout with reviewed policy. It receives id, head, remote,
baseBranch and remoteRef. Never use working directory contents as an implicit source snapshot.
Version project policies so workers can safely handle outstanding revisions.

SQLite records an intent before pushing. Push confirmation makes it ready. An interrupted intent
requires fresh remote ancestry proof. Absent or unknown revisions block the queue. Investigate
the actual destination and remote history before resolving an intent. Only after definitive
rejection may a trusted operator use rejectDelivery with the matching generation token in
src/delivery/queue.mjs. Never clear an uncertain external effect by deleting the database.
A dead worker or failed publication requires project reconciliation. The job id is stable
across retries. Module success, source landing and release approval remain separate.

For rollback, pause producers, reconcile and drain outstanding work, then disable queueing
before removing v2 handlers. Disable outside verification separately to restore the original
verification path. Retain the database and receipts through recovery.

## Project-owned test planning

Use `src/quality/impact.mjs` in a trusted project verifier. Declare literal file or directory roots,
module dependencies, task ownership and the existing parallel task DAG. Compute changed paths
from two full revisions with gitChangedPaths. planImpact selects downstream consumers and required
prerequisites. Supply shared policy paths as globalInputs. Unknown paths, empty diffs and
unassigned tasks cause full selection. Invalid graphs stop execution. Review mappings against
the previous verifier before relying on them.

runImpactPlan accepts a private createEvidenceSession, candidateSha, contextFor and optional
limit, signal and onResult. Its executor returns a matching task id and status. Reuse lasts
only for the lifetime of that coordinator process. Explicit deterministic and isolated flags,
complete policy, environment, input and dependency SHA-256 digests, and reusable prerequisites
are required. The project computes these digests from immutable inputs including the actual
tools and test definitions. Omit them if completeness cannot be established. Keep final
candidate and release decisions bound to the actual revision. Never accept candidate-authored
JSON as trusted proof.

For local resource-aware admission opt into `delivery quality run --adaptive yes` or
`delivery quality retry --adaptive yes` with the usual revision and module options.
Local load and free memory can reduce new admissions. Existing hard limits, isolation and
cross-process leases still apply. The feedback loop is per process and cannot infer remote load.

## Release policy

To require confirmed delivery in a release environment, set that environment's
`requireDelivery` to true in `.vibe-coding/delivery/release.json` and configure an
`adapters.verifyDelivery` command. The project must verify the actual destination and
every required service receipt. The local queue's done flag alone cannot prove delivery.
The command receives project, revision, environment and artifactSha256 (possibly null)
as JSON on stdin. Echo all four fields, confirmed set to true and a stable proofDigest
of the verified evidence (64 lowercase SHA-256 hex characters). Changing the proof
invalidates the candidate. Preserve the proof across retries of the same validation.

## Reusing individual checks

An adapter may use `runCandidateSuites` to run independent suites with a
bounded limit. Declare all exclusive resources on each suite. The first
failure stops admission and drains running suites. Require every selected
result to pass. Resources coordinate one plan only.

Within an isolated suite, opt in only deterministic, side-effect-free commands
with non-sensitive stdout. Give `createCandidateChecks` the exact clean
candidate, project, trust domain, TTL in milliseconds and a synchronous
`fingerprint()` returning SHA-256 policy, dependency and environment digests.
Include tool binaries, ignored inputs and any per-command differences
(`context`). Leave exclusions empty unless a path cannot affect the command.
The tree, including gitlinks, binds the result across equivalent commits.
Run all assertions on replayed output. Call `finish()` only after all checks
and postconditions pass. Propagate any error to reject the candidate.

Private signed receipts in the common Git directory assume a trusted local
POSIX account and checkout. Never share that account with untrusted jobs.
Missing fingerprints, unsafe storage or unsupported hosts run cold. Set
`enabled: false` for a fresh run. The optional hook result
`{ verification: { executed, reused, invalidated } }` contributes counts to
finish metrics and never authorizes a push.

### Opting in a Go vet task

Keep the session's exclusions empty. Set a synchronous `scope` callback on
the individual task. `candidateInventory` indexes the verified Git tree once
per session. Its scoped digest binds the exact selected files, modes and all
submodule pins. The final stability check still covers the entire candidate.
A missing path, failed resolver or unsupported scope executes the original
command. Omitting the callback keeps the whole-tree behavior.

For an offline module, verify the module graph and cache before vet. Pass
the graph digest as task `context`, and bind the actual Go environment and
toolchain in the session fingerprint. Include every policy input in
`policyFiles` or the policy digest. Use the same working directory, arguments
and environment for discovery and execution.

```js
const result = checks.run({
  deterministic: true, command: 'go', args, cwd, timeout, context: moduleDigest,
  scope: () => goVetScope({ projectRoot, cwd, args, env, goRoot, moduleCache, policyFiles }),
}, executeVet);
```

Discovery uses read-only `go list -deps -test` for the original target patterns.
Each candidate rediscovers local sources, test imports, local replacements,
embedded assets and module manifests. Unrelated package changes can retain
a hit. Adding a package under a wildcard or changing a transitive input
changes the selection or digest. Local native inputs and vendor mode fall
back to execution. External packages rely on verified dependencies and a
trusted installation. Reject ignored, generated or external inputs that the
project cannot account for. Keep executable tests and artifact creation
outside this scope.

## Sharing verification capacity across worktrees

Use `worktrees.verifyOutsideLock: true` with a positive integer
`worktrees.verificationSlots`. Remove `serializeVerification` when enabling
slots. Existing serial and unbounded configurations retain their behavior.
Use one slot to serialize upgraded clients. Drain older clients before
switching schedulers, since a client using the legacy verification lock
cannot see the resource database.

A slot covers fetch, integration and candidate checks. Waiting uses the queue
timeout or `--no-wait`. Execution gets a fresh hold budget on admission.
Release precedes the push queue. A moving remote requires a new slot and a
fresh verification on the new base. The checkout lease, serialized push and
delivery reconciliation remain in effect.

For synchronous adapter checks, create a runner from the checkout root and
a project-owned capacity map. Run each check with one atomic demand, such as
`runner.runSync({ worker: 1, race: 1 }, () => spawnSync(...))`. Keep the
command timeout, signal and exit checks. Never return a child handle or
detach work. Aggregate `runner.stats()` across suite reports using
`combineResourceStats` and include the fields in the verification result.
For asynchronous workers acquire with `acquireResources` and release in
`finally` after the children exit. Avoid nested acquisitions.

Only one trusted local account and PID namespace sharing the Git common
directory are supported. SQLite transactions span admission or release only.
A waiting job may be passed up to eight times on overlapping capacity when
a different resource blocks it. Live owners never expire. After a crash
check for orphaned children before restarting workers. Unknown PID status
retains capacity. Do not delete the database to unblock a queue.

Compare `candidateWaitMs` (slot admission), `resourceWaitMs` (summed command
queue time), `resourceMaxWaitMs` (longest command wait), `resourceRequests`
and `resourceRunMs` (summed holding time). Concurrent intervals overlap.
For throughput divide completed tasks by wall time from the first submission
through the last completion. Keep failures and retries visible and compare
the same workload with the same warm-up and resource limits.

### Adaptive candidate admission

To opt in, set `worktrees.verificationPressure` to an object alongside
`verificationSlots`. An empty object uses the following defaults.

| Field | Default | New candidates are limited to one when |
| --- | ---: | --- |
| maxLoadPerCpu | 1.5 | One-minute load per available CPU reaches the threshold |
| minFreeMemoryRatio | 0.05 | Available memory falls below this fraction |
| minFreeDiskGiB | 5 | Available space on the state volume falls below this many GiB |

Windows uses CPU busy fraction between samples with a maximum threshold of
95%. Missing or failed probes (including the first Windows sample) also
limit admission to one. Unix memory estimates use macOS memory pressure or
Linux MemAvailable and may differ from container limits. A running owner
keeps its lease. Waiting clients resample outside the database lock.
A candidate admitted under pressure publishes a one-slot limit until release,
including to older static-slot clients. A later recovery can unblock a waiter
behind a normal owner, but cannot expand a pressure-limited owner's lease.
Remove
the object to restore fixed slots. All clients must opt in for consistent
throttling. A one-slot configuration skips sampling.

At admission, Kit also checks up to ten completed runs from the past 24 hours
with valid command timings. If at least three exist and two thirds or more
spent at least 25% as much time waiting for resources as running commands,
that attempt stays limited to one. This ignores candidate queue time.
Diagnostics never certify a check or change a verification deadline.

Use `worktree metrics --since 24h` to inspect duration, candidate and command
wait percentiles. Adaptive counters count admitted attempts and those that
experienced a reduced limit, even when the slot was immediately available.
Throughput counts retained runs ending in the window per hour, once per
finish, with source landings including pending, failed or superseded delivery.
Other distributions use start time. Retention is 500 records per local clone.

### Keep light checks parallel under load

When the project can identify expensive commands, omit
`worktrees.verificationPressure` and keep a fixed `verificationSlots` limit.
The adapter can then throttle only the expensive commands. For example, in
a clone using the default state directory, use the following runner.

```js
const pressure = createVerificationPressure(join(commonDir, 'worktree-guard-state'));
const runner = createResourceRunner(root, { worker: 2, heavy: 2, race: 1, web: 1 }, {
  pressureResource: 'heavy', pressure,
});
runner.runSync({ worker: 1 }, listPackages);
runner.runSync({ worker: 1, heavy: 1, race: 1 }, runRace);
runner.runSync({ worker: 1, heavy: 1, web: 1 }, checkWeb);
```

Import the factory from `src/quality/verification-pressure.mjs`. Use one
probe per runner. It reads the selected state directory on demand, caching
history for 60 seconds and host readings for one second. Under pressure or
unknown host conditions, the shared heavy limit drops to one. Its owner
publishes that ceiling until release. Other resources keep their hard caps.
Light requests bypass sampling and may fill a free worker while a heavy
request waits, subject to the pool's normal fairness rules. Every participating
client must request the same named heavy resource. Drain clients that do not.

`runner.pressureStats()` reports sampled heavy admissions and how many ever
encountered a reduced limit. These are diagnostics only. The existing
`runner.stats()` still measures all command requests, waits and execution.

### Split expensive verification commands

The synchronous helpers in `src/quality/grouped-checks.mjs` take an
`execute(name, command, args, cwd)` callback. It must acquire and release
resources for **each call**, reject nonzero exits, signals, timeouts and
truncation, then return stdout. Do not wrap the whole plan in a lease. Groups
in one suite run in order. Each competes independently with other suites and
worktrees. Keep an overall candidate deadline as well as command deadlines.

* `runGoGroups` supports module-root Go vet, Race and test enumeration with
  literal relative packages or recursive patterns. Discovery uses the same
  build mode and includes test dependencies. A group favors shared nonstandard
  dependencies. Package counts and source/test file weights bound group size.
  An oversized package runs alone. Unsupported invocations run intact. An
  ambiguous plan falls back to the complete original command. Failed commands
  are terminal. Bind vet receipts to the actual arguments and planner version.
* `runVitestGroups` uses Vitest 5 file discovery for a single project.
  Supply the existing test command, arguments, absolute checkout and result
  directories, and a project-owned positive cost estimate per relative file.
  Each invocation gets a new JSON report path. File filters must select the
  exact assigned set. Missing, duplicated, additional, skipped, failed or
  empty test results stop validation. Projects that intentionally allow
  skipped tests should keep their existing runner until those are resolved.

Size groups against measured startup costs and the slowest group. Passing a
subset never establishes that the whole candidate passed.

### Exact-candidate checkpoints

Use `runCheckpoint` from `src/quality/candidate-checkpoint.mjs` only for
independently complete deterministic units. Opt in with `enabled: true`,
a Git common state directory, a project label, the full candidate SHA, a
bounded TTL in milliseconds and a task string identifying the command,
arguments, timeout and validation policy. The synchronous fingerprint must
cover source, tools, installed dependencies and the actual environment.
`dependencyTreeDigest` hashes installed bytes and checks links. Only exclude
known disposable output directories. An unverified initial snapshot produces
a cold execution. A changed final snapshot aborts verification.

Return a small non-sensitive proof only after checking every postcondition.
The local authenticated receipt is bound to the same revision. A successful
unit may survive a failed sibling. Never resume a whole suite from an old
report or reuse stateful operations, artifact production or delivery.

For Vitest, supply these options as `checkpoint`, with `groupsPerCheckpoint`
and an optional `onCheckpoint` observer. Always rediscover files. Receipts
cover complete consecutive groups and bind the entire plan. Exclude suite
labels from the task only when they have no effect on execution. Serialize
producers of the same unit without holding a command worker while waiting.
Track saved groups separately from actual command resource requests.

For explicit Node test files, `planNodeTestGroups(args, { isolated, maxFiles })`
returns complete argument vectors retaining the original concurrency option.
Schedule each vector independently and require every group to pass.

## Optional lite fast lane

Small, low-risk edits (such as admin UI copy or documentation) can opt into a
deterministic lite fast lane without weakening primary-checkout guards or
letting an agent self-authorize skipping tests. The lane is disabled by default.

Enable it in `.vibe-coding/project.config.json` under `worktrees.lite`:

```json
{
  "worktrees": {
    "lite": {
      "enabled": true,
      "allowedBranches": ["dev", "develop"],
      "allowPaths": ["apps/admin/src/locales/**", "docs/**"],
      "maxFiles": 3,
      "maxChangedLines": 40,
      "maxDiffBytes": 32768,
      "checks": [
        {
          "name": "admin-i18n-json",
          "command": "node",
          "args": ["scripts/check-admin-locales.mjs"],
          "match": ["apps/admin/src/locales/**"],
          "timeoutMs": 30000
        }
      ]
    }
  }
}
```

Use `begin --lite`, preview eligibility with `lite-check`, and land with
`finish --lite`:

```sh
node .vibe-coding/kit/cli.mjs worktree begin --lite --name "copy edit"
node .vibe-coding/kit/cli.mjs worktree lite-check --json
node .vibe-coding/kit/cli.mjs worktree finish --lite --message "copy(admin): tighten label"
```

- `begin --lite` skips `nodeDeps` installation and (by default) `afterCreate`
  while keeping `stash-guard` and `primary-lock` intact.
- `finish --lite` bypasses heavy `verificationSlots` / `serializeVerification`
  queues, validates `baseSha..HEAD` against the **base commit's** policy (plus
  unconditional governance hard-deny paths including `.vibe-coding/**`,
  `.gitmodules`, `engineering/automation/vibe-coding/**`, the configured
  `adapter`, `.github/workflows/**`, and `.claude/settings*.json`), and runs
  matching `lite.checks` instead of full `verifyCandidate`.
- `beforePush`, `planDelivery` (v2), and `afterLand` (v1) still run and
  receive `lane: "lite"` and a `lite` summary (`files`, `fileCount`,
  `changedLines`, `diffBytes`, `checks`). Plain `finish` contexts are unchanged.
- Ineligible diffs, merge commits, and failing or mutating checks fail closed
  and preserve the worktree so the developer or agent can rerun plain
  `worktree finish` (which provisions missing `nodeDeps` on a `--lite` worktree).
