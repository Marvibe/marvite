#!/usr/bin/env bash
# Builds a user-local "sysroot" with the WebKitGTK/GTK development files Tauri needs,
# for Debian/Ubuntu machines where `sudo apt install libwebkit2gtk-4.1-dev` is not an option.
# The runtime libraries must already be installed (they are on a stock Ubuntu desktop).
set -euo pipefail

SYSROOT="${PARCHMENT_SYSROOT:-$HOME/.local/share/parchment-sysroot}"
LIBDIR="$SYSROOT/usr/lib/x86_64-linux-gnu"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cd "$WORK"

ROOTS=(libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev)
echo "Resolving dependencies…"
apt-cache depends --recurse --no-recommends --no-suggests --no-conflicts --no-breaks \
  --no-replaces --no-enhances "${ROOTS[@]}" 2>/dev/null | grep -E '^\w' | grep -v ':i386' | sort -u >all.txt
: >download.txt
while read -r pkg; do
  dpkg -s "$pkg" >/dev/null 2>&1 && continue
  case "$pkg" in
    *-dev | x11proto-* | wayland-protocols | libglib2.0-dev-bin | libwayland-bin | libpcre2-posix3 | \
      libtiffxx6 | libwebpdecoder3 | libharfbuzz-cairo0 | libgles1) echo "$pkg" >>download.txt ;;
  esac
done <all.txt
echo "Downloading $(wc -l <download.txt) packages…"
apt-get download $(cat download.txt)

rm -rf "$SYSROOT"
mkdir -p "$SYSROOT"
for deb in ./*.deb; do dpkg-deb -x "$deb" "$SYSROOT"; done

# Point dangling unversioned .so links at the system's runtime libraries.
for link in "$LIBDIR"/*.so; do
  [ -L "$link" ] && [ ! -e "$link" ] || continue
  target="/usr/lib/x86_64-linux-gnu/$(basename "$(readlink "$link")")"
  [ -e "$target" ] && ln -sf "$target" "$link"
done
find "$SYSROOT" -name '*.pc' -exec sed -i "s|^prefix=/usr\$|prefix=$SYSROOT/usr|" {} +

export PKG_CONFIG_PATH="$LIBDIR/pkgconfig:$SYSROOT/usr/share/pkgconfig"
pkg-config --exists webkit2gtk-4.1 javascriptcoregtk-4.1 libsoup-3.0 gtk+-3.0
echo "Done. scripts/run.sh picks this up automatically, or export:"
echo "  PKG_CONFIG_PATH=$PKG_CONFIG_PATH"
