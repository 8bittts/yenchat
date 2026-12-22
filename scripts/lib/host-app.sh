#!/bin/bash
# The tracked host app (yen-app/YEN.xcodeproj): the one YEN.app that the
# release builds, checks, packages and signs, and that
# scripts/rebuild/86-candidate-root.ts builds in a clean root.
# _docs/05-infrastructure.md owns the release path.
#
# Source with REPO_ROOT set to the checkout. YEN_HOST_WORK may name another
# work folder; 54-tracked-build.ts refuses one inside the checkout.

YEN_HOST_PROJECT="$REPO_ROOT/yen-app/YEN.xcodeproj"
YEN_HOST_ENTITLEMENTS="$REPO_ROOT/yen-app/inherited/macos/YEN.entitlements"
YEN_HOST_INFO_PLIST="$REPO_ROOT/yen-app/inherited/macos/YEN-Info.plist"
YEN_HOST_ENGINE_DECLARATIONS=("yen-app/engine.json" "yen-app/engine-share.json")
YEN_HOST_WORK="${YEN_HOST_WORK:-$HOME/Library/Developer/YEN/host-build/$(printf '%s\n' "$REPO_ROOT" | cksum | awk '{print $1}')}"
YEN_HOST_PRODUCTS="$YEN_HOST_WORK/dd/Build/Products/ReleaseLocal"
YEN_HOST_APP="$YEN_HOST_PRODUCTS/YEN.app"

# yen_build_engine <semver>: the engine library and its resources for this
# Mac's architecture, without the generated app. Run it in yen-terminal/ghostty.
yen_build_engine() {
    if [ -z "${1:-}" ]; then
        echo "ERROR: yen_build_engine needs the version" >&2
        return 1
    fi
    zig build -Doptimize=ReleaseFast -Dstrip=true -Dxcframework-target=native -Dversion-string="$1" -Demit-macos-app=false
}

# yen_require_host_inputs: the host project, and the declarations by which
# 54-tracked-build.ts admits the engine the host links.
yen_require_host_inputs() {
    local rel
    if [ ! -f "$YEN_HOST_PROJECT/project.pbxproj" ]; then
        echo "ERROR: the host project yen-app/YEN.xcodeproj is missing" >&2
        return 1
    fi
    for rel in "${YEN_HOST_ENGINE_DECLARATIONS[@]}"; do
        if [ ! -s "$REPO_ROOT/$rel" ]; then
            echo "ERROR: $rel is missing or empty, so the host build cannot check the engine it links" >&2
            return 1
        fi
    done
}

# yen_build_host <work> [54-tracked-build.ts options]: build the host,
# ReleaseLocal, on the engine built in this tree, and set YEN_HOST_BUILD_LOG
# to the xcodebuild log. The engine is admitted by its archive members and
# symbols, because a library built at another path has other bytes.
yen_build_host() {
    local work="$1" out status=0
    shift
    YEN_HOST_BUILD_LOG=""
    yen_require_host_inputs || return 1
    mkdir -p "$work" || return 1
    out="$work/tracked-build.out"
    bun "$REPO_ROOT/scripts/rebuild/54-tracked-build.ts" --work "$work" --through all --config ReleaseLocal --action build --admit-rebuilt-engine "$@" 2>&1 | tee "$out" || status=$?
    if [ "$status" -ne 0 ]; then
        echo "ERROR: the host build failed (54-tracked-build.ts exited $status)" >&2
        return 1
    fi
    if ! grep -Eq '^RAN\|tracked-build\|stamped host inputs files=[0-9]+ scratch=' "$out"; then
        echo "ERROR: 54-tracked-build.ts exited 0 but printed no host-inputs stamp" >&2
        return 1
    fi
    if ! grep -q '^RAN|tracked-build|ReleaseLocal build ' "$out" || [ ! -f "$work/logs/ReleaseLocal-build.log" ]; then
        echo "ERROR: 54-tracked-build.ts left no xcodebuild log" >&2
        return 1
    fi
    YEN_HOST_BUILD_LOG="$work/logs/ReleaseLocal-build.log"
}

# yen_app_commit_matches <app> <full commit>: the app's YENCommit stamp, the
# short name the bundle phase writes, names the commit.
yen_app_commit_matches() {
    local stamped
    stamped=$(/usr/bin/plutil -extract YENCommit raw -o - "$1/Contents/Info.plist" 2>/dev/null) || stamped=""
    if ! [[ "$stamped" =~ ^[0-9a-f]{7,40}$ && "$2" =~ ^[0-9a-f]{40}$ && "$2" == "$stamped"* ]]; then
        echo "ERROR: $1 is the build of ${stamped:-no commit}, not of $2" >&2
        return 1
    fi
    echo "RAN|host-app-commit|commit=$stamped"
}

# yen_app_version_matches <app> <version>: the app's version and build number
# are those of the release version.json names. Needs version-utils.sh.
yen_app_version_matches() {
    local plist="$1/Contents/Info.plist" version build expected
    expected=$(get_version_int "$2")
    version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null) || version=""
    build=$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$plist" 2>/dev/null) || build=""
    if [ -z "$expected" ] || [ "$version" != "$2" ] || [ "$build" != "$expected" ]; then
        echo "ERROR: $1 is version ${version:-unknown} (${build:-unknown}), not $2 (${expected:-unknown})" >&2
        return 1
    fi
    echo "RAN|host-app-version|version=$version build=$build"
}
