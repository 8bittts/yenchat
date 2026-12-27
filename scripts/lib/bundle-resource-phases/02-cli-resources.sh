#!/bin/bash
# Sourced by bundle-yen-resources.sh in the shared bundling shell.

# Bundle commands directory
echo "  Bundling commands..."
rm -rf "$APP_PATH/Contents/Resources/commands"
cp -Rp "$YEN_CLI_DIR/commands" "$APP_PATH/Contents/Resources/"

# Bundle lib directory
echo "  Bundling lib..."
rm -rf "$APP_PATH/Contents/Resources/lib"
cp -Rp "$YEN_CLI_DIR/lib" "$APP_PATH/Contents/Resources/"
# The build scripts read the macOS minimum from the checkout; nothing in the
# bundle calls it.
rm -f "$APP_PATH/Contents/Resources/lib/macos-version.sh"

# Update version and commit in Info.plist (YEN-Info.plist holds the Sparkle keys)
echo "  Updating Info.plist..."
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$APP_PATH/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VERSION_INT" "$APP_PATH/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :YENBuild $VERSION" "$APP_PATH/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :YENCommit $COMMIT" "$APP_PATH/Contents/Info.plist"

cp "$CUSTOMIZATIONS_DIR/icons/YENMenuMark.svg" "$APP_PATH/Contents/Resources/"
rm -rf "$APP_PATH/Contents/Resources/Notices"
mkdir -p "$APP_PATH/Contents/Resources/Notices"
cp "$CUSTOMIZATIONS_DIR/notices/"*.txt "$APP_PATH/Contents/Resources/Notices/"

# The fonts for characters that the user's font lacks. manifest.json stays in the repository.
rm -rf "$APP_PATH/Contents/Resources/fonts"
mkdir -p "$APP_PATH/Contents/Resources/fonts"
cp "$CUSTOMIZATIONS_DIR/fonts/"*.ttf "$APP_PATH/Contents/Resources/fonts/"
