#!/bin/bash
# Vendor Audit Verification
#
# Validates the canonical vendor audit doc against tracked baselines.
# Optional --app verifies that the built app bundle still matches inventory.
#
# Usage:
#   ./scripts/12-verify-vendor-audit.sh
#   ./scripts/12-verify-vendor-audit.sh --app yen-terminal/ghostty/zig-out/YEN.app

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$REPO_ROOT/scripts/lib/gate-receipt.sh"
source "$REPO_ROOT/scripts/lib/vendor-manifest.sh"
source "$REPO_ROOT/scripts/lib/signature-utils.sh"
source "$REPO_ROOT/scripts/lib/bundle-arch-policy.sh"
DOC_PATH="$REPO_ROOT/_docs/04-security.md"
APP_PATH=""

source "$REPO_ROOT/scripts/lib/required-app-bins.sh"

while [ $# -gt 0 ]; do
    case "$1" in
        --app)
            shift
            if [ $# -eq 0 ]; then
                echo "ERROR: --app requires a path"
                exit 1
            fi
            APP_PATH="$1"
            ;;
        --help|-h)
            echo "Usage: ./scripts/12-verify-vendor-audit.sh [--app /path/to/YEN.app]"
            exit 0
            ;;
        *)
            echo "ERROR: Unknown argument: $1"
            exit 1
            ;;
    esac
    shift
done

fail() {
    echo "ERROR: $1"
    exit 1
}

gate_begin 12-verify-vendor-audit

snapshot_value() {
    local key="$1"
    local line
    line=$(grep "^${key}=" "$DOC_PATH" | head -1 || true)
    if [ -z "$line" ]; then
        echo ""
    else
        echo "${line#*=}"
    fi
}


verify_overlap_commit_references() {
    local snapshot_commit="$1"
    local overlap_commit
    local saw_ref=false
    local ref_commit

    overlap_commit=$(sed -n 's/^Audit of YEN customizations against upstream Ghostty (commit `\([0-9a-f]\{7,40\}\)`).*/\1/p' "$DOC_PATH" | head -1)
    [ -n "$overlap_commit" ] || fail "Missing overlap assessment commit reference in _docs/04-security.md"

    if [ "$overlap_commit" != "$snapshot_commit" ] && [[ "$snapshot_commit" != "$overlap_commit"* ]]; then
        fail "Overlap assessment commit mismatch (overlap=$overlap_commit snapshot=$snapshot_commit)"
    fi

    while IFS= read -r ref_commit; do
        [ -z "$ref_commit" ] && continue
        saw_ref=true
        if [ "$ref_commit" != "$snapshot_commit" ]; then
            fail "ghostty_commit reference drift detected (ref=$ref_commit snapshot=$snapshot_commit)"
        fi
    done < <(grep -oE 'ghostty_commit=[0-9a-f]{7,40}' "$DOC_PATH" | cut -d'=' -f2 | sort -u)

    [ "$saw_ref" = true ] || fail "Missing ghostty_commit references in _docs/04-security.md"
}

file_sha256() {
    shasum -a 256 "$1" | cut -d' ' -f1
}

# macho_code_digest <file> — SHA-256 of a thin arm64 Mach-O file without its
# signature and without the header fields that hold the signature's size, which
# are all that codesign changes when it signs a signed file again. Fails on
# another file type, a file with no signature, and bytes after the signature.
macho_code_digest() {
    python3 -I - "$1" <<'PY'
import hashlib
import struct
import sys

with open(sys.argv[1], "rb") as handle:
    data = bytearray(handle.read())
magic, _, _, _, commands = struct.unpack_from("<5I", data)
if magic != 0xFEEDFACF:
    sys.exit("not a thin 64-bit Mach-O file")
offset, end = 32, None
for _ in range(commands):
    command, size = struct.unpack_from("<2I", data, offset)
    if command == 0x1D:  # LC_CODE_SIGNATURE: dataoff, datasize
        start, length = struct.unpack_from("<2I", data, offset + 8)
        end = start + length
        struct.pack_into("<I", data, offset + 12, 0)
    elif command == 0x19 and data[offset + 8 : offset + 24].rstrip(b"\0") == b"__LINKEDIT":
        struct.pack_into("<Q", data, offset + 32, 0)  # vmsize
        struct.pack_into("<Q", data, offset + 48, 0)  # filesize
    offset += size
if end != len(data):
    sys.exit("the signature does not end the file")
print(hashlib.sha256(data[:start]).hexdigest())
PY
}

# verify_bundled_pin <vendor> <binary|companion> <baseline field>
# The bundled tool must be the file its baseline pins. finalize-build.sh signs
# each tool again, so a file with another digest must hold the same code as the
# vendored file, which must itself be the pinned one.
verify_bundled_pin() {
    local name pin bundled vendored code vendored_code
    name=$(vendor_manifest_field "$1" "$2")
    pin=$(baseline_value "$3" "$(vendor_baseline_path "$REPO_ROOT" "$1")" || true)
    printf '%s\n' "$pin" | grep -Eq '^[0-9a-f]{64}$' || fail "Baseline pins no digest for bundled binary: $name"
    bundled="$BIN_DIR/$(required_app_bin_path "$name")"
    if [ "$(file_sha256 "$bundled")" != "$pin" ]; then
        vendored=$("vendor_${2}_path" "$REPO_ROOT" "$1")
        if [ ! -f "$vendored" ] || [ "$(file_sha256 "$vendored")" != "$pin" ]; then
            fail "Vendored binary is missing or differs from its baseline pin: $name"
        fi
        code=$(macho_code_digest "$bundled") || fail "Cannot read the code of the bundled binary: $name"
        vendored_code=$(macho_code_digest "$vendored") || fail "Cannot read the code of the vendored binary: $name"
        [ "$code" = "$vendored_code" ] || fail "Bundled binary differs from its baseline pin: $name"
    fi
    APP_PINS_VERIFIED=$((APP_PINS_VERIFIED + 1))
}

# declared_macho <bundle-relative path> — 0 when a list names the file.
declared_macho() {
    local rel="$1" known
    for known in "${ARM64_REQUIRED_APP_EXECUTABLES[@]}" "${ARM64_EXEMPT_UNIVERSAL_MACHO[@]}"; do
        [ "$rel" = "$known" ] && return 0
    done
    for known in "${REQUIRED_APP_BINS[@]}"; do
        [ "$rel" = "Contents/Resources/bin/$(required_app_bin_path "$known")" ] && return 0
    done
    return 1
}

if [ ! -f "$DOC_PATH" ]; then
    fail "Canonical vendor audit doc missing: _docs/04-security.md"
fi

grep -q "^## Upstream Ghostty Overlap Assessment$" "$DOC_PATH" || fail "Missing overlap assessment section in _docs/04-security.md"
grep -q "^## Bundled Binary Inventory (Resources/bin/)$" "$DOC_PATH" || fail "Missing bundled binary inventory section in _docs/04-security.md"

SNAPSHOT_DATE=$(snapshot_value "snapshot_date")
[ -z "$SNAPSHOT_DATE" ] && fail "Missing snapshot_date in _docs/04-security.md"
echo "$SNAPSHOT_DATE" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || fail "Invalid snapshot_date format (expected YYYY-MM-DD)"

# Baseline files to validate.
# Derived from scripts/lib/vendor-manifest.sh so a new vendor cannot be missed
# here — a baseline absent from this list is simply never verified, which is a
# silent gap rather than a failure.
BASELINES=()
for _vendor_key in $(vendor_manifest_keys); do
    BASELINES+=("$(vendor_baseline_path "$REPO_ROOT" "$_vendor_key")")
done

for baseline in "${BASELINES[@]}"; do
    [ -f "$baseline" ] || fail "Missing baseline file: ${baseline#$REPO_ROOT/}"
done

DOC_GHOSTTY_COMMIT=$(snapshot_value "ghostty_commit")
DOC_GHOSTTY_VERSION=$(snapshot_value "ghostty_version")
DOC_GHOSTTY_UPSTREAM_REPO=$(snapshot_value "ghostty_upstream_repo")
[ -z "$DOC_GHOSTTY_COMMIT" ] && fail "Missing ghostty_commit in _docs/04-security.md"
[ -z "$DOC_GHOSTTY_VERSION" ] && fail "Missing ghostty_version in _docs/04-security.md"
[ -z "$DOC_GHOSTTY_UPSTREAM_REPO" ] && fail "Missing ghostty_upstream_repo in _docs/04-security.md"

BASE_GHOSTTY_COMMIT=$(baseline_value "upstream_commit" "$REPO_ROOT/yen-terminal/.ghostty-baseline")
BASE_GHOSTTY_VERSION=$(baseline_value "upstream_version" "$REPO_ROOT/yen-terminal/.ghostty-baseline")
BASE_GHOSTTY_UPSTREAM_REPO=$(baseline_value "upstream_repo" "$REPO_ROOT/yen-terminal/.ghostty-baseline")

[ "$DOC_GHOSTTY_COMMIT" = "$BASE_GHOSTTY_COMMIT" ] || fail "ghostty_commit mismatch (doc=$DOC_GHOSTTY_COMMIT baseline=$BASE_GHOSTTY_COMMIT)"
[ "$DOC_GHOSTTY_VERSION" = "$BASE_GHOSTTY_VERSION" ] || fail "ghostty_version mismatch (doc=$DOC_GHOSTTY_VERSION baseline=$BASE_GHOSTTY_VERSION)"
[ "$DOC_GHOSTTY_UPSTREAM_REPO" = "$BASE_GHOSTTY_UPSTREAM_REPO" ] || fail "ghostty_upstream_repo mismatch (doc=$DOC_GHOSTTY_UPSTREAM_REPO baseline=$BASE_GHOSTTY_UPSTREAM_REPO)"
verify_overlap_commit_references "$DOC_GHOSTTY_COMMIT"

check_vendor_version() {
    local vendor_key="$1"
    local baseline_file="$2"
    local doc_value
    local baseline_version

    doc_value=$(snapshot_value "$vendor_key")
    [ -z "$doc_value" ] && fail "Missing ${vendor_key} in _docs/04-security.md"

    baseline_version=$(baseline_value "upstream_version" "$baseline_file")
    [ "$doc_value" = "$baseline_version" ] || fail "${vendor_key} mismatch (doc=$doc_value baseline=$baseline_version)"
}

# Derived from the manifest so a new vendor cannot be added without its version
# being cross-checked against the audit doc. A vendor absent from this list was
# simply never verified — a silent gap, not a failure.
for _vendor_key in $(vendor_manifest_keys); do
    [ "$(vendor_manifest_field "$_vendor_key" type)" != "source" ] || continue
    check_vendor_version "${_vendor_key}_version" "$(vendor_baseline_path "$REPO_ROOT" "$_vendor_key")"
done

LATEST_SYNC="$SNAPSHOT_DATE"
for baseline in "${BASELINES[@]}"; do
    sync_value=$(baseline_value "last_sync" "$baseline")
    echo "$sync_value" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || fail "Invalid last_sync in ${baseline#$REPO_ROOT/}"
    if [ "$sync_value" \> "$LATEST_SYNC" ]; then
        LATEST_SYNC="$sync_value"
    fi
done

if [ "$SNAPSHOT_DATE" \< "$LATEST_SYNC" ]; then
    fail "Vendor audit snapshot is stale (snapshot_date=$SNAPSHOT_DATE, newest baseline sync=$LATEST_SYNC)"
fi

set_required_app_bins
for bin_name in "${REQUIRED_APP_BINS[@]}"; do
    grep -Eq "^\|[[:space:]]*${bin_name}[[:space:]]*\|" "$DOC_PATH" || fail "Bundled binary inventory missing entry for ${bin_name}"
done

gate_unit_ran doc-inventory "required_bins=${#REQUIRED_APP_BINS[@]}"

if [ -n "$APP_PATH" ]; then
    if [ ! -d "$APP_PATH" ]; then
        fail "--app path does not exist: $APP_PATH"
    fi
    APP_BINS_VERIFIED=0

    BIN_DIR="$APP_PATH/Contents/Resources/bin"
    [ -d "$BIN_DIR" ] || fail "Bundled app missing Resources/bin directory"

    for app_bin in "${REQUIRED_APP_BINS[@]}"; do
        app_bin_path=$(required_app_bin_path "$app_bin")
        [ -f "$BIN_DIR/$app_bin_path" ] || fail "Bundled app missing binary: $app_bin_path"
        [ -x "$BIN_DIR/$app_bin_path" ] || fail "Bundled app binary is not executable: $app_bin_path"
        # lipo -archs, not `file | grep arm64` — the latter also passes a fat
        # binary that carries another slice beside arm64.
        assert_arm64_only_binary "$BIN_DIR/$app_bin_path" \
            || fail "Bundled app binary is not arm64-only: $app_bin"
        APP_BINS_VERIFIED=$((APP_BINS_VERIFIED + 1))
    done

    APP_PINS_VERIFIED=0
    for _vendor_key in $(vendor_manifest_keys); do
        [ "$(vendor_manifest_field "$_vendor_key" type)" != "source" ] || continue
        verify_bundled_pin "$_vendor_key" binary output_sha256
        [ -n "$(vendor_manifest_field "$_vendor_key" companion)" ] || continue
        verify_bundled_pin "$_vendor_key" companion companion_output_sha256
    done
    [ "$APP_PINS_VERIFIED" -gt 0 ] || fail "No bundled binary was compared with a baseline pin"

    # Every Mach-O file in the app is on a list, in any folder: a tool that a
    # build step adds gets no review, pin or signature check otherwise.
    APP_MACHO=0
    while IFS= read -r -d '' app_file; do
        lipo -archs "$app_file" >/dev/null 2>&1 || continue
        declared_macho "${app_file#"${APP_PATH%/}"/}" \
            || fail "Undeclared Mach-O file in the bundle: ${app_file#"${APP_PATH%/}"/}"
        APP_MACHO=$((APP_MACHO + 1))
    done < <(find "${APP_PATH%/}" -type f -print0)
    gate_unit_ran app-bundle "verified_bins=$APP_BINS_VERIFIED/${#REQUIRED_APP_BINS[@]} pinned_bins=$APP_PINS_VERIFIED macho=$APP_MACHO"
else
    # --app is optional, but its absence must be an explicit token rather than an
    # absence. Both invocations previously printed the IDENTICAL summary line, so
    # a doc-only run and a full bundle verification were indistinguishable.
    gate_unit_skipped app-bundle "--app not requested (doc-only run)"
fi

echo "  ✓ Vendor audit doc verified (_docs/04-security.md)"
gate_end 0
