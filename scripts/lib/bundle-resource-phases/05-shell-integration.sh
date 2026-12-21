#!/bin/bash
# Sourced by bundle-yen-resources.sh in the shared bundling shell.

# Bundle shell integration
# YEN_RESOURCES_DIR points to Resources/yen, so shell integration goes there
echo "  Bundling shell integration..."

# Create directories (only Resources/yen/shell-integration/ is used)
mkdir -p "$APP_PATH/Contents/Resources/yen/shell-integration/zsh"
mkdir -p "$APP_PATH/Contents/Resources/yen/shell-integration/bash"

# Copy version.json (`yen version` reads the version from it)
cp -f "$VERSION_JSON" "$APP_PATH/Contents/Resources/yen/version.json"
source "$YEN_CLI_DIR/lib/macos-version.sh"
python3 "$PROJECT_ROOT/scripts/lib/json-utils.py" update "$APP_PATH/Contents/Resources/yen/version.json" "minOS=$YEN_MIN_MACOS"
chmod 644 "$APP_PATH/Contents/Resources/yen/version.json"

# zsh and bash: the engine's scripts for this brand and YEN's addenda
# (scripts/lib/shell-integration-files.sh).
source "$PROJECT_ROOT/scripts/lib/shell-integration-files.sh"
install_shell_integration \
    "$YEN_TERMINAL_DIR/ghostty/zig-out/share/yen/shell-integration" \
    "$CUSTOMIZATIONS_DIR/shell-integration" \
    "$APP_PATH/Contents/Resources/yen/shell-integration" || exit 1
# 2.000 ships no welcome banner; remove the copy an earlier build left.
rm -f "$APP_PATH/Contents/Resources/yen/shell-integration/yen-welcome.sh"

# Normalize legacy Ghostty shell-integration filenames to YEN naming.
if [ -f "$APP_PATH/Contents/Resources/yen/shell-integration/fish/vendor_conf.d/ghostty-shell-integration.fish" ]; then
    mv -f \
        "$APP_PATH/Contents/Resources/yen/shell-integration/fish/vendor_conf.d/ghostty-shell-integration.fish" \
        "$APP_PATH/Contents/Resources/yen/shell-integration/fish/vendor_conf.d/yen-shell-integration.fish"
fi
if [ -f "$APP_PATH/Contents/Resources/yen/shell-integration/elvish/lib/ghostty-integration.elv" ]; then
    mv -f \
        "$APP_PATH/Contents/Resources/yen/shell-integration/elvish/lib/ghostty-integration.elv" \
        "$APP_PATH/Contents/Resources/yen/shell-integration/elvish/lib/yen-integration.elv"
fi
if [ -f "$APP_PATH/Contents/Resources/yen/shell-integration/nushell/vendor/autoload/ghostty.nu" ]; then
    mv -f \
        "$APP_PATH/Contents/Resources/yen/shell-integration/nushell/vendor/autoload/ghostty.nu" \
        "$APP_PATH/Contents/Resources/yen/shell-integration/nushell/vendor/autoload/yen.nu"
fi

# Ensure moved shell scripts keep conservative file permissions.
[ -f "$APP_PATH/Contents/Resources/yen/shell-integration/fish/vendor_conf.d/yen-shell-integration.fish" ] && chmod 644 "$APP_PATH/Contents/Resources/yen/shell-integration/fish/vendor_conf.d/yen-shell-integration.fish"
[ -f "$APP_PATH/Contents/Resources/yen/shell-integration/elvish/lib/yen-integration.elv" ] && chmod 644 "$APP_PATH/Contents/Resources/yen/shell-integration/elvish/lib/yen-integration.elv"
[ -f "$APP_PATH/Contents/Resources/yen/shell-integration/nushell/vendor/autoload/yen.nu" ] && chmod 644 "$APP_PATH/Contents/Resources/yen/shell-integration/nushell/vendor/autoload/yen.nu"

: # Keep optional final checks from becoming a failed source command.
