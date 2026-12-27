#!/usr/bin/env bash
# Runs the UI tests in a real Marvite window on an invisible display.
#
#   scripts/test-ui.sh                      # everything
#   scripts/test-ui.sh test_search          # one file
#   scripts/test-ui.sh test_search.Search.test_replace
#   MARVITE_BIN=… scripts/test-ui.sh        # test another build
#
# Needs python3, WebKitWebDriver and xvfb-run (Debian/Ubuntu: webkit2gtk-driver, xvfb).
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in python3 WebKitWebDriver xvfb-run; do
  command -v "$tool" >/dev/null || { echo "Missing $tool. On Debian/Ubuntu: sudo apt install webkit2gtk-driver xvfb" >&2; exit 1; }
done
export MARVITE_BIN="${MARVITE_BIN:-$PWD/target/debug/marvite}"
[ -x "$MARVITE_BIN" ] || { echo "Build Marvite first (scripts/run.sh or cargo build): $MARVITE_BIN not found" >&2; exit 1; }

cd tests/ui
export PYTHONDONTWRITEBYTECODE=1
if [ $# -gt 0 ]; then
  exec xvfb-run -a -s "-screen 0 1600x1000x24" python3 -m unittest -v "$@"
fi
exec xvfb-run -a -s "-screen 0 1600x1000x24" python3 -m unittest discover -v
