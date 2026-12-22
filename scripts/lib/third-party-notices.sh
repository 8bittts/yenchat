#!/bin/bash
# Third-party license notices shipped in YEN.app.
#
# MIT and Apache-2.0 require their notice in every copy of the software, so
# each bundled third-party component has a text file under
# yen-terminal/customizations/notices/, and the bundle phase
# (scripts/lib/bundle-resource-phases/02-cli-resources.sh) copies them to
# Contents/Resources/Notices/.
#
# The vendor baselines are the list of components: one notice per
# yen-terminal/.<name>-baseline, named <name>.txt. The engine's notice is named
# TerminalEngine.txt, because the fingerprint gate rejects the upstream name in
# a bundle path. That gate also reads every text file of the app. The notice
# text names the copyright holder, as the license requires, so
# scripts/release/text-allowances.json allows it there.
#
# Each check prints one line per issue and returns 1 when it printed any. A gate
# runs it through third_party_issues_of.

THIRD_PARTY_NOTICES_SUBDIR="yen-terminal/customizations/notices"

# Prints the issues of one check. A check that fails and prints nothing did not
# finish, so that is an issue too.
third_party_issues_of() {
    local issues
    issues="$("$@")" && return 0
    printf '%s\n' "${issues:-$1 stopped without a result}"
}

third_party_notice_name() {
    case "$1" in
        ghostty) echo "TerminalEngine.txt" ;;
        *) echo "$1.txt" ;;
    esac
}

# Prints the notice file name each vendor baseline requires.
third_party_expected_notices() {
    local repo_root="$1" baseline component
    for baseline in "$repo_root"/yen-terminal/.*-baseline; do
        [ -f "$baseline" ] || continue
        component="$(basename "$baseline")"
        component="${component#.}"
        component="${component%-baseline}"
        third_party_notice_name "$component"
    done
}

# Source check: every vendored component has a non-empty notice.
third_party_notices_source_issues() {
    local repo_root="$1" expected count=0 status=0
    while IFS= read -r expected; do
        [ -n "$expected" ] || continue
        count=$((count + 1))
        if [ ! -s "$repo_root/$THIRD_PARTY_NOTICES_SUBDIR/$expected" ]; then
            echo "license notice missing for a vendored component: $THIRD_PARTY_NOTICES_SUBDIR/$expected"
            status=1
        fi
    done < <(third_party_expected_notices "$repo_root")
    if [ "$count" -eq 0 ]; then
        echo "license notice check found no vendor baselines under yen-terminal/"
        status=1
    fi
    return "$status"
}

# Bundle check: every tracked notice is in the app, byte for byte.
third_party_notices_bundle_issues() {
    local repo_root="$1" app_path="$2" notice name count=0 status=0
    local bundled_dir="$app_path/Contents/Resources/Notices"
    for notice in "$repo_root/$THIRD_PARTY_NOTICES_SUBDIR"/*.txt; do
        [ -f "$notice" ] || continue
        count=$((count + 1))
        name="$(basename "$notice")"
        if [ ! -f "$bundled_dir/$name" ]; then
            echo "license notice not bundled: Contents/Resources/Notices/$name"
            status=1
        elif ! cmp -s "$notice" "$bundled_dir/$name"; then
            echo "bundled license notice differs from its source: Contents/Resources/Notices/$name"
            status=1
        fi
    done
    if [ "$count" -eq 0 ]; then
        echo "license notice check found no tracked notices in $THIRD_PARTY_NOTICES_SUBDIR"
        status=1
    fi
    return "$status"
}

# The libraries inside the vendored tools' binaries.
#
# ToolLibraries.txt has one section per tool: the baseline pins the list was made
# for, a count, and one line per library that names its license text.
# scripts/gen-tool-library-notices.ts writes it.
THIRD_PARTY_TOOL_LIBRARIES="$THIRD_PARTY_NOTICES_SUBDIR/ToolLibraries.txt"

# Prints the name of each vendored tool. The engine is not one: its libraries
# are in ThirdPartyComponents.txt.
third_party_vendored_tools() {
    local repo_root="$1" baseline tool
    for baseline in "$repo_root"/yen-terminal/.*-baseline; do
        [ -f "$baseline" ] || continue
        tool="$(basename "$baseline")"
        tool="${tool#.}"
        tool="${tool%-baseline}"
        [ "$tool" = "ghostty" ] || echo "$tool"
    done
}

# Prints the issues of one tool's section. $3 holds the baseline pins it must state.
third_party_tool_section_issues() {
    local repo_root="$1" tool="$2" pins="$3"
    local engine_notice="$repo_root/$THIRD_PARTY_NOTICES_SUBDIR/ThirdPartyComponents.txt"
    [ -f "$engine_notice" ] || engine_notice=/dev/null
    PINS="$pins" LC_ALL=C awk -v tool="$tool" -v notice="$THIRD_PARTY_TOOL_LIBRARIES" '
        FILENAME == ARGV[1] {
            if ($0 ~ /^License: /) engine[previous] = 1
            previous = $0
            next
        }
        /^=== Text [0-9]+$/ { section = "text"; number = $3; next }
        /^=== / { section = substr($0, 5); if (section == tool) seen = 1; next }
        section == "text" { if ($0 ~ /[^ \t]/) filled[number] = 1; next }
        section != tool { next }
        /^Pinned: / { pinned[substr($0, 9)] = 1 }
        /^Components: / { stated = $2 }
        /^- / { item[++count] = substr($0, 3) }
        function has_text(where,    numbers, total, i) {
            if (sub(/^ThirdPartyComponents\.txt: /, "", where)) return where in engine
            if (!sub(/^text /, "", where)) return 0
            total = split(where, numbers, ", ")
            for (i = 1; i <= total; i++) if (!(numbers[i] in filled)) return 0
            return total > 0
        }
        END {
            if (!seen) {
                print "no library list for a vendored tool: " tool " in " notice
                exit
            }
            total = split(ENVIRON["PINS"], pins, "\n")
            for (i = 1; i <= total; i++) if (pins[i] != "" && !(pins[i] in pinned))
                print "library list of " tool " is not for the vendored pin " pins[i] "; run bun scripts/gen-tool-library-notices.ts"
            if (count == 0) print "library list of " tool " is empty"
            else if (count != stated + 0)
                print "library list of " tool " names " count " components, but states " stated + 0
            for (i = 1; i <= count; i++) {
                split(item[i], field, "; ")
                if (!has_text(field[3]))
                    print "linked library has no license notice: " tool ": " field[1]
            }
        }
    ' "$engine_notice" "$repo_root/$THIRD_PARTY_TOOL_LIBRARIES"
}

# Source check: each vendored tool has a library list for its current pins, and
# each library in it has a license text.
third_party_tool_library_issues() {
    local repo_root="$1" tool baseline pins issues count=0 status=0
    if [ ! -s "$repo_root/$THIRD_PARTY_TOOL_LIBRARIES" ]; then
        echo "tool library notice missing: $THIRD_PARTY_TOOL_LIBRARIES"
        return 1
    fi
    while IFS= read -r tool; do
        [ -n "$tool" ] || continue
        count=$((count + 1))
        baseline="$repo_root/yen-terminal/.$tool-baseline"
        pins="$(grep -E '^(upstream_version|source_commit|source_sha256_arm64)=' "$baseline" || true)"
        if ! grep -Eq '^source_(commit|sha256_arm64)=.' "$baseline"; then
            echo "the vendor baseline of $tool pins no source"
            status=1
        fi
        issues="$(third_party_tool_section_issues "$repo_root" "$tool" "$pins")" || \
            issues="library list of $tool could not be read"
        if [ -n "$issues" ]; then
            printf '%s\n' "$issues"
            status=1
        fi
    done < <(third_party_vendored_tools "$repo_root")
    if [ "$count" -eq 0 ]; then
        echo "tool library check found no vendored tool"
        status=1
    fi
    return "$status"
}

# Prints "name version" for each crate a Rust binary names in its source paths.
third_party_binary_crates() {
    LC_ALL=C grep -aoE '(index\.crates\.io-[0-9a-f]+|/rust/deps)/[A-Za-z0-9_-]+-[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9.+-]*/' "$1" \
        | sed -E 's|/$||; s|.*/||; s/-([0-9]+\.[0-9]+\.[0-9]+.*)$/ \1/' \
        | LC_ALL=C sort -u
}

# Binary check: every crate a tool's binary names is in its list, and the binary
# comes from the listed compiler. Only a Rust binary names its libraries.
third_party_tool_binary_issues() {
    local repo_root="$1" bin_dir="$2" notice="$1/$THIRD_PARTY_TOOL_LIBRARIES"
    local tool section compiler commit crates crate count=0 status=0
    while IFS= read -r tool; do
        [ -n "$tool" ] || continue
        count=$((count + 1))
        if [ ! -s "$bin_dir/$tool" ]; then
            echo "no $tool binary to check against its library list"
            status=1
            continue
        fi
        section="$(awk -v tool="$tool" '/^=== / { on = ($0 == "=== " tool); next } on' "$notice" 2>/dev/null || true)"
        crates="$(third_party_binary_crates "$bin_dir/$tool" || true)"
        compiler="$(sed -n 's/^Compiler: //p' <<< "$section")"
        if [[ "$compiler" == Rust* ]]; then
            if [ -z "$crates" ]; then
                echo "found no crate name in the $tool binary"
                status=1
                continue
            fi
            commit="$(sed -E 's/.*\(([0-9a-f]+)\)$/\1/' <<< "$compiler")"
            if [ "$(LC_ALL=C grep -aoE '/rustc/[0-9a-f]{40}' "$bin_dir/$tool" | sort -u)" != "/rustc/$commit" ]; then
                echo "the $tool binary was not built by the listed compiler $compiler"
                status=1
            fi
        fi
        while IFS= read -r crate; do
            [ -n "$crate" ] || continue
            if ! grep -Fq -- "- $crate; " <<< "$section"; then
                echo "library in the $tool binary is not in its list: $crate"
                status=1
            fi
        done <<< "$crates"
    done < <(third_party_vendored_tools "$repo_root")
    if [ "$count" -eq 0 ]; then
        echo "tool binary check found no vendored tool"
        status=1
    fi
    return "$status"
}
