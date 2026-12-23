#!/bin/bash
set -euo pipefail

output=${1:?usage: bash scripts/package-browser.sh OUTPUT_DIR}
version=$(node -p "require('./package.json').version")
archive="ts-rc-profiler_v${version}_browser.tar.gz"
mkdir -p "$output"

test -s dist/browser/profiler.js
test -s dist/browser/worker.js
tar --mtime=@0 --owner=0 --group=0 --numeric-owner -czf "$output/$archive" \
  -C dist/browser profiler.js worker.js
test "$(tar -tzf "$output/$archive")" = $'profiler.js\nworker.js'
tar -xOzf "$output/$archive" profiler.js | cmp - dist/browser/profiler.js
tar -xOzf "$output/$archive" worker.js | cmp - dist/browser/worker.js

cd "$output"
sha256sum "$archive" >> SHA256SUMS
sha256sum --check SHA256SUMS
