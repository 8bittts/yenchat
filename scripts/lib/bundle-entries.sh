#!/bin/bash
# The files YEN.app may hold: every entry at the top of Contents, MacOS,
# Frameworks, Resources and Resources/bin, and every executable file at any
# depth. bundle-required-resources.sh fails on a missing file; this fails on
# one that nobody decided to ship, before the app is signed.
#
# The list is bundle-entries.txt beside this file: one bundle-relative path a
# line. tests/448-bundle-entries.test.ts holds a control for each direction.

BUNDLE_ENTRIES_LIST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bundle-entries.txt"
BUNDLE_ENTRY_FOLDERS=(Contents Contents/MacOS Contents/Frameworks Contents/Resources Contents/Resources/bin)

# verify_bundle_entries <app> [<list>]
# Prints one "ERROR: ..." line per unlisted path and returns 1 if there is any.
# Fails closed when the app or a folder is absent, the list is unreadable, or
# either pass finds nothing to check.
verify_bundle_entries() {
    local app="${1%/}" list="${2:-$BUNDLE_ENTRIES_LIST}"
    local folder path entries=0 executables=0 errors=0

    if [ ! -f "$list" ] || [ ! -r "$list" ]; then
        echo "ERROR: bundle entry list is not readable: $list"
        return 1
    fi
    for folder in "${BUNDLE_ENTRY_FOLDERS[@]}"; do
        if [ ! -d "$app/$folder" ]; then
            echo "ERROR: missing folder: $folder"
            errors=$((errors + 1))
            continue
        fi
        while IFS= read -r -d '' path; do
            entries=$((entries + 1))
            grep -Fxq -- "${path#"$app"/}" "$list" && continue
            echo "ERROR: unlisted entry: ${path#"$app"/}"
            errors=$((errors + 1))
        done < <(find "$app/$folder" -mindepth 1 -maxdepth 1 -print0)
    done
    while IFS= read -r -d '' path; do
        executables=$((executables + 1))
        grep -Fxq -- "${path#"$app"/}" "$list" && continue
        echo "ERROR: unlisted executable: ${path#"$app"/}"
        errors=$((errors + 1))
    done < <(find "$app" -type f -perm +111 -print0 2>/dev/null)

    if [ "$entries" -eq 0 ] || [ "$executables" -eq 0 ]; then
        echo "ERROR: bundle entry check read $entries entries and $executables executables of $app"
        return 1
    fi
    if [ "$errors" -gt 0 ]; then
        echo "ERROR: $errors bundle entry checks failed; the list is $list"
        return 1
    fi
    echo "Verified bundle entries: $entries top-level entries and $executables executable files."
}

# verify_bundle_modes <app>
# The signature covers no file mode, access list or extended attribute. Fails on
# an entry that is not a file, a folder or a link, on a set-user-id or
# set-group-id file, on a path that group or others can write or cannot read, on
# an access list, and on every attribute except the mark that macOS itself puts
# on files.
verify_bundle_modes() {
    local app="${1%/}" others files wrong marked attributes unmarked line errors=0
    local mark="com.apple.provenance"

    if ! others=$(/usr/bin/find "$app" ! -type f ! -type d ! -type l) ||
        ! files=$(/usr/bin/find "$app" -type f) || [ -z "$files" ]; then
        echo "ERROR: bundle mode check could not read the files of $app"
        return 1
    fi
    # xattr waits without end on a named pipe, so these stop the check here.
    if [ -n "$others" ]; then
        while IFS= read -r line; do
            echo "ERROR: not a file, a folder or a link: ${line#"$app"/}"
        done <<< "$others"
        return 1
    fi
    # An attribute name can hold ": ", so one line of xattr cannot prove the
    # mark. Each marked path accounts for one line, and every other line fails.
    if ! wrong=$(/usr/bin/find "$app" \( ! -type l -perm +6022 \) -o -acl \
            -o \( -type f ! -perm -444 \) -o \( -type d ! -perm -555 \)) ||
        ! marked=$(set -o pipefail; export LC_ALL=C
            /usr/bin/find "$app" -xattrname "$mark" | sed "s/\$/: $mark/" | sort) ||
        ! attributes=$(set -o pipefail; export LC_ALL=C
            /usr/bin/xattr -rs "$app" | sort) ||
        ! unmarked=$(LC_ALL=C comm -13 <(echo "$marked") <(echo "$attributes")); then
        echo "ERROR: bundle mode check could not read the modes of $app"
        return 1
    fi
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        echo "ERROR: mode or access list: ${line#"$app"/}"
        errors=$((errors + 1))
    done <<< "$wrong"
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        echo "ERROR: extended attribute: ${line#"$app"/}"
        errors=$((errors + 1))
    done <<< "$unmarked"
    if [ "$errors" -gt 0 ]; then
        echo "ERROR: $errors bundle mode checks failed"
        return 1
    fi
    echo "Verified bundle modes: $(grep -c . <<< "$files") files."
}
