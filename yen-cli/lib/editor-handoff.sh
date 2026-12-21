# shellcheck shell=bash
# Source-time editor handoff planner for the file browser's edit wrapper
# (yen-terminal/customizations/bin/yen-yazi-edit).
# Bash 3.2 builtins and base-system tools only: on a Mac without the developer
# tools, /usr/bin/python3 and the other developer commands open an install
# dialog instead of running.

declare -a EDITOR_HANDOFF_EDITOR_ARGV=()
declare -a EDITOR_HANDOFF_COMMAND_ARGV=()
declare -a EDITOR_HANDOFF_SPLIT_ARGV=()

EDITOR_HANDOFF_EDITOR_NAME=""
EDITOR_HANDOFF_EDITOR_APP_NAME=""
EDITOR_HANDOFF_ABSOLUTE_PATH=""
EDITOR_HANDOFF_NOTE=""

editor_handoff_reset_state() {
    EDITOR_HANDOFF_EDITOR_ARGV=()
    EDITOR_HANDOFF_COMMAND_ARGV=()
    EDITOR_HANDOFF_EDITOR_NAME=""
    EDITOR_HANDOFF_EDITOR_APP_NAME=""
    EDITOR_HANDOFF_ABSOLUTE_PATH=""
    EDITOR_HANDOFF_NOTE=""
}

# Splits an editor command into words by the POSIX shell quoting rules, without
# expansion: single quotes are literal, a backslash in double quotes escapes
# only `"` and `\`, and an unquoted backslash escapes any character. Fails on an
# unclosed quote, a trailing backslash or an empty command.
editor_handoff_split_command() {
    local text="$1"
    local LC_ALL=C
    local length=${#text}
    local index=0 char="" token="" quote="" in_word=0

    EDITOR_HANDOFF_SPLIT_ARGV=()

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
                        EDITOR_HANDOFF_SPLIT_ARGV+=("$token")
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
        EDITOR_HANDOFF_SPLIT_ARGV+=("$token")
    fi
    [ "${#EDITOR_HANDOFF_SPLIT_ARGV[@]}" -gt 0 ]
}

editor_handoff_parse_editor_argv() {
    local editor_cmd="$1"

    if ! editor_handoff_split_command "${editor_cmd}"; then
        EDITOR_HANDOFF_NOTE="Unable to parse editor command: ${editor_cmd}"
        return 1
    fi

    EDITOR_HANDOFF_EDITOR_ARGV=("${EDITOR_HANDOFF_SPLIT_ARGV[@]}")
    EDITOR_HANDOFF_EDITOR_NAME="${EDITOR_HANDOFF_EDITOR_ARGV[0]##*/}"
    EDITOR_HANDOFF_EDITOR_APP_NAME=$(editor_handoff_open_application_name "${EDITOR_HANDOFF_EDITOR_ARGV[@]}" || true)
    return 0
}

editor_handoff_family_for_command() {
    local lower_name=""

    lower_name=$(printf "%s" "$1" | tr '[:upper:]' '[:lower:]')
    case "${lower_name}" in
        code|code-insiders|cursor|windsurf|codium|vscode|visual\ studio\ code*|vscodium*)
            printf "code-family\n"
            ;;
        zed|zeditor|zed\ *)
            printf "zed\n"
            ;;
        xed|xcode|xcode\ *)
            printf "xcode\n"
            ;;
        hx|helix)
            printf "helix\n"
            ;;
        nvim|nvr|vim|vi)
            printf "vim-family\n"
            ;;
        micro)
            printf "micro\n"
            ;;
        *)
            printf "plain\n"
            ;;
    esac
}

# Prints the application name of an `open ... -a <name>` editor command.
editor_handoff_open_application_name() {
    local lower_name=""

    [ "$#" -gt 0 ] || return 1
    lower_name=$(printf "%s" "${1##*/}" | tr '[:upper:]' '[:lower:]')
    [ "${lower_name}" = "open" ] || return 1
    shift
    while [ "$#" -gt 0 ]; do
        if [ "$1" = "-a" ]; then
            [ "$#" -ge 2 ] || return 1
            printf "%s\n" "$2"
            return 0
        fi
        shift
    done
    return 1
}

# Sets EDITOR_HANDOFF_ABSOLUTE_PATH to the absolute path $1 with empty, `.`
# and `..` parts removed, without reading the file system.
editor_handoff_normalize_path() {
    local rest="$1" part="" result="" lead="/"
    local -a parts=()

    case "$rest" in
        ///*) ;;
        //*) lead="//" ;;
    esac
    while [ -n "$rest" ]; do
        case "$rest" in
            */*)
                part="${rest%%/*}"
                rest="${rest#*/}"
                ;;
            *)
                part="$rest"
                rest=""
                ;;
        esac
        case "$part" in
            '' | .) ;;
            ..)
                if [ "${#parts[@]}" -gt 0 ]; then
                    unset "parts[$((${#parts[@]} - 1))]"
                fi
                ;;
            *) parts+=("$part") ;;
        esac
    done

    result="$lead"
    if [ "${#parts[@]}" -gt 0 ]; then
        for part in "${parts[@]}"; do
            if [ "$result" = "$lead" ]; then result+="$part"; else result+="/$part"; fi
        done
    fi
    EDITOR_HANDOFF_ABSOLUTE_PATH="$result"
}

# Resolves the target $1 against the working folder, then the anchor folder $2,
# and requires it to exist.
editor_handoff_parse_target() {
    local raw_target="$1"
    local anchor_root="${2:-$PWD}"
    local candidate=""

    [ -n "${raw_target}" ] || return 1
    case "${raw_target}" in
        /*) candidate="${raw_target}" ;;
        *)
            candidate="${PWD}/${raw_target}"
            if [ ! -e "${candidate}" ]; then
                candidate="${anchor_root}/${raw_target}"
            fi
            ;;
    esac
    editor_handoff_normalize_path "${candidate}"
    if [ ! -e "${EDITOR_HANDOFF_ABSOLUTE_PATH}" ]; then
        EDITOR_HANDOFF_ABSOLUTE_PATH=""
        EDITOR_HANDOFF_NOTE="Invalid editor target: ${raw_target}"
        return 1
    fi
    return 0
}

editor_handoff_has_running_neovim_server() {
    [ -n "${NVIM:-}" ] || [ -n "${NVIM_LISTEN_ADDRESS:-}" ]
}

editor_handoff_build_plan() {
    local raw_target="$1"
    local anchor_root="$2"
    local editor_override="$3"
    local family=""
    local path=""
    local -a plan=()

    editor_handoff_reset_state
    editor_handoff_parse_target "${raw_target}" "${anchor_root}" || return 1
    editor_handoff_parse_editor_argv "${editor_override}" || return 1

    if [ "${EDITOR_HANDOFF_EDITOR_NAME}" = "nvr" ] && ! editor_handoff_has_running_neovim_server; then
        if command -v nvim >/dev/null 2>&1; then
            EDITOR_HANDOFF_EDITOR_ARGV[0]="nvim"
            EDITOR_HANDOFF_EDITOR_NAME="nvim"
        else
            EDITOR_HANDOFF_NOTE="nvr is configured but no running Neovim server was detected, and nvim is unavailable."
            return 1
        fi
    fi

    family=$(editor_handoff_family_for_command "${EDITOR_HANDOFF_EDITOR_APP_NAME:-${EDITOR_HANDOFF_EDITOR_NAME}}")
    path="${EDITOR_HANDOFF_ABSOLUTE_PATH}"
    plan=("${EDITOR_HANDOFF_EDITOR_ARGV[@]}")

    case "${family}" in
        code-family | zed | helix) plan+=("${path}") ;;
        xcode) plan=("xed" "${path}") ;;
        micro) plan+=("-ruler" "false" "-softwrap" "true" "-wordwrap" "true" "--" "${path}") ;;
        *) plan+=("--" "${path}") ;;
    esac

    EDITOR_HANDOFF_COMMAND_ARGV=("${plan[@]}")
    if ! command -v "${EDITOR_HANDOFF_COMMAND_ARGV[0]}" >/dev/null 2>&1; then
        EDITOR_HANDOFF_NOTE="Configured editor launcher is unavailable: ${EDITOR_HANDOFF_COMMAND_ARGV[0]}"
        return 1
    fi
    return 0
}
