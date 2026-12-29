#!/bin/bash
# Sourced by bundle-yen-resources.sh in the shared bundling shell.

# Bundle shell integration
# YEN_RESOURCES_DIR points to Resources/yen, so shell integration goes there
echo "  Bundling shell integration..."

mkdir -p "$APP_PATH/Contents/Resources/yen"

# Copy version.json (`yen version` reads the version from it)
cp -f "$VERSION_JSON" "$APP_PATH/Contents/Resources/yen/version.json"
source "$YEN_CLI_DIR/lib/macos-version.sh"
python3 "$PROJECT_ROOT/scripts/lib/json-utils.py" update "$APP_PATH/Contents/Resources/yen/version.json" "minOS=$YEN_MIN_MACOS"
chmod 644 "$APP_PATH/Contents/Resources/yen/version.json"

# The app build copies yen-app/share/yen; the addenda join it here.
source "$PROJECT_ROOT/scripts/lib/shell-integration-files.sh"
install_shell_addenda \
    "$CUSTOMIZATIONS_DIR/shell-integration" \
    "$APP_PATH/Contents/Resources/yen/shell-integration" || exit 1

: # Keep optional final checks from becoming a failed source command.
