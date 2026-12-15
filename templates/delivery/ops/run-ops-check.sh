#!/bin/sh
# Read-only consumer of evidence supplied by a separate project collector.
set -eu
: "${OPS_PROJECT_ROOT:?Set OPS_PROJECT_ROOT to the absolute project root}"
: "${OPS_KIT_CLI:?Set OPS_KIT_CLI to the absolute Kit cli.mjs path}"
: "${OPS_INPUT:?Set OPS_INPUT to the project-relative evidence file}"
OPS_STAGE=${OPS_STAGE:-dev}
OPS_NODE=${OPS_NODE:-/usr/bin/node}
case "$OPS_PROJECT_ROOT" in /*) ;; *) echo 'OPS_PROJECT_ROOT must be absolute' >&2; exit 2 ;; esac
case "$OPS_KIT_CLI" in /*) ;; *) echo 'OPS_KIT_CLI must be absolute' >&2; exit 2 ;; esac
case "$OPS_NODE" in /*) ;; *) echo 'OPS_NODE must be absolute' >&2; exit 2 ;; esac
case "/$OPS_INPUT/" in *'//'*) echo 'OPS_INPUT must be a nonempty relative path' >&2; exit 2 ;; esac
case "$OPS_INPUT" in /*|..|../*|*/..|*/../*) echo 'OPS_INPUT must be a project-relative path without traversal' >&2; exit 2 ;; esac
cd "$OPS_PROJECT_ROOT"
exec "$OPS_NODE" "$OPS_KIT_CLI" delivery ops check --project-root "$OPS_PROJECT_ROOT" --stage "$OPS_STAGE" --input "$OPS_INPUT"
