#!/bin/bash
# Architecture policy for every Mach-O file in YEN.app.
# _docs/04-security.md -> Bundled Binary Inventory cites this file.
#
# Every Mach-O file in the bundle is arm64-only, because YEN requires macOS 27,
# which runs only on Apple silicon. The files in ARM64_EXEMPT_UNIVERSAL_MACHO
# are the one exemption: Sparkle ships its framework universal (x86_64 and
# arm64), and YEN neither rebuilds nor thins it.

# shellcheck source=scripts/lib/signature-utils.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/signature-utils.sh"

# Bundle-relative paths of the app executables. Each must exist.
ARM64_REQUIRED_APP_EXECUTABLES=(
    "Contents/MacOS/yen"
    "Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin"
)

# Bundle-relative paths of the Sparkle files that ship universal. Each must
# exist and hold an arm64 slice; a path that is gone is a stale exemption.
ARM64_EXEMPT_UNIVERSAL_MACHO=(
    "Contents/Frameworks/Sparkle.framework/Versions/B/Autoupdate"
    "Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle"
    "Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app/Contents/MacOS/Updater"
    "Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices/Downloader.xpc/Contents/MacOS/Downloader"
    "Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices/Installer.xpc/Contents/MacOS/Installer"
)

arm64_exempt_universal_macho() {
    local rel="$1" exempt
    for exempt in "${ARM64_EXEMPT_UNIVERSAL_MACHO[@]}"; do
        [ "$rel" = "$exempt" ] && return 0
    done
    return 1
}

# verify_bundle_arm64_only <app>
# Prints one "ERROR: ..." line per violation and returns 1 if there is any.
# On success prints the counts and returns 0. Fails closed when the app, an
# app executable or an exempt file is missing, when an app executable is not a
# Mach-O file, or when no Mach-O file is found.
verify_bundle_arm64_only() {
    local app="${1%/}" rel path archs errors=0 macho=0 exempt_seen=0

    if [ ! -d "$app/Contents" ]; then
        echo "ERROR: app bundle not found: $app"
        return 1
    fi

    # A required executable that lipo cannot read is not a Mach-O file, so the
    # walk below would skip it and the bundle would pass with no app binary.
    for rel in "${ARM64_REQUIRED_APP_EXECUTABLES[@]}"; do
        if [ ! -f "$app/$rel" ]; then
            echo "ERROR: app executable missing: $rel"
            errors=$((errors + 1))
        elif ! lipo -archs "$app/$rel" >/dev/null 2>&1; then
            echo "ERROR: app executable is not a Mach-O file: $rel"
            errors=$((errors + 1))
        fi
    done

    for rel in "${ARM64_EXEMPT_UNIVERSAL_MACHO[@]}"; do
        path="$app/$rel"
        if [ ! -f "$path" ]; then
            echo "ERROR: arm64 exemption names a file the bundle does not have: $rel"
            errors=$((errors + 1))
            continue
        fi
        archs=$(lipo -archs "$path" 2>/dev/null || echo "")
        case " $archs " in
            *" arm64 "*) exempt_seen=$((exempt_seen + 1)) ;;
            *)
                echo "ERROR: exempt file has no arm64 slice: $rel (archs: ${archs:-unknown})"
                errors=$((errors + 1))
                ;;
        esac
    done

    # Every regular file lipo can read is Mach-O; symlinks are skipped, so a
    # framework's Versions/Current alias is not counted twice.
    while IFS= read -r -d '' path; do
        lipo -archs "$path" >/dev/null 2>&1 || continue
        macho=$((macho + 1))
        rel="${path#"$app"/}"
        arm64_exempt_universal_macho "$rel" && continue
        if ! assert_arm64_only_binary "$path"; then
            echo "ERROR: Mach-O file is not arm64-only: $rel (archs: $(lipo -archs "$path" 2>/dev/null || echo unknown))"
            errors=$((errors + 1))
        fi
    done < <(find "$app" -type f -print0)

    if [ "$macho" -eq 0 ]; then
        echo "ERROR: no Mach-O file found in $app"
        return 1
    fi
    [ "$errors" -eq 0 ] || return 1
    echo "Verified arm64-only: $((macho - exempt_seen)) Mach-O files; ${exempt_seen} universal Sparkle files exempt."
    return 0
}
