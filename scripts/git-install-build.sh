#!/usr/bin/env bash
# Build the plugin the way `bb plugin install git:...` does: production
# dependencies only, no install scripts. Run from a checkout with
# dependencies installed. bb runs its own npm for the install; this check
# stays on Bun and installs the same production set from bun.lock.
set -euo pipefail
bb_version=$(bun -e 'console.log((await Bun.file("node_modules/bb-app/package.json").json()).version)')
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git ls-files -z | xargs -0 cp --parents -t "$tmp"
cd "$tmp"
bun install --frozen-lockfile --production --omit=optional --ignore-scripts
bunx --bun --package "bb-app@$bb_version" bb plugin build .
