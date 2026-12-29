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
YEN_HOST_ENGINE_DECLARATIONS=("yen-app/engine.json" "yen-app/share.json")
YEN_HOST_WORK="${YEN_HOST_WORK:-$HOME/Library/Developer/YEN/host-build/$(printf '%s\n' "$REPO_ROOT" | cksum | awk '{print $1}')}"
YEN_HOST_PRODUCTS="$YEN_HOST_WORK/dd/Build/Products/ReleaseLocal"
YEN_HOST_APP="$YEN_HOST_PRODUCTS/YEN.app"

yen_build_for_testing() (
    local work
    bun "$REPO_ROOT/scripts/rebuild/143-app-share.ts" || exit 1
    work=$(mktemp -d "${TMPDIR:-/tmp}/yen-test-decoder.XXXXXX") || exit 1
    trap '/bin/rm -rf "$work"' EXIT
    work=$(cd "$work" && pwd -P) || exit 1
    bun "$REPO_ROOT/scripts/rebuild/lib/history-decoder.ts" "$work" || exit 1
    xcodebuild "$@" "YEN_HISTORY_DECODER=$work/yen-zstd" build-for-testing
)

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

append_finding() {
    local existing="$1"
    local message="$2"
    if [ -n "$existing" ]; then
        printf "%s\n%s" "$existing" "$message"
    else
        printf "%s" "$message"
    fi
}

evaluate_gate_findings() {
    local gate_name="$1"
    local findings="$2"

    if [ -n "$findings" ]; then
        echo "  $gate_name gate findings:"
        echo "$findings" | sed 's/^/    /'
        echo "  ERROR: $gate_name gate failed"
        return 1
    fi

    echo "  $gate_name gate passed"
}

# A log without the step that a gate judges has no warning to find, so the gate
# would pass on it. An incremental build compiles only what changed.
unread_log_finding() {
    local log_file="$1" step="$2" incremental="$3"
    if ! grep -q '^\*\* BUILD SUCCEEDED \*\*' "$log_file"; then
        echo "build log does not end in a finished build: $log_file"
    elif [ "$incremental" != true ] && ! grep -q "^$step .*(in target 'YEN' " "$log_file"; then
        echo "build log shows no $step step of the app: $log_file"
    fi
}

run_concurrency_log_gate() {
    local log_file="$1" incremental="$2"
    local findings

    findings=$(unread_log_finding "$log_file" SwiftCompile "$incremental")
    if [ -n "$findings" ]; then
        evaluate_gate_findings "macOS concurrency diagnostics" "$findings"
        return $?
    fi

    findings=$(grep -E "warning:.*(main actor-isolated|nonisolated context|Sendable|global actor|asynchronous alternative function)" "$log_file" || true)

    evaluate_gate_findings "macOS concurrency diagnostics" "$findings"
}

run_app_intents_log_gate() {
    local log_file="$1" incremental="$2"
    local findings
    local app_intents_warnings=""
    local metadata_dir="$3/Contents/Resources/Metadata.appintents"

    findings=$(unread_log_finding "$log_file" ExtractAppIntentsMetadata "$incremental")
    if [ -n "$findings" ]; then
        evaluate_gate_findings "App Intents build diagnostics" "$findings"
        return $?
    fi

    if [ ! -d "$metadata_dir" ]; then
        findings=$(append_finding "$findings" "App Intents metadata bundle missing: $metadata_dir")
    fi

    app_intents_warnings=$(grep -E "warning:.*Metadata extraction skipped.*AppIntents.framework dependency found|Sources/Features/App Intents/.*(warning:|error:)" "$log_file" || true)
    if [ -n "$app_intents_warnings" ]; then
        findings=$(append_finding "$findings" "$app_intents_warnings")
    fi

    evaluate_gate_findings "App Intents build diagnostics" "$findings"
}

# yen_build_host <work> [--without-engine] [--incremental] [54-tracked-build.ts
# options]: build the host, ReleaseLocal, on the engine built in this tree, set
# YEN_HOST_BUILD_LOG to the xcodebuild log, and stop on a warning that the 2 log
# gates name. Only a build that never ships passes --incremental. The engine is
# admitted by its archive members and symbols, because a library built at another
# path has other bytes. --without-engine links the released library instead and
# reads no engine tree.
yen_build_host() {
    local work="$1" out status=0 incremental=false engine=--admit-rebuilt-engine
    shift
    if [ "${1:-}" = --without-engine ]; then
        engine=--without-engine
        shift
    fi
    if [ "${1:-}" = --incremental ]; then
        incremental=true
        shift
    fi
    YEN_HOST_BUILD_LOG=""
    yen_require_host_inputs || return 1
    mkdir -p "$work" || return 1
    out="$work/tracked-build.out"
    bun "$REPO_ROOT/scripts/rebuild/54-tracked-build.ts" --work "$work" --config ReleaseLocal --action build "$engine" "$@" 2>&1 | tee "$out" || status=$?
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
    run_concurrency_log_gate "$YEN_HOST_BUILD_LOG" "$incremental" || return 1
    run_app_intents_log_gate "$YEN_HOST_BUILD_LOG" "$incremental" "$work${YEN_HOST_APP#"$YEN_HOST_WORK"}" || return 1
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
