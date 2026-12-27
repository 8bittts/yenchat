#!/bin/bash
# Required resource paths of YEN.app: terminfo entries, compiled nibs, the
# engine's completions, editor syntax files and man folder, icons, PkgInfo,
# the AppleScript dictionary, CLI resources, fonts, locale catalogs, the bundled tools
# and Sparkle.
# A release that lost one of them would still build and sign, then break TERM
# in every pane or a window at launch.
#
# The list is bundle-required-resources.txt beside this file; its header gives
# the line format. tests/218-bundle-resource-gate.test.ts keeps it in step with
# the paths of each class.

BUNDLE_REQUIRED_RESOURCES_LIST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bundle-required-resources.txt"

# _bundle_required_entry <app> <class> <kind> <path> <minimum>
# Prints one "ERROR: [<class>] ..." line and returns 1 when the entry fails.
_bundle_required_entry() {
    local app="$1" cls="$2" kind="$3" rel="$4" min="$5" count
    if [ "$kind" = "file" ]; then
        [ -f "$app/$rel" ] && return 0
        echo "ERROR: [$cls] missing file: $rel"
        return 1
    fi
    if [ ! -d "$app/$rel" ]; then
        echo "ERROR: [$cls] missing folder: $rel"
        return 1
    fi
    count=$(find "$app/$rel" -type f | wc -l | tr -d ' ')
    [ "$count" -ge "$min" ] && return 0
    echo "ERROR: [$cls] folder $rel holds $count files, expected at least $min"
    return 1
}

# _bundle_required_line_ok <kind> <path> <minimum> <extra>
# Returns 0 when a list line has a known kind, a relative path inside the
# bundle, and a minimum exactly when the kind is dir.
_bundle_required_line_ok() {
    local kind="$1" rel="$2" min="$3" extra="$4"
    if [ -z "$rel" ] || [ -n "$extra" ]; then
        return 1
    fi
    case "$rel" in
        /*|*..*) return 1 ;;
    esac
    case "$kind" in
        file) [ -z "$min" ] ;;
        dir)
            case "$min" in
                ''|*[!0-9]*) return 1 ;;
            esac
            [ "$min" -ge 1 ]
            ;;
        *) return 1 ;;
    esac
}

# verify_bundle_required_resources <app> [<list>]
# Prints one "ERROR: ..." line per failure and returns 1 if there is any. On
# success prints the count of checked paths and returns 0. Fails closed when
# the app is not a folder, the list is unreadable or malformed, or the list
# yields no path to check.
verify_bundle_required_resources() {
    local app="${1%/}" list="${2:-$BUNDLE_REQUIRED_RESOURCES_LIST}"
    local line cls kind rel min extra line_no=0 checked=0 errors=0
    local classes="" class_count=0

    if [ ! -d "$app" ]; then
        echo "ERROR: app bundle is not a directory: $app"
        return 1
    fi
    if [ ! -f "$list" ] || [ ! -r "$list" ]; then
        echo "ERROR: required resource list is not readable: $list"
        return 1
    fi

    while IFS= read -r line || [ -n "$line" ]; do
        line_no=$((line_no + 1))
        case "$line" in
            ''|\#*) continue ;;
        esac
        cls="" kind="" rel="" min="" extra=""
        read -r cls kind rel min extra <<< "$line"
        if ! _bundle_required_line_ok "$kind" "$rel" "$min" "$extra"; then
            echo "ERROR: malformed line $line_no in $list: $line"
            errors=$((errors + 1))
            continue
        fi
        checked=$((checked + 1))
        case " $classes " in
            *" $cls "*) ;;
            *) classes="$classes $cls"; class_count=$((class_count + 1)) ;;
        esac
        _bundle_required_entry "$app" "$cls" "$kind" "$rel" "$min" || errors=$((errors + 1))
    done < "$list"

    if [ "$errors" -gt 0 ]; then
        echo "ERROR: $errors of $checked required resource entries failed; the list is $list"
        return 1
    fi
    if [ "$checked" -eq 0 ]; then
        echo "ERROR: required resource check checked no path; the list is $list"
        return 1
    fi
    echo "Verified required resources: $checked paths in $class_count classes."
    return 0
}
