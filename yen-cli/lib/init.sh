#!/bin/bash
# YEN Command Initialization
# Source this at the top of every command to handle boilerplate:
#   - set -e (exit on error)
#   - Common utilities sourcing
#
# Usage:
#   #!/bin/bash
#   source "${YEN_LIB}/init.sh"
#
# bin/yen sets YEN_LIB and YEN_CMD_DIR before any command runs; commands are
# always invoked via bin/yen, never directly.

set -e

if [[ -z "$YEN_LIB" ]]; then
    echo "Error: YEN_LIB not set. Commands must be invoked via 'yen' command." >&2
    exit 1
fi

# Use YEN_LIB as canonical base path
export YEN_LIB_DIR="$YEN_LIB"

# Ensure derived paths are set (should already be set by bin/yen, but ensure for safety)
export YEN_CMD_DIR="${YEN_CMD_DIR:-${YEN_LIB_DIR}/../commands}"

# For backward compatibility with existing code that uses LIB_DIR
export LIB_DIR="${LIB_DIR:-$YEN_LIB_DIR}"

# =============================================================================
# COMMON UTILITIES
# =============================================================================
# Always source common.sh - it's small and used by everything

source "${YEN_LIB_DIR}/common.sh"

# =============================================================================
# HELP GENERATION
# =============================================================================

yen_help() {
    local cmd="$1"

    # Search for command in nested directory structure
    local cmd_path
    cmd_path=$(find "${YEN_CMD_DIR}" -name "${cmd}" -type f 2>/dev/null | head -1)

    if [[ -n "$cmd_path" && -x "$cmd_path" ]]; then
        "$cmd_path" --help 2>/dev/null || echo "Run: yen $cmd --help"
    else
        echo "Unknown command: $cmd"
        echo "Run: yen help"
    fi
}
