#!/bin/bash
# Sourced by finalize-build.sh; shares its working directory, state, and traps.

# ============================================================================
# APPCAST
# ============================================================================

echo "  Generating appcast..."
if [ -f "$SCRIPT_DIR/generate-appcast.sh" ]; then
    if APPCAST_OUTPUT=$("$SCRIPT_DIR/generate-appcast.sh" --release-dir "$RELEASE_DIR" 2>&1); then
        :
    else
        APPCAST_STATUS=$?
        echo "  ERROR: Appcast generation failed (exit code $APPCAST_STATUS)"
        echo "$APPCAST_OUTPUT"
        exit 1
    fi
    if ! FEED_ISSUE=$(bun "$REPO_ROOT/scripts/release/check-feed.ts" "$RELEASE_DIR" "$BUILD_PATH"); then
        echo "  ERROR: $FEED_ISSUE"
        exit 1
    fi
    echo "    Appcast generated ($FEED_ISSUE)"
else
    echo "  ERROR: generate-appcast.sh not found"
    exit 1
fi
echo ""
