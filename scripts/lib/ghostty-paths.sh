#!/bin/bash
# The source paths the YEN verification scripts depend on: the tracked host the
# app is built from, and the engine mirror its library and resources come from.
#
# WHY THIS EXISTS
# `04-verify-branding.sh` runs most of its checks only when their file exists.
# If a file moves, those checks skip their assertions, and a shipping gate
# (build-release.sh step 7) would pass on a tree nothing verified.
#
# This module is the single declaration of those paths. A consumer calls
# ghostty_paths_verify and treats any output as a hard failure, independent of
# whatever the individual guards do.
#
# Entries are "<kind>|<path>", kind f = file, d = directory, path relative to
# yen-terminal/. A macOS path names the file the host project reads: under
# ../yen-app/ or overlays/macos/, or the app icon in customizations/icons/. An
# engine path names the branded mirror under ghostty/. The macOS tree of that
# mirror is never listed, because no shipped target reads it.
#
# NOT in this list, deliberately: retired paths asserted ABSENT (Ghostty.sdef,
# LayoutManager.swift, ...). Those already fail closed, since presence is what
# raises the issue.
#
# tests/123-release-script-hardening.test.ts asserts this list stays a superset
# of every path 04-verify-branding.sh guards on, in the literal and the
# variable form.

GHOSTTY_REQUIRED_PATHS=(
    # The host project and the sources it builds from.
    "f|../yen-app/YEN.xcodeproj/project.pbxproj"
    "f|../yen-app/YEN.xcodeproj/xcshareddata/xcschemes/YEN.xcscheme"
    "f|../yen-app/inherited/images/YEN.icon/Assets/YEN.png"
    "f|../yen-app/inherited/images/YEN.icon/icon.json"
    "f|../yen-app/inherited/macos/Assets.xcassets/AppIconImage.imageset/macOS-AppIcon-1024px.png"
    "d|../yen-app/inherited/macos/Sources"
    "f|../yen-app/inherited/macos/Sources/App/AppDelegate+Ghostty.swift"
    "f|../yen-app/inherited/macos/Sources/App/yen-bridging-header.h"
    "f|../yen-app/inherited/macos/Sources/Features/App Intents/InputIntent.swift"
    "d|../yen-app/inherited/macos/Sources/Features/AppleScript"
    "f|../yen-app/inherited/macos/Sources/Features/AppleScript/AppDelegate+AppleScript.swift"
    "f|../yen-app/inherited/macos/Sources/Features/AppleScript/YEN.Input.Mods+AppleScript.swift"
    "f|../yen-app/inherited/macos/Sources/Features/Terminal/BaseTerminalController.swift"
    "f|../yen-app/inherited/macos/Sources/Features/Terminal/TerminalController.swift"
    "f|../yen-app/inherited/macos/Sources/Helpers/Extensions/NSPasteboard+Extension.swift"
    "f|../yen-app/inherited/macos/Sources/Helpers/Fullscreen.swift"
    "f|../yen-app/inherited/macos/Sources/YEN/Ghostty.App.swift"
    "f|../yen-app/inherited/macos/Sources/YEN/Ghostty.ConfigTypes.swift"
    "f|../yen-app/inherited/macos/Sources/YEN/GhosttyPackageMeta.swift"
    "f|../yen-app/inherited/macos/Sources/YEN/Surface View/SurfaceView.swift"
    "f|../yen-app/inherited/macos/Sources/YEN/Surface View/SurfaceView_AppKit.swift"
    "f|../yen-app/inherited/macos/YEN-Info.plist"
    "f|../yen-app/inherited/macos/YEN.entitlements"
    "f|../yen-app/inherited/macos/YEN.xctestplan"
    "f|../yen-app/inherited/macos/YENDebug.entitlements"
    "f|../yen-app/inherited/macos/YENReleaseLocal.entitlements"
    "d|../yen-app/inherited/macos/YENUITests"
    "f|customizations/icons/Yen.icns"
    "d|overlays/macos/Sources"
    "f|overlays/macos/Sources/App/AppDelegate+Settings.swift"
    "f|overlays/macos/Sources/App/AppDelegate.swift"
    "f|overlays/macos/Sources/App/MainMenu.xib"
    "f|overlays/macos/Sources/Features/App Intents/CommandPaletteIntent.swift"
    "f|overlays/macos/Sources/Features/App Intents/Entities/CommandEntity.swift"
    "f|overlays/macos/Sources/Features/App Intents/GetTerminalDetailsIntent.swift"
    "f|overlays/macos/Sources/Features/App Intents/GhosttyIntentError.swift"
    "f|overlays/macos/Sources/Features/App Intents/IntentPermission.swift"
    "f|overlays/macos/Sources/Features/App Intents/KeybindIntent.swift"
    "d|overlays/macos/Sources/Features/Command Palette"
    "f|overlays/macos/Sources/Features/Dictation/DictationController.swift"
    "f|overlays/macos/Sources/Features/Dictation/DictationHotKey.swift"
    "f|overlays/macos/Sources/Features/Dictation/DictationOverlay.swift"
    "f|overlays/macos/Sources/Features/Dictation/SpeechAnalyzerRecognizer.swift"
    "f|overlays/macos/Sources/Features/Settings/SettingsController.swift"
    "f|overlays/macos/Sources/Features/Settings/SettingsPanel.swift"
    "f|overlays/macos/Sources/Features/Splits/TerminalSplitTreeView.swift"
    "f|overlays/macos/Sources/Features/TabSidebar/TabSidebarController.swift"
    "f|overlays/macos/Sources/Features/TabSidebar/TabSidebarPanel.swift"
    "f|overlays/macos/Sources/Features/TabSidebar/TabSidebarView.swift"
    "f|overlays/macos/Sources/Features/Terminal/TerminalController+FullscreenNotifications.swift"
    "f|overlays/macos/Sources/Features/Update/UpdateController.swift"
    "f|overlays/macos/YEN.sdef"
    # The engine mirror. The overlay pipeline renames, rewrites or patches some
    # of these only when they exist; listing the result makes a moved upstream
    # file fail the release instead of leaving its step silently undone
    # (_docs/16-rebuild.md, Generated-tree predicates).
    "f|ghostty/build.zig.zon"
    "f|ghostty/dist/cmake/yen-vt-config.cmake.in"
    "f|ghostty/include/module.modulemap"
    "d|ghostty/include/yen"
    "f|ghostty/include/yen.h"
    "d|ghostty/src"
    "f|ghostty/src/Surface.zig"
    "d|ghostty/src/build"
    "d|ghostty/src/build/mdgen"
    "f|ghostty/src/build_config.zig"
    "f|ghostty/src/cli/crash_report.zig"
    "f|ghostty/src/cli/help.zig"
    "f|ghostty/src/cli/list_themes.zig"
    "f|ghostty/src/cli/version.zig"
    "f|ghostty/src/cli/yen.zig"
    "f|ghostty/src/config/Config.zig"
    "f|ghostty/src/config/config-template"
    "f|ghostty/src/config/file_load.zig"
    "f|ghostty/src/extra/bash.zig"
    "f|ghostty/src/extra/vim.zig"
    "f|ghostty/src/input/helpgen_actions.zig"
    "f|ghostty/src/main_yen.zig"
    "f|ghostty/src/renderer/generic.zig"
    "f|ghostty/src/renderer/shaders/shadertoy_prefix.glsl"
    "f|ghostty/src/terminfo/yen.zig"
    "f|ghostty/src/termio/stream_handler.zig"
)

# Emits one unresolved path per line on stdout. Returns 0 when every declared
# path resolves, 1 otherwise. Call with the yen-terminal directory as $1
# (default: cwd). Under `set -e`, invoke in a conditional or command
# substitution so the caller controls the failure handling.
ghostty_paths_verify() {
    local root="${1:-.}"
    local record kind path rc=0

    if [ "${#GHOSTTY_REQUIRED_PATHS[@]}" -eq 0 ]; then
        printf '%s\n' "(GHOSTTY_REQUIRED_PATHS is empty — refusing to report success)"
        return 1
    fi

    for record in "${GHOSTTY_REQUIRED_PATHS[@]}"; do
        kind="${record%%|*}"
        path="${record#*|}"
        case "$kind" in
            f) [ -f "$root/$path" ] || { printf '%s\n' "$path"; rc=1; } ;;
            d) [ -d "$root/$path" ] || { printf '%s\n' "$path"; rc=1; } ;;
            *) printf '%s\n' "$path (bad kind '$kind')"; rc=1 ;;
        esac
    done

    return "$rc"
}
