#!/bin/sh
# Use an isolated module so testing cannot modify MB's checkout or module files.
set -eu
: "${MOEJS_HOST_DIR:?Set MOEJS_HOST_DIR to the read-only MB repository}"
plugin_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
case "$MOEJS_HOST_DIR" in /*) ;; *) MOEJS_HOST_DIR=$(CDPATH= cd -- "$MOEJS_HOST_DIR" && pwd);; esac
runtime_tmp=$(mktemp -d "${TMPDIR:-/tmp}/soda-moejs.XXXXXX")
trap 'rm -rf "$runtime_tmp"' EXIT HUP INT TERM
cp "$MOEJS_HOST_DIR/go.mod" "$MOEJS_HOST_DIR/go.sum" "$runtime_tmp/"
# This isolated probe only imports MoeJS; remove app-local replace paths.
cd "$runtime_tmp"
go mod edit -dropreplace=github.com/egoist/mygo/mbvideo
python3 - "$plugin_root/dist/plugin-universal.zip" "$runtime_tmp/index.js" <<'PYBUNDLE'
import sys,zipfile
from pathlib import Path
with zipfile.ZipFile(sys.argv[1]) as archive: Path(sys.argv[2]).write_bytes(archive.read('index.js'))
PYBUNDLE
GOFLAGS=-mod=readonly go run "$plugin_root/scripts/runtime/main.go" "$runtime_tmp/index.js" "$plugin_root/scripts/runtime/fixture.js"
