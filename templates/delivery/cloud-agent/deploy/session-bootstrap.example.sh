#!/bin/sh
# Install only in a trusted cloud environment; set this to the checkout root.
# The trusted Kit and Node paths must be fixed by the environment administrator.
set -eu
: "${KIT_PROJECT_ROOT:?Set KIT_PROJECT_ROOT to the project checkout root}"
exec /opt/node26/bin/node /opt/trusted-kit/cli.mjs delivery cloud-agent bootstrap --project-root "$KIT_PROJECT_ROOT"
