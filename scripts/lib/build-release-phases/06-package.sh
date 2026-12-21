#!/bin/bash
# Sourced by build-release.sh; shares its working directory, state, and traps.

echo "[9/9] Creating release package..."

if [ "$BUILD_ONLY" = true ]; then
    # Xcode signs the host app ad hoc after its last build phase, with the
    # entitlements of the configuration; signing it again would drop them.
    if ! SIGNATURE_CHECK=$(codesign --verify --deep --strict "$BUILT_APP" 2>&1); then
        echo "  ERROR: The built app's ad hoc signature does not verify"
        echo "  $SIGNATURE_CHECK"
        exit 1
    fi
    echo "  Ad hoc signature verified"
    if [ "$LOCAL_BUILD" = true ]; then
        echo "  Local mode — skipping release packaging (incremental build, not for distribution)"
        echo ""
        echo "BUILD COMPLETE (local)"
    else
        echo "  Build-only mode — skipping release packaging/Developer ID signing/notarization/upload"
        echo ""
        echo "BUILD COMPLETE (build-only)"
    fi
    echo "Test locally: open $BUILT_APP"
    exit 0
fi

bash customizations/finalize-build.sh || {
    zip_notify "Release FAILED" "v$VERSION packaging/notarization/upload failed"
    echo "ERROR: Release package creation failed"
    exit 1
}

echo ""
echo "BUILD COMPLETE: v$VERSION"
echo "Test locally: open $BUILT_APP"
