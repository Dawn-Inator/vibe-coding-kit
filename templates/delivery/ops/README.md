# Optional hub timer for delivery operations checks

This example runs the **read-only evidence checker** on an operator-managed
operations host. It does not install or enable itself, collect evidence, contact
GitHub, send messages, repair resources, or change the cloud. The project must
separately provide a read-only collector and a project-relative JSON evidence
file with a fresh `observedAt` timestamp. `delivery ops check` validates its
stage and freshness against the project's ops configuration and reports stale,
future, missing or invalid evidence as a finding. Schedule the independent
collector frequently enough for the configured `maxAgeMs`; a timer firing does
not make an old observation fresh. The collector should publish complete files
atomically. No production data, credentials or sensitive logs belong in examples.

## Manual deployment example

These files are source templates, **not installed paths**. Replace every example
path and identity for the actual host. For illustration, assume:

- the project root is `/srv/example-project`;
- the separately installed and pinned Kit CLI is `/srv/example-project/.vibe-coding/kit/cli.mjs`;
- a separate collector writes `/srv/example-project/.kit-delivery/ops/evidence.json`;
- `/usr/bin/node` is the approved Node executable; and
- a manually created, unprivileged `ops-check` user can read the project config,
  Kit, and evidence, but cannot alter them. The collector has a separate identity.

After reviewing the files, copy `run-ops-check.sh` from this template directory
to `/opt/example-ops/run-ops-check.sh` and copy the service and timer examples to
`/etc/systemd/system/`. Edit `ExecStart`, `User`, `Group`, and `EnvironmentFile`
in the copied service if your paths or identity differ. Create the referenced
`/etc/delivery-ops-check.env` with restrictive permissions, for example:

```ini
OPS_PROJECT_ROOT=/srv/example-project
OPS_KIT_CLI=/srv/example-project/.vibe-coding/kit/cli.mjs
OPS_INPUT=.kit-delivery/ops/evidence.json
OPS_STAGE=dev
OPS_NODE=/usr/bin/node
```

The paths above must already exist on the operations host; they are not derived
from the template location. The service has `ProtectSystem=strict`,
`ProtectHome=true`, `PrivateNetwork=true` and no privilege escalation. Place the
project and evidence in paths readable under those restrictions, or explicitly
review host-specific changes. The checker itself does not need network access.

Before enabling a schedule, inspect the separate collector's actual output and
run the check once as the service identity from the project root:

```sh
/usr/bin/node /srv/example-project/.vibe-coding/kit/cli.mjs delivery ops check --project-root /srv/example-project --stage dev --input .kit-delivery/ops/evidence.json
```

Review output and exit status. After separate authorization for the host change,
the operator can run `systemd-analyze verify` on the copied units, reload systemd,
and manually enable/start `delivery-ops-check.timer`. Check the timer's active
state, next and last trigger, paired service result and journal; a timer enabled
but never triggered or repeatedly failing is not a healthy monitor. The calendar
schedule provides periodic re-arming and boot catch-up; adjust it and evidence
freshness together. Establish independent supervision of the timer and evidence
collector using the host's existing monitoring. This template neither delivers
alerts nor treats systemd activation as proof of healthy infrastructure.
