# YEN's additions to the engine's bash integration.
#
# The engine starts bash in POSIX mode with ENV naming this file (the bundle's
# bash/yen.bash). It defines YEN's commands, sets YEN_VERSION, and then sources
# the engine's script, engine.bash beside it, which leaves POSIX mode and reads
# the user's startup files, so a user's own y or browse wins.
# A .bashrc can also source it when the automatic integration is off.
# Everything here is a bash builtin: it starts no program until y or browse runs.
# A .bashrc's aliases and `set -u` can be on when it sources this file, and the
# user may have a function named rm, so every command names its kind and an
# unset variable has a default.

if [[ "$-" != *i* ]]; then builtin return; fi

# Sets REPLY to the bundled program $1; the bundle keeps them in Resources/bin.
_yen_bundled() {
    REPLY=
    if [[ -n "${YEN_BIN_DIR-}" && -x "$YEN_BIN_DIR/$1" ]]; then
        REPLY="$YEN_BIN_DIR/$1"
    elif [[ -n "${YEN_RESOURCES_DIR-}" && -x "${YEN_RESOURCES_DIR%/*}/bin/$1" ]]; then
        REPLY="${YEN_RESOURCES_DIR%/*}/bin/$1"
    else
        builtin printf '%s\n' "$2: YEN's $1 was not found; this works in a YEN pane" >&2
        builtin return 127
    fi
}

# The file browser; on quit the shell changes to the folder it was in.
# YEN types `y` for File > Browse Files.
function y() {
    builtin local REPLY
    _yen_bundled browse y || builtin return
    builtin local browse_bin="$REPLY" tmp
    tmp="$(builtin command mktemp -t "yazi-cwd.XXXXXX")" || builtin return 1
    builtin local _old_traps
    _old_traps=$(builtin trap -p EXIT INT TERM HUP 2>/dev/null)
    builtin trap 'builtin command rm -f -- "$tmp"' EXIT INT TERM HUP

    "$browse_bin" "$@" --cwd-file="$tmp"
    builtin local y_status=$?

    builtin local cwd
    if cwd="$(<"$tmp")" && [[ -n "$cwd" && "$cwd" != "$PWD" ]]; then
        builtin cd -- "$cwd" || true
    fi
    builtin command rm -f -- "$tmp"
    builtin trap - EXIT INT TERM HUP
    builtin eval "$_old_traps"
    builtin return "$y_status"
}

# The file browser, without the change of folder.
function browse() {
    builtin local REPLY
    _yen_bundled browse browse || builtin return
    "$REPLY" "$@"
}

# The engine sets TERM_PROGRAM_VERSION to the release's semantic version:
# M.0.T for release M.TTT, and 0.T.0 for 0.TTT. YEN names releases M.TTT.
if [[ "${TERM_PROGRAM-}" == yen && -n "${TERM_PROGRAM_VERSION-}" ]]; then
    _yen_version="$TERM_PROGRAM_VERSION"
    if [[ "$_yen_version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
        if (( 10#${BASH_REMATCH[1]} > 0 && 10#${BASH_REMATCH[2]} == 0 )); then
            builtin printf -v _yen_version '%d.%03d' "$((10#${BASH_REMATCH[1]}))" "$((10#${BASH_REMATCH[3]}))"
        elif (( 10#${BASH_REMATCH[1]} == 0 && 10#${BASH_REMATCH[3]} == 0 )); then
            builtin printf -v _yen_version '0.%03d' "$((10#${BASH_REMATCH[2]}))"
        fi
    fi
    builtin export TERM_PROGRAM_VERSION="$_yen_version" YEN_VERSION="$_yen_version"
    builtin unset _yen_version
fi

_yen_engine="${BASH_SOURCE[0]%/*}"
[[ "$_yen_engine" == "${BASH_SOURCE[0]}" ]] && _yen_engine=.
_yen_engine="$_yen_engine/engine.bash"
if [[ -r "$_yen_engine" ]]; then
    builtin source "$_yen_engine"
fi
builtin unset _yen_engine
