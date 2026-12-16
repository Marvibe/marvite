#!/usr/bin/env bash
# Runs Parchment with cargo, using the local dev-library sysroot from fetch-dev-libs.sh if present.
# Usage: scripts/run.sh            (debug build)
#        scripts/run.sh --release  (optimized build)
set -euo pipefail
cd "$(dirname "$0")/.."

SYSROOT="${PARCHMENT_SYSROOT:-$HOME/.local/share/parchment-sysroot}"
if ! pkg-config --exists webkit2gtk-4.1 2>/dev/null && [ -d "$SYSROOT" ]; then
  export PKG_CONFIG_PATH="$SYSROOT/usr/lib/x86_64-linux-gnu/pkgconfig:$SYSROOT/usr/share/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
fi

exec cargo run "$@"
