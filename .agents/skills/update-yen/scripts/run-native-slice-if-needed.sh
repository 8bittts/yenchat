#!/bin/bash
# run-native-slice-if-needed.sh — run the native xcodebuild slice exactly once
# per release: /update-yen Step 6a (VF-04).
#
# Forces the slice after the build ONLY when Step 4's pre-build component gate
# did not run it. Step 4 tees the component gate output to
# update-yen-components.out, because eval-phase.sh deletes a passing check's
# own log; this script reads that receipt. A Ghostty vendor bump removes
# YENKit.xcframework, so Step 4 records SKIP there and the build is the first
# point at which the slice can run at all. The forced run is slice-only: Step 4
# already ran the other component units on the same sources.
#
# Usage: run-native-slice-if-needed.sh   (takes no arguments)
# Bash 3.2 compatible.

set -euo pipefail

# Resolve this script's own directory PHYSICALLY before walking up; the skill
# dirs are symlinked into ~/.claude and ~/.codex (see verify-agent-work.sh).
SCRIPT_DIR="$(cd -P "$(dirname "$0")" && pwd -P)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/../../../.." && pwd -P)"

if [ "$#" -ne 0 ]; then
    echo "Usage: run-native-slice-if-needed.sh (takes no arguments)" >&2
    exit 2
fi

LABEL="native-slice-6a"
STEP4_OUT="$REPO_ROOT/tmp/skill-telemetry/update-yen-components.out"
RUN_ID_FILE="$REPO_ROOT/tmp/skill-telemetry/update-yen-eval-run.id"
RAN_PATTERN='^RAN\|xcode-regression\|suites=[0-9]+ executed=[1-9][0-9]*$'

# Step 4 counts only when its receipt is from THIS run, passed, and shows the
# slice executing at least one test. Every other state forces the slice.
step4_ran=""
if [ -f "$STEP4_OUT" ] && [ -f "$RUN_ID_FILE" ] && [ "$STEP4_OUT" -nt "$RUN_ID_FILE" ] &&
    grep -Eq 'RECEIPT gate=03-verify-components .*result=PASS' "$STEP4_OUT"; then
    step4_ran="$(grep -E "$RAN_PATTERN" "$STEP4_OUT" | tail -n 1 || true)"
fi

if [ -n "$step4_ran" ]; then
    echo "SKIP|${LABEL}|Step 4 already ran it: $step4_ran"
    exit 0
fi

if [ ! -f "$STEP4_OUT" ]; then
    reason="no saved Step 4 output at $STEP4_OUT"
elif [ ! -f "$RUN_ID_FILE" ] || [ ! "$STEP4_OUT" -nt "$RUN_ID_FILE" ]; then
    reason="saved Step 4 output predates this run"
elif ! grep -Eq 'RECEIPT gate=03-verify-components .*result=PASS' "$STEP4_OUT"; then
    reason="saved Step 4 output has no passing RECEIPT"
else
    reason="$(grep -E '^SKIP\|xcode-regression\|' "$STEP4_OUT" | tail -n 1 || true)"
    reason="${reason:-no RAN|xcode-regression line in Step 4 output}"
fi
echo "RAN|${LABEL}|forcing the slice: $reason"
YEN_COMPONENT_XCODE_REGRESSION_MODE=always bash "$REPO_ROOT/scripts/03-verify-components.sh" --native-slice-only
