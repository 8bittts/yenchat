#!/bin/bash
# Sourced by build-release.sh; shares its working directory, state, and traps.


BUILD_CLEANUP_HELPER="$REPO_ROOT/scripts/lib/build-cleanup.sh"
if [ ! -f "$BUILD_CLEANUP_HELPER" ] || [ ! -r "$BUILD_CLEANUP_HELPER" ]; then
    echo "ERROR: Build cleanup helper missing or unreadable: $BUILD_CLEANUP_HELPER" >&2
    exit 1
fi
source "$BUILD_CLEANUP_HELPER"

HOST_APP_HELPER="$REPO_ROOT/scripts/lib/host-app.sh"
if [ ! -f "$HOST_APP_HELPER" ] || [ ! -r "$HOST_APP_HELPER" ]; then
    echo "ERROR: Host app helper missing or unreadable: $HOST_APP_HELPER" >&2
    exit 1
fi
source "$HOST_APP_HELPER"

if [ "$LOCAL_BUILD" = true ]; then
    echo "[3/9] Skipping clean (local mode — incremental build)..."
    # Keep build caches for speed, but always rebuild app bundle payload fresh so
    # stale _CodeSignature metadata and removed resource paths cannot linger.
    remove_dir_robust "$YEN_HOST_APP"
elif [ "$WITHOUT_ENGINE" = true ]; then
    echo "[3/9] No engine artifacts to clean..."
else
    echo "[3/9] Cleaning artifacts..."

    # The host's DerivedData lies in its work folder; the host build cleans it.
    rm -rf ghostty/zig-cache ghostty/.zig-cache ghostty/.zig-global-cache ghostty/.yen-zig-global-cache
    remove_dir_robust ghostty/zig-out
    rm -rf ghostty/macos/*.xcframework
    # Verify xcframework actually removed (stale xcframeworks cause exit code 70 on rebuild)
    if ls ghostty/macos/*.xcframework 1>/dev/null 2>&1; then
        echo "  ERROR: Failed to remove stale xcframework — delete manually and retry"
        exit 1
    fi
    echo "  Cleaned caches"
fi

echo ""
echo "[4/9] Verifying prerequisites..."

VERSION_JSON="$REPO_ROOT/public/stable/version.json"
bash "$REPO_ROOT/scripts/02-sync-versions.sh" || exit 1
VERSION=$(get_version "$VERSION_JSON") || exit 1

VERSION_SEMVER=$(get_version_semver "$VERSION" 2>/dev/null || echo "")
if ! echo "$VERSION_SEMVER" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "  ERROR: Invalid semantic version override: $VERSION_SEMVER"
    exit 1
fi

if [ "$WITHOUT_ENGINE" = true ]; then
    echo "  Building without the engine: no mirror needed"
else
    if [ ! -d "ghostty" ]; then
        echo "  ERROR: ghostty/ directory not found"
        echo "  Run: $REPO_ROOT/scripts/10-update-ghostty.sh main"
        echo "  (or fetch a specific commit: $(upstream_tarball_url '<commit>'))"
        exit 1
    fi
    if [ ! -f "ghostty/build.zig" ]; then
        echo "  ERROR: ghostty/build.zig not found - directory may be incomplete"
        exit 1
    fi
fi

yen_require_host_inputs || exit 1
echo "  Host project and engine declarations present"

echo ""
