#!/bin/bash
# Sourced by bundle-yen-resources.sh in the shared bundling shell.

# Sparkle's package holds other languages, and its Updater lists them in its
# Info.plist, so an update would run in the user's language beside YEN's
# English. scripts/lib/bundle-english.sh fails on an app that holds one.
echo "  Keeping Sparkle's English alone..."

SPARKLE_FRAMEWORK="$APP_PATH/Contents/Frameworks/Sparkle.framework"
SPARKLE_UPDATER="$SPARKLE_FRAMEWORK/Versions/B/Updater.app"
/usr/bin/find "$SPARKLE_FRAMEWORK/Versions/B" -name '*.lproj' ! -name Base.lproj ! -name en.lproj \
    -prune -exec /bin/rm -rf {} +
/usr/bin/plutil -replace CFBundleLocalizations -json '["en"]' "$SPARKLE_UPDATER/Contents/Info.plist"

# The signatures seal these files, the framework's seals the Updater's, and the
# build signs only the app after this phase.
for sparkle_bundle in "$SPARKLE_UPDATER" "$SPARKLE_FRAMEWORK"; do
    /usr/bin/codesign --force --sign - --timestamp=none \
        --preserve-metadata=identifier,entitlements,flags,runtime "$sparkle_bundle"
done
/usr/bin/codesign --verify --deep --strict "$SPARKLE_FRAMEWORK"
