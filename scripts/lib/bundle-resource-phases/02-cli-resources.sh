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

# The CLI ships no fixtures since the IDE benchmark went; remove the folder an
# earlier build left so an incremental build cannot ship it.
rm -rf "$APP_PATH/Contents/Resources/fixtures"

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
