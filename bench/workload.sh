#!/usr/bin/env bash
# A realistic workload anyone can repeat: install, type-check, build and unit-test Vue from source.
set -euo pipefail
version=3.5.13
dir=".bench/vue-$version"
rm -rf "$dir" && mkdir -p "$dir"
curl -fsSL "https://github.com/vuejs/core/archive/refs/tags/v$version.tar.gz" | tar -xz -C "$dir" --strip-components=1
cd "$dir"
# Its build asks git which files it has.
git init -q
git -c core.autocrlf=false add -A
git -c user.name=bench -c user.email=bench@localhost -c commit.gpgsign=false commit -qm "vue $version"
export PUPPETEER_SKIP_DOWNLOAD=1 CI=true
pnpm() { npx --yes pnpm@9.12.3 "$@"; }
# Without scripts: they only install git hooks and a browser this job does not use.
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm run build
pnpm exec vitest run --project unit
