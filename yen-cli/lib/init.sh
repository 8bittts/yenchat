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

source "${YEN_LIB}/common.sh"
