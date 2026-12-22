#!/bin/bash
# Sourced by finalize-build.sh; shares its working directory, state, and traps.

# ============================================================================
# UPLOAD TO GITHUB RELEASES
# ============================================================================

echo "  Uploading to GitHub Release $RELEASE_TAG..."

# The same order again would make another image, which GitHub's copy refuses.
end_with_kept_files() {
    echo "  GitHub may hold the image already, and the files are kept."
    echo "  End the release with: finalize-build.sh --app $BUILD_PATH --commit $EXPECTED_COMMIT --publish $RELEASE_DIR"
    exit "${1:-1}"
}
ensure_github_release "$RELEASE_TAG" "YEN $VERSION" "Release notes: https://blog.yen.chat/releases" || exit 1
trap 'end_with_kept_files 129' HUP
trap 'end_with_kept_files 130' INT
trap 'end_with_kept_files 143' TERM
upload_github_release_asset_retry "DMG" "$DMG_PATH" "$RELEASE_TAG" || end_with_kept_files
require_github_holds "$RELEASE_TAG" "$DMG_FILENAME" || end_with_kept_files
IMAGE_IS_PUBLIC=1
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
upload_github_release_asset_retry "DMG checksum" "$RELEASE_DIR/${DMG_FILENAME}.sha256" "$RELEASE_TAG" || exit 1
echo "    Published: $RELEASE_DMG_URL"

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
        upload_github_release_asset_retry "delta ($DELTA_NAME)" "$DELTA_FILE" "$RELEASE_TAG" || true
    done
else
    echo "    No delta files produced this run (full-DMG-only update)"
fi
# What the release holds now decides, whatever each upload said.
require_github_holds "$RELEASE_TAG" "$DMG_FILENAME" "$DMG_FILENAME.sha256" || exit 1
for JUDGED_NAME in $(judged_file_names); do
    case "$JUDGED_NAME" in *.delta) ;; *) continue ;; esac
    if grep -q "^$JUDGED_NAME " <<< "$GITHUB_ASSETS"; then
        echo "    GitHub holds $JUDGED_NAME"
    else
        echo "    WARNING: GitHub holds no $JUDGED_NAME, so that update takes the whole image"
    fi
done
echo ""

# ============================================================================
# REPLACE THE RELEASE FILES OF THE CHECKOUT
# ============================================================================

# Make the whole new folder beside the old one, then swap the 2 names, so the
# checkout holds one whole set at every moment that a run can end.
RELEASE_COUNT=$(judged_file_names | grep -c .)
SWAP_DIR=$(mktemp -d "$REPO_ROOT/tmp/stable.XXXXXX")
mkdir "$SWAP_DIR/new"
for JUDGED_NAME in $(judged_file_names); do
    cp -p "$RELEASE_DIR/$JUDGED_NAME" "$SWAP_DIR/new/"
done
# The copies must be the judged files, whatever became of the originals.
require_judged_files "$SWAP_DIR/new" || exit 1
# 07-stage-release.sh stages these files alone.
echo "$JUDGED_FILES" > "$REPO_ROOT/tmp/released-files.sha256"
trap '' HUP INT TERM
mv "$STABLE_DIR" "$SWAP_DIR/old"
if ! mv "$SWAP_DIR/new" "$STABLE_DIR"; then
    mv "$SWAP_DIR/old" "$STABLE_DIR"
    exit 1
fi
IMAGE_IS_PUBLIC=""
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
rm -r "$SWAP_DIR" "$RELEASE_DIR"
RELEASE_DIR="$STABLE_DIR"
DMG_PATH="$RELEASE_DIR/$DMG_FILENAME"
echo "  Release files moved to public/stable"
