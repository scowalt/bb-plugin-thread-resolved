#!/usr/bin/env bash
set -euo pipefail
root=$PWD
bb_version=$(bun -e 'console.log((await Bun.file("node_modules/bb-app/package.json").json()).version)')
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git ls-files -z | xargs -0 cp --parents -t "$tmp"
cd "$tmp"
bun --bun "$root/node_modules/npm/bin/npm-cli.js" install --prefix "$tmp" \
  --ignore-scripts --omit=dev --omit=optional --no-audit --no-fund
bunx --bun --package "bb-app@$bb_version" bb plugin build .
