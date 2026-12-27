#!/usr/bin/env bash
# Prints the CHANGELOG.md section of a version, and fails if the app or the README badge has another version.
# Usage: scripts/release-notes.sh 0.1.0
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:?Usage: scripts/release-notes.sh VERSION}"
grep -qF "\"version\": \"$VERSION\"" src-tauri/tauri.conf.json || { echo "src-tauri/tauri.conf.json has another version than $VERSION" >&2; exit 1; }
grep -qxF "version = \"$VERSION\"" src-tauri/Cargo.toml || { echo "src-tauri/Cargo.toml has another version than $VERSION" >&2; exit 1; }
grep -qF ">v$VERSION<" docs/images/badges/release.svg || { echo "docs/images/badges/release.svg has another version than $VERSION" >&2; exit 1; }
NOTES="$(awk -v heading="## $VERSION" '$0 == heading { on = 1; next } /^## / { on = 0 } on' CHANGELOG.md)"
[ -n "$NOTES" ] || { echo "CHANGELOG.md has no section for $VERSION" >&2; exit 1; }
printf '%s\n' "$NOTES"
