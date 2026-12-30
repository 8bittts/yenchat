#!/bin/bash
# YEN's text is English. A language folder or a list of languages in the app, or
# in a bundle inside it, makes macOS show the user's language there: in
# Sparkle's windows, and in the words that AppKit itself puts on a button.
#
# tests/801-bundle-english.test.ts holds a control for each reason.

# Sparkle's framework, its Updater and its two services.
BUNDLE_ENGLISH_NESTED=4

# verify_bundle_english <app>
# Prints one "ERROR: ..." line per language folder other than Base and en, and
# per Info.plist whose region is not en, whose CFBundleLocalizations is not en
# alone, or that allows mixed languages. Fails closed on an app it cannot read
# and on fewer nested bundles than Sparkle has.
verify_bundle_english() {
    local app="${1%/}" folders plists path key nested=0 errors=0
    local buddy=/usr/libexec/PlistBuddy english=$'Array {\n    en\n}'

    if ! folders=$(/usr/bin/find "$app" -iname '*.lproj' ! -name Base.lproj ! -name en.lproj) ||
        ! plists=$(/usr/bin/find "$app" -name Info.plist) ||
        [ ! -f "$app/Contents/Info.plist" ]; then
        echo "ERROR: the language check could not read $app"
        return 1
    fi
    while IFS= read -r path; do
        [ -n "$path" ] || continue
        echo "ERROR: not in English alone: ${path#"$app"/}"
        errors=$((errors + 1))
    done <<< "$folders"
    while IFS= read -r path; do
        [ "$path" = "$app/Contents/Info.plist" ] || nested=$((nested + 1))
        if [ "$("$buddy" -c "Print :CFBundleDevelopmentRegion" "$path" 2>/dev/null)" != en ]; then
            key=CFBundleDevelopmentRegion
        elif [ "$("$buddy" -c "Print :CFBundleLocalizations" "$path" 2>/dev/null || echo "$english")" != "$english" ]; then
            key=CFBundleLocalizations
        elif "$buddy" -c "Print :CFBundleAllowMixedLocalizations" "$path" >/dev/null 2>&1; then
            key=CFBundleAllowMixedLocalizations
        else
            continue
        fi
        echo "ERROR: not in English alone: ${path#"$app"/} ($key)"
        errors=$((errors + 1))
    done <<< "$plists"
    if [ "$nested" -lt "$BUNDLE_ENGLISH_NESTED" ]; then
        echo "ERROR: the language check read $nested nested bundles, expected at least $BUNDLE_ENGLISH_NESTED"
        errors=$((errors + 1))
    fi
    [ "$errors" -eq 0 ] || return 1
    echo "Verified English alone: $((nested + 1)) bundles."
}
