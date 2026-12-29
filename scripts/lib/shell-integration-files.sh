#!/bin/bash
# The shell integration that YEN.app ships under
# Contents/Resources/yen/shell-integration: the terminal library's scripts from
# yen-app/share, as they are, and one YEN addendum each for zsh and bash.
#
# Each addendum sits at the path the library's loader opens (bash: the ENV
# file; zsh: the function its .zshenv autoloads), defines YEN's commands, and
# then loads the library's script beside it.
#
# Used by scripts/lib/bundle-resource-phases/05-shell-integration.sh, which
# installs the addenda, and by scripts/05-detect-failures.sh, which checks the
# built app.

# The library's files, relative to shell-integration/.
SHELL_FILES="bash/bash-preexec.sh
bash/engine.bash
elvish/lib/yen-integration.elv
fish/vendor_conf.d/yen-shell-integration.fish
nushell/vendor/autoload/yen.nu
zsh/.zshenv
zsh/engine-integration"

# One "<repository file under customizations/shell-integration> <bundle file>" per line.
YEN_SHELL_ADDENDA="zsh/yen-integration.zsh zsh/yen-integration
bash/yen-integration.bash bash/yen.bash"

# install_shell_addenda <addenda dir> <bundle dir>
# Prints one ERROR line and returns 1 for each missing source.
install_shell_addenda() {
    local addenda="$1" bundle="$2" src dst status=0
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

# shell_integration_issues <share dir> <bundle dir>
# The release check. Prints one line per issue and returns 1 when it printed
# any, or prints "Verified <n> shell files" and returns 0. Each file of
# SHELL_FILES must be in the bundle as the share folder has it, byte for byte,
# and nothing else may be there; each addendum must be executable, define y and
# browse, and hand over to the library's script.
shell_integration_issues() {
    local share="$1" bundle="$2" src issues="" verified=0
    if [ ! -d "$share" ]; then
        echo "shell integration folder missing: $share"
        return 1
    fi
    while IFS= read -r src; do
        if [ ! -f "$share/$src" ]; then
            issues+="shell integration file missing from its source: $src"$'\n'
        elif [ ! -f "$bundle/$src" ]; then
            issues+="shell integration file missing from the bundle: $src"$'\n'
        elif ! cmp -s "$share/$src" "$bundle/$src"; then
            issues+="shell integration $src differs from its source"$'\n'
        else
            verified=$((verified + 1))
        fi
    done <<< "$SHELL_FILES"
    while IFS= read -r src; do
        [ -n "$src" ] && ! grep -Fxq -- "$src" <<< "$SHELL_FILES"$'\n'"$(sed 's/.* //' <<< "$YEN_SHELL_ADDENDA")" &&
            issues+="unexpected shell integration file bundled: $src"$'\n'
    done <<< "$(cd "$bundle" 2>/dev/null && find . ! -type d | sed 's|^\./||' | LC_ALL=C sort)"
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
    if [ -z "$issues" ]; then
        echo "Verified $verified shell files"
        return 0
    fi
    printf '%s' "$issues"
    return 1
}
