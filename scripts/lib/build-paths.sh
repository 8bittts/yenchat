#!/bin/bash
# Build paths in YEN's own executables, and the private archive of their dSYMs.
# _docs/05-infrastructure.md -> Signing and Notarization owns the rules.
#
# Xcode links the app with a debug map: one absolute path of the build machine
# for each source folder and object file. A shipped file needs neither the map
# nor the names of its functions, because the dSYM holds the same facts.
# The functions below archive the dSYMs, remove both, and find a path that is
# still there. The signing phase (finalize-build-phases/03-sign.sh), the
# fingerprint scan (13) and the candidate gates (rebuild/08-candidate-gates.ts)
# share them.
#
# No function prints a path it found, only the file that holds it and a count.

# "<bundle path>|<dSYM name>" of each executable that Xcode links with a debug
# map. Vendored tools and Sparkle are not here: their pinned bytes never change.
STRIPPED_EXECUTABLES=(
    "Contents/MacOS/yen|YEN.app.dSYM"
)

# These helpers ship without a debug map or dSYM, so the checks read them without stripping.
HELPER_EXECUTABLES=(
    "Contents/Resources/bin/yen-pdfthumb"
    "Contents/Resources/bin/yen-svgthumb"
    "Contents/Resources/bin/yen-vidthumb"
    "Contents/Resources/bin/yen-zstd"
)

# The dSYMs that rebuild/86-candidate-root.ts --pack puts beside the packed app.
CANDIDATE_SYMBOLS_ARCHIVE="YEN-candidate-dSYMs.tar"

HOME_FOLDER_REGEX='/Users/[^/]'

build_path_error() {
    echo "ERROR: $*" >&2
    return 1
}

# ------------------------------------------------------------------- reading

# count_in_file <-E|-F> <pattern> <file>: how often the pattern is in the file's
# bytes. Fails when grep cannot search the file.
count_in_file() {
    local count status=0
    count=$(
        set +e
        LC_ALL=C grep -a -o "$1" -e "$2" -- "$3" 2>/dev/null | wc -l | tr -d ' '
        exit "${PIPESTATUS[0]}"
    ) || status=$?
    [ "$status" -le 1 ] || return 1
    echo "$count"
}

# symbol_strings <file> <out>: writes every string of the symbol table, one per
# line, also a string that no symbol names. Fails when the table cannot be read
# or holds no symbol, so an empty read is never a clean one.
symbol_strings() {
    local file="$1" out="$2" symbols table offset size
    symbols=$(nm -ap "$file" 2>/dev/null) || return 1
    [ -n "$symbols" ] || return 1
    table=$(otool -l "$file" 2>/dev/null | awk '
        $1 == "cmd" { in_table = ($2 == "LC_SYMTAB") }
        in_table && $1 == "stroff" { offset = $2 }
        in_table && $1 == "strsize" { print offset, $2 }') || return 1
    # One line "<offset> <size>"; a universal file has one for each slice.
    [[ "$table" =~ ^([0-9]+)\ ([0-9]+)$ ]] || return 1
    offset="${BASH_REMATCH[1]}"
    size="${BASH_REMATCH[2]}"
    [ "$size" -gt 0 ] || return 1
    tail -c "+$((offset + 1))" "$file" 2>/dev/null | head -c "$size" | LC_ALL=C tr '\0' '\n' > "$out"
    [ "$(wc -c < "$out" | tr -d ' ')" -eq "$size" ]
}

# spare_names <file>: how many names of its own the symbol table holds that macOS
# does not need to load the file; it needs the weak ones and the linker's header
# symbol. Fails when the table cannot be read.
spare_names() {
    local names
    names=$(nm -mU "$1" 2>/dev/null) || return 1
    [ -n "$names" ] || return 1
    awk '!/^[0-9a-f]+ \([^)]*\) (weak|\[referenced dynamically\]) / { n++ } END { print n + 0 }' <<< "$names"
}

# macho_uuid <file>: the one UUID of a Mach-O or dSYM file.
macho_uuid() {
    local uuid
    uuid=$(dwarfdump --uuid "$1" 2>/dev/null | awk '$1 == "UUID:" { print $2 }') || return 1
    [[ "$uuid" =~ ^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$ ]] || return 1
    echo "$uuid"
}

# print_count <category> <-E|-F> <pattern> <file>: one line when the pattern is
# in the file or the search failed.
print_count() {
    local count
    if ! count=$(count_in_file "$2" "$3" "$4"); then
        echo "symbols:unreadable|the search for $1 failed"
    elif [ "$count" -gt 0 ]; then
        echo "$1|count=$count"
    fi
}

# executable_findings <file> <build root> [<name> <regex>]...
# Prints "<category>|<detail>" for each rule the file breaks:
#   build-path:home_folder   a home folder anywhere in the file
#   build-path:build_root    the given build root anywhere in the file
#   build-path:symbol_table  an absolute path in the symbol table, wherever the
#                            build root was; no compiled name starts with "/"
#   symbols:<name>           a given pattern in the symbol table
#   symbols:unreadable       a table or a file that could not be read
executable_findings() {
    local file="$1" root="$2" names
    shift 2
    case "$root" in
        /?*) ;;
        *) build_path_error "no build root to look for"; return 1 ;;
    esac
    names=$(mktemp "${TMPDIR:-/tmp}/yen-symbols.XXXXXX") || return 1
    if symbol_strings "$file" "$names"; then
        print_count build-path:symbol_table -E '^/' "$names"
        while [ "$#" -ge 2 ]; do
            print_count "symbols:$1" -E "$2" "$names"
            shift 2
        done
    else
        echo "symbols:unreadable|the symbol table could not be read"
    fi
    rm -f "$names"
    print_count build-path:home_folder -E "$HOME_FOLDER_REGEX" "$file"
    print_count build-path:build_root -F "$root" "$file"
}

# own_executables: the bundle path of each executable YEN links or compiles.
own_executables() {
    if [ "${#STRIPPED_EXECUTABLES[@]}" -eq 0 ] || [ "${#HELPER_EXECUTABLES[@]}" -eq 0 ]; then
        build_path_error "the list of YEN's own executables is empty"
        return 1
    fi
    printf '%s\n' "${STRIPPED_EXECUTABLES[@]%%|*}" "${HELPER_EXECUTABLES[@]}"
}

# own_executable_findings <app> <build root> [<name> <regex>]...
# Prints "<category>|<bundle path>|<detail>" for each broken rule, each missing
# executable, and each dSYM inside the app, which holds the same paths.
# Returns 0 when it could look; the caller judges the lines.
own_executable_findings() {
    local app="${1%/}" root="$2" list rel lines line
    shift 2
    list=$(own_executables) || return 1
    while IFS= read -r rel; do
        if [ ! -f "$app/$rel" ]; then
            echo "symbols:missing|$rel|no executable to read"
            continue
        fi
        lines=$(executable_findings "$app/$rel" "$root" "$@") || return 1
        while IFS= read -r line; do
            [ -z "$line" ] || echo "${line%%|*}|$rel|${line#*|}"
        done <<< "$lines"
    done <<< "$list"
    lines=$(find "$app" -name '*.dSYM') || return 1
    while IFS= read -r line; do
        [ -z "$line" ] || echo "build-path:dsym|${line#"$app"/}|debug symbols in the app"
    done <<< "$lines"
}

# --------------------------------------------------------------------- strip

# unsigned_or_adhoc <file>: true only when no certificate signed the file.
unsigned_or_adhoc() {
    local info
    if ! info=$(codesign -dvv "$1" 2>&1); then
        case "$info" in
            *"code object is not signed at all"*) return 0 ;;
            *) return 1 ;;
        esac
    fi
    case "$info" in
        *Authority=*) return 1 ;;
        *Signature=adhoc*) return 0 ;;
        *) return 1 ;;
    esac
}

# names_to_strip <app>: the spare names in the files of STRIPPED_EXECUTABLES.
names_to_strip() {
    local entry rel count total=0
    for entry in "${STRIPPED_EXECUTABLES[@]}"; do
        rel="${entry%%|*}"
        count=$(spare_names "${1%/}/$rel") || { build_path_error "unreadable names in $rel"; return 1; }
        total=$((total + count))
    done
    echo "$total"
}

# strip_one <file> <bundle path> <build root> <scratch dir>
strip_one() {
    local file="$1" rel="$2" root="$3" new="$4/stripped" names="$4/names"
    local uuid paths spare left message
    uuid=$(macho_uuid "$file") || { build_path_error "no single UUID in $rel"; return 1; }
    symbol_strings "$file" "$names" || { build_path_error "unreadable symbol table in $rel"; return 1; }
    paths=$(count_in_file -E '^/' "$names") || return 1
    spare=$(spare_names "$file") || { build_path_error "unreadable names in $rel"; return 1; }
    if [ "$spare" -eq 0 ]; then
        build_path_error "$rel has no name to remove"
        return 1
    fi
    if ! message=$(strip -o "$new" "$file" 2>&1) || [ ! -s "$new" ]; then
        build_path_error "strip failed on $rel: $message"
        return 1
    fi
    if [ "$(macho_uuid "$new")" != "$uuid" ]; then
        build_path_error "the strip changed the UUID of $rel"
        return 1
    fi
    left=$(executable_findings "$new" "$root") || return 1
    if [ -n "$left" ]; then
        build_path_error "$rel still holds a build path: ${left//$'\n'/; }"
        return 1
    fi
    if [ "$(spare_names "$new")" != 0 ]; then
        build_path_error "the strip left names in $rel"
        return 1
    fi
    chmod "$(stat -f %Lp "$file")" "$new" || return 1
    mv -f "$new" "$file" || return 1
    echo "STRIPPED|$rel|uuid=$uuid names_before=$spare names_after=0 paths_before=$paths paths_after=0"
}

# strip_build_paths <app> <build root>
# Removes the debug map and the names from each file of STRIPPED_EXECUTABLES. It
# checks every file before it changes one. The caller signs the app afterwards, because the
# strip breaks the ad hoc signature the build made.
strip_build_paths() {
    local app="${1%/}" root="$2" entry rel work status=0
    if [ "${#STRIPPED_EXECUTABLES[@]}" -eq 0 ]; then
        build_path_error "the strip list is empty"
        return 1
    fi
    for entry in "${STRIPPED_EXECUTABLES[@]}"; do
        rel="${entry%%|*}"
        if [ ! -f "$app/$rel" ] || [ -L "$app/$rel" ]; then
            build_path_error "executable missing: $rel"
            return 1
        fi
        if ! unsigned_or_adhoc "$app/$rel"; then
            build_path_error "$rel has a certificate signature; strip before signing"
            return 1
        fi
    done
    work=$(mktemp -d "${TMPDIR:-/tmp}/yen-strip.XXXXXX") || return 1
    for entry in "${STRIPPED_EXECUTABLES[@]}"; do
        rel="${entry%%|*}"
        strip_one "$app/$rel" "$rel" "$root" "$work" || { status=1; break; }
    done
    rm -f "$work/stripped" "$work/names"
    rmdir "$work"
    [ "$status" -eq 0 ] || return 1
    echo "RAN|strip-build-paths|files=${#STRIPPED_EXECUTABLES[@]}"
}

# ------------------------------------------------------------ symbol archive

# symbol_archive_root: where releases keep their dSYMs.
symbol_archive_root() {
    echo "${YEN_SYMBOL_ARCHIVE_DIR:-$HOME/Library/Application Support/YEN Release Symbols}"
}

# existing_folder <absolute path>: the path, or its nearest parent that exists.
existing_folder() {
    local at="$1"
    while [ ! -d "$at" ]; do
        at=$(dirname "$at")
    done
    (cd "$at" && pwd -P)
}

# check_archive_location <root>
# A dSYM holds the same build paths as the debug map. The archive therefore
# lies outside every git checkout, where packaging and uploads read, and
# outside temporary storage.
check_archive_location() {
    local root="$1" at answer
    case "$root/" in
        */../* | */./*) build_path_error "the symbol archive path holds a relative part"; return 1 ;;
        /?*) ;;
        *) build_path_error "the symbol archive needs an absolute path"; return 1 ;;
    esac
    at=$(existing_folder "$root") || return 1
    case "$at/" in
        /private/tmp/* | /private/var/tmp/* | /private/var/folders/*)
            build_path_error "the symbol archive is in temporary storage"
            return 1
            ;;
    esac
    if answer=$(env -u GIT_DIR -u GIT_WORK_TREE LC_ALL=C git -C "$at" rev-parse --git-dir 2>&1); then
        build_path_error "the symbol archive is in a git checkout"
        return 1
    fi
    case "$answer" in
        *"not a git repository"*) ;;
        *)
            build_path_error "git could not say whether the symbol archive is in a checkout"
            return 1
            ;;
    esac
}

# check_symbols <app> <folder>: each stripped executable has a dSYM in the
# folder with its UUID and a line table.
check_symbols() {
    local app="${1%/}" folder="${2%/}" entry rel name dwarf uuid lines
    if [ "${#STRIPPED_EXECUTABLES[@]}" -eq 0 ]; then
        build_path_error "the strip list is empty"
        return 1
    fi
    for entry in "${STRIPPED_EXECUTABLES[@]}"; do
        rel="${entry%%|*}"
        name="${entry#*|}"
        dwarf="$folder/$name/Contents/Resources/DWARF/$(basename "$rel")"
        uuid=$(macho_uuid "$app/$rel") || { build_path_error "no single UUID in $rel"; return 1; }
        if [ ! -f "$dwarf" ]; then
            build_path_error "no dSYM for $rel: $name"
            return 1
        fi
        if [ "$(macho_uuid "$dwarf")" != "$uuid" ]; then
            build_path_error "$name is of another build than $rel"
            return 1
        fi
        lines=$(otool -l "$dwarf" 2>/dev/null | awk '
            $1 == "sectname" { in_lines = ($2 == "__debug_line") }
            in_lines && $1 == "size" { print $2 }')
        if ! [[ "$lines" =~ ^0x0*[1-9a-f][0-9a-f]*$ ]]; then
            build_path_error "$name holds no line table"
            return 1
        fi
    done
}

# symbol_digests <folder>: one SHA-256 line for each file of the archive.
symbol_digests() {
    (
        set -o pipefail
        cd "$1" || exit 1
        find . -type f ! -path ./SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256
    )
}

# check_symbol_archive <app> <folder>: the archive is whole and is the app's.
check_symbol_archive() {
    local digests
    if [ ! -s "$2/SHA256SUMS" ]; then
        build_path_error "no archived symbols for this build"
        return 1
    fi
    if ! digests=$(symbol_digests "$2") || [ "$digests" != "$(cat "$2/SHA256SUMS")" ]; then
        build_path_error "the archived symbols differ from their digests"
        return 1
    fi
    check_symbols "$1" "$2"
}

# symbol_archive_folder <app> <root>: <root>/<version>-<build>/<app UUID>.
# The UUID keeps two builds of one version apart, so a release that is built
# again never replaces the symbols of a build that may have reached a user.
symbol_archive_folder() {
    local plist="${1%/}/Contents/Info.plist" version build uuid number='^[0-9]+(\.[0-9]+)*$'
    version=$(plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null) || version=""
    build=$(plutil -extract CFBundleVersion raw -o - "$plist" 2>/dev/null) || build=""
    if ! [[ "$version" =~ $number && "$build" =~ $number ]]; then
        build_path_error "the app names no version and build"
        return 1
    fi
    uuid=$(macho_uuid "${1%/}/${STRIPPED_EXECUTABLES[0]%%|*}") || return 1
    echo "${2%/}/$version-$build/$uuid"
}

# copy_symbols <from> <to>: the dSYMs and their digests, or nothing.
copy_symbols() {
    local entry name
    mkdir -p "$2" || return 1
    for entry in "${STRIPPED_EXECUTABLES[@]}"; do
        name="${entry#*|}"
        cp -R "$1/$name" "$2/$name" || return 1
        diff -r "$1/$name" "$2/$name" >/dev/null || return 1
    done
    symbol_digests "$2" > "$2/SHA256SUMS"
}

# archive_symbols <app> <folder with the build's dSYMs> <root>
archive_symbols() {
    local app="${1%/}" from="${2%/}" root="$3" folder partial
    check_archive_location "$root" || return 1
    check_symbols "$app" "$from" || return 1
    folder=$(symbol_archive_folder "$app" "$root") || return 1
    if [ ! -e "$folder" ]; then
        partial="$folder.partial.$$"
        if ! (umask 077 && copy_symbols "$from" "$partial") || ! mv "$partial" "$folder"; then
            build_path_error "the symbols could not be archived; an incomplete copy ends in .partial"
            return 1
        fi
    fi
    check_symbol_archive "$app" "$folder" || return 1
    echo "RAN|archive-symbols|release=$(basename "$(dirname "$folder")") uuid=$(basename "$folder") files=$(wc -l < "$folder/SHA256SUMS" | tr -d ' ')"
}

# unpack_candidate_symbols <folder with the packed app> <pack record> <commit> <empty folder>
# An app signed from a candidate pack has its dSYMs only in the pack. The
# tracked record of that commit names the archive's digest.
unpack_candidate_symbols() {
    local archive="${1%/}/$CANDIDATE_SYMBOLS_ARCHIVE" record="$2" commit="$3" into="${4%/}" want named entry
    if [ ! -f "$archive" ]; then
        build_path_error "no $CANDIDATE_SYMBOLS_ARCHIVE beside the app"
        return 1
    fi
    want=$(plutil -extract symbols_sha256 raw -o - "$record" 2>/dev/null) || want=""
    named=$(plutil -extract commit raw -o - "$record" 2>/dev/null) || named=""
    if ! [[ "$want" =~ ^[0-9a-f]{64}$ ]]; then
        build_path_error "the pack record names no symbols_sha256; pack the candidate again"
        return 1
    fi
    if [ "$named" != "$commit" ]; then
        build_path_error "the pack record is of another commit than the app"
        return 1
    fi
    if [ "$(shasum -a 256 < "$archive" | cut -d ' ' -f 1)" != "$want" ]; then
        build_path_error "the archive of the dSYMs is not the one the pack record names"
        return 1
    fi
    tar --no-mac-metadata -xf "$archive" -C "$into" || { build_path_error "the archive of the dSYMs cannot be read"; return 1; }
    for entry in "${STRIPPED_EXECUTABLES[@]}"; do
        [ -d "$into/${entry#*|}" ] || { build_path_error "the archive holds no ${entry#*|}"; return 1; }
    done
    echo "RAN|candidate-symbols|sha256=$want"
}

# --------------------------------------------------------------- the release

# prepare_release_app <app> <folder with the build's dSYMs> <build root>
# What a release does before its first signature: archive the symbols, strip,
# and require that no own executable holds a build path. An app that holds none
# and has lost its names is left as it is, so finalize-build.sh can run again on
# the app it signed.
prepare_release_app() {
    local app="$1" findings count names
    archive_symbols "$app" "$2" "$(symbol_archive_root)" || return 1
    findings=$(own_executable_findings "$app" "$3") || return 1
    names=$(names_to_strip "$app") || return 1
    if [ -z "$findings" ] && [ "$names" -eq 0 ]; then
        echo "RAN|strip-build-paths|files=0 already_stripped=${#STRIPPED_EXECUTABLES[@]}"
    else
        strip_build_paths "$app" "$3" || return 1
        findings=$(own_executable_findings "$app" "$3") || return 1
    fi
    if [ -n "$findings" ]; then
        build_path_error "the app still holds build paths: ${findings//$'\n'/; }"
        return 1
    fi
    count=$(own_executables | wc -l | tr -d ' ')
    echo "RAN|release-build-paths|executables=$count findings=0"
}

# require_strip_receipts <app> <file with the output of prepare_release_app>
# The signing phase signs only after each of the 3 receipts, once, and only
# when the archived symbols carry the UUID of the app's main executable.
require_strip_receipts() {
    local app="${1%/}" file="$2" name count archive uuid
    for name in archive-symbols strip-build-paths release-build-paths; do
        count=$(grep -c "^RAN|$name|" "$file" 2>/dev/null) || count=0
        if [ "$count" -ne 1 ]; then
            build_path_error "no $name receipt, or more than one ($count)"
            return 1
        fi
    done
    if ! grep -Eq '^RAN\|release-build-paths\|executables=[1-9][0-9]* findings=0$' "$file"; then
        build_path_error "the release-build-paths receipt names a finding"
        return 1
    fi
    archive=$(grep '^RAN|archive-symbols|' "$file" | sed -n 's/.* uuid=\([0-9A-F-]*\) .*/\1/p')
    uuid=$(macho_uuid "$app/${STRIPPED_EXECUTABLES[0]%%|*}") || { build_path_error "no single UUID in the app"; return 1; }
    if [ "$archive" != "$uuid" ]; then
        build_path_error "the archived symbols are of another build than the app"
        return 1
    fi
    echo "RAN|strip-receipts|receipts=3 uuid=$uuid"
}
