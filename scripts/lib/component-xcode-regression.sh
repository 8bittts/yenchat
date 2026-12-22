#!/bin/bash
# Component xcode regression slice, shared by scripts/03-verify-components.sh's
# full run and its --native-slice-only run. Sourced, never executed; the caller
# provides REPO_ROOT, fail(), DETAILS and the gate-receipt functions.
# Bash 3.2 compatible.

source "$REPO_ROOT/scripts/lib/native-component-paths.sh"
source "$REPO_ROOT/scripts/lib/host-app.sh"

# Return 0 when the slice must run. Otherwise put the reason in
# XCODE_REGRESSION_SKIPPED and return 1.
should_run_component_xcode_regression() {
    local mode="${YEN_COMPONENT_XCODE_REGRESSION_MODE:-auto}"
    local last_deploy_ref changed_paths changed_path

    case "$mode" in
        always)
            return 0
            ;;
        off)
            echo "  [WARNING] skipping xcodebuild regression — YEN_COMPONENT_XCODE_REGRESSION_MODE=off"
            XCODE_REGRESSION_SKIPPED="mode=off"
            return 1
            ;;
        auto)
            ;;
        *)
            fail "Invalid YEN_COMPONENT_XCODE_REGRESSION_MODE=$mode (expected auto, always, or off)"
            XCODE_REGRESSION_SKIPPED="invalid mode"
            return 1
            ;;
    esac

    # The anchor is the last release commit ("v1.167: ... [deploy]"). [deploy]
    # alone also marks web-only deploys, which ship no native change.
    last_deploy_ref=$(git -C "$REPO_ROOT" log -n 1 --format=%H -E --grep='^v[0-9]+\.[0-9]+: ' 2>/dev/null) || true
    [ -n "$last_deploy_ref" ] || return 0

    # The slice is skipped only when git says what changed, so a git that fails
    # runs it. A new file counts before it is tracked.
    changed_paths=$(
        git -C "$REPO_ROOT" diff --name-only "$last_deploy_ref"..HEAD -- &&
            git -C "$REPO_ROOT" diff --name-only HEAD -- &&
            git -C "$REPO_ROOT" ls-files --others --exclude-standard
    ) || return 0
    while IFS= read -r changed_path; do
        ! is_component_xcode_relevant_path "$changed_path" || return 0
    done <<< "$changed_paths"

    echo "  (skipping xcodebuild regression — no native macOS changes since latest [deploy] release; set YEN_COMPONENT_XCODE_REGRESSION_MODE=always to force)"
    XCODE_REGRESSION_SKIPPED="no native macOS changes since latest [deploy]"
    return 1
}

# Add up the numbers of each text in $2 that matches $1.
sum_of_matches() {
    { grep -Eo "$1" <<< "$2" || true; } | tr -dc '0-9\n' | awk '{ total += $1 } END { print total + 0 }'
}

# run_component_xcode_regression records exactly one xcode-regression outcome.
run_component_xcode_regression() {
    local macos_test missing="" xcframework libraries=0 output executed suites

    for macos_test in \
        "$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/SettingsCommandPaletteDeepLinkTests.swift" \
        "$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/SettingsPaneTests.swift" \
        "$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/SettingsShortcutsCatalogTests.swift" \
        "$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPalettePresentationTests.swift" \
        "$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPaletteJumpTargetsModelTests.swift" \
        "$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPaletteAuditEdgeCaseTests.swift"; do
        [ ! -f "$macos_test" ] || continue
        fail "Missing macOS regression test: ${macos_test#"$REPO_ROOT/"}"
        missing=1
    done
    if [ -n "$missing" ]; then
        gate_unit_skipped xcode-regression "declared macOS test sources missing"
        return 0
    fi

    # The host project links the engine library where the engine build puts it.
    xcframework="$REPO_ROOT/yen-terminal/ghostty/macos/YENKit.xcframework"
    if [ -d "$xcframework" ]; then
        libraries=$(find "$xcframework" \( -name "*.a" -o -name "*.dylib" \) -type f | wc -l | tr -d '[:space:]')
    fi
    if [ ! -f "$xcframework/Info.plist" ] || [ "$libraries" -eq 0 ]; then
        # `always` forces the slice, so a skip cannot satisfy it. `auto` may skip,
        # because build-release.sh builds the library, but the skip is recorded.
        if [ "${YEN_COMPONENT_XCODE_REGRESSION_MODE:-auto}" = "always" ]; then
            fail "xcodebuild regression forced (mode=always) but YENKit.xcframework is missing/incomplete — build it first (scripts/native/01-macos-smoke.sh --build-only)"
        else
            echo "  [WARNING] skipping xcodebuild regression — xcframework missing/incomplete, will be rebuilt by build-release.sh"
            echo "            the native regression suites did NOT run in this invocation"
        fi
        gate_unit_skipped xcode-regression "xcframework missing/incomplete"
        return 0
    fi
    if ! should_run_component_xcode_regression; then
        gate_unit_skipped xcode-regression "$XCODE_REGRESSION_SKIPPED"
        return 0
    fi
    if ! command -v xcodebuild >/dev/null 2>&1; then
        fail "xcodebuild not available — cannot run workspace macOS regression tests"
        gate_unit_skipped xcode-regression "xcodebuild not available"
        return 0
    fi

    XCODE_TEST_ARGS=(
        -project "$YEN_HOST_PROJECT"
        -scheme YEN
        -configuration Debug
        -sdk macosx
        -parallel-testing-enabled NO
        -only-testing:YENTests/SettingsCommandPaletteDeepLinkTests
        -only-testing:YENTests/SettingsConfigMergeTests
        -only-testing:YENTests/SettingsConfigPathTests
        -only-testing:YENTests/SettingsPaneTests
        -only-testing:YENTests/SettingsThemeCatalogTests
        -only-testing:YENTests/SettingsThemeCatalogLaunchTests
        -only-testing:YENTests/SettingsShortcutsCatalogTests
        -only-testing:YENTests/CommandPaletteViewTests
        -only-testing:YENTests/TerminalCommandPalettePresentationTests
        -only-testing:YENTests/TerminalCommandPaletteJumpTargetsModelTests
        -only-testing:YENTests/TerminalCommandPaletteAuditEdgeCaseTests
        -only-testing:YENTests/UtilityWindowLifecycleTests
    )

    # YEN.xctestplan points the test host here, so that it opens no folder
    # that macOS guards with a prompt.
    mkdir -p /tmp/YEN
    [ -f /tmp/YEN/testing_config.yen ] || echo "working-directory = /tmp/YEN" > /tmp/YEN/testing_config.yen
    if ! output=$(xcodebuild "${XCODE_TEST_ARGS[@]}" build-for-testing 2>&1); then
        fail "Workspace macOS regression build failed (targeted xcodebuild build-for-testing)"
        DETAILS="$DETAILS\n$(grep -m 10 -F 'error:' <<< "$output" || true)"
        gate_unit_skipped xcode-regression "the test build failed"
        return 0
    fi
    output=$(xcodebuild "${XCODE_TEST_ARGS[@]}" test-without-building 2>&1) || true
    if ! grep -q "TEST EXECUTE SUCCEEDED" <<< "$output"; then
        fail "Workspace macOS regression tests failed (targeted xcodebuild test-without-building)"
        DETAILS="$DETAILS\n$(grep -m 10 -E 'Failing tests|error:' <<< "$output" || true)"
        gate_unit_skipped xcode-regression "the tests failed"
        return 0
    fi

    # xcodebuild reports success for a run of no test. Swift Testing and XCTest
    # each print their own total, and the XCTest one is 0 for these suites.
    executed=$(sum_of_matches 'Test run with [0-9]+ test|Executed [0-9]+ test' "$output")
    suites=$(sum_of_matches 'in [0-9]+ suites?' "$output")
    if [ "$executed" -eq 0 ]; then
        fail "xcodebuild regression executed zero tests — the -only-testing identifiers no longer resolve to any suite"
        gate_unit_skipped xcode-regression "zero tests executed"
        return 0
    fi
    gate_unit_ran xcode-regression "suites=$suites executed=$executed"
}
