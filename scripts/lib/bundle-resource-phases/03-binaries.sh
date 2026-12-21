#!/bin/bash
# Sourced by bundle-yen-resources.sh in the shared bundling shell.

# Bundle bin directory (CLI)
echo "  Bundling bin..."
rm -rf "$APP_PATH/Contents/Resources/bin"
mkdir -p "$APP_PATH/Contents/Resources/bin"

bundle_vendor_bin() {
    local vendor_dir="$1"
    local bin_name="$2"
    local display_name="$3"
    local missing_message="$4"
    local source_path="$vendor_dir/$bin_name"
    local dest_path="$APP_PATH/Contents/Resources/bin/$bin_name"

    if [ ! -f "$source_path" ]; then
        echo "$missing_message"
        echo "Run: ./scripts/14-vendor.sh $display_name"
        exit 1
    fi

    cp -pf "$source_path" "$APP_PATH/Contents/Resources/bin/"
    chmod 755 "$dest_path"
    echo "    Bundled $display_name $(cat "$vendor_dir/.version" 2>/dev/null || echo "unknown")"
}

# YEN CLI
cp -pf "$YEN_CLI_DIR/bin/yen" "$APP_PATH/Contents/Resources/bin/"

# Yazi file manager (vendored binary)
YAZI_VENDOR_DIR="$CUSTOMIZATIONS_DIR/vendor/yazi"
bundle_vendor_bin "$YAZI_VENDOR_DIR" "yazi" "yazi" "ERROR: Yazi binary not found at $YAZI_VENDOR_DIR/yazi"

# zmx (session persistence for terminal panes)
ZMX_VENDOR_DIR="$CUSTOMIZATIONS_DIR/vendor/zmx"
bundle_vendor_bin "$ZMX_VENDOR_DIR" "zmx" "zmx" "ERROR: zmx binary not found — required for persistent terminal sessions"

# Build + bundle native macOS thumbnailers (dir name == binary name == label).
build_and_bundle_thumb() {
    local thumb_name="$1"
    local thumb_dir="$PROJECT_ROOT/$thumb_name"
    local thumb_binary="$thumb_dir/$thumb_name"
    local build_output

    echo "  Building $thumb_name..."
    if ! build_output=$(cd "$thumb_dir" && ./build.sh 2>&1); then
        echo "ERROR: $thumb_name build failed"
        echo "$build_output"
        exit 1
    fi
    echo "$build_output"

    if [ -f "$thumb_binary" ]; then
        cp -pf "$thumb_binary" "$APP_PATH/Contents/Resources/bin/"
        chmod 755 "$APP_PATH/Contents/Resources/bin/$thumb_name"
        echo "    Bundled $thumb_name"
    else
        echo "ERROR: $thumb_name build produced no binary"
        exit 1
    fi
}

# yen-vidthumb (native macOS video thumbnailer — replaces ffmpeg + ffprobe)
build_and_bundle_thumb yen-vidthumb
# yen-pdfthumb (native macOS PDF thumbnailer — replaces pdftoppm)
build_and_bundle_thumb yen-pdfthumb
# yen-svgthumb (native macOS SVG thumbnailer)
build_and_bundle_thumb yen-svgthumb

# Remove legacy weather-helper artifacts during incremental/local builds.
rm -f "$APP_PATH/Contents/Resources/bin/yen-weather" 2>/dev/null || true
rm -f "$APP_PATH/Contents/Resources/bin/yen-weather.entitlements" 2>/dev/null || true
rm -rf "$APP_PATH/Contents/Resources/bin/yen-weather.app" 2>/dev/null || true

# Remove retired companion-service binaries so incremental builds cannot ship
# stale command surfaces from prior app versions.
rm -f "$APP_PATH/Contents/Resources/bin/chat" 2>/dev/null || true
rm -f "$APP_PATH/Contents/Resources/bin/mail" 2>/dev/null || true
rm -f "$APP_PATH/Contents/Resources/bin/email" 2>/dev/null || true
rm -f "$APP_PATH/Contents/Resources/bin/calendar" 2>/dev/null || true

# Native archive previews/extract use macOS bsdtar (libarchive) via Yazi plugins.
# No vendored 7zip binary is bundled.

: # Keep optional final checks from becoming a failed source command.
