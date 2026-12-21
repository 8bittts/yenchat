#!/bin/bash
# The zsh and bash integration that YEN.app ships under
# Contents/Resources/yen/shell-integration: the engine's own scripts, unchanged
# except for the brand, and one YEN addendum per shell.
#
# The engine preparation (yen-terminal/prepare-engine.sh) picks the files it
# brands by extension, and these engine files have none it rewrites, so the
# engine build emits them with the upstream names and variable names while its
# Zig sets YEN_* variables. ENGINE_SHELL_BRAND holds the same expressions as
# that script; tests/434-engine-shell-integration-files.test.ts keeps the two
# equal.
#
# Each addendum sits at the path the engine's loader opens (bash: the ENV
# file; zsh: the function its .zshenv autoloads), defines YEN's commands, and
# then loads the engine's script beside it.
#
# Used by scripts/lib/bundle-resource-phases/05-shell-integration.sh, which
# installs from the engine build output
# (yen-terminal/ghostty/zig-out/share/yen/shell-integration), and by
# scripts/05-detect-failures.sh, which checks the built app against it.

ENGINE_SHELL_BRAND=(
    -e 's/GHOSTTY/YEN/g'
    -e 's/Ghostty/YEN/g'
    -e 's/ghostty/yen/g'
    -e 's/com\.mitchellh\.yen/com.yenchat.yen/g'
    -e 's/com\.mitchellh\./com.yenchat./g'
)

# One "<engine file> <bundle file>" per line, relative to shell-integration/.
ENGINE_SHELL_FILES="zsh/.zshenv zsh/.zshenv
zsh/ghostty-integration zsh/engine-integration
bash/ghostty.bash bash/engine.bash"

# The engine file the bundle ships with no change at all.
ENGINE_SHELL_COPIES="bash/bash-preexec.sh"

# One "<repository file under customizations/shell-integration> <bundle file>" per line.
YEN_SHELL_ADDENDA="zsh/yen-integration.zsh zsh/yen-integration
bash/yen-integration.bash bash/yen.bash"

# engine_shell_branded <file>: the file as the engine's output for this brand.
engine_shell_branded() {
    sed "${ENGINE_SHELL_BRAND[@]}" "$1"
}

# install_shell_integration <engine dir> <addenda dir> <bundle dir>
# Writes the engine's files for this brand and the addenda into <bundle dir>,
# and removes the upstream-named copies the app build put there. Prints one
# ERROR line and returns 1 for each missing source.
install_shell_integration() {
    local engine="$1" addenda="$2" bundle="$3" src dst tmp status=0
    while read -r src dst; do
        if [ ! -f "$engine/$src" ]; then
            echo "ERROR: engine shell integration file missing: $engine/$src"
            status=1
            continue
        fi
        mkdir -p "$(dirname "$bundle/$dst")"
        tmp="$(mktemp "$bundle/.engine-shell.XXXXXX")" || return 1
        if ! engine_shell_branded "$engine/$src" > "$tmp"; then
            rm -f "$tmp"
            echo "ERROR: could not brand $engine/$src"
            status=1
            continue
        fi
        chmod 644 "$tmp"
        mv -f "$tmp" "$bundle/$dst"
        [ "$src" != "$dst" ] && rm -f "$bundle/$src"
    done <<< "$ENGINE_SHELL_FILES"
    for src in $ENGINE_SHELL_COPIES; do
        if [ ! -f "$engine/$src" ]; then
            echo "ERROR: engine shell integration file missing: $engine/$src"
            status=1
            continue
        fi
        mkdir -p "$(dirname "$bundle/$src")"
        cp -f "$engine/$src" "$bundle/$src"
        chmod 644 "$bundle/$src"
    done
    while read -r src dst; do
        if [ ! -f "$addenda/$src" ]; then
            echo "ERROR: YEN shell addendum missing: $addenda/$src"
            status=1
            continue
        fi
        mkdir -p "$(dirname "$bundle/$dst")"
        cp -f "$addenda/$src" "$bundle/$dst"
        chmod 755 "$bundle/$dst"
    done <<< "$YEN_SHELL_ADDENDA"
    return "$status"
}

# shell_integration_issues <engine dir> <bundle dir>
# The release check. Prints one line per issue and returns 1 when it printed
# any, or prints "Verified <n> engine shell files" and returns 0. Each engine
# file must equal the engine build's file for this brand, byte for byte; each
# addendum must be executable, define y and browse, and hand over to the
# engine's script; no upstream-named file may remain.
shell_integration_issues() {
    local engine="$1" bundle="$2" src dst tmp issues="" verified=0
    if [ ! -d "$engine" ]; then
        echo "engine shell integration output missing: $engine"
        return 1
    fi
    tmp="$(mktemp "${TMPDIR:-/tmp}/yen-engine-shell.XXXXXX")" || {
        echo "could not create a temporary file"
        return 1
    }
    while read -r src dst; do
        if [ ! -f "$engine/$src" ]; then
            issues+="engine shell integration file missing from the engine build: $src"$'\n'
        elif [ ! -f "$bundle/$dst" ]; then
            issues+="shell integration file missing from the bundle: $dst"$'\n'
        elif ! engine_shell_branded "$engine/$src" > "$tmp" || ! cmp -s "$tmp" "$bundle/$dst"; then
            issues+="shell integration $dst differs from the engine's $src for this brand"$'\n'
        else
            verified=$((verified + 1))
        fi
        [ "$src" != "$dst" ] && [ -e "$bundle/$src" ] && issues+="upstream-named shell integration file still bundled: $src"$'\n'
    done <<< "$ENGINE_SHELL_FILES"
    rm -f "$tmp"
    for src in $ENGINE_SHELL_COPIES; do
        if [ ! -f "$engine/$src" ] || [ ! -f "$bundle/$src" ]; then
            issues+="shell integration file missing: $src"$'\n'
        elif ! cmp -s "$engine/$src" "$bundle/$src"; then
            issues+="shell integration $src differs from the engine's file"$'\n'
        else
            verified=$((verified + 1))
        fi
    done
    local zsh="$bundle/zsh/yen-integration" bash="$bundle/bash/yen.bash" file
    for file in "$zsh" "$bash"; do
        if [ ! -f "$file" ]; then
            issues+="YEN shell addendum missing: ${file#"$bundle"/}"$'\n'
            continue
        fi
        [ -x "$file" ] || issues+="YEN shell addendum not executable: ${file#"$bundle"/}"$'\n'
        grep -q '^function y()' "$file" || issues+="YEN shell addendum defines no y (cd-on-quit): ${file#"$bundle"/}"$'\n'
        grep -q '^function browse()' "$file" || issues+="YEN shell addendum defines no browse: ${file#"$bundle"/}"$'\n'
    done
    [ -f "$zsh" ] && ! grep -q '/engine-integration$' "$zsh" && issues+="zsh addendum does not load engine-integration"$'\n'
    [ -f "$bash" ] && ! grep -q '/engine\.bash"$' "$bash" && issues+="bash addendum does not source engine.bash"$'\n'
    [ -f "$bundle/zsh/engine-integration" ] && ! grep -q '_yen_precmd()' "$bundle/zsh/engine-integration" &&
        issues+="zsh engine integration defines no _yen_precmd"$'\n'
    [ -f "$bundle/bash/engine.bash" ] && ! grep -q '__yen_precmd()' "$bundle/bash/engine.bash" &&
        issues+="bash engine integration defines no __yen_precmd"$'\n'
    [ "$verified" -gt 0 ] || issues+="no engine shell integration file was compared"$'\n'
    if [ -z "$issues" ]; then
        echo "Verified $verified engine shell files"
        return 0
    fi
    printf '%s' "$issues"
    return 1
}
