#!/bin/bash
# Sourced by finalize-build.sh; shares its working directory, state, and traps.

# ============================================================================
# UPLOAD TO GITHUB RELEASES
# ============================================================================

echo "  Uploading to GitHub Release $RELEASE_TAG..."

# Idempotency check — skip upload if the published SHA256 matches local
REMOTE_SHA256=$(curl -sL "$RELEASE_DMG_URL.sha256" 2>/dev/null | tr -d '[:space:]' || true)
if [ "$REMOTE_SHA256" = "$DMG_SHA256" ]; then
    echo "    Published SHA256 matches local — skipping upload"
else
    if ! ensure_github_release "$RELEASE_TAG" "YEN $VERSION" "Release notes: https://blog.yen.chat/releases"; then
        exit 1
    fi

    if ! upload_github_release_asset_retry "DMG" "$DMG_PATH" "$RELEASE_TAG"; then
        exit 1
    fi

    if ! upload_github_release_asset_retry "DMG checksum" "$RELEASE_DIR/${DMG_FILENAME}.sha256" "$RELEASE_TAG"; then
        exit 1
    fi

    echo "    Uploaded: $RELEASE_DMG_URL"
fi

verify_public_url "DMG" "$RELEASE_DMG_URL" HEAD
verify_remote_content_length "DMG" "$RELEASE_DMG_URL" "$DMG_PATH"
verify_public_url "DMG checksum" "$RELEASE_DMG_URL.sha256"
verify_remote_content_length "DMG checksum" "$RELEASE_DMG_URL.sha256" "$RELEASE_DIR/${DMG_FILENAME}.sha256"
echo "    DMG artifact verified (remote URL + size)"
echo ""

# ============================================================================
# UPLOAD DELTA UPDATES (best-effort; non-fatal — a delta 404 just makes that
# one upgrade path fall back to the full DMG, never a broken update)
# ============================================================================

echo "  Uploading delta updates (if any)..."

# Each release's deltas are assets of that release only, so a new release never
# inherits a stale delta from an earlier one.
DELTA_FILES=("$RELEASE_DIR"/*.delta)
if [ -e "${DELTA_FILES[0]:-}" ]; then
    for DELTA_FILE in "${DELTA_FILES[@]}"; do
        DELTA_NAME="$(basename "$DELTA_FILE")"
        if upload_github_release_asset_retry \
            "delta ($DELTA_NAME)" \
            "$DELTA_FILE" \
            "$RELEASE_TAG"; then
            echo "    Uploaded: $DELTA_NAME"
        else
            echo "    WARNING: delta upload failed (non-fatal, falls back to full DMG): $DELTA_NAME"
        fi
    done
else
    echo "    No delta files produced this run (full-DMG-only update)"
fi
echo ""

# ============================================================================
# REPLACE THE RELEASE FILES OF THE CHECKOUT
# ============================================================================

find "$STABLE_DIR" -maxdepth 1 -type f \( -name 'yen-*.dmg' -o -name 'yen-*.dmg.sha256' -o -name '*.delta' \) -delete
RELEASE_COUNT=$(ls -A "$RELEASE_DIR" | grep -c .)
mv -f "$RELEASE_DIR"/* "$STABLE_DIR"/
rmdir "$RELEASE_DIR"
RELEASE_DIR="$STABLE_DIR"
DMG_PATH="$RELEASE_DIR/$DMG_FILENAME"
echo "  Release files moved to public/stable"
