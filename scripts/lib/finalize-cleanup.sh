#!/bin/bash
# Install staging cleanup after the finalizer has created its private temp paths.

# The mounted image: 04-dmg.sh sets it at the attach and clears it at the
# detach. An inherited value would name somebody else's volume.
MOUNT_DIR=""

cleanup() {
    if [ -n "$MOUNT_DIR" ]; then
        hdiutil detach "$MOUNT_DIR" -force >/dev/null 2>&1 || echo "  WARNING: Could not detach $MOUNT_DIR" >&2
    fi
    rm -rf "$STAGING_DIR"
    rm -f "$DMG_TEMP"
    rm -rf "$(dirname "$DMG_TEMP")"
    # Chain the finalize lock release so it is never dropped.
    release_finalize_lock
}
trap 'FINALIZE_EXIT_CODE=$?; finalize_exit_code "$FINALIZE_EXIT_CODE" || FINALIZE_EXIT_CODE=$?; cleanup; exit "$FINALIZE_EXIT_CODE"' EXIT
