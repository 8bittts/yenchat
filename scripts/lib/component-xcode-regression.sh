#!/bin/bash
# Component xcode regression slice, shared by scripts/03-verify-components.sh's
# full run and its --native-slice-only run. Sourced, never executed; the caller
# provides REPO_ROOT, fail(), DETAILS and the gate-receipt functions.
# Bash 3.2 compatible.

# Decide whether a changed path implies the native macOS slice must run.
#
# [CRITICAL] Every path here must be TRACKED. This predicate is fed only by
# `git diff --name-only`, which cannot emit an ignored path, so an ignored
# pattern is unreachable and reads as coverage it can never provide.
#
# `yen-terminal/ghostty/macos/*` used to sit in this list and was exactly that:
# `.gitignore` ignores `yen-terminal/ghostty/` wholesale (zero tracked files),
# so a Ghostty vendor bump — which rewrites that entire tree — matched nothing
# and the gate auto-skipped its most expensive slice while looking correct. The
# tracked evidence of such a bump is the baseline pair below, so match on that
# instead. Measured 2026-08-25: a 31-commit Ghostty bump skipped the native
# suites until the run was forced with
# YEN_COMPONENT_XCODE_REGRESSION_MODE=always, which then executed 269 tests.
#
# This is the second defect in this predicate of the same shape as the
# last-release anchoring fix below: both let a real change look like no change.
source "$REPO_ROOT/scripts/lib/native-component-paths.sh"

should_run_component_xcode_regression() {
    local mode="${YEN_COMPONENT_XCODE_REGRESSION_MODE:-auto}"
    local last_deploy_ref=""
    local changed_paths=""
    local sorted_paths=""
    local changed_path=""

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
            return 1
            ;;
    esac

    if ! git -C "$REPO_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        return 0
    fi

    changed_paths=$(mktemp)
    sorted_paths=$(mktemp)

    # Anchor on the last RELEASE commit ("v1.167: ... [deploy]"), not on any
    # commit carrying [deploy]. That marker also rides web-only deploys, such as
    # release-notes and docs commits and routine package bumps. Anchoring on
    # [deploy] therefore moved the window past the native
    # changes the release had just shipped, and the gate reported "no native
    # macOS changes" for work that was never covered by the native slice.
    last_deploy_ref=$(git -C "$REPO_ROOT" log -n 1 --format=%H -E --grep='^v[0-9]+\.[0-9]+: ' 2>/dev/null || true)
    if [ -n "$last_deploy_ref" ]; then
        git -C "$REPO_ROOT" diff --name-only "$last_deploy_ref"..HEAD -- >> "$changed_paths" 2>/dev/null || true
    else
        rm -f "$changed_paths" "$sorted_paths"
        return 0
    fi
    git -C "$REPO_ROOT" diff --name-only HEAD -- >> "$changed_paths" 2>/dev/null || true
    sort -u "$changed_paths" > "$sorted_paths"

    while IFS= read -r changed_path; do
        [ -n "$changed_path" ] || continue
        if is_component_xcode_relevant_path "$changed_path"; then
            rm -f "$changed_paths" "$sorted_paths"
            return 0
        fi
    done < "$sorted_paths"

    rm -f "$changed_paths" "$sorted_paths"
    echo "  (skipping xcodebuild regression — no native macOS changes since latest [deploy] release; set YEN_COMPONENT_XCODE_REGRESSION_MODE=always to force)"
    XCODE_REGRESSION_SKIPPED="no native macOS changes since latest [deploy]"
    return 1
}

# run_component_xcode_regression records exactly one xcode-regression outcome.
run_component_xcode_regression() {
    SETTINGS_DEEPLINK_TEST="$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/SettingsCommandPaletteDeepLinkTests.swift"
    SETTINGS_PANE_TEST="$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/SettingsPaneTests.swift"
    SETTINGS_SHORTCUTS_CATALOG_TEST="$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/SettingsShortcutsCatalogTests.swift"
    COMMAND_PALETTE_PRESENTATION_TEST="$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPalettePresentationTests.swift"
    COMMAND_PALETTE_JUMP_TARGETS_TEST="$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPaletteJumpTargetsModelTests.swift"
    COMMAND_PALETTE_EDGE_CASES_TEST="$REPO_ROOT/yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPaletteAuditEdgeCaseTests.swift"

    for macos_test in \
        "$SETTINGS_DEEPLINK_TEST" \
        "$SETTINGS_PANE_TEST" \
        "$SETTINGS_SHORTCUTS_CATALOG_TEST" \
        "$COMMAND_PALETTE_PRESENTATION_TEST" \
        "$COMMAND_PALETTE_JUMP_TARGETS_TEST" \
        "$COMMAND_PALETTE_EDGE_CASES_TEST"; do
        if [ ! -f "$macos_test" ]; then
            fail "Missing macOS regression test: $(echo "$macos_test" | sed "s|$REPO_ROOT/||")"
        fi
    done

    if [ -f "$SETTINGS_DEEPLINK_TEST" ] && \
       [ -f "$SETTINGS_PANE_TEST" ] && \
       [ -f "$SETTINGS_SHORTCUTS_CATALOG_TEST" ] && \
       [ -f "$COMMAND_PALETTE_PRESENTATION_TEST" ] && \
       [ -f "$COMMAND_PALETTE_JUMP_TARGETS_TEST" ] && \
       [ -f "$COMMAND_PALETTE_EDGE_CASES_TEST" ]; then
        XCODE_TEST_SOURCES_PRESENT=1
        XCFRAMEWORK_PATH="$REPO_ROOT/yen-terminal/ghostty/macos/YENKit.xcframework"
        XCFRAMEWORK_INFO_PLIST="$XCFRAMEWORK_PATH/Info.plist"
        XCFRAMEWORK_LIBRARY_COUNT=0
        if [ -d "$XCFRAMEWORK_PATH" ]; then
            XCFRAMEWORK_LIBRARY_COUNT=$(
                find "$XCFRAMEWORK_PATH" \
                    \( -name "*.a" -o -name "*.dylib" \) \
                    -type f 2>/dev/null | wc -l | tr -d '[:space:]'
            )
        fi

        if [ ! -d "$XCFRAMEWORK_PATH" ] || [ ! -f "$XCFRAMEWORK_INFO_PLIST" ] || [ "$XCFRAMEWORK_LIBRARY_COUNT" -eq 0 ]; then
            # An absent xcframework must never read as a silent pass. `always` means
            # "force this slice", so it cannot be satisfied by skipping — it fails.
            # In `auto` the skip is still allowed (build-release.sh rebuilds the
            # xcframework), but it is recorded so the summary cannot report a clean
            # "Components verified" while the native regression slice never ran.
            # This is the shape that let a failing WebPreviewCommandTests suite ship:
            # every release built from a cleaned tree, so the slice always skipped.
            if [ "${YEN_COMPONENT_XCODE_REGRESSION_MODE:-auto}" = "always" ]; then
                fail "xcodebuild regression forced (mode=always) but YENKit.xcframework is missing/incomplete — build it first (scripts/native/01-macos-smoke.sh --build-only)"
                XCODE_REGRESSION_SKIPPED="xcframework missing/incomplete (mode=always)"
            else
                echo "  [WARNING] skipping xcodebuild regression — xcframework missing/incomplete, will be rebuilt by build-release.sh"
                echo "            the native regression suites did NOT run in this invocation"
                XCODE_REGRESSION_SKIPPED="xcframework missing/incomplete"
            fi
        elif ! should_run_component_xcode_regression; then
            :
        elif ! command -v xcodebuild >/dev/null 2>&1; then
            fail "xcodebuild not available — cannot run workspace macOS regression tests"
            XCODE_REGRESSION_SKIPPED="xcodebuild not available"
        else
            XCODE_TEST_ARGS=(
                -project "$REPO_ROOT/yen-terminal/ghostty/macos/YEN.xcodeproj"
                -scheme YEN
                -configuration Debug
                -sdk macosx
                -parallel-testing-enabled NO
                -only-testing:YENTests/SettingsCommandPaletteDeepLinkTests
                -only-testing:YENTests/SettingsConfigMergeTests
                -only-testing:YENTests/SettingsConfigPathTests
                -only-testing:YENTests/SettingsPaneTests
                -only-testing:YENTests/SettingsThemeCatalogTests
                -only-testing:YENTests/WebPreviewURLPolicyTests
                -only-testing:YENTests/WebPreviewModelTests
                -only-testing:YENTests/SettingsShortcutsCatalogTests
                -only-testing:YENTests/CommandPaletteViewTests
                -only-testing:YENTests/TerminalCommandPalettePresentationTests
                -only-testing:YENTests/TerminalCommandPaletteJumpTargetsModelTests
                -only-testing:YENTests/TerminalCommandPaletteAuditEdgeCaseTests
                -only-testing:YENTests/UtilityWindowLifecycleTests
            )

            # Output is CAPTURED, never discarded. Both of these were
            # `>/dev/null 2>&1`, which made the most expensive slice in the gate
            # emit nothing at all on the success path — so "it ran" could only be
            # inferred from the absence of a SKIPPED suffix printed elsewhere.
            # That inference is exactly what this contract exists to make
            # unnecessary. `XCODE_EXECUTED` is the positive evidence.
            XCODE_EXECUTED=0
            XCODE_SUITES=0

            # The declared suites are Swift Testing, whose total lives in
            # "Test run with N tests in M suites passed". xcodebuild ALSO prints a
            # legacy XCTest line -- "Executed 0 tests, with 0 failures" -- for the
            # empty XCTest bucket. Parsing only the legacy line reports zero while
            # the suites really ran, so both are summed.
            count_executed_tests() {
                printf '%s\n' "$1" \
                    | grep -Eo 'Test run with [0-9]+ test|Executed [0-9]+ test' \
                    | grep -Eo '[0-9]+' \
                    | awk '{t+=$1} END {print t+0}'
            }
            count_executed_suites() {
                printf '%s\n' "$1" \
                    | grep -Eo 'in [0-9]+ suites?' \
                    | grep -Eo '[0-9]+' \
                    | awk '{t+=$1} END {print t+0}'
            }
            if ! xcodebuild "${XCODE_TEST_ARGS[@]}" build-for-testing >/dev/null 2>&1; then
                fail "Workspace macOS regression build failed (targeted xcodebuild build-for-testing)"
            else
                SETTINGS_TEST_OUT=$(xcodebuild "${XCODE_TEST_ARGS[@]}" test-without-building 2>&1) || true
                if ! printf '%s\n' "$SETTINGS_TEST_OUT" | grep -q "TEST EXECUTE SUCCEEDED"; then
                    fail "Workspace macOS regression tests failed (targeted xcodebuild test-without-building)"
                    DETAILS="$DETAILS\n$(printf '%s\n' "$SETTINGS_TEST_OUT" | grep -E 'Failing tests|error:' | head -10)"
                else
                    XCODE_EXECUTED=$((XCODE_EXECUTED + $(count_executed_tests "$SETTINGS_TEST_OUT")))
                    XCODE_SUITES=$((XCODE_SUITES + $(count_executed_suites "$SETTINGS_TEST_OUT")))
                fi
            fi

            # The browser suites drive real NSWindow lifecycle, so they get their own
            # xcodebuild invocation to keep window state off the batched settings host.
            #
            # These used to fail here every run, and the failure was long misread as a
            # "transient XCTest host launch crash" worth retrying. It was not transient:
            # the test windows never set `isReleasedWhenClosed = false`, so close() over-
            # released them and killed the host mid-suite (runner "exited with code 1
            # before finishing running tests"), marking every remaining test failed. The
            # retry simply re-ran a deterministic failure three times. Fixed in
            # BrowserTestSupport; the single attempt below is deliberate, so a real
            # failure fails loudly on the first run instead of being retried into a
            # generic message. Long-form browser coverage still also runs in
            # scripts/native/01-macos-smoke.sh --browser.
            WEBPREVIEW_COMMAND_TEST_ARGS=(
                -project "$REPO_ROOT/yen-terminal/ghostty/macos/YEN.xcodeproj"
                -scheme YEN
                -configuration Debug
                -sdk macosx
                -parallel-testing-enabled NO
                -only-testing:YENTests/WebPreviewCommandTests
                -only-testing:YENTests/BrowserSplitWindowTests
            )
            if ! xcodebuild "${WEBPREVIEW_COMMAND_TEST_ARGS[@]}" build-for-testing >/dev/null 2>&1; then
                fail "Browser regression build failed (isolated xcodebuild build-for-testing)"
            else
                WEBPREVIEW_OUT=$(xcodebuild "${WEBPREVIEW_COMMAND_TEST_ARGS[@]}" test-without-building 2>&1) || true
                if ! printf '%s\n' "$WEBPREVIEW_OUT" | grep -q "TEST EXECUTE SUCCEEDED"; then
                    fail "Browser regression tests failed (WebPreviewCommandTests + BrowserSplitWindowTests, isolated xcodebuild test-without-building)"
                    DETAILS="$DETAILS\n$(printf '%s\n' "$WEBPREVIEW_OUT" | grep -E 'Failing tests|^	[A-Za-z]+Tests\.' | head -10)"
                else
                    XCODE_EXECUTED=$((XCODE_EXECUTED + $(count_executed_tests "$WEBPREVIEW_OUT")))
                    XCODE_SUITES=$((XCODE_SUITES + $(count_executed_suites "$WEBPREVIEW_OUT")))
                fi
            fi

            # The browser preview isolation guard named in AGENTS.md. It creates
            # real web views, and in a batched run the WebKit networking process
            # can fail to start, so it runs alone.
            WEBPREVIEW_REPRESENTABLE_TEST_ARGS=(
                -project "$REPO_ROOT/yen-terminal/ghostty/macos/YEN.xcodeproj"
                -scheme YEN
                -configuration Debug
                -sdk macosx
                -parallel-testing-enabled NO
                -only-testing:YENTests/WebPreviewRepresentableTests
            )
            if ! xcodebuild "${WEBPREVIEW_REPRESENTABLE_TEST_ARGS[@]}" build-for-testing >/dev/null 2>&1; then
                fail "Browser isolation build failed (isolated xcodebuild build-for-testing)"
            else
                REPRESENTABLE_OUT=$(xcodebuild "${WEBPREVIEW_REPRESENTABLE_TEST_ARGS[@]}" test-without-building 2>&1) || true
                if ! printf '%s\n' "$REPRESENTABLE_OUT" | grep -q "TEST EXECUTE SUCCEEDED"; then
                    fail "Browser isolation tests failed (WebPreviewRepresentableTests, isolated xcodebuild test-without-building)"
                    DETAILS="$DETAILS\n$(printf '%s\n' "$REPRESENTABLE_OUT" | grep -E 'Failing tests|error:' | head -10)"
                else
                    # xcodebuild reports success with zero tests when the
                    # -only-testing name resolves to nothing. This invocation
                    # holds one suite, so the slice total cannot show that.
                    REPRESENTABLE_EXECUTED=$(count_executed_tests "$REPRESENTABLE_OUT")
                    if [ "$REPRESENTABLE_EXECUTED" -eq 0 ]; then
                        fail "Browser isolation suite executed zero tests — WebPreviewRepresentableTests no longer resolves to a suite"
                    fi
                    XCODE_EXECUTED=$((XCODE_EXECUTED + REPRESENTABLE_EXECUTED))
                    XCODE_SUITES=$((XCODE_SUITES + $(count_executed_suites "$REPRESENTABLE_OUT")))
                fi
            fi

            # A slice that built and reported success but executed zero tests has
            # not covered anything. Fail rather than record a hollow RAN.
            if [ "$XCODE_EXECUTED" -eq 0 ]; then
                fail "xcodebuild regression executed zero tests — the -only-testing identifiers no longer resolve to any suite"
                gate_unit_skipped xcode-regression "zero tests executed"
            else
                gate_unit_ran xcode-regression "suites=$XCODE_SUITES executed=$XCODE_EXECUTED"
            fi
        fi
    fi

    # Every path that leaves the native slice unrun records its own reason, so an
    # unrecorded xcode-regression unit is itself a gate failure at gate_end.
    if [ -z "${XCODE_TEST_SOURCES_PRESENT:-}" ] && [ -z "${XCODE_REGRESSION_SKIPPED:-}" ]; then
        XCODE_REGRESSION_SKIPPED="declared macOS test sources missing"
    fi
    if [ -n "${XCODE_REGRESSION_SKIPPED:-}" ]; then
        gate_unit_skipped xcode-regression "$XCODE_REGRESSION_SKIPPED"
    fi
}
