#!/usr/bin/env bash
# Lists the Ubuntu/Debian packages whose libraries are inside the AppImage: source package, version, package.
# Run it on the machine that built the AppImage, after scripts/build-appimage.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

APPDIR="${CARGO_TARGET_DIR:-$PWD/target}/release/bundle/appimage/Marvite.AppDir"
[ -d "$APPDIR" ] || { echo "Build the AppImage first: $APPDIR not found" >&2; exit 1; }

find "$APPDIR/usr/lib" -type f -name '*.so*' -printf '*/%f\n' | sort -u \
  | { xargs -d '\n' dpkg-query -S 2>/dev/null || true; } \
  | sed 's/: .*//; s/, /\n/g' | sort -u \
  | xargs dpkg-query -W -f '${source:Package} ${source:Version} ${binary:Package}\n' | sort -u
