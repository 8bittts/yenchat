#!/bin/bash
# Replay the overlay pipeline on a pristine engine tree and record which
# top-level command changed which file (`_docs/16-rebuild.md` -> Source
# inventory). Called by scripts/rebuild/05-source-inventory.ts; never run it
# on the real yen-terminal/ghostty mirror.
#
# Usage: trace-overlays.sh <replica-repo-root> <trace-file>
#
# The replica is a scratch copy of the tracked yen-terminal/ and scripts/
# trees whose yen-terminal/ghostty is a freshly extracted, digest-verified
# upstream archive. The script runs the vendor step that strips upstream agent
# files (copied out of scripts/10-update-ghostty.sh, not retyped), then
# sources the real yen-terminal/apply-overlays.sh with a DEBUG trap.
#
# With functrace the DEBUG trap fires inside helpers and sourced files too;
# the handler walks the call stack to the line in apply-overlays.sh or a phase
# file that is running, so a patch-plan call or a helper call is one step and
# its file changes are attributed to that line.
# trace-snapshot.py reports a file only when its bytes or link target changed.
#
# Trace lines, tab-separated:
#   STEP <n> <source> <line> <command>
#   ADD|DEL|MOD <n> <path> <old sha256 or -> <new sha256 or ->
#   END <steps>

set -euo pipefail

REPLICA="$1"
TRACE="$2"
GHOSTTY="$REPLICA/yen-terminal/ghostty"
SNAPSHOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/trace-snapshot.py"
STATE="$(mktemp -d "${TMPDIR:-/tmp}/yen-trace.XXXXXX")"

if [ ! -f "$REPLICA/yen-terminal/apply-overlays.sh" ] || [ ! -d "$GHOSTTY" ]; then
    echo "ERROR: replica is missing apply-overlays.sh or ghostty/" >&2
    exit 1
fi

: > "$TRACE"
yen_trace_n=0
yen_trace_prev_source="setup"
yen_trace_prev_line=0
yen_trace_prev_cmd="extract"

yen_trace_flush() {
    local cmd="${yen_trace_prev_cmd//$'\t'/ }"
    cmd="${cmd//$'\n'/ }"
    printf 'STEP\t%s\t%s\t%s\t%s\n' "$yen_trace_n" "$yen_trace_prev_source" "$yen_trace_prev_line" "$cmd" >> "$TRACE"
    python3 -I "$SNAPSHOT" "$GHOSTTY" "$STATE/state.json" "$yen_trace_n" "$TRACE"
}

# Trap handler. With functrace the trap also fires inside helpers and sourced
# files, so walk the call stack to the frame that sits in apply-overlays.sh or
# a phase file: that line is the step. A new step starts only when that call
# site changes, and subshells (command substitutions, pipelines) are ignored.
yen_trace_step() {
    [ "$BASH_SUBSHELL" -eq 0 ] || return 0
    local i=1 depth=${#BASH_SOURCE[@]} src="" line=""
    while [ "$i" -lt "$depth" ]; do
        case "${BASH_SOURCE[$i]}" in
            "$REPLICA/yen-terminal/apply-overlays.sh" | "$REPLICA"/scripts/lib/overlay-phases/*)
                src="${BASH_SOURCE[$i]#"$REPLICA"/}"
                if [ "$i" -eq 1 ]; then line="$1"; else line="${BASH_LINENO[$((i - 1))]}"; fi
                break
                ;;
        esac
        i=$((i + 1))
    done
    if [ -z "$src" ]; then
        src="scripts/10-update-ghostty.sh#neutralize_vendored_agent_files"
        line=0
    fi
    if [ "$src" = "$yen_trace_prev_source" ] && [ "$line" = "$yen_trace_prev_line" ]; then
        return 0
    fi
    yen_trace_flush
    yen_trace_n=$((yen_trace_n + 1))
    yen_trace_prev_source="$src"
    yen_trace_prev_line="$line"
    yen_trace_prev_cmd="$2"
}

python3 -I "$SNAPSHOT" --init "$GHOSTTY" "$STATE/state.json"

# The upstream-agent-file step of scripts/10-update-ghostty.sh, taken from
# the replica's own copy so the replay runs the tracked code. The evaluated
# function reads YEN_TERMINAL.
export YEN_TERMINAL="$REPLICA/yen-terminal"
UPDATE_SCRIPT="$REPLICA/scripts/10-update-ghostty.sh"
for fn in write_atomic_text_file neutralize_vendored_agent_files; do
    body="$(/usr/bin/sed -n "/^$fn() {/,/^}/p" "$UPDATE_SCRIPT")"
    if [ -z "$body" ]; then
        echo "ERROR: $fn not found in scripts/10-update-ghostty.sh" >&2
        exit 1
    fi
    eval "$body"
done

set -o functrace
trap 'yen_trace_step "$LINENO" "$BASH_COMMAND"' DEBUG
neutralize_vendored_agent_files
# shellcheck source=/dev/null
source "$REPLICA/yen-terminal/apply-overlays.sh"
trap - DEBUG
set +o functrace

# The release build stamps the version into the generated project before it
# builds (scripts/02-sync-versions.sh); replay it as one step from the
# replica's public/stable/version.json.
yen_trace_flush
yen_trace_n=$((yen_trace_n + 1))
yen_trace_prev_source="scripts/02-sync-versions.sh"
yen_trace_prev_line=0
yen_trace_prev_cmd="bash scripts/02-sync-versions.sh"
(cd "$REPLICA" && /bin/bash scripts/02-sync-versions.sh) >&2
yen_trace_flush
printf 'END\t%s\n' "$yen_trace_n" >> "$TRACE"
rm -r "$STATE"
