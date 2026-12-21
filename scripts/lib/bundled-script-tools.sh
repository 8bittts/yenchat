#!/bin/bash
# No script YEN.app carries may start python3, perl or ruby, which a Mac
# without the developer tools has only as stubs that open an install dialog,
# or ya, fd or rg, which YEN no longer bundles. The check reads the scripts in
# Contents/Resources/bin, lib and commands, and the TOML and Lua files of
# yazi-config; comment lines are skipped. The allowlist beside this file holds
# the only lines that may name such a tool, by exact text
# (tests/440-bundled-script-tools-gate.test.ts).

BUNDLED_SCRIPT_TOOLS_ALLOWLIST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bundled-script-tools-allowlist.txt"

# _bundled_script_tool_hits <resources> <relative path> <comment prefix>
# Prints "<path>\037<line no>\037<tool>\037<line>" for each line that names a
# tool as a word; `ya.` (Yazi's Lua API) and names inside longer words are not
# tool calls.
_bundled_script_tool_hits() {
    LC_ALL=C awk -v rel="$2" -v comment="$3" '
        {
            text = $0
            sub(/^[ \t]+/, "", text)
            if (substr(text, 1, length(comment)) == comment) next
            padded = " " $0 " "
            if (match(padded, /[^A-Za-z0-9_.$-](python3?|perl|ruby|ya|fd|rg)[^A-Za-z0-9_.=-]/)) {
                printf "%s\037%d\037%s\037%s\n", rel, NR, substr(padded, RSTART + 1, RLENGTH - 2), $0
            }
        }
    ' "$1/$2"
}

# _bundled_script_files <resources>
# Prints "<relative path>\037<comment prefix>" for each file the check reads.
_bundled_script_files() {
    local res="$1" path rel
    while IFS= read -r path; do
        rel="${path#"$res"/}"
        case "$rel" in
            yazi-config/*.lua) printf '%s\037--\n' "$rel" ;;
            yazi-config/*.toml) printf '%s\037#\n' "$rel" ;;
            yazi-config/*) ;;
            *.sh) printf '%s\037#\n' "$rel" ;;
            *)
                if [ "$(LC_ALL=C head -c 2 "$path")" = "#!" ]; then
                    printf '%s\037#\n' "$rel"
                fi
                ;;
        esac
    done < <(find "$res/bin" "$res/lib" "$res/commands" "$res/yazi-config" -type f 2>/dev/null | LC_ALL=C sort)
}

# verify_bundled_script_tools <resources> [<allowlist>]
# Prints one "ERROR: ..." line per finding and returns 1 if there is any. On
# success prints the count of files read and returns 0. Fails closed when a
# folder is missing, the allowlist is unreadable, no file is read, or an
# allowlist line matches no bundled line.
verify_bundled_script_tools() {
    local res="${1%/}" list="${2:-$BUNDLED_SCRIPT_TOOLS_ALLOWLIST}"
    local folder rel comment no tool line entry errors=0 files=0
    local allowed="" used=""

    if [ ! -f "$list" ] || [ ! -r "$list" ]; then
        echo "ERROR: allowlist is not readable: $list"
        return 1
    fi
    for folder in bin lib commands yazi-config; do
        if [ ! -d "$res/$folder" ]; then
            echo "ERROR: bundled folder missing: $folder"
            errors=$((errors + 1))
        fi
    done
    while IFS= read -r entry || [ -n "$entry" ]; do
        case "$entry" in
            '' | \#*) continue ;;
        esac
        allowed="$allowed$entry"$'\n'
    done < "$list"

    while IFS=$'\037' read -r rel comment; do
        files=$((files + 1))
        while IFS=$'\037' read -r rel no tool line; do
            entry="$rel|$line"
            case $'\n'"$allowed" in
                *$'\n'"$entry"$'\n'*)
                    used="$used$entry"$'\n'
                    continue
                    ;;
            esac
            line="${line#"${line%%[![:space:]]*}"}"
            echo "ERROR: $rel:$no: starts $tool: $line"
            errors=$((errors + 1))
        done < <(_bundled_script_tool_hits "$res" "$rel" "$comment")
    done < <(_bundled_script_files "$res")

    while IFS= read -r entry; do
        [ -n "$entry" ] || continue
        case $'\n'"$used" in
            *$'\n'"$entry"$'\n'*) ;;
            *)
                echo "ERROR: allowlist line matches no bundled line: $entry"
                errors=$((errors + 1))
                ;;
        esac
    done <<< "$allowed"

    if [ "$files" -eq 0 ]; then
        echo "ERROR: no bundled script found under $res"
        return 1
    fi
    [ "$errors" -eq 0 ] || return 1
    echo "Verified bundled scripts: $files files start no python3, perl, ruby, ya, fd or rg."
    return 0
}
