#!/bin/bash
# Sourced by finalize-build.sh; shares its working directory, state, and traps.

require_full_gates || exit 1

# Verify the GitHub CLI is available (used for release uploads)
if ! command -v gh &>/dev/null; then
    echo "  ERROR: gh CLI not installed — required for release uploads"
    echo "  Install with: brew install gh"
    exit 1
fi

# Source shared utilities
require_finalize_source "$REPO_ROOT/scripts/lib/version-utils.sh"
source "$REPO_ROOT/scripts/lib/version-utils.sh"
require_finalize_source "$REPO_ROOT/scripts/lib/python-utils.sh"
source "$REPO_ROOT/scripts/lib/python-utils.sh"
require_finalize_source "$REPO_ROOT/scripts/lib/release-constants.sh"
source "$REPO_ROOT/scripts/lib/release-constants.sh"
require_finalize_source "$REPO_ROOT/scripts/lib/mount-utils.sh"
source "$REPO_ROOT/scripts/lib/mount-utils.sh"
require_finalize_source "$REPO_ROOT/scripts/lib/signature-utils.sh"
source "$REPO_ROOT/scripts/lib/signature-utils.sh"

require_python3 "for release metadata updates" || exit 1

STABLE_DIR="$REPO_ROOT/public/stable"
RELEASE_DIR="$FINALIZE_NO_UPLOAD"
if [ -z "$RELEASE_DIR" ]; then
    mkdir -p "$REPO_ROOT/tmp"
    RELEASE_DIR=$(mktemp -d "$REPO_ROOT/tmp/release.XXXXXX")
fi
echo "  Release folder: $RELEASE_DIR"
VERSION_JSON="$RELEASE_DIR/version.json"
cp "$STABLE_DIR/version.json" "$VERSION_JSON"
VERSION_SIGNATURE_FILENAME="version.sig"
# Source shared signing identity (single source of truth)
require_finalize_source "$REPO_ROOT/scripts/lib/signing-constants.sh"
source "$REPO_ROOT/scripts/lib/signing-constants.sh"

# Verify notarization profile exists (fails after 10-20 min build otherwise)
if ! NOTARY_HISTORY="$(xcrun notarytool history --keychain-profile "$NOTARIZATION_PROFILE" --keychain "$NOTARIZATION_KEYCHAIN" 2>/dev/null)"; then
    echo "  ERROR: Notarization profile '$NOTARIZATION_PROFILE' not found in keychain"
    echo "  Run: xcrun notarytool store-credentials \"$NOTARIZATION_PROFILE\" --keychain \"$NOTARIZATION_KEYCHAIN\""
    exit 1
fi
if [ -z "$NOTARY_HISTORY" ]; then
    echo "  ERROR: Notarization credential check returned no positive receipt"
    exit 1
fi

require_finalize_source "$REPO_ROOT/scripts/lib/sparkle-tools.sh"
source "$REPO_ROOT/scripts/lib/sparkle-tools.sh"
require_pinned_sparkle_tools "$REPO_ROOT" || exit 1
SPARKLE_SIGN_TOOL="$REPO_ROOT/tools/sparkle/bin/sign_update"
SPARKLE_KEY_TOOL="$REPO_ROOT/tools/sparkle/bin/generate_keys"

# ============================================================================
# VERIFY BUILD
# ============================================================================

require_finalize_source "$REPO_ROOT/scripts/lib/host-app.sh"
source "$REPO_ROOT/scripts/lib/host-app.sh"

# The app is the host build, or an app built and tested earlier (--app); its
# dSYMs lie beside it in the products folder.
BUILD_PATH="${FINALIZE_APP:-$YEN_HOST_APP}"
SYMBOLS_PATH="$(dirname "$BUILD_PATH")"
ENTITLEMENTS_PATH="$YEN_HOST_ENTITLEMENTS"

if [ ! -d "$BUILD_PATH" ] || [ ! -f "$BUILD_PATH/Contents/MacOS/yen" ]; then
    echo "  ERROR: YEN.app not found at $BUILD_PATH"
    exit 1
fi

if [ ! -f "$ENTITLEMENTS_PATH" ]; then
    echo "  ERROR: YEN.entitlements not found at $ENTITLEMENTS_PATH"
    exit 1
fi

EXPECTED_COMMIT=$(git -C "$REPO_ROOT" rev-parse --verify "${FINALIZE_COMMIT:-HEAD}^{commit}")
yen_app_commit_matches "$BUILD_PATH" "$EXPECTED_COMMIT" || exit 1
if [ -n "$FINALIZE_APP" ]; then
    bun "$REPO_ROOT/scripts/release/check-packed-app.ts" "$BUILD_PATH" "$REPO_ROOT/rebuild/build/candidate/pack.json" || exit 1
fi

bash "$REPO_ROOT/scripts/lib/verify-macos-floor.sh" "$BUILD_PATH" || exit 1

# Quick verification of critical components
if [ ! -x "$BUILD_PATH/Contents/Resources/bin/yen" ]; then
    echo "  ERROR: Build verification failed (CLI missing)"
    exit 1
fi

# A run without --publish never runs 05-detect-failures.sh, so an app that lacks
# a part or holds an undeclared one stops here.
require_finalize_source "$REPO_ROOT/scripts/lib/bundle-required-resources.sh"
source "$REPO_ROOT/scripts/lib/bundle-required-resources.sh"
verify_bundle_required_resources "$BUILD_PATH" || exit 1
require_finalize_source "$REPO_ROOT/scripts/lib/bundle-entries.sh"
source "$REPO_ROOT/scripts/lib/bundle-entries.sh"
verify_bundle_entries "$BUILD_PATH" || exit 1
verify_bundle_modes "$BUILD_PATH" || exit 1
require_finalize_source "$REPO_ROOT/scripts/lib/bundle-english.sh"
source "$REPO_ROOT/scripts/lib/bundle-english.sh"
verify_bundle_english "$BUILD_PATH" || exit 1
# build-release.sh runs this audit too, but an app given with --app skips that.
bash "$REPO_ROOT/scripts/12-verify-vendor-audit.sh" --app "$BUILD_PATH" || exit 1

# Get version using shared utilities
if [ ! -f "$VERSION_JSON" ]; then
    echo "  ERROR: version.json not found"
    exit 1
fi
VERSION=$(get_version "$VERSION_JSON")
yen_app_version_matches "$BUILD_PATH" "$VERSION" || exit 1
require_candidate_route || exit 1
if [ -z "$FINALIZE_NO_UPLOAD" ]; then
    require_commit_on_github "$EXPECTED_COMMIT" || exit 1
    require_github_agrees "$(github_release_tag "$VERSION")" || exit 1
fi

# Installed copies refuse an update whose key does not sign the feed.
APP_UPDATE_KEY=$(/usr/bin/plutil -extract SUPublicEDKey raw -o - "$BUILD_PATH/Contents/Info.plist" 2>/dev/null) || APP_UPDATE_KEY=""
SIGNING_UPDATE_KEY=$("$SPARKLE_KEY_TOOL" -p 2>/dev/null | tr -d '[:space:]') || SIGNING_UPDATE_KEY=""
if [ -z "$APP_UPDATE_KEY" ] || [ "$APP_UPDATE_KEY" != "$SIGNING_UPDATE_KEY" ]; then
    echo "  ERROR: the app's SUPublicEDKey is not the public key of the signing key in the keychain"
    exit 1
fi
VERSION_FILENAME=$(get_version_filename "$VERSION")
VERSION_SIGNATURE_PATH="$RELEASE_DIR/$VERSION_SIGNATURE_FILENAME"
