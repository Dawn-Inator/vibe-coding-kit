#!/bin/sh
set -eu
. /etc/kit-cloud-agent/host.env
export KIT_CLOUD_AGENT_ROOT KIT_HOST_LOCK_DIRECTORY KIT_CLOUD_AGENT_HOST_ID
exec /opt/node26/bin/node /opt/trusted-kit/src/cloud-agent/host.mjs deploy-dev <<'KIT_REQUEST'
{"project":"{{project}}","requestId":"{{requestId}}","revision":"{{revision}}"}
KIT_REQUEST
