# Delivery components

These optional components use Node.js 20 or newer. Start with the [local quickstart](quickstart.md), or use the guides below to configure individual components. Installation enables command routing and copies selected templates; it does not provision machines or authorize external actions.

| Component | Dependencies and compatibility | Guide |
| --- | --- | --- |
| Policy | Opt-in branch and event routing, static and dynamic checks, module and release evidence. Requires quality for development; architecture is optional there and required for formal releases. | [Policy](policy.md) |
| Architecture | Optional read-only suite ownership, input and command checks. Requires quality. Required for formal releases when policy is enabled. | [Architecture](architecture.md) |
| Quality | Local Node execution; uses the pool adapter, with a local fallback when pool configuration is absent. Project tasks must report counts. | [Quality](quality.md) |
| Reporters | Adapters for pytest, Vitest and Playwright counts; install the corresponding project test framework separately. | [Reporters](reporters.md) |
| Pool | Optional placement configuration for quality; shared, dedicated and mixed layouts change host assignment, not module definitions. | [Pool](pool.md) |
| Coordinator | Quality and pool configuration, trusted clean checkouts at the same full revision, and an explicitly selected dedicated PostgreSQL control database. | [Coordinator](coordinator.md) |
| Build | Independent recipes and private artifact storage; real platforms need their own tools and validation. | [Build](build.md) |
| Release | Matching quality receipts and integration inputs; configured environment policies may additionally require a build artifact. | [Release](release.md) |
| Topology | Independent offline declarations; no provider or live network connection is required. | [Topology](topology.md) |
| GitHub templates | Explicit opt-in, trusted repositories and self-hosted runners; use quality or build configuration from the selected revision. | [GitHub](github.md) |

See [installation](install.md) for conflicts, selection, and recovery. Noninteractive setup and update examples, using the Kit checkout path and project root appropriate for your system:

```sh
node /path/to/kit/cli.mjs delivery init --components quality,pool,release --pool shared --example yes --project-root /path/to/project
node /path/to/kit/cli.mjs delivery doctor --project-root /path/to/project
node /path/to/kit/cli.mjs delivery upgrade --check --project-root /path/to/project
node /path/to/kit/cli.mjs delivery upgrade --pool mixed --project-root /path/to/project
node /path/to/kit/cli.mjs delivery disable --components release --project-root /path/to/project
```

Review upgrade conflicts before applying. Disable retains configuration and evidence; consult the installation guide for workflow removal and re-enablement. An interrupted installer can leave a lock: first establish that no installer is active, then follow the recovery instructions. For a failed quality run, retain the run ID and retry the affected module; previous receipts remain separate. Coordinator recovery requires lease and host fencing, as described in its guide. After an interrupted external build or deployment, inspect the destination before retrying. Rollback is an explicit release action using a prior verified deployment record and configured rollback and readback adapters; it is not automatic.

Local receipts, artifact hashes, and topology plans are evidence from trusted operators and inputs; local files are not signatures or protection against a privileged user. The example does not establish real infrastructure, network reachability, signing, store submission, or production readiness. Review actual machine isolation, credentials, provider state, and readback separately. Build execution, signing, upload, deployment, rollback, and cloud changes have distinct authorization requirements; a successful local check does not approve them. The provided topology output is an offline declaration and access matrix, not a firewall or provider readback.

Development defaults to dynamic checks for affected modules; file-level sharding is opt-in. See [test parallelism](../../guidance/test-parallelism.md) for isolation and concurrency guidance.
