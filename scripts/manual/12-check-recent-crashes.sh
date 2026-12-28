#!/bin/bash
# Check recent crash reports for currently shipped YEN runtime binaries before shipping.
#
# Two sources: macOS `.ips` reports in DiagnosticReports, and the `.yencrash`
# files in ~/.local/state/yen/crash of a YEN that links the engine. That engine's
# reporter takes an abort inside a framework (an AttributeGraph precondition, for
# one) before macOS sees it, so a scan of `.ips` alone passes over it; without the
# engine, macOS reports each crash. A `.yencrash` counts only when its main
# executable is the installed /Applications/YEN.app; test hosts and Debug builds
# write the same directory and are not shipped binaries. A folder or a report that
# cannot be read, or a cut `.yencrash`, fails the check, also with --allow.
#
# zmx session daemons crash as zmx*.ips: the installed app's bin/zmx and the
# byte copies of it each session runs (<session dir>/bin/zmx-<digest>). Their
# paths are redacted in the report, so a zmx report counts only when its
# slice_uuid is a UUID of the installed zmx (dwarfdump --uuid); test runs and
# local builds of zmx have other UUIDs. Installing a new release changes the
# UUID, so reports from the previous build stop counting.
#
# Usage:
#   ./scripts/manual/12-check-recent-crashes.sh
#   ./scripts/manual/12-check-recent-crashes.sh --days 3
#   ./scripts/manual/12-check-recent-crashes.sh --days 7 --allow
#   ./scripts/manual/12-check-recent-crashes.sh --triage <report.ips>  # mark as triaged
#   ./scripts/manual/12-check-recent-crashes.sh --triage-all           # mark all current as triaged
#   ./scripts/manual/12-check-recent-crashes.sh --list-triaged         # show triaged list
#   ./scripts/manual/12-check-recent-crashes.sh --clear-triaged        # reset triaged list
#
# Triaged crashes are recorded in .triaged-crashes at the repo root.
# Future runs skip reports that have already been triaged.
#
# Exits non-zero when NEW (untriaged) matching crash reports are found
# unless --allow (or YEN_ALLOW_RECENT_CRASHES=1) is provided.

set -euo pipefail

DAYS=3
ALLOW=false
DIAG_DIR="${YEN_DIAGNOSTIC_REPORTS_DIR:-${HOME}/Library/Logs/DiagnosticReports}"
CRASH_DIR="${YEN_CRASH_DIR:-${HOME}/.local/state/yen/crash}"
SHIPPED_EXECUTABLE='"code_file":"/Applications/YEN.app/Contents/MacOS/yen"'
SHIPPED_ZMX="${YEN_SHIPPED_ZMX:-/Applications/YEN.app/Contents/Resources/bin/zmx}"
DWARFDUMP="${YEN_DWARFDUMP:-dwarfdump}"

# Resolve repo root (script lives at scripts/manual/)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
TRIAGED_FILE="${YEN_TRIAGED_CRASHES_FILE:-${REPO_ROOT}/.triaged-crashes}"

# Ensure triaged file exists
[ -f "$TRIAGED_FILE" ] || touch "$TRIAGED_FILE"

# Check if a filename is in the triaged list
is_triaged() {
    grep -Fxq "$1" "$TRIAGED_FILE" 2>/dev/null
}

ACTION=""

while [ "$#" -gt 0 ]; do
    case "$1" in
        --days)
            shift
            if [ "$#" -eq 0 ] || ! grep -Eq '^[0-9]+$' <<< "$1" || [ "$1" -le 0 ]; then
                echo "ERROR: --days requires a positive integer"
                exit 2
            fi
            DAYS="$1"
            ;;
        --allow)
            ALLOW=true
            ;;
        --triage)
            shift
            if [ "$#" -eq 0 ]; then
                echo "ERROR: --triage requires a filename argument"
                exit 2
            fi
            TRIAGE_TARGET="$1"
            # Accept full path or just filename
            TRIAGE_BASE="$(basename "$TRIAGE_TARGET")"
            if is_triaged "$TRIAGE_BASE"; then
                echo "  Already triaged: $TRIAGE_BASE"
            else
                echo "$TRIAGE_BASE" >> "$TRIAGED_FILE"
                echo "  Triaged: $TRIAGE_BASE"
            fi
            exit 0
            ;;
        --triage-all)
            ACTION="triage-all"
            ;;
        --list-triaged)
            if [ -s "$TRIAGED_FILE" ]; then
                echo "  Triaged crashes:"
                while IFS= read -r line; do
                    [ -n "$line" ] || continue
                    echo "    $line"
                done < "$TRIAGED_FILE"
            else
                echo "  No triaged crashes"
            fi
            exit 0
            ;;
        --clear-triaged)
            : > "$TRIAGED_FILE"
            echo "  Triaged list cleared"
            exit 0
            ;;
        -h|--help)
            sed -n '2,34p' "$0"
            exit 0
            ;;
        *)
            echo "ERROR: Unknown argument: $1"
            exit 2
            ;;
    esac
    shift
done

if [ "${YEN_ALLOW_RECENT_CRASHES:-0}" = "1" ]; then
    ALLOW=true
fi

if [ ! -d "$DIAG_DIR" ]; then
    echo "ERROR: DiagnosticReports directory not found: $DIAG_DIR"
    exit 1
fi

# UUIDs of the installed zmx, lowercase as .ips slice_uuid writes them. No
# installed zmx means no shipped zmx can have crashed here; an installed one
# whose UUID cannot be read fails closed.
SHIPPED_ZMX_UUIDS=""
if [ -e "$SHIPPED_ZMX" ]; then
    if ! uuid_out="$("$DWARFDUMP" --uuid "$SHIPPED_ZMX" 2>&1)"; then
        echo "ERROR: cannot read the UUID of the installed zmx with $DWARFDUMP: $SHIPPED_ZMX"
        exit 1
    fi
    SHIPPED_ZMX_UUIDS="$(printf '%s\n' "$uuid_out" | sed -n 's/^UUID: \([0-9A-Fa-f-]\{36\}\) .*/\1/p' | tr 'A-F' 'a-f')"
    if [ -z "$SHIPPED_ZMX_UUIDS" ]; then
        echo "ERROR: cannot read the UUID of the installed zmx with $DWARFDUMP: $SHIPPED_ZMX"
        exit 1
    fi
fi

# A zmx report counts when the first-line slice_uuid is an installed zmx UUID.
is_shipped_zmx_report() {
    local uuid
    [ -n "$SHIPPED_ZMX_UUIDS" ] || return 1
    uuid="$(sed -n '1s/.*"slice_uuid":"\([0-9a-fA-F-]\{36\}\)".*/\1/p' "$1" | tr 'A-F' 'a-f')"
    [ -n "$uuid" ] && grep -Fxq "$uuid" <<< "$SHIPPED_ZMX_UUIDS"
}

# The recent reports in folder $1 with the name pattern $2.
list_reports() {
    if ! { [ -r "$1" ] && [ -x "$1" ] && find -H "$1" -maxdepth 1 -type f -name "$2" -mtime "-${DAYS}"; }; then
        echo "ERROR: cannot read the reports in $1" >&2
        return 1
    fi
}

require_readable() {
    if [ ! -r "$1" ]; then
        echo "ERROR: cannot read the report $1"
        exit 1
    fi
}

# A folder that cannot be searched hides whether the crash folder is in it.
is_absent() {
    local above="$1"
    while [ ! -e "$above" ]; do
        [ ! -L "$above" ] || return 1
        above="$(dirname "$above")"
    done
    [ "$above" != "$1" ] && [ -d "$above" ] && [ -x "$above" ]
}

# The event is the first item of the report and names the app. Its line before states its length.
has_whole_event() {
    LC_ALL=C awk '
        NR == 2 && /"type":"event"/ && match($0, /"length":[0-9]+/) { size = substr($0, RSTART + 9, RLENGTH - 9) }
        NR == 3 { whole = size > 0 && length($0) == size; exit }
        END { exit !whole }' "$1"
}

IPS_REPORTS="$(list_reports "$DIAG_DIR" "*.ips")" || exit 1
YENCRASH_REPORTS=""
if ! is_absent "$CRASH_DIR"; then
    YENCRASH_REPORTS="$(list_reports "$CRASH_DIR" "*.yencrash")" || exit 1
fi
# A desktop launch may not inherit the terminal's XDG_STATE_HOME.
if [ -z "${YEN_CRASH_DIR:-}" ] && [ -n "${XDG_STATE_HOME:-}" ]; then
    state_dir="$XDG_STATE_HOME/yen/crash"
    if ! is_absent "$state_dir" && ! [ "$state_dir" -ef "$CRASH_DIR" ]; then
        state_reports="$(list_reports "$state_dir" "*.yencrash")" || exit 1
        YENCRASH_REPORTS="$YENCRASH_REPORTS"$'\n'"$state_reports"
    fi
fi

MATCHED_COUNT=0
MATCHED_REPORTS=""
TRIAGED_COUNT=0
TRIAGED_REPORTS=""
ALL_BASES=""
IPS_SCANNED=0
YENCRASH_SCANNED=0

record_report() {
    local report="$1"
    local base
    base="$(basename "$report")"
    if is_triaged "$base"; then
        TRIAGED_COUNT=$((TRIAGED_COUNT + 1))
        TRIAGED_REPORTS="${TRIAGED_REPORTS}\n  (triaged) ${report}"
    else
        MATCHED_COUNT=$((MATCHED_COUNT + 1))
        MATCHED_REPORTS="${MATCHED_REPORTS}\n${report}"
        ALL_BASES="${ALL_BASES}${base}\n"
    fi
}

while IFS= read -r report; do
    [ -n "$report" ] || continue
    IPS_SCANNED=$((IPS_SCANNED + 1))
    base="$(basename "$report")"
    if grep -Eq '^(yen|YEN)-[0-9]{4}-[0-9]{2}-[0-9]{2}.*\.ips$' <<< "$base"; then
        require_readable "$report"
        record_report "$report"
    elif grep -Eq '^zmx.*\.ips$' <<< "$base"; then
        require_readable "$report"
        if is_shipped_zmx_report "$report"; then
            record_report "$report"
        fi
    fi
done <<< "$IPS_REPORTS"

# Grep the file itself: under pipefail, `head | grep -q` reads as a miss whenever
# grep exits early and head takes SIGPIPE.
while IFS= read -r report; do
    [ -n "$report" ] || continue
    YENCRASH_SCANNED=$((YENCRASH_SCANNED + 1))
    require_readable "$report"
    if LC_ALL=C grep -aFq "$SHIPPED_EXECUTABLE" "$report" || is_triaged "$(basename "$report")"; then
        record_report "$report"
    elif ! has_whole_event "$report"; then
        echo "ERROR: the report is not complete: $report"
        echo "  Look at it, then mark it with --triage."
        exit 1
    fi
done <<< "$YENCRASH_REPORTS"

# --triage-all: mark all currently-matched (untriaged) reports as triaged
if [ "$ACTION" = "triage-all" ]; then
    if [ "$MATCHED_COUNT" -eq 0 ]; then
        echo "  No untriaged crash reports to mark"
        exit 0
    fi
    printf '%b' "$ALL_BASES" | while IFS= read -r b; do
        [ -n "$b" ] || continue
        if ! is_triaged "$b"; then
            echo "$b" >> "$TRIAGED_FILE"
            echo "  Triaged: $b"
        fi
    done
    exit 0
fi

if [ "$TRIAGED_COUNT" -gt 0 ]; then
    echo "  Skipped ${TRIAGED_COUNT} previously triaged crash report(s)"
fi

echo "  Scanned ${IPS_SCANNED} .ips and ${YENCRASH_SCANNED} .yencrash file(s) from the last ${DAYS} days"

if [ "$MATCHED_COUNT" -eq 0 ]; then
    echo "  ✓ No new YEN crash reports found (last ${DAYS} days)"
    exit 0
fi

if [ "$ALLOW" = true ]; then
    echo "  ! New YEN crash reports found (${MATCHED_COUNT}) — continuing due to override"
    echo -e "$MATCHED_REPORTS"
    exit 0
fi

echo "  X New YEN crash reports found (${MATCHED_COUNT})"
echo -e "$MATCHED_REPORTS"
echo ""
echo "  Triage each report before /update-yen:"
echo "    sed -n '1,220p' ~/Library/Logs/DiagnosticReports/<report>.ips"
echo "    head -c 4000 ~/.local/state/yen/crash/<report>.yencrash   # JSON header; read the unified log near its timestamp for the cause"
echo ""
echo "  After triage, mark as triaged so future /update-yen runs skip it:"
echo "    bash $REPO_ROOT/scripts/manual/12-check-recent-crashes.sh --triage <report>.ips|<report>.yencrash"
echo "    bash $REPO_ROOT/scripts/manual/12-check-recent-crashes.sh --triage-all"
echo ""
echo "  Emergency override: YEN_ALLOW_RECENT_CRASHES=1"
exit 1
