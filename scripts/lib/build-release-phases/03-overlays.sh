#!/bin/bash
# Sourced by build-release.sh; shares its working directory, state, and traps.

echo "[5/9] Preparing the engine (prepare-engine.sh)..."

# prepare-engine.sh prints one line for each patch. Show its tally, warnings and
# errors only; a failure or YEN_VERBOSE_OVERLAYS=1 shows every line.
if [ "${YEN_VERBOSE_OVERLAYS:-0}" = "1" ]; then
    bash prepare-engine.sh || {
        echo "ERROR: prepare-engine.sh failed"
        exit 1
    }
else
    OVERLAY_LOG=$(mktemp)
    if bash prepare-engine.sh > "$OVERLAY_LOG" 2>&1; then
        grep -iE "warning|error|fail" "$OVERLAY_LOG" || true
        # A run without the tally or the last line did not reach its end.
        OVERLAY_SUMMARY=$(grep -E '^  Engine patches: [0-9]+ applied, [0-9]+ already in place$' "$OVERLAY_LOG" | tail -1 || true)
        if [ -z "$OVERLAY_SUMMARY" ] || ! grep -qx '  Engine prepared' "$OVERLAY_LOG"; then
            echo "ERROR: prepare-engine.sh printed no patch tally — treating as an incomplete run"
            cat "$OVERLAY_LOG"
            rm -f "$OVERLAY_LOG"
            exit 1
        fi
        echo "$OVERLAY_SUMMARY"
        rm -f "$OVERLAY_LOG"
    else
        echo "ERROR: prepare-engine.sh failed"
        cat "$OVERLAY_LOG"
        rm -f "$OVERLAY_LOG"
        exit 1
    fi
fi

extract_expected_sparkle_key() {
    local key_tool="$1"
    "$key_tool" -p 2>&1 | awk '
        /OVERVIEW|Usage|Error/ { next }
        NF {
            gsub(/[[:space:]]/, "", $0)
            print
            exit
        }
    '
}

assert_su_public_ed_key() {
    local plist_path="$1"
    local expected_key="$2"
    local context_label="$3"
    local actual_key

    actual_key=$(/usr/libexec/PlistBuddy -c "Print :SUPublicEDKey" "$plist_path" 2>/dev/null || echo "")
    if [ "$actual_key" != "$expected_key" ]; then
        echo "  ERROR: SUPublicEDKey mismatch in $context_label!"
        echo "    Expected: $expected_key"
        echo "    Actual: $actual_key"
        return 1
    fi
    return 0
}

SPARKLE_KEY_TOOL="$REPO_ROOT/tools/sparkle/bin/generate_keys"
EXPECTED_SUPUBLIC_EDKEY=""
if [ -x "$SPARKLE_KEY_TOOL" ]; then
    EXPECTED_SUPUBLIC_EDKEY=$(extract_expected_sparkle_key "$SPARKLE_KEY_TOOL")
fi

# Pre-build SUPublicEDKey check (catches key mismatch before 10-min build)
PRE_BUILD_PLIST="$YEN_HOST_INFO_PLIST"
if [ -f "$PRE_BUILD_PLIST" ] && [ -n "$EXPECTED_SUPUBLIC_EDKEY" ]; then
    if assert_su_public_ed_key "$PRE_BUILD_PLIST" "$EXPECTED_SUPUBLIC_EDKEY" "Info.plist (pre-build check)"; then
        echo "  SUPublicEDKey pre-build check passed"
    else
        exit 1
    fi
fi

echo ""
