# Optional delivery components

Delivery is disabled by default. It requires Node.js 20 or later and an existing Kit checkout. Installing these components does not provision a host, contact a cloud provider, run a test, or create a remote trigger unless explicitly selected. Paths below assume the Kit is at `.vibe-coding/kit`; use the path to your checkout otherwise.

```sh
node .vibe-coding/kit/cli.mjs delivery init --project-root . --components quality,pool,coordinator,build,release,topology --pool shared --example yes
node .vibe-coding/kit/cli.mjs delivery doctor --project-root .
```

`--components` takes any comma-separated subset of `quality,pool,coordinator,build,release,topology,architecture,policy`. Omit it at a terminal to choose interactively (empty input selects none); it is required for a non-interactive first install. `--pool shared|dedicated|mixed` selects the pool template, with `shared` as the non-interactive default; the terminal prompt asks for a layout when pool is selected and no prior choice exists; edit the installed configuration to fit your own machines. `--example yes|no` explicitly copies the synthetic example into the project root. `--github yes` explicitly installs GitHub workflow templates for the selected components: `kit-module.yml` for quality and `kit-build.yml` for build. It assumes Kit is checked out at `.vibe-coding/kit`. Review runner and trust requirements before dispatching it; no workflow is added by default. An existing identical unmanaged file is left untouched and reported as unmanaged.

The installed configuration lives in `.vibe-coding/delivery/`, and `.kit-delivery/` is added to `.gitignore` for local runtime data. The install state and SHA-256 hashes for files created by Kit live in `.vibe-coding/delivery/install.json`. Enabling a component only selects its files and command routing; consult that component's tutorial for configuration, dependencies, and execution instructions. Some components consume evidence produced by others.

```sh
# Preview all proposed writes without making changes.
node .vibe-coding/kit/cli.mjs delivery upgrade --project-root . --check
# Select another pool explicitly.
node .vibe-coding/kit/cli.mjs delivery upgrade --project-root . --pool mixed
# Route an installed component's action.
node .vibe-coding/kit/cli.mjs delivery quality plan --project-root .
# Disable routing for a subset, or omit --components to disable all.
node .vibe-coding/kit/cli.mjs delivery disable --project-root . --components pool
```

Upgrade retains previous choices unless specified. When a local file differs from its recorded digest but the incoming template is unchanged, upgrade preserves it and lists it as customized. If both the local file and the incoming template changed, upgrade reports a conflict with digests and differing line numbers; resolve it manually before retrying. Disable prevents CLI routing and removes only unchanged Kit-managed workflows for the disabled components. A modified managed workflow selected for removal blocks the entire operation until you resolve it; identical pre-existing unmanaged workflows are never removed. Disable leaves configuration, example files, receipts and other runtime data in place. Re-enable a component with `upgrade --components` and its workflow is restored if GitHub remains enabled. Reducing a component selection uses `disable`, not `upgrade`. `doctor` reports missing or modified managed files and a missing runtime ignore entry. Configuration is project-owned after installation, so deliberate edits also appear as modifications; reconcile them manually when upgrading. No cloud resources are removed.

Install, upgrade, and disable serialize with `.kit-delivery-install.lock` in the project root. If an interrupted process leaves the lock, first verify that no installer is active, then remove the lock and retry. `--check` previews changes without taking the lock; a later live operation rechecks the files.

The optional [architecture audit](architecture.md) requires quality for validation. It installs `engineering/testing/registry/suites.json` and adds a read-only check to `doctor`. Use `delivery architecture check` to audit ownership separately from template drift. Disabling architecture retains the registry.

[Branch policy](policy.md) is opt-in and requires quality. Architecture is independently optional for development; formal release gates require both architecture and release. Select triggers separately and connect them in the project. The policy installer never installs a live workflow or replaces Git hooks.
