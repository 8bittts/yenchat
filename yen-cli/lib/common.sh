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
