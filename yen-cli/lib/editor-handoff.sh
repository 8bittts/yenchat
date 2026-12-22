# shellcheck shell=bash
# Source-time editor handoff planner for the file browser's edit wrapper
# (yen-terminal/customizations/bin/yen-yazi-edit).
# Bash 3.2 builtins only: on a Mac without the developer tools,
# /usr/bin/python3 and the other developer commands open an install dialog
# instead of running.

# The words of the editor command, and after editor_handoff_add_target the
# command that opens the target.
declare -a EDITOR_HANDOFF_ARGV=()
EDITOR_HANDOFF_NOTE=""

# Splits an editor command into words by the POSIX shell quoting rules, without
# expansion: single quotes are literal, a backslash in double quotes escapes
# only `"` and `\`, and an unquoted backslash escapes any character. Fails on an
# unclosed quote, a trailing backslash or an empty command.
editor_handoff_split_command() {
    local text="$1"
    local LC_ALL=C
    local length=${#text}
    local index=0 char="" token="" quote="" in_word=0

    EDITOR_HANDOFF_ARGV=()

    while [ "$index" -lt "$length" ]; do
        char="${text:index:1}"
        index=$((index + 1))
        if [ "$quote" = "'" ]; then
            if [ "$char" = "'" ]; then quote=""; else token+="$char"; fi
        elif [ "$quote" = '"' ]; then
            if [ "$char" = '"' ]; then
                quote=""
            elif [ "$char" = '\' ]; then
                [ "$index" -lt "$length" ] || return 1
                char="${text:index:1}"
                index=$((index + 1))
                case "$char" in
                    '"' | '\') token+="$char" ;;
                    *) token+="\\$char" ;;
                esac
            else
                token+="$char"
            fi
        else
            case "$char" in
                ' ' | $'\t' | $'\n' | $'\r')
                    if [ "$in_word" -eq 1 ]; then
                        EDITOR_HANDOFF_ARGV+=("$token")
                        token=""
                        in_word=0
                    fi
                    ;;
                "'" | '"')
                    quote="$char"
                    in_word=1
                    ;;
                '\')
                    [ "$index" -lt "$length" ] || return 1
                    token+="${text:index:1}"
                    index=$((index + 1))
                    in_word=1
                    ;;
                *)
                    token+="$char"
                    in_word=1
                    ;;
            esac
        fi
    done

    [ -z "$quote" ] || return 1
    if [ "$in_word" -eq 1 ]; then
        EDITOR_HANDOFF_ARGV+=("$token")
    fi
    [ "${#EDITOR_HANDOFF_ARGV[@]}" -gt 0 ]
}

# Completes the split command so that it opens $1, which must exist.
editor_handoff_add_target() {
    local target="$1" name="${EDITOR_HANDOFF_ARGV[0]##*/}" index

    case "$target" in
        /*) ;;
        *) target="${PWD}/${target}" ;;
    esac
    if [ -z "$1" ] || [ ! -e "$target" ]; then
        EDITOR_HANDOFF_NOTE="Invalid editor target: $1"
        return 1
    fi

    if [ "$name" = "nvr" ] && [ -z "${NVIM:-}" ] && [ -z "${NVIM_LISTEN_ADDRESS:-}" ]; then
        if ! command -v nvim >/dev/null 2>&1; then
            EDITOR_HANDOFF_NOTE="nvr is configured but no running Neovim server was detected, and nvim is unavailable."
            return 1
        fi
        EDITOR_HANDOFF_ARGV[0]="nvim"
        name="nvim"
    fi

    shopt -s nocasematch
    # `open -a <application>` takes the arguments of that application.
    if [[ "$name" == "open" ]]; then
        for ((index = 1; index + 1 < ${#EDITOR_HANDOFF_ARGV[@]}; index++)); do
            if [ "${EDITOR_HANDOFF_ARGV[index]}" = "-a" ]; then
                name="${EDITOR_HANDOFF_ARGV[index + 1]}"
                break
            fi
        done
    fi
    case "$name" in
        # These take no end-of-options marker.
        code | code-insiders | cursor | windsurf | codium | vscode | "visual studio code"* | vscodium* | zed | zeditor | "zed "* | hx | helix)
            EDITOR_HANDOFF_ARGV+=("$target")
            ;;
        xed | xcode | "xcode "*) EDITOR_HANDOFF_ARGV=("xed" "$target") ;;
        *) EDITOR_HANDOFF_ARGV+=("--" "$target") ;;
    esac
    shopt -u nocasematch

    if ! command -v "${EDITOR_HANDOFF_ARGV[0]}" >/dev/null 2>&1; then
        EDITOR_HANDOFF_NOTE="Configured editor launcher is unavailable: ${EDITOR_HANDOFF_ARGV[0]}"
        return 1
    fi
}
