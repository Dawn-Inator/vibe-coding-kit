# Local delivery quickstart

This optional example uses Node.js 26.x and requires no cloud account. From a Kit checkout, point the CLI at a new, empty project directory:

```sh
node /path/to/kit/cli.mjs delivery init --components quality,pool,release --pool shared --example yes --project-root /path/to/project
node /path/to/kit/cli.mjs delivery doctor --project-root /path/to/project
node /path/to/kit/cli.mjs delivery quality run --revision demo-1 --project-root /path/to/project
node /path/to/kit/cli.mjs delivery quality status --project-root /path/to/project
```

The example contains isolated orders, stock and client modules, with separate integration checks. The pool can be `shared`, `dedicated`, `mixed`, or `exclusive`; this changes placement, not module source or acceptance rules. Receipts are stored under `.kit-delivery/receipts/`. A module can finish while another is still running; a module failure does not invalidate a different module's receipt.

For an offline failure exercise, create `stock/fail.flag` and `client/slow.flag` in the project before running quality. Stock fails and the client pauses for two seconds. Remove the stock flag and retry only that module, using the run ID returned by the first command:

```sh
node /path/to/kit/cli.mjs delivery quality retry --revision demo-1 --module stock --run-id RUN_ID --project-root /path/to/project
```

Keep `client/slow.flag` in place while using the client receipt, because it is part of that module's inputs. The retry returns a new run ID. To check a candidate assembled from the original orders and client receipts and the retried stock receipt, pass a JSON map (replace both placeholders):

```sh
node /path/to/kit/cli.mjs delivery release check --revision demo-1 --runs '{"orders":"ORIGINAL_RUN_ID","client":"ORIGINAL_RUN_ID","stock":"RETRY_RUN_ID"}' --project-root /path/to/project
```

Creating `integration/e2e-fail.flag` injects a separate checkout failure; run the release check again after removing it. Remove flags after the exercise. Integration results are separate from module receipts; a release requires matching current evidence for its configured policy. See the component guides for their exact configuration and release commands. Local simulations do not establish real machine, cloud, signing, or deployment readiness.

Before upgrading templates, inspect changes with `delivery upgrade --check`. Use `delivery disable --components release` to disable a component, then run `delivery doctor` to inspect the remaining configuration. Add `--project-root /path/to/project` to each command. Review conflicts instead of overwriting project changes.

For component dependencies and operational boundaries, see the [delivery component guide](README.md).
