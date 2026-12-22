#!/bin/bash

# A shipping build uses a stable Xcode. A beta or a release candidate shows
# itself in the name of its app or in its version line. The build number does
# not: Apple gives letter suffixes to final releases too (27A266a, 16A242d).

validate_selected_xcode_release_policy() {
    local developer_dir xcodebuild_out version_line build_version signs
    local prerelease='/xcode[^/]*(beta|[-_. ]rc|release.candidate)[^/]*\.app/|^xcode .*(beta|release candidate| rc)'

    developer_dir="${DEVELOPER_DIR:-$(xcode-select -p 2>/dev/null || true)}"
    xcodebuild_out="$(xcodebuild -version 2>/dev/null || true)"
    version_line="$(printf '%s\n' "$xcodebuild_out" | awk '/^Xcode / && !seen++')"
    build_version="$(printf '%s\n' "$xcodebuild_out" | awk '/^Build version / && !seen++ { print $3 }')"

    if [ -z "$developer_dir" ] || [ -z "$build_version" ]; then
        echo "  ERROR: Could not resolve the selected Xcode developer directory and build version"
        return 1
    fi

    signs="$(printf '%s/\n%s\n' "$developer_dir" "$version_line" | tr '[:upper:]' '[:lower:]')"
    if ! grep -Eq "$prerelease" <<< "$signs"; then
        echo "  ✓ Stable Xcode selected: $developer_dir ($build_version)"
        return 0
    fi
    if [ "${YEN_ALLOW_PRERELEASE_XCODE:-0}" = "1" ]; then
        echo "  WARNING: Pre-release Xcode explicitly allowed: $developer_dir ($build_version)"
        return 0
    fi
    echo "  ERROR: Refusing pre-release Xcode: $developer_dir ($build_version)"
    echo "    Select stable Xcode: sudo xcode-select -s /Applications/Xcode.app/Contents/Developer"
    echo "    Emergency override: YEN_ALLOW_PRERELEASE_XCODE=1"
    return 1
}
