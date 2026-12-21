#!/bin/bash
#
# Prepare the engine mirror (yen-terminal/ghostty) for YEN.
#
# The app takes 3 things from the mirror: the engine library, its header and
# zig-out/share. So this script changes engine sources only. It leaves the
# mirror's macos/ and images/ folders as upstream ships them: the app's sources
# are tracked in yen-app/ and yen-terminal/overlays/macos/.
#
# 1. Brand the sources (Ghostty -> YEN) and correct the URLs that branding made.
# 2. Rename the files that branded imports and builds name.
# 3. Copy YEN's Zig sources over the mirror.
# 4. Apply the patch plan (scripts/lib/engine-prep/patch-plan.json).
#
# Every step fails when upstream moved what it changes, and a second run leaves
# a prepared mirror as it is.
#
# build.zig.zon and build.zig.zon.json keep upstream's names: branding them
# breaks dependency paths (`yen/pkg/zlib: FileNotFound`).
#
# Usage: ./prepare-engine.sh

set -euo pipefail

# Upstream files mix encodings; byte semantics keep macOS sed from refusing them.
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PREP_DIR="$REPO_ROOT/scripts/lib/engine-prep"
OVERLAYS="$SCRIPT_DIR/overlays"
MIRROR="$SCRIPT_DIR/ghostty"

fail() {
    echo "  ERROR: $*" >&2
    exit 1
}

command -v python3 >/dev/null 2>&1 || fail "python3 is required for the engine patch plan"
for required in "$PREP_DIR/patch-plan.py" "$PREP_DIR/patch-plan.json" "$PREP_DIR/brand-urls.sed" "$OVERLAYS/build.zig"; do
    [ -s "$required" ] || fail "missing or empty: ${required#"$REPO_ROOT"/}"
done
[ -d "$OVERLAYS/src" ] || fail "missing: yen-terminal/overlays/src"
[ -f "$MIRROR/build.zig" ] || fail "no engine mirror at yen-terminal/ghostty; run scripts/10-update-ghostty.sh"
cd "$MIRROR"

WORK="$(mktemp -d -t yen-prepare-engine)"
trap 'rm -rf "$WORK"' EXIT

# Rewrite the mirror's files that match the find tests in $4.. and hold a token.
# Files without one are not touched, so their times stay as they are. $2 must
# name every left-hand side of the sed rules in $3.
rewrite_sources() {
    local label="$1" tokens="$2" rules="$3" total hits
    shift 3
    find . \( -path ./macos -o -path ./images -o -name .zig-cache -o -name zig-cache \
        -o -name zig-pkg -o -name zig-out \) -prune -o \
        -type f \( "$@" \) -not -name 'build.zig.zon' -not -name 'build.zig.zon.json' \
        -print0 > "$WORK/files"
    total=$(tr -cd '\0' < "$WORK/files" | wc -c | tr -d ' ')
    [ "$total" -gt 0 ] || fail "$label: no candidate file; the mirror is incomplete"
    # xargs reports a batch without a match as a failure, so the checks after
    # the passes judge the result, not this status.
    xargs -0 grep -l --null -E "$tokens" < "$WORK/files" > "$WORK/hits" 2>/dev/null || true
    hits=$(tr -cd '\0' < "$WORK/hits" | wc -c | tr -d ' ')
    [ "$hits" -eq 0 ] || xargs -0 sed -i '' -f "$rules" < "$WORK/hits"
    echo "    $label: rewrote $hits of $total files"
}

rename_path() {
    if [ -e "$1" ]; then
        [ ! -e "$2" ] || fail "both $1 and $2 exist"
        mv "$1" "$2"
    fi
    [ -e "$2" ] || fail "$2 is missing after the rename; upstream moved $1"
}

echo "  Branding the engine sources..."
cat > "$WORK/brand.sed" <<'RULES'
s/GHOSTTY/YEN/g
s/Ghostty/YEN/g
s/ghostty/yen/g
s/com\.mitchellh\.yen/com.yenchat.yen/g
s/com\.mitchellh\./com.yenchat./g
RULES
rewrite_sources "Names" 'GHOSTTY|Ghostty|ghostty|com\.mitchellh\.' "$WORK/brand.sed" \
    -name '*.zig' -o -name '*.h' -o -name '*.c' -o -name '*.m' -o -name '*.cpp' -o -name '*.swift' \
    -o -name '*.plist' -o -name '*.yml' -o -name '*.yaml' -o -name '*.json' -o -name '*.blp' \
    -o -name '*.fish' -o -name '*.elv' -o -name '*.nu' \
    -o -path './src/config/config-template' -o -path './src/renderer/shaders/shadertoy_prefix.glsl'

# Branding also renamed the dependency hosts and the website to hosts that do
# not exist. The rules file corrects them, and its left-hand sides are the
# tokens to look for.
URL_TOKENS=$(awk -F '|' '
    NF != 4 || $1 != "s" || $2 == "" || $4 != "g" { exit 1 }
    { printf "%s%s", (NR > 1 ? "|" : ""), $2 }
' "$PREP_DIR/brand-urls.sed") || fail "invalid rule in scripts/lib/engine-prep/brand-urls.sed"
rewrite_sources "URLs" "$URL_TOKENS" "$PREP_DIR/brand-urls.sed" \
    -name '*.zig' -o -name '*.swift' -o -path './src/config/config-template'

grep -q 'bundle_id = "com\.yenchat\.yen"' src/build_config.zig ||
    fail "src/build_config.zig does not name com.yenchat.yen"
grep -q 'https://yen\.chat/docs/config' src/config/config-template ||
    fail "src/config/config-template does not name yen.chat"
if grep -rqE --include='*.zig' "$URL_TOKENS" src pkg build.zig; then
    fail "a Zig source still names a host that branding made up"
fi

echo "  Renaming the branded files..."
for file in src/build/Ghostty*.zig; do
    [ ! -e "$file" ] || rename_path "$file" "src/build/YEN${file#src/build/Ghostty}"
done
for file in src/build/mdgen/*ghostty*; do
    name="${file##*/}"
    [ ! -e "$file" ] || rename_path "$file" "src/build/mdgen/${name/ghostty/yen}"
done
for renamed in src/build/YENLib.zig src/build/YENXCFramework.zig src/build/mdgen/main_yen_1.zig; do
    [ -f "$renamed" ] || fail "$renamed is missing after the rename; upstream moved it"
done
rename_path src/cli/ghostty.zig src/cli/yen.zig
rename_path src/main_ghostty.zig src/main_yen.zig
rename_path src/terminfo/ghostty.zig src/terminfo/yen.zig
rename_path include/ghostty include/yen
rename_path include/ghostty.h include/yen.h
# The Zig build fills this CMake template by its branded name and keys.
rename_path dist/cmake/ghostty-vt-config.cmake.in dist/cmake/yen-vt-config.cmake.in
sed -i '' 's/@GHOSTTY_VT_/@YEN_VT_/g' dist/cmake/yen-vt-config.cmake.in
grep -q '@YEN_VT_' dist/cmake/yen-vt-config.cmake.in ||
    fail "dist/cmake/yen-vt-config.cmake.in has no @YEN_VT_ key"

echo "  Copying YEN's Zig sources..."
cp -p "$OVERLAYS/build.zig" build.zig
cp -Rp "$OVERLAYS/src/." src/

echo "  Applying the engine patch plan..."
python3 -B "$PREP_DIR/patch-plan.py" "$MIRROR"

echo "  Engine prepared"
