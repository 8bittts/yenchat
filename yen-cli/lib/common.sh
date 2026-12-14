#!/bin/bash
# YEN Common Utilities
# Shared colors, formatting, and prompts

# Brand color: #ff5100 (RGB: 255, 81, 0)
ORANGE='\033[38;2;255;81;0m'
GREEN='\033[38;2;34;197;94m'
RED='\033[38;2;239;68;68m'
YELLOW='\033[38;2;234;179;8m'
GRAY='\033[38;5;245m'
BOLD='\033[1m'
RESET='\033[0m'

# Print success message
yen_success() {
    printf "${GREEN}%s${RESET}\n" "$1"
}

# Print error message
yen_error() {
    printf "${RED}%s${RESET}\n" "$1" >&2
}

# Print warning message
yen_warn() {
    printf "${YELLOW}%s${RESET}\n" "$1"
}

# Print info message
yen_info() {
    printf "${GRAY}%s${RESET}\n" "$1"
}

# Print brand-colored header
yen_header() {
    printf "\n${ORANGE}${BOLD}%s${RESET}\n\n" "$1"
}

# Prompt for input
yen_prompt() {
    local prompt="$1"
    local var_name="$2"
    printf "${ORANGE}%s${RESET} " "$prompt"
    read -r "$var_name"
}

# Check if command exists
yen_command_exists() {
    command -v "$1" &> /dev/null
}

# The Application Support folder of the app this CLI runs from: the bundle's own
# CFBundleIdentifier, as the app's Bundle.main.bundleIdentifier, so a Debug or
# verify copy keeps its own files. Outside a bundle (a checkout) it is
# com.yenchat.yen, the app's own default.
yen_app_support_dir() {
    local plist="${YEN_LIB}/../../Info.plist"
    local id=""

    if [[ -f "${plist}" ]]; then
        id=$(/usr/bin/plutil -extract CFBundleIdentifier raw -expect string -o - "${plist}" 2>/dev/null || true)
    fi
    # Only a plain identifier names a folder; the engine's usableBundleId
    # applies the same rule, so both name the same folder.
    if [[ ! "${id}" =~ ^[A-Za-z0-9.-]+$ || "${id}" == "." || "${id}" == ".." ]]; then
        id="com.yenchat.yen"
    fi
    printf '%s\n' "${HOME}/Library/Application Support/${id}"
}

# The physical path of an executable file: its folder resolved, its name kept.
canonical_executable_path() {
    local path="$1"
    local dir
    local base

    [[ -x "${path}" ]] || return 1
    dir=$(cd "$(dirname "${path}")" 2>/dev/null && pwd -P) || return 1
    base=$(basename "${path}")
    printf "%s/%s\n" "${dir}" "${base}"
}

# The physical path of the Resources folder this CLI runs from.
resource_root() {
    local root=""
    local lib_dir=""

    if [[ -n "${YEN_RESOURCES:-}" ]]; then
        root="${YEN_RESOURCES}"
    elif [[ -n "${YEN_LIB:-}" ]]; then
        root="${YEN_LIB%/lib}"
    else
        lib_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd -P) || return 1
        root=$(cd "${lib_dir}/.." 2>/dev/null && pwd -P) || return 1
    fi

    cd "${root}" 2>/dev/null && pwd -P
}

# The executable of the app this CLI belongs to. The bundle it runs from names
# its own executable, whatever the bundle is called, so a renamed or
# duplicated install names itself; a development checkout names its zig-out
# build. Status 1: no app to name. Status 2: the CLI is inside a bundle that
# cannot name its executable.
yen_own_executable_path() {
    local root=""
    local app_path=""
    local candidate=""
    local repo_root=""
    local executable=""

    root=$(resource_root) || return 1
    case "${root}" in
        *.app/Contents/Resources)
            app_path="${root%/Contents/Resources}"
            executable=$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "${app_path}/Contents/Info.plist" 2>/dev/null) || return 2
            [[ -n "${executable}" && "${executable}" != */* ]] || return 2
            candidate="${app_path}/Contents/MacOS/${executable}"
            canonical_executable_path "${candidate}" && return 0
            return 2
            ;;
    esac

    if [[ "$(basename "${root}")" == "yen-cli" ]]; then
        repo_root=$(cd "${root}/.." 2>/dev/null && pwd -P) || return 1
        candidate="${repo_root}/yen-terminal/ghostty/zig-out/YEN.app/Contents/MacOS/yen"
        canonical_executable_path "${candidate}" && return 0
    fi

    return 1
}

# The pid of each of this user's app processes whose executable is `$1`, one
# per line. `ps -o comm` holds the path a process was started by, which can
# pass through a symlink, so each process with the target's file name is
# compared by its physical path, and so is the target. A CLI action of the
# same executable (`yen +list-themes`, a first argument that starts with "+")
# is not the app: it has no SIGUSR2 handler, so the signal would end it.
# `ps -o args` is one string and the path can hold spaces, so the known path
# is stripped from its front rather than split on spaces.
yen_executable_pids() {
    local want=""
    local pid=""
    local path=""
    local found=""
    local args=""
    local rest=""

    want=$(canonical_executable_path "$1") || return 0
    while read -r pid path; do
        [[ "${path##*/}" == "${want##*/}" ]] || continue
        found=$(canonical_executable_path "${path}") || continue
        [[ "${found}" == "${want}" ]] || continue
        args=$(ps -p "${pid}" -o args= 2>/dev/null) || args=""
        rest="${args#"${path}"}"
        if [[ "${rest}" != "${args}" && "${rest}" == " +"* ]]; then
            continue
        fi
        printf '%s\n' "${pid}"
    done < <(ps -xo pid=,comm= 2>/dev/null)
    return 0
}
