#!/bin/bash
# Builds yen-terminal/customizations/icons/Yen.icns from the icon PNGs beside it.
#
# The file carries the four images the stock engine icon carries: 16, 32, 128
# and 256 pixels. macOS draws larger sizes from the asset catalog.
#
# Usage:
#   ./scripts/manual/39-build-app-icns.sh                 write Yen.icns
#   ./scripts/manual/39-build-app-icns.sh --check [file]  fail unless the file is what the PNGs make

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ICONS_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)/yen-terminal/customizations/icons"

MODE=write
TARGET="$ICONS_DIR/Yen.icns"
case "${1:-}" in
"") ;;
--check)
	MODE=check
	TARGET="${2:-$TARGET}"
	;;
*)
	echo "ERROR: unknown option: $1" >&2
	exit 2
	;;
esac

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/yen-icns.XXXXXX")"
trap 'rm -r "$WORK_DIR"' EXIT

ICONSET="$WORK_DIR/Yen.iconset"
mkdir "$ICONSET"
cp "$ICONS_DIR/icon_16.png" "$ICONSET/icon_16x16.png"
cp "$ICONS_DIR/icon_16@2x.png" "$ICONSET/icon_16x16@2x.png"
cp "$ICONS_DIR/icon_128.png" "$ICONSET/icon_128x128.png"
cp "$ICONS_DIR/icon_128@2x.png" "$ICONSET/icon_128x128@2x.png"
iconutil --convert icns --output "$WORK_DIR/Yen.icns" "$ICONSET"

if [ "$MODE" = check ]; then
	if ! cmp -s "$WORK_DIR/Yen.icns" "$TARGET"; then
		echo "ERROR: $TARGET differs from the icon its source images make" >&2
		exit 1
	fi
	echo "Yen.icns matches its source images"
	exit 0
fi

cp "$WORK_DIR/Yen.icns" "$TARGET"
echo "Wrote $TARGET ($(wc -c <"$TARGET" | tr -d ' ') bytes)"
