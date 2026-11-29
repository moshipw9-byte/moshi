#!/usr/bin/env bash
# One-time provisioning of Moshi's Cloudflare resources. Run by the owner, or by
# Claude Code with the owner's scoped CLOUDFLARE_API_TOKEN in the environment.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. Writes nothing to disk.
set -euo pipefail
export WRANGLER_SEND_METRICS=false
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"

BUCKET=moshi-blobs
npx wrangler r2 bucket create "$BUCKET" || echo "bucket exists"
# BRIEF 5: backstop deletion of every object 31 days after upload.
npx wrangler r2 bucket lifecycle add "$BUCKET" delete-after-31-days "" --expire-days 31 --force
npx wrangler r2 bucket lifecycle list "$BUCKET"
# First deploy creates the Worker and the Durable Object class.
npm run build
npx wrangler deploy
node scripts/secrets.mjs init
node scripts/secrets.mjs status
echo
echo "Now do the dashboard steps in docs/SECURITY.md, section 'Zone settings'."
