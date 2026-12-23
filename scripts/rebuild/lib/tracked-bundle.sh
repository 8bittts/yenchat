#!/bin/bash
# The tracked host's bundle script phase (`_docs/16-rebuild.md` → Tracked
# host → Bundle). Xcode runs it on the built app after the resources and
# copy phases and before the app is signed.
#
# Usage (from the phase): tracked-bundle.sh <view path>=<repository path> ...
#
# It builds a view folder in DERIVED_FILE_DIR that holds one link for each
# argument, at the path the reference driver reads, to the authoritative
# file. Every repository path must be one of the phase's declared input
# files, and every declared input must be in the view, so the view and the
# declaration cannot drift. Then it runs the reference driver,
# yen-terminal/customizations/bundle-yen-resources.sh, unchanged and through
# the view, with a cleared environment, so a read of a path the view does
# not hold fails. The driver edits Info.plist, YEN.icns and the locale and
# yen folders in place, as it does in the reference build.

set -euo pipefail

fail() {
    echo "error: tracked-bundle: $*" >&2
    exit 1
}

for var in SRCROOT DERIVED_FILE_DIR TARGET_BUILD_DIR WRAPPER_NAME SCRIPT_INPUT_FILE_COUNT; do
    [ -n "${!var:-}" ] || fail "$var is not set; run this script from the Xcode phase"
done
[ "$#" -gt 0 ] || fail "no view entries"

repo="$(cd "$SRCROOT/.." && pwd -P)"
# Xcode passes each declared input with SRCROOT/.. already resolved.
repo_named="$(cd "$SRCROOT/.." && pwd)"
app="$TARGET_BUILD_DIR/$WRAPPER_NAME"
view="$DERIVED_FILE_DIR/bundle-view"
receipt="$DERIVED_FILE_DIR/tracked-bundle.receipt"
/bin/rm -f "$receipt"
decoder="${YEN_HISTORY_DECODER:-}"
[ -f "$decoder" ] && [ ! -L "$decoder" ] && [ -s "$decoder" ] && [ -x "$decoder" ] ||
    fail "missing or invalid history decoder"
[ -d "$app" ] || fail "the built app is missing at $app"

# The driver runs with a cleared environment. Its PATH is the phase's PATH
# without Xcode's own tool folders (those inside the Xcode app and its mounted
# Metal toolchain), so swiftc and clang resolve to the /usr/bin shims that
# pick the SDK, as in the reference build; the declared host tools that 54
# puts first stay. NODE_OPTIONS keeps the view's link path as the main
# script's path, which theme-contrast.js compares with process.argv[1].
[ -n "${DEVELOPER_DIR:-}" ] || fail "DEVELOPER_DIR is not set"
xcode_app="${DEVELOPER_DIR%/Contents/Developer}"
tool_path=""
IFS=: read -r -a path_parts <<< "$PATH"
for part in "${path_parts[@]}"; do
    case "$part" in
        "$xcode_app"/*|/var/run/com.apple.security.cryptexd/*|"") ;;
        *) tool_path="${tool_path:+$tool_path:}$part" ;;
    esac
done
case ":$tool_path:" in
    *:/usr/bin:*) ;;
    *) fail "the phase PATH holds no /usr/bin" ;;
esac

# The declared inputs, as repository paths; the script itself is one. The
# phase also declares the products it edits, so Xcode orders it after the
# tasks that write them; those are not view entries.
decoder_declared=0
declared=()
for ((i = 0; i < SCRIPT_INPUT_FILE_COUNT; i++)); do
    name="SCRIPT_INPUT_FILE_$i"
    full="${!name}"
    case "$full" in
        "$decoder") decoder_declared=1 ;;
        # A product the driver edits in place; declared only to order the phase.
        "$TARGET_BUILD_DIR/"*) ;;
        "$repo_named/"*) declared+=("${full#"$repo_named/"}") ;;
        *) fail "declared input outside the repository: $full" ;;
    esac
done

[ "$decoder_declared" = 1 ] || fail "history decoder is not a declared input"

is_declared() {
    local p
    for p in "${declared[@]}"; do
        [ "$p" = "$1" ] && return 0
    done
    return 1
}

# The view is rebuilt every run; it is this phase's own folder.
if [ -e "$view" ] || [ -L "$view" ]; then
    [ -d "$view" ] && [ ! -L "$view" ] || fail "$view is not a folder"
    /bin/rm -rf "$view"
fi
mkdir -p "$view"

used=("scripts/rebuild/lib/tracked-bundle.sh")
for entry in "$@"; do
    at="${entry%%=*}"
    from="${entry#*=}"
    [ -n "$at" ] && [ -n "$from" ] && [ "$at" != "$entry" ] || fail "malformed view entry: $entry"
    case "$at/$from" in
        /*|*..*) fail "view entry leaves the repository: $entry" ;;
    esac
    is_declared "$from" || fail "view entry $from is not a declared input of the phase"
    [ -e "$repo/$from" ] || fail "view entry $from is missing from the repository"
    parent="$(dirname "$view/$at")"
    mkdir -p "$parent"
    # A parent that is a link would put the new link inside the checkout.
    [ "$(cd "$parent" && pwd -P)" = "$(cd "$view" && pwd -P)${parent#"$view"}" ] ||
        fail "view entry $at lies under another entry's link"
    [ ! -e "$view/$at" ] && [ ! -L "$view/$at" ] || fail "view entry $at is listed twice"
    ln -s "$repo/$from" "$view/$at"
    used+=("$from")
done

for p in "${declared[@]}"; do
    found=0
    for u in "${used[@]}"; do
        [ "$u" = "$p" ] && found=1
    done
    [ "$found" = 1 ] || fail "declared input $p is not in the view"
done

# The driver's home and temporary folder lie inside this phase's folder.
home="$DERIVED_FILE_DIR/bundle-home"
tmp="$DERIVED_FILE_DIR/bundle-tmp"
mkdir -p "$home" "$tmp"
env -i \
    PATH="$tool_path" \
    HOME="$home" \
    TMPDIR="$tmp/" \
    LANG=en_US.UTF-8 \
    DEVELOPER_DIR="$DEVELOPER_DIR" \
    NODE_OPTIONS=--preserve-symlinks-main \
    /bin/bash "$view/yen-terminal/customizations/bundle-yen-resources.sh" "$app"

/usr/bin/install -m 755 "$decoder" "$app/Contents/Resources/bin/yen-zstd"
/usr/bin/cmp -s "$decoder" "$app/Contents/Resources/bin/yen-zstd" || fail "history decoder copy differs"

printf 'RAN|tracked-bundle|view=%s inputs=%s app=%s\n' \
    "${#used[@]}" "${#declared[@]}" "$WRAPPER_NAME" > "$receipt"
cat "$receipt"
