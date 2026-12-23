#!/bin/bash
# Check the packaged YEN targets. Vendor frameworks and tools have their own floors.
set -euo pipefail
source "$(dirname "$0")/../../yen-cli/lib/macos-version.sh"
contents="$1/Contents"
for plist in "$contents/Info.plist"; do
    actual=$(plutil -extract LSMinimumSystemVersion raw "$plist")
    if [[ "$actual" != "$YEN_MIN_MACOS" ]]; then
        echo "ERROR: $plist requires $actual, expected $YEN_MIN_MACOS" >&2
        exit 1
    fi
done
for binary in "$contents/MacOS/yen" \
              "$contents/Resources/bin/yen-pdfthumb" "$contents/Resources/bin/yen-svgthumb" "$contents/Resources/bin/yen-vidthumb" "$contents/Resources/bin/yen-zstd"; do
    arches=$(lipo -archs "$binary")
    [[ " $arches " == *" arm64 "* ]] || { echo "ERROR: Missing arm64 in $binary" >&2; exit 1; }
    for arch in $arches; do
        actual=$(xcrun vtool -arch "$arch" -show-build "$binary" | awk '$1 == "platform" {platform = $2} $1 == "minos" {print platform, $2}')
        if [[ "$actual" != "MACOS $YEN_MIN_MACOS" ]]; then
            echo "ERROR: $binary ($arch) targets '$actual', expected MACOS $YEN_MIN_MACOS" >&2
            exit 1
        fi
    done
done
echo "Verified macOS $YEN_MIN_MACOS for YEN and the thumbnail and history helpers."
