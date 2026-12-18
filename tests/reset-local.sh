#!/bin/sh
# Wipe the local D1 database and re-apply migrations (local development only).
rm -rf .wrangler/state/v3/d1
WRANGLER_SEND_METRICS=false npx wrangler d1 migrations apply my-ai-workspace-db --local >/dev/null 2>&1 && echo "local db reset"
