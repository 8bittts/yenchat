# vim:ft=zsh
#
# YEN's additions to the engine's zsh integration.
#
# The engine's .zshenv autoloads this file as the function yen-integration and
# runs it in an interactive shell, after the user's .zshenv and before .zshrc.
# It defines YEN's commands, sets YEN_VERSION, and then loads the engine's
# integration, engine-integration beside it, the way .zshenv loads this file.
# A .zshrc can also source it when the automatic integration is off.
# Everything here is a zsh builtin: it starts no program until y or browse runs.
# A .zshrc's aliases are on when it sources this file, and the user may have a
# function named rm, so every command names its kind.

_yen_addendum() {
    builtin emulate -L zsh -o no_aliases
    [[ -o interactive ]] || builtin return 0

    # The engine sets TERM_PROGRAM_VERSION to the release's semantic version:
    # M.0.T for release M.TTT, and 0.T.0 for 0.TTT. YEN names releases M.TTT.
    if [[ $TERM_PROGRAM == yen && -n $TERM_PROGRAM_VERSION ]]; then
        builtin local v=$TERM_PROGRAM_VERSION
        builtin local -a part
        if [[ $v == <->.<->.<-> ]]; then
            part=(${(s:.:)v})
            if (( part[1] > 0 && part[2] == 0 )); then
                builtin printf -v v '%d.%03d' $part[1] $part[3]
            elif (( part[1] == 0 && part[3] == 0 )); then
                builtin printf -v v '0.%03d' $part[2]
            fi
        fi
        builtin export TERM_PROGRAM_VERSION=$v YEN_VERSION=$v
    fi

    builtin local engine=${${(%):-%x}:A:h}/engine-integration
    if [[ -r $engine ]]; then
        builtin autoload -Uz -- $engine
        ${engine:t}
        builtin unfunction -- ${engine:t}
    fi
}

# Sets REPLY to the bundled program $1; the bundle keeps them in Resources/bin.
_yen_bundled() {
    builtin emulate -L zsh
    REPLY=
    if [[ -n $YEN_BIN_DIR && -x $YEN_BIN_DIR/$1 ]]; then
        REPLY=$YEN_BIN_DIR/$1
    elif [[ -n $YEN_RESOURCES_DIR && -x ${YEN_RESOURCES_DIR%/*}/bin/$1 ]]; then
        REPLY=${YEN_RESOURCES_DIR%/*}/bin/$1
    else
        builtin print -ru2 -- "$2: YEN's $1 was not found; this works in a YEN pane"
        builtin return 127
    fi
}

# The file browser; on quit the shell changes to the folder it was in.
# YEN types `y` for File > Browse Files.
function y() {
    builtin emulate -L zsh
    builtin setopt localtraps
    builtin local REPLY
    _yen_bundled browse y || builtin return
    builtin local browse_bin=$REPLY tmp
    tmp="$(builtin command mktemp -t "yazi-cwd.XXXXXX")" || builtin return 1
    builtin trap 'builtin command rm -f -- "$tmp"' INT TERM HUP

    "$browse_bin" "$@" --cwd-file="$tmp"
    builtin local y_status=$?

    builtin local cwd
    if cwd="$(<"$tmp")" && [[ -n "$cwd" && "$cwd" != "$PWD" ]]; then
        builtin cd -- "$cwd" || true
    fi
    builtin command rm -f -- "$tmp"
    builtin return $y_status
}

# The file browser, without the change of folder.
function browse() {
    builtin emulate -L zsh
    builtin local REPLY
    _yen_bundled browse browse || builtin return
    "$REPLY" "$@"
}

_yen_addendum
builtin unfunction _yen_addendum
