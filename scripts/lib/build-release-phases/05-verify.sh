#!/bin/bash
# Sourced by build-release.sh; shares its working directory, state, and traps.

echo "[8/9] Verifying built app + branding..."

# Verify YEN.app was created (basic check — finalize-build.sh does thorough verification)
BUILT_APP="$YEN_HOST_APP"
if [ ! -d "$BUILT_APP" ]; then
    echo "  ERROR: YEN.app not found after build at $BUILT_APP"
    exit 1
fi
yen_app_commit_matches "$BUILT_APP" "$(git -C "$REPO_ROOT" rev-parse --verify HEAD)" || exit 1

bash "$REPO_ROOT/scripts/lib/verify-macos-floor.sh" "$BUILT_APP" || exit 1

# Enforce built app vendor inventory/signing expectations (post-build artifact gate).
if [ -f "$REPO_ROOT/scripts/12-verify-vendor-audit.sh" ]; then
    bash "$REPO_ROOT/scripts/12-verify-vendor-audit.sh" --app "$BUILT_APP" || {
        echo "  ERROR: Built app vendor audit check failed"
        echo "  Re-run: ./scripts/14-vendor.sh and rebuild YEN"
        exit 1
    }
else
    echo "  ERROR: scripts/12-verify-vendor-audit.sh not found"
    exit 1
fi

# Verify SUPublicEDKey preserved after build (zig packaging can corrupt the plist)
BUILT_PLIST="$BUILT_APP/Contents/Info.plist"
if [ -f "$BUILT_PLIST" ] && [ -n "$EXPECTED_SUPUBLIC_EDKEY" ]; then
    if ! assert_su_public_ed_key "$BUILT_PLIST" "$EXPECTED_SUPUBLIC_EDKEY" "built app"; then
        exit 1
    fi
fi

if [ -f "$REPO_ROOT/scripts/04-verify-branding.sh" ]; then
    bash "$REPO_ROOT/scripts/04-verify-branding.sh" || {
        echo "ERROR: Branding verification failed"
        exit 1
    }
else
    echo "ERROR: scripts/04-verify-branding.sh not found"
    exit 1
fi

zip_notify "App verified" "v$VERSION compiled; vendor audit + branding checks passed"

echo ""
