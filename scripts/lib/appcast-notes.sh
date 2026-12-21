#!/bin/bash
# Sourced by generate-appcast.sh and 05-detect-failures.sh.
#
# verify_appcast_plain_notes <appcast.xml>
# The app shows only a plain-text <description> and never opens a web view, so
# every item must carry sparkle:format="plain-text" with text in it, and the
# feed holds no <style> block. Prints the reason and returns 1 otherwise,
# including for a missing file, a missing xmllint or a feed with no item.
verify_appcast_plain_notes() {
    local appcast="$1"
    local items plain
    if [ -z "$appcast" ] || [ ! -f "$appcast" ]; then
        echo "appcast not found: ${appcast:-<none>}"
        return 1
    fi
    if ! command -v xmllint >/dev/null 2>&1; then
        echo "xmllint not available — cannot check the appcast notes"
        return 1
    fi
    items=$(xmllint --xpath 'count(//item)' "$appcast" 2>/dev/null || echo "")
    plain=$(xmllint --xpath "count(//item/description[@*[local-name()='format' and namespace-uri()='http://www.andymatuschak.org/xml-namespaces/sparkle']='plain-text'][normalize-space(.)!=''])" "$appcast" 2>/dev/null || echo "")
    case "$items" in '' | *[!0-9]*) items=0 ;; esac
    case "$plain" in '' | *[!0-9]*) plain=0 ;; esac
    if [ "$items" -lt 1 ]; then
        echo "appcast has no item"
        return 1
    fi
    if [ "$plain" -ne "$items" ]; then
        echo "appcast item lacks a non-empty sparkle:format=\"plain-text\" description ($plain of $items)"
        return 1
    fi
    if grep -qi '<style' "$appcast"; then
        echo "appcast notes carry a <style> block"
        return 1
    fi
    return 0
}
