#!/bin/bash
# Sourced by finalize-build.sh for --publish; shares its working directory,
# state, and traps. It takes the place of the phases that make the files.

require_full_gates || exit 1

for library in version-utils.sh host-app.sh; do
    require_finalize_source "$REPO_ROOT/scripts/lib/$library"
    source "$REPO_ROOT/scripts/lib/$library"
done

STABLE_DIR="$REPO_ROOT/public/stable"
if [ ! -f "$FINALIZE_PUBLISH/version.json" ]; then
    echo "  ERROR: $FINALIZE_PUBLISH holds no version.json"
    exit 1
fi
VERSION=$(get_version "$STABLE_DIR/version.json")
if [ "$(get_version "$FINALIZE_PUBLISH/version.json")" != "$VERSION" ]; then
    echo "  ERROR: the files in $FINALIZE_PUBLISH are not of version $VERSION"
    exit 1
fi
EXPECTED_COMMIT=$(git -C "$REPO_ROOT" rev-parse --verify "$FINALIZE_COMMIT^{commit}")
require_candidate_route || exit 1
require_commit_on_github "$EXPECTED_COMMIT" || exit 1

# The gate reads the copy that is uploaded; the folder stays as it was.
mkdir -p "$REPO_ROOT/tmp"
RELEASE_DIR=$(mktemp -d "$REPO_ROOT/tmp/release.XXXXXX")
cp -Rp "$FINALIZE_PUBLISH"/. "$RELEASE_DIR"/
echo "  Release folder: $RELEASE_DIR"
BUILD_PATH="$FINALIZE_APP"
judge_release_files bash "$REPO_ROOT/scripts/05-detect-failures.sh" \
    --app "$BUILD_PATH" --commit "$EXPECTED_COMMIT" --release-dir "$RELEASE_DIR" || exit 1

DMG_FILENAME=$(get_dmg_filename "$VERSION")
DMG_PATH="$RELEASE_DIR/$DMG_FILENAME"
DMG_SHA256=$(get_sha256 "$DMG_PATH")
RELEASE_TAG="$(github_release_tag "$VERSION")"
RELEASE_DMG_URL="$(github_release_asset_url "$VERSION" "$DMG_FILENAME")"
require_github_agrees "$RELEASE_TAG" || exit 1
