#!/bin/sh
# Live E2E against staging. Secrets come from the macOS Keychain and are never printed.
#   sh apps/website/scripts/e2e-staging.sh            # tests the DEPLOYED staging website
#   E2E_LOCAL_APP=1 sh apps/website/scripts/e2e-staging.sh   # tests this branch's build under the staging origin
# Extra args go to `playwright test` (e.g. --project=desktop, -g "chat").
set -eu
cd "$(dirname "$0")/.."
export E2E_BASE_URL="${E2E_BASE_URL:-https://www-staging.tavix.dev}"
export E2E_API_URL="${E2E_API_URL:-https://api-staging.tavix.dev}"
export E2E_EDGE_URL="${E2E_EDGE_URL:-https://edge-staging.tavix.dev}"
if [ -z "${E2E_DEV_KEY:-}" ] && security find-generic-password -s hermes-agent -a HERMES_STAGING_DEV_KEY -w >/dev/null 2>&1; then
  E2E_DEV_KEY="$(security find-generic-password -s hermes-agent -a HERMES_STAGING_DEV_KEY -w)"
  export E2E_DEV_KEY
fi
exec pnpm exec playwright test "$@"
