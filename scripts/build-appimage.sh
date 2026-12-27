#!/usr/bin/env bash
# Builds Marvite in release mode and packages it as an AppImage and a .deb.
#
# Needs no sudo: if the WebKitGTK/GTK dev packages are missing it builds a user-local sysroot
# (scripts/fetch-dev-libs.sh), and installs the Tauri CLI with `cargo install` if needed.
# Tauri downloads linuxdeploy and its GTK plugin into ~/.cache/tauri on the first run.
#
# Usage: scripts/build-appimage.sh [--only appimage|deb] [--smoke-test] [--verbose]
#   --only KIND    build just that package
#   --smoke-test   launch the built AppImage for a few seconds and fail if it crashes
#   --verbose      show full cargo/linuxdeploy output
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

SMOKE=0
VERBOSE=()
BUNDLES=appimage,deb
while [ $# -gt 0 ]; do
  case "$1" in
    --only)
      case "${2:-}" in appimage | deb) BUNDLES="$2" ;; *) echo "--only needs appimage or deb" >&2; exit 2 ;; esac
      shift
      ;;
    --smoke-test) SMOKE=1 ;;
    --verbose) VERBOSE=(--verbose) ;;
    -h | --help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v cargo >/dev/null || die "cargo not found; install Rust from https://rustup.rs"
command -v pkg-config >/dev/null || die "pkg-config not found"

SYSROOT="${MARVITE_SYSROOT:-$HOME/.local/share/marvite-sysroot}"
# Reuse a sysroot fetched under the app's old name.
if [ ! -d "$SYSROOT" ] && [ -d "$HOME/.local/share/parchment-sysroot" ]; then
  SYSROOT="$HOME/.local/share/parchment-sysroot"
fi
if PKG_CONFIG_PATH= pkg-config --exists webkit2gtk-4.1 javascriptcoregtk-4.1 libsoup-3.0 gtk+-3.0 2>/dev/null; then
  log "Using system WebKitGTK development packages"
else
  if [ ! -d "$SYSROOT" ]; then
    log "WebKitGTK dev packages not installed; fetching them into $SYSROOT (no sudo)"
    "$ROOT/scripts/fetch-dev-libs.sh"
  fi
  export PKG_CONFIG_PATH="$SYSROOT/usr/lib/x86_64-linux-gnu/pkgconfig:$SYSROOT/usr/share/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
  pkg-config --exists webkit2gtk-4.1 || die "sysroot at $SYSROOT is incomplete; delete it and rerun"
  log "Using dev-library sysroot $SYSROOT"

  # Linking needs the sysroot's -L paths, but linuxdeploy's GTK plugin asks pkg-config for
  # data/module directories (schemas, typelibs, loaders) that only exist under the real /usr.
  WRAP_DIR="$(mktemp -d)"
  trap 'rm -rf "$WRAP_DIR"' EXIT
  cat >"$WRAP_DIR/pkg-config" <<EOF
#!/bin/sh
case " \$* " in
  *" --variable"*) $(command -v pkg-config) "\$@" | sed "s|$SYSROOT/usr|/usr|g" ;;
  *) exec $(command -v pkg-config) "\$@" ;;
esac
EOF
  chmod +x "$WRAP_DIR/pkg-config"
  ln -s pkg-config "$WRAP_DIR/pkgconf"
  export PATH="$WRAP_DIR:$PATH"
fi

if ! cargo tauri --version 2>/dev/null | grep -q '^tauri-cli 2\.'; then
  log "Installing tauri-cli 2.x with cargo (one-time, takes a few minutes)"
  cargo install tauri-cli --version "^2" --locked
fi
log "$(cargo tauri --version)"

# linuxdeploy is itself an AppImage; extract-and-run avoids needing FUSE during the build.
export APPIMAGE_EXTRACT_AND_RUN=1
# linuxdeploy's bundled strip can't read the .relr.dyn sections of newer distro libraries.
export NO_STRIP=1

# Rust puts the paths of source files into the program; keep this computer's folders and user name out of it.
CARGO_ENCODED_RUSTFLAGS="$(printf '%s\x1f' "--remap-path-prefix=$HOME=/build" "--remap-path-prefix=$ROOT=/build/marvite")"
export CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS%$'\x1f'}"

BUNDLE_DIR="${CARGO_TARGET_DIR:-$ROOT/target}/release/bundle"
# A leftover AppDir from an interrupted run makes linuxdeploy's GTK plugin fail.
rm -rf "$BUNDLE_DIR"/appimage/*.AppDir

log "Building release binary and packages: $BUNDLES"
# linuxdeploy adds the licenses of most libraries it bundles, but not of these.
DOCS=""
for pkg in libcairo2 libxslt1.1 librsvg2-common glib-networking gsettings-desktop-schemas dconf-gsettings-backend; do
  doc="$(readlink -f "/usr/share/doc/$pkg/copyright" || true)"
  [ -f "$doc" ] && DOCS="$DOCS${DOCS:+,}\"/usr/share/doc/$pkg/copyright\":\"$doc\""
done
cargo tauri build --bundles "$BUNDLES" --config "{\"bundle\":{\"linux\":{\"appimage\":{\"files\":{$DOCS}}}}}" "${VERBOSE[@]}"

if grep -qaF "$HOME/" "$BUNDLE_DIR/../marvite"; then
  die "the built program contains paths from $HOME; don't publish these packages"
fi

if [[ $BUNDLES == *deb* ]]; then
  DEB="$(ls -t "$BUNDLE_DIR"/deb/*.deb 2>/dev/null | head -1 || true)"
  [ -n "$DEB" ] || die "no .deb produced in $BUNDLE_DIR/deb"
  log "Debian package: $DEB ($(du -h "$DEB" | cut -f1)). Install it with: sudo apt install '$DEB'"
fi
[[ $BUNDLES == *appimage* ]] || exit 0

APPIMAGE="$(ls -t "$BUNDLE_DIR"/appimage/*.AppImage 2>/dev/null | head -1 || true)"
[ -n "$APPIMAGE" ] || die "no AppImage produced in $BUNDLE_DIR/appimage"
chmod +x "$APPIMAGE"
log "AppImage: $APPIMAGE ($(du -h "$APPIMAGE" | cut -f1))"

if [ "$SMOKE" = 1 ]; then
  log "Smoke test: launching for 8 seconds"
  [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || die "no display available for the smoke test"
  out="$(mktemp)"
  # Own process group: with APPIMAGE_EXTRACT_AND_RUN the app runs as a child of the AppImage.
  setsid "$APPIMAGE" >"$out" 2>&1 &
  pid=$!
  sleep 8
  if kill -0 "$pid" 2>/dev/null; then
    kill -- "-$pid" 2>/dev/null || kill "$pid"
    wait "$pid" 2>/dev/null || true
    log "Smoke test passed (app stayed up)"
  else
    cat "$out" >&2
    die "AppImage exited early"
  fi
  rm -f "$out"
fi
