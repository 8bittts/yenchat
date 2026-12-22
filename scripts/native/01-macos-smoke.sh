#!/bin/bash
# macOS-native validation loop for YEN.
# Default mode is the narrowest trustworthy check for Codex/local iteration.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
YEN_TERMINAL_ROOT="$REPO_ROOT/yen-terminal"
source "$REPO_ROOT/scripts/lib/host-app.sh"
XCODE_PROJECT="$YEN_HOST_PROJECT"
XCFRAMEWORK_PATH="$REPO_ROOT/yen-terminal/ghostty/macos/YENKit.xcframework"
MODE="fast"
SKIP_VENDOR=true

usage() {
    cat <<'EOF'
Usage: bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh [--fast|--local|--build-only] [--vendor]

Modes:
  --fast          Targeted xcodebuild regression loop for the YEN macOS scheme (default)
  --local         Incremental local build via build-release.sh --local
  --build-only    Clean compile loop via build-release.sh --build-only

Options:
  --vendor      Keep the vendor gate enabled for --local / --build-only
  --help        Show this help

Notes:
  - --fast requires yen-terminal/ghostty/macos/YENKit.xcframework to exist.
  - --local / --build-only default YEN_PREBUILD_COMPONENT_GATE_MODE=off for fast iteration.
    Set YEN_PREBUILD_COMPONENT_GATE_MODE=enforce|report if you want build-release.sh to rerun
    the pre-build component gate.
  - Release packaging/signing stays on /update-yen and build-release.sh outside this helper.
  - A native UI change is verified only in a running build you have identified:
    the host build and /Applications/YEN.app share com.yenchat.yen, and finding a
    string in the binary proves nothing. A view that does not render is usually its
    own data dependency, not a stale incremental build. See _docs/05-infrastructure.md
    -> Native Test Suite.
EOF
}

xcframework_ready() {
    local info_plist
    local library_count

    info_plist="$XCFRAMEWORK_PATH/Info.plist"
    library_count=0

    if [ -d "$XCFRAMEWORK_PATH" ]; then
        library_count=$(
            find "$XCFRAMEWORK_PATH" \
                \( -name "*.a" -o -name "*.dylib" \) \
                -type f 2>/dev/null | wc -l | tr -d '[:space:]'
        )
    fi

    [ -d "$XCFRAMEWORK_PATH" ] && [ -f "$info_plist" ] && [ "$library_count" -gt 0 ]
}

for arg in "$@"; do
    case "$arg" in
        --fast)
            MODE="fast"
            ;;
        --local)
            MODE="local"
            ;;
        --build-only|--build)
            MODE="build-only"
            ;;
        --vendor)
            SKIP_VENDOR=false
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            echo "ERROR: Unknown argument: $arg" >&2
            usage >&2
            exit 1
            ;;
    esac
done

if [ ! -f "$XCODE_PROJECT/project.pbxproj" ]; then
    echo "ERROR: Missing Xcode project: $XCODE_PROJECT" >&2
    exit 1
fi

case "$MODE" in
    fast)
        if ! command -v xcodebuild >/dev/null 2>&1; then
            echo "ERROR: xcodebuild not available" >&2
            exit 1
        fi

        # YEN.xctestplan points the test host here, so that it opens no folder
        # that macOS guards with a prompt.
        mkdir -p /tmp/YEN
        [ -f /tmp/YEN/testing_config.yen ] || echo "working-directory = /tmp/YEN" > /tmp/YEN/testing_config.yen

        echo "Linting SwiftUI view-modifier hygiene..."
        bash "$REPO_ROOT/scripts/41-lint-swift-view-modifiers.sh"

        echo "Linting overlay recurrence gates..."
        bash "$REPO_ROOT/scripts/42-lint-overlay-recurrence-gates.sh"

        if ! xcframework_ready; then
            echo "ERROR: YENKit.xcframework is missing or incomplete." >&2
            echo "Run: bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --local" >&2
            exit 1
        fi

            XCODE_TEST_ARGS=(
                -project "$XCODE_PROJECT"
                -scheme YEN
                -configuration Debug
                -sdk macosx
                -parallel-testing-enabled NO
                -only-testing:YENTests/SettingsCommandPaletteDeepLinkTests
                -only-testing:YENTests/SettingsLoadConfigNotificationTests
                -only-testing:YENTests/SettingsConfigMergeTests
                -only-testing:YENTests/SettingsConfigPathTests
                -only-testing:YENTests/SettingsThemeCatalogTests
                -only-testing:YENTests/SettingsThemeCatalogLaunchTests
                -only-testing:YENTests/WindowBorderPreferencesTests
                -only-testing:YENTests/StoredPreferenceTableTests
                -only-testing:YENTests/WindowBorderRenderingPolicyTests
                -only-testing:YENTests/ServiceNotificationResponseRoutingTests
                -only-testing:YENTests/TerminalToastPayloadTests
                -only-testing:YENTests/TerminalBackgroundImageLoaderTests
                -only-testing:YENTests/SettingsShortcutsCatalogTests
                -only-testing:YENTests/IntentPermissionTests
                -only-testing:YENTests/CommandEntityIdentityTests
                -only-testing:YENTests/CommandPaletteViewTests
                -only-testing:YENTests/TerminalCommandPalettePresentationTests
                -only-testing:YENTests/TerminalCommandPaletteJumpTargetsModelTests
                -only-testing:YENTests/TerminalCommandPaletteAuditEdgeCaseTests
                -only-testing:YENTests/TerminalCommandPaletteSearchTests
                -only-testing:YENTests/SplitPaneLabelRulesTests
                -only-testing:YENTests/SplitPaneWorktreeLabelRulesTests
                -only-testing:YENTests/SplitPaneWorktreeLabelStoreTests
                -only-testing:YENTests/AgentWorkingDirectoryTests
                -only-testing:YENTests/BlockingProcessRunnerTests
                -only-testing:YENTests/SettingsGeneralStateTests
                -only-testing:YENTests/TokenPlanUsageTests
                -only-testing:YENTests/TokenClaudeLimitsTests
                -only-testing:YENTests/TokenUsageIndexTests
                -only-testing:YENTests/TokenProjectUsageTests
                -only-testing:YENTests/TokenLimitAlertsTests
                -only-testing:YENTests/JPTheCatSoundTests
                -only-testing:YENTests/WallpaperStateTests
                -only-testing:YENTests/WallpaperToggleTests
                -only-testing:YENTests/WallpaperDisplayReplugTests
                -only-testing:YENTests/WallpaperControlsTests
                -only-testing:YENTests/WallpaperRetiredYouTubeTests
                -only-testing:YENTests/SettingsKeyboardStateTests
                -only-testing:YENTests/SettingsSoundsStateTests
                -only-testing:YENTests/SettingsThemeStateTests
                -only-testing:YENTests/SettingsWorkspaceStateTests
                -only-testing:YENTests/SplitFocusClickHitTestingTests
                -only-testing:YENTests/AppMenuShortcutControllerTests
                -only-testing:YENTests/DirectionalSplitShortcutTests
                -only-testing:YENTests/ScratchpadControllerTests
                -only-testing:YENTests/ScratchpadStorageTests
                -only-testing:YENTests/UtilityWindowLifecycleTests
                -only-testing:YENTests/TabSidebarBehaviorTests
                -only-testing:YENTests/TabSidebarPreferencesTests
                -only-testing:YENTests/DisabledFeatureToastTests
                -only-testing:YENTests/DictationPermissionStateTests
                -only-testing:YENTests/DictationPasteEventTests
                -only-testing:YENTests/DictationAudioDeviceTests
                -only-testing:YENTests/DictationAudioDeviceMonitorTests
                -only-testing:YENTests/DictationInputDeviceOptionsTests
                -only-testing:YENTests/DictationTwoDeviceSwitchTests
                -only-testing:YENTests/DictationAudioEngineTapConfigurationTests
                -only-testing:YENTests/OverlayTokenLintTests
                -only-testing:YENTests/BackgroundImageScopePreferencesTests
                -only-testing:YENTests/BackgroundImageStoreTests
                -only-testing:YENTests/ConfigTests
                -only-testing:YENTests/ConflictShortcutCacheTests
                -only-testing:YENTests/CopyOnSelectClipboardTests
                -only-testing:YENTests/DictationTranslationPreferencesTests
                -only-testing:YENTests/FixedShortcutCatalogTests
                -only-testing:YENTests/GitDrawerSnapshotParserTests
                -only-testing:YENTests/KeyRecorderBehaviorTests
                -only-testing:YENTests/LaunchWindowLifecycleTests
                -only-testing:YENTests/LayoutPresetTests
                -only-testing:YENTests/MenuShortcutManagerTests
                -only-testing:YENTests/NSPasteboardTypeExtensionTests
                -only-testing:YENTests/NSScreenExtensionTests
                -only-testing:YENTests/NativeFullscreenTransitionTests
                -only-testing:YENTests/NormalizedMenuShortcutKeyTests
                -only-testing:YENTests/NotificationSoundImportTests
                -only-testing:YENTests/ReleaseNotesTests
                -only-testing:YENTests/ServiceNotificationPayloadTests
                -only-testing:YENTests/SettingsAppearanceControlsTests
                -only-testing:YENTests/SettingsBackgroundImageControlsTests
                -only-testing:YENTests/SettingsBehaviorControlsTests
                -only-testing:YENTests/SettingsCursorControlsTests
                -only-testing:YENTests/SettingsDictationControlsTests
                -only-testing:YENTests/SettingsMenuShortcutTests
                -only-testing:YENTests/SettingsNotificationSoundControlsTests
                -only-testing:YENTests/SettingsPaddingControlsTests
                -only-testing:YENTests/SettingsShellControlsTests
                -only-testing:YENTests/SettingsPaneTests
                -only-testing:YENTests/SettingsTypographyControlsTests
                -only-testing:YENTests/SettingsWindowLifecycleTests
                -only-testing:YENTests/PersistentSessionReaperTests
                -only-testing:YENTests/PersistentSessionsTests
                -only-testing:YENTests/RemoteSessionsTests
                -only-testing:YENTests/TailscaleDiscoveryTests
                -only-testing:YENTests/RemoteHostsStoreTests
                -only-testing:YENTests/RemotePanesTests
                -only-testing:YENTests/RemoteCloseConfirmationTests
                -only-testing:YENTests/RemoteHostsPaletteRowsTests
                -only-testing:YENTests/SessionStateTests
                -only-testing:YENTests/TabSidebarHostsSectionTests
                -only-testing:YENTests/SessionDirectoryRepairTests
                -only-testing:YENTests/RemoteDiscoveryContractTests
                -only-testing:YENTests/TailscaleEmbeddedNodeTests
                -only-testing:YENTests/TailscaleNameResolutionTests
                -only-testing:YENTests/RemoteHostsStoreContractTests
                -only-testing:YENTests/RemotePanesContractTests
                -only-testing:YENTests/RemoteHostsPaletteContractTests
                -only-testing:YENTests/ShellTests
                -only-testing:YENTests/SplitTreeTests
                -only-testing:YENTests/SplitTreeTransitionTests
                -only-testing:YENTests/SurfaceRouteEnvironmentTests
                -only-testing:YENTests/SystemSettingsOpenerTests
                -only-testing:YENTests/TabSidebarMetadataTests
                -only-testing:YENTests/ClosedPaneReleaseTests
                -only-testing:YENTests/TerminalChromeAppearanceTests
                -only-testing:YENTests/WorkspaceTabPillTests
                -only-testing:YENTests/TerminalClipboardImagePasteboardTests
                -only-testing:YENTests/TerminalClipboardShortcutTests
                -only-testing:YENTests/TerminalCommandPaletteJumpTitleTests
                -only-testing:YENTests/TerminalPresentationSettingsTests
                -only-testing:YENTests/TerminalRestorableVersionTests
                -only-testing:YENTests/TerminalSplitDropZoneTests
                -only-testing:YENTests/TerminalSurfaceCommandLauncherTests
                -only-testing:YENTests/TerminalViewContainerTests
                -only-testing:YENTests/WholeWindowBackgroundConfigChangeTests
                -only-testing:YENTests/WholeWindowBackgroundLayerTests
                -only-testing:YENTests/ThemeConfigRepairTests
                -only-testing:YENTests/ThemePreviewCacheTests
                -only-testing:YENTests/TransferablePasteboardTests
                -only-testing:YENTests/UpdateStateTests
                -only-testing:YENTests/UpdateControllerTests
                -only-testing:YENTests/UpdateViewModelTests
                -only-testing:YENTests/UpdateSettingsPresentationTests
                -only-testing:YENTests/UpdateSettingsModelTests
                -only-testing:YENTests/UpdateNotesTests
                -only-testing:YENTests/UpdateSignalTests
                -only-testing:YENTests/UpdateDownloadSizeTests
                -only-testing:YENTests/AutoUpdateConfigTests
                -only-testing:YENTests/CommandLineOpenFileFilterTests
                -only-testing:YENTests/CommandPaletteFilterTests
                -only-testing:YENTests/KeyboardLayoutTests
                -only-testing:YENTests/KeyboardShortcutTranslationTests
                -only-testing:YENTests/KeyEventSynthesizeTests
                -only-testing:YENTests/NSColorDistanceTests
                -only-testing:YENTests/QuickTerminalScreenStateCacheTests
                -only-testing:YENTests/ScriptKeyEventCommandTests
                -only-testing:YENTests/SurfaceViewAppKitTests
                -only-testing:YENTests/SurfaceView_SearchStateTests
                -only-testing:YENTests/URLTests
                -only-testing:YENTests/UntrustedURLTests
            )

            echo "YEN macOS fast smoke"
            xcodebuild "${XCODE_TEST_ARGS[@]}" build-for-testing

            # [CRITICAL] Fail closed on a run that executed nothing.
            #
            # xcodebuild prints "** TEST EXECUTE SUCCEEDED **" and exits 0 for a run
            # that executed ZERO cases -- an empty target, a suite that self-skips,
            # or an -only-testing filter matching nothing all produce that. A green
            # exit code is therefore not evidence that any test ran. Assert a
            # POSITIVE executed count instead.
            # Native source assertions read byte-verified copies, so a fresh test
            # host never needs Documents access just to inspect its own source.
            NATIVE_SOURCE_FIXTURES=$(mktemp -d "${TMPDIR:-/tmp}/yen-native-source.XXXXXX")
            trap 'rm -rf "$NATIVE_SOURCE_FIXTURES"' EXIT
            python3 "$REPO_ROOT/scripts/native/source-fixtures.py" prepare "$REPO_ROOT" "$NATIVE_SOURCE_FIXTURES"
            FAST_TEST_LOG="${TMPDIR:-/tmp}/yen-fast-test.$$.log"
            set +e
            TEST_RUNNER_YEN_NATIVE_TEST_SOURCE_ROOT="$NATIVE_SOURCE_FIXTURES" xcodebuild "${XCODE_TEST_ARGS[@]}" test-without-building 2>&1 | tee "$FAST_TEST_LOG"
            FAST_TEST_STATUS=${PIPESTATUS[0]}
            set -e

            FAST_TEST_COUNT="$(/usr/bin/sed -n 's/.*Test run with \([0-9][0-9]*\) tests.*/\1/p' "$FAST_TEST_LOG" | /usr/bin/tail -1)"
            [ -n "$FAST_TEST_COUNT" ] || FAST_TEST_COUNT=0

            if [ "$FAST_TEST_STATUS" -ne 0 ]; then
                echo "RECEIPT gate=native-fast executed=$FAST_TEST_COUNT result=FAIL"
                rm -f "$FAST_TEST_LOG"
                exit "$FAST_TEST_STATUS"
            fi

            if [ "$FAST_TEST_COUNT" -eq 0 ]; then
                echo "  ERROR: xcodebuild reported success but executed 0 tests." >&2
                echo "         An empty target, a self-skipping suite, or an -only-testing" >&2
                echo "         filter matching nothing all look identical to a pass here." >&2
                echo "RECEIPT gate=native-fast executed=0 result=FAIL"
                rm -f "$FAST_TEST_LOG"
                exit 1
            fi

            python3 "$REPO_ROOT/scripts/native/source-fixtures.py" verify "$REPO_ROOT" "$NATIVE_SOURCE_FIXTURES"

            echo "RAN|native-fast|executed=$FAST_TEST_COUNT"
            echo "RECEIPT gate=native-fast executed=$FAST_TEST_COUNT result=PASS"
            rm -f "$FAST_TEST_LOG"
        ;;
    local|build-only)
        BUILD_ARGS=()
        if [ "$MODE" = "local" ]; then
            BUILD_ARGS+=(--local)
        else
            BUILD_ARGS+=(--build-only)
        fi

        if [ "$SKIP_VENDOR" = true ]; then
            BUILD_ARGS+=(--skip-vendor)
        fi

        if [ -z "${YEN_PREBUILD_COMPONENT_GATE_MODE:-}" ]; then
            export YEN_PREBUILD_COMPONENT_GATE_MODE=off
        fi

        # Snapshot vendor-tracking files so we can surface a clear revert command
        # if the build fails (e.g. mid-/vendor run hits a Zig/SDK/link issue).
        SMOKE_VENDOR_SNAPSHOT_PATHS=(
            "yen-terminal/.ghostty-baseline"
            "yen-terminal/VENDOR_INFO.txt"
            "_docs/04-security.md"
        )
        SMOKE_VENDOR_DIRTY_BEFORE=""
        if command -v git >/dev/null 2>&1; then
            SMOKE_VENDOR_DIRTY_BEFORE=$(git -C "$REPO_ROOT" status --porcelain -- "${SMOKE_VENDOR_SNAPSHOT_PATHS[@]}" 2>/dev/null || true)
        fi

        set +e
        bash "$YEN_TERMINAL_ROOT/customizations/build-release.sh" "${BUILD_ARGS[@]}"
        SMOKE_BUILD_EXIT=$?
        set -e

        SMOKE_VENDOR_DIRTY_AFTER=""
        if command -v git >/dev/null 2>&1; then
            SMOKE_VENDOR_DIRTY_AFTER=$(git -C "$REPO_ROOT" status --porcelain -- "${SMOKE_VENDOR_SNAPSHOT_PATHS[@]}" 2>/dev/null || true)
        fi

        if [ "$SMOKE_BUILD_EXIT" -ne 0 ] && [ -n "$SMOKE_VENDOR_DIRTY_AFTER" ] && [ "$SMOKE_VENDOR_DIRTY_AFTER" != "$SMOKE_VENDOR_DIRTY_BEFORE" ]; then
            echo ""
            echo "  WARNING: build failed after changing vendor-tracking files."
            echo "  To roll back to the previous known-good state, run:"
            echo "    git -C \"$REPO_ROOT\" checkout -- ${SMOKE_VENDOR_SNAPSHOT_PATHS[*]}"
            echo "  (Do this BEFORE re-running the /update-yen vendor phase so 10-update-ghostty.sh can see the old baseline.)"
        fi
        exit "$SMOKE_BUILD_EXIT"
        ;;
esac
