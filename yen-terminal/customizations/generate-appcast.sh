#!/bin/bash
# Generate appcast.xml for Sparkle updates
#
# This script:
# 1. Signs versioned DMG (e.g. yen-0999.dmg / yen-1000.dmg) with EdDSA key (stored in macOS Keychain)
# 2. Generates appcast.xml with version info and signature
#
# Usage: ./customizations/generate-appcast.sh [--release-dir <folder>]
#   The folder holds the image and version.json, and takes the feed and the
#   deltas. It is public/stable by default.
#
# Prerequisites:
# - Versioned DMG (e.g. yen-0999.dmg / yen-1000.dmg) must exist in public/stable/
# - version.json must exist in public/stable/
# - EdDSA private key must be in macOS Keychain (run tools/sparkle/bin/generate_keys once)

set -eo pipefail

# Paths (all release files live in public/stable/)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
RELEASE_DIR="$REPO_ROOT/public/stable"
if [ "${1:-}" = --release-dir ] && [ $# -eq 2 ] && [ -d "$2" ]; then
    RELEASE_DIR="$2"
elif [ $# -gt 0 ]; then
    echo "ERROR: usage: generate-appcast.sh [--release-dir <folder>]" >&2
    exit 1
fi
VERSION_JSON="$RELEASE_DIR/version.json"
APPCAST_FILE="$RELEASE_DIR/appcast.xml"
source "$REPO_ROOT/scripts/lib/release-constants.sh"
source "$REPO_ROOT/scripts/lib/version-utils.sh"
source "$REPO_ROOT/scripts/lib/mount-utils.sh"
source "$REPO_ROOT/scripts/lib/appcast-notes.sh"

source "$REPO_ROOT/yen-cli/lib/macos-version.sh"

# Extract version to determine DMG filename
VERSION=$(get_version "$VERSION_JSON")

if [ -z "$VERSION" ] || [ "$VERSION" = "null" ]; then
    echo "ERROR: Could not extract version from version.json"
    exit 1
fi

# Format version for filename using shared utility
VERSION_FILENAME=$(get_version_filename "$VERSION")
DMG_FILENAME="yen-${VERSION_FILENAME}.dmg"
DMG_FILE="$RELEASE_DIR/$DMG_FILENAME"
SIGN_TOOL="$REPO_ROOT/tools/sparkle/bin/sign_update"

# Check prerequisites
if [ ! -f "$DMG_FILE" ]; then
    echo "  ERROR: DMG not found: $DMG_FILENAME"
    exit 1
fi

if [ ! -f "$VERSION_JSON" ]; then
    echo "  ERROR: version.json not found"
    exit 1
fi

if [ ! -f "$SIGN_TOOL" ]; then
    echo "  ERROR: Sparkle sign_update tool not found"
    exit 1
fi

# Pre-check: Verify EdDSA key exists in keychain
if ! "$REPO_ROOT/tools/sparkle/bin/generate_keys" -p >/dev/null 2>&1; then
    echo "  ERROR: EdDSA private key not found in Keychain"
    exit 1
fi

# Extract version info from version.json (jq when available, grep/sed fallback).
RELEASE_DATE=$(get_version_json_string "$VERSION_JSON" "releaseDate")
MIN_OS=$(get_version_json_string "$VERSION_JSON" "minOS")
NOTES=$(get_version_json_string "$VERSION_JSON" "notes")

# The app shows the feed notes as plain text: the customer line from
# lib/release-notes/release-notes-copy.ts, else the one-line version.json notes.
if ! command -v bun >/dev/null 2>&1; then
    echo "  ERROR: bun not found (it reads the release copy for the appcast notes)"
    exit 1
fi
if ! RELEASE_NOTES_TEXT=$(bun "$REPO_ROOT/scripts/lib/appcast-release-notes.ts" "$VERSION" "$NOTES"); then
    echo "  ERROR: No release notes for $VERSION in RELEASE_COPY or version.json"
    exit 1
fi

# DMGs are assets of the version's GitHub Release, not files in git.
DOWNLOAD_URL="$(github_release_asset_url "$VERSION" "$DMG_FILENAME")"
RELEASE_DOWNLOAD_PREFIX="$(github_release_download_prefix "$VERSION")"

# Validate version format (security: prevent injection)
if ! is_valid_release_version "$VERSION"; then
    echo "  ERROR: Invalid version format: $VERSION (expected X.XXX)"
    exit 1
fi

if [ "$MIN_OS" != "$YEN_MIN_MACOS" ]; then
    echo "  ERROR: Invalid minOS value in version.json: $MIN_OS (expected $YEN_MIN_MACOS)"
    exit 1
fi

# The feed offers this image to every installed copy, so it must be the one that
# version.json names, signed, notarized and stapled.
if [ "$(get_sha256 "$DMG_FILE")" != "$(get_version_json_string "$VERSION_JSON" "sha256")" ]; then
    echo "  ERROR: $DMG_FILENAME is not the image version.json names"
    exit 1
fi
require_image_check() {
    local what="$1" output
    shift
    if ! output=$("$@" "$DMG_FILE" 2>&1); then
        echo "  ERROR: $DMG_FILENAME is not $what: $output"
        exit 1
    fi
}
require_image_check "signed" codesign --verify --strict
require_image_check "stapled" xcrun stapler validate
require_image_check "accepted by Gatekeeper" spctl -a -t open --context context:primary-signature

# Get DMG file size
FILE_SIZE=$(stat -f%z "$DMG_FILE")

# Mount DMG to verify version
# First, ensure no stale YEN volumes exist (could cause mount to /Volumes/YEN 1)
detach_stale_yen_mounts

# Track mount point for cleanup on error
APPCAST_MOUNT_POINT=""
cleanup_appcast_mount() {
    if [ -n "$APPCAST_MOUNT_POINT" ] && [ -d "$APPCAST_MOUNT_POINT" ]; then
        hdiutil detach "$APPCAST_MOUNT_POINT" -force 2>/dev/null || true
    fi
}
trap cleanup_appcast_mount EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! MOUNT_OUTPUT=$(hdiutil attach -nobrowse -readonly "$DMG_FILE" 2>&1); then
    echo "  ERROR: Failed to mount $DMG_FILENAME: $MOUNT_OUTPUT"
    exit 1
fi
# Parse mount point robustly - hdiutil output format: "/dev/diskX  Apple_HFS  /Volumes/YEN"
MOUNT_POINT=$(echo "$MOUNT_OUTPUT" | sed -nE 's#.*(/Volumes/YEN( [0-9]+)?)$#\1#p' | tail -1)
APPCAST_MOUNT_POINT="$MOUNT_POINT"

if [ -z "$MOUNT_POINT" ] || [ ! -d "$MOUNT_POINT" ]; then
    echo "  ERROR: Failed to mount DMG for version verification"
    exit 1
fi

DMG_INFO_PLIST="$MOUNT_POINT/YEN.app/Contents/Info.plist"
if [ ! -f "$DMG_INFO_PLIST" ]; then
    hdiutil detach "$MOUNT_POINT" > /dev/null 2>&1 || true
    echo "  ERROR: Info.plist not found in DMG"
    exit 1
fi

bash "$REPO_ROOT/scripts/lib/verify-macos-floor.sh" "$MOUNT_POINT/YEN.app"

DMG_VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$DMG_INFO_PLIST" 2>/dev/null || echo "")
DMG_BUILD=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$DMG_INFO_PLIST" 2>/dev/null || echo "")

hdiutil detach "$MOUNT_POINT" > /dev/null 2>&1 || true
APPCAST_MOUNT_POINT=""  # Clear so cleanup trap doesn't try again

if [ -z "$DMG_VERSION" ] || [ -z "$DMG_BUILD" ]; then
    echo "  ERROR: Could not read version from DMG's Info.plist"
    exit 1
fi

if [ "$DMG_VERSION" != "$VERSION" ]; then
    echo "  ERROR: Version mismatch: DMG=$DMG_VERSION, expected=$VERSION"
    exit 1
fi

# Sign the DMG update and capture signature
if ! SIGN_OUTPUT=$("$SIGN_TOOL" "$DMG_FILE" 2>&1); then
    echo "  ERROR: Failed to sign $DMG_FILENAME: $SIGN_OUTPUT"
    exit 1
fi

# Extract signature from output (format: sparkle:edSignature="..." length="...")
ED_SIGNATURE=$(extract_sparkle_ed_signature "$SIGN_OUTPUT")

if [ -z "$ED_SIGNATURE" ]; then
    echo "  ERROR: Failed to sign $DMG_FILENAME"
    exit 1
fi

# Derive integer version for sparkle:version using shared utility
VERSION_INT=$(get_version_int "$VERSION")
if [ "$DMG_BUILD" != "$VERSION_INT" ]; then
    echo "  ERROR: Build number mismatch: DMG=$DMG_BUILD, expected=$VERSION_INT"
    exit 1
fi

# ----------------------------------------------------------------------------
# DELTA UPDATES (best-effort, never fatal — falls back to full-DMG-only exactly
# like today's behavior if anything here fails). Sparkle's vendored
# generate_appcast computes BinaryDelta patches from past DMGs; we only keep its
# <sparkle:deltas> fragment and splice it into our own hand-rolled appcast item,
# since our item needs plain-text notes + version/minOS validation that
# generate_appcast doesn't know how to produce.
# ----------------------------------------------------------------------------
DELTA_FRAGMENT=""
GENAPPCAST_TOOL="$REPO_ROOT/tools/sparkle/bin/generate_appcast"
DELTA_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/yen-appcast-deltas.XXXXXX" 2>/dev/null || true)"

# Clear any stale .delta files left in RELEASE_DIR from a prior/failed run before
# generating new ones — otherwise finalize-build.sh's upload glob would sweep up
# and publish deltas for a version that's no longer current.
find "$RELEASE_DIR" -maxdepth 1 -name '*.delta' -delete 2>/dev/null || true

if [ -x "$GENAPPCAST_TOOL" ] && [ -n "$DELTA_SCRATCH" ] && [ -d "$DELTA_SCRATCH" ]; then
    DELTA_ARCHIVES="$DELTA_SCRATCH/archives"
    mkdir -p "$DELTA_ARCHIVES"
    cp "$DMG_FILE" "$DELTA_ARCHIVES/$DMG_FILENAME"

    # Source past DMGs from the newest published GitHub Releases (tags v1.270,
    # v1.269, ...). A release without a DMG asset is skipped, and a failed
    # download only drops that delta source.
    MAX_DELTA_SOURCES=5
    PAST_TAGS=$(gh release list --repo "$GITHUB_RELEASES_REPO" --limit 30 \
        --exclude-drafts --exclude-pre-releases --json tagName --jq '.[].tagName' 2>/dev/null \
        | grep -E '^v[0-9]+\.[0-9]+$' \
        | grep -v -x "v${VERSION}" \
        | sort -rV \
        | head -n "$MAX_DELTA_SOURCES" || true)

    if [ -n "$PAST_TAGS" ]; then
        while IFS= read -r past_tag; do
            [ -n "$past_tag" ] || continue
            gh release download "$past_tag" --repo "$GITHUB_RELEASES_REPO" \
                --pattern 'yen-*.dmg' --dir "$DELTA_ARCHIVES" --skip-existing >/dev/null 2>&1 || true
        done <<< "$PAST_TAGS"
    fi

    DELTA_SOURCE_COUNT=$(find "$DELTA_ARCHIVES" -maxdepth 1 -name 'yen-*.dmg' ! -name "$DMG_FILENAME" | wc -l | tr -d ' ')

    if [ "$DELTA_SOURCE_COUNT" -gt 0 ]; then
        DELTA_APPCAST_OUT="$DELTA_SCRATCH/appcast.xml"
        if GENAPPCAST_OUTPUT=$("$GENAPPCAST_TOOL" \
            --maximum-versions 1 \
            --maximum-deltas 5 \
            --download-url-prefix "$RELEASE_DOWNLOAD_PREFIX" \
            -o "$DELTA_APPCAST_OUT" \
            "$DELTA_ARCHIVES" 2>&1); then

            if DELTA_FRAGMENT=$(python3 "$REPO_ROOT/scripts/lib/select-release-deltas.py" \
                "$DELTA_APPCAST_OUT" "$VERSION_INT" "$DELTA_ARCHIVES" "$RELEASE_DIR"); then
                echo "  Delta(s) generated for build $VERSION_INT: $(find "$RELEASE_DIR" -maxdepth 1 -name '*.delta' | wc -l | tr -d ' ')"
            else
                echo "  WARNING: delta selection failed (non-fatal, shipping full-DMG-only)"
                DELTA_FRAGMENT=""
                find "$RELEASE_DIR" -maxdepth 1 -name '*.delta' -delete
            fi
        else
            echo "  WARNING: delta generation failed (non-fatal, shipping full-DMG-only): $GENAPPCAST_OUTPUT"
        fi
    else
        echo "  No past DMGs reachable — full-DMG-only update (no deltas), same as today"
    fi

    rm -rf "$DELTA_SCRATCH"
fi

# Purge Sparkle's extraction cache (never self-prunes; would otherwise accumulate
# one full app copy per archive ever processed). Safe to always clear since
# nothing depends on cross-run cache reuse for an infrequent release script.
rm -rf "$HOME/Library/Caches/Sparkle_generate_appcast"

if [ -n "$DELTA_FRAGMENT" ]; then
    # [CRITICAL] `<sparkle:deltas>` is a SIBLING of `<enclosure>`, both direct children
    # of `<item>` — it is NOT nested inside the enclosure. Sparkle reads deltas from the
    # item's children, so a nested block parses as well-formed XML and is then silently
    # ignored: every client downloads the full DMG (~103 MB) instead of its delta (~1 MB).
    # That is exactly the shape `generate_appcast` emits, which is why DELTA_FRAGMENT is
    # spliced in as-is rather than re-indented into the enclosure.
    ENCLOSURE_BLOCK="            <enclosure
                url=\"$DOWNLOAD_URL\"
                length=\"$FILE_SIZE\"
                type=\"application/x-apple-diskimage\"
                sparkle:edSignature=\"$ED_SIGNATURE\" />
$DELTA_FRAGMENT"
else
    ENCLOSURE_BLOCK="            <enclosure
                url=\"$DOWNLOAD_URL\"
                length=\"$FILE_SIZE\"
                type=\"application/x-apple-diskimage\"
                sparkle:edSignature=\"$ED_SIGNATURE\" />"
fi

# Convert release date to RFC 2822 format for pubDate
# Input: 2025-12-21, Output: Sun, 21 Dec 2025 12:00:00 +0000
PUB_DATE=""
if [ -n "$RELEASE_DATE" ]; then
    PUB_DATE=$(date -j -f "%Y-%m-%d" "$RELEASE_DATE" "+%a, %d %b %Y 12:00:00 +0000" 2>/dev/null || echo "")
fi
[ -n "$PUB_DATE" ] || PUB_DATE=$(date "+%a, %d %b %Y %H:%M:%S %z")

# Split any "]]>" so the notes cannot end the CDATA section.
NOTES_ESCAPED=$(printf '%s' "$RELEASE_NOTES_TEXT" | sed 's/]]>/]]]]><![CDATA[>/g')

cat > "$APPCAST_FILE" << EOF
<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <channel>
        <title>YEN Updates</title>
        <description>YEN Terminal updates via Sparkle.</description>
        <language>en</language>
        <item>
            <title>YEN $VERSION</title>
            <link>https://yen.chat</link>
            <sparkle:version>$VERSION_INT</sparkle:version>
            <sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>
            <description sparkle:format="plain-text"><![CDATA[$NOTES_ESCAPED]]></description>
            <pubDate>$PUB_DATE</pubDate>
$ENCLOSURE_BLOCK
            <sparkle:minimumSystemVersion>$MIN_OS</sparkle:minimumSystemVersion>
        </item>
    </channel>
</rss>
EOF

chmod 644 "$APPCAST_FILE"

# Validate generated XML (xmllint ships with Xcode CLT, which is a build prerequisite)
if ! command -v xmllint &>/dev/null; then
    echo "  ERROR: xmllint not found — install Xcode Command Line Tools"
    exit 1
fi
XMLLINT_STATUS=0
XMLLINT_OUTPUT=$(xmllint --noout "$APPCAST_FILE" 2>&1) || XMLLINT_STATUS=$?
if [ "$XMLLINT_STATUS" -ne 0 ]; then
    echo "  ERROR: Appcast XML validation failed"
    echo "  $XMLLINT_OUTPUT"
    exit 1
fi

if ! APPCAST_NOTES_ISSUE=$(verify_appcast_plain_notes "$APPCAST_FILE"); then
    echo "  ERROR: Appcast notes: $APPCAST_NOTES_ISSUE"
    exit 1
fi
