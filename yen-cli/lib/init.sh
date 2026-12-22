#!/bin/bash
# YEN Command Initialization
# Source this at the top of every command to handle boilerplate:
#   source "${YEN_LIB}/init.sh"
#
# bin/yen sets YEN_LIB and YEN_CMD_DIR before any command runs; commands are
# always invoked via bin/yen, never directly.

set -e

source "${YEN_LIB}/common.sh"
