#!/bin/bash
# The timing receipt of build-release.sh and finalize-build.sh, one line for the
# whole run, also when a phase fails:
#   TIMING|build-release|01-preflight=4s 02-prepare=2s ... total=612s
# The phases are sourced and may exit, so an exit trap calls phase_timing_print,
# which closes the phase that ran. A second call prints nothing.
#
# Usage:  source scripts/lib/phase-timing.sh   # the total starts here
#         phase_timing_open <phase>
#         phase_timing_print <workflow>

PHASE_TIMING_RECEIPT=""
PHASE_TIMING_CURRENT=""
PHASE_TIMING_STARTED=0
PHASE_TIMING_RUN_STARTED=$(date +%s)

phase_timing_open() {
    phase_timing_close
    PHASE_TIMING_CURRENT="$1"
    PHASE_TIMING_STARTED=$(date +%s)
}

phase_timing_close() {
    [ -n "$PHASE_TIMING_CURRENT" ] || return 0
    PHASE_TIMING_RECEIPT="${PHASE_TIMING_RECEIPT}${PHASE_TIMING_CURRENT}=$(( $(date +%s) - PHASE_TIMING_STARTED ))s "
    PHASE_TIMING_CURRENT=""
}

phase_timing_print() {
    phase_timing_close
    [ -n "$PHASE_TIMING_RECEIPT" ] || return 0
    echo "TIMING|$1|${PHASE_TIMING_RECEIPT}total=$(( $(date +%s) - PHASE_TIMING_RUN_STARTED ))s"
    PHASE_TIMING_RECEIPT=""
}
