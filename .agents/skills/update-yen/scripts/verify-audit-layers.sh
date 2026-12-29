#!/bin/bash
# verify-audit-layers.sh — Verify the agent actually completed every required
# audit layer for a vendor bump.
#
# Usage: verify-audit-layers.sh <vendor> <audit_log_file>
# Bash 3.2 compatible.
#
# For Ghostty (source vendor): layers 1-6.
# For every other vendor: layers 3-6 (no overlay health, no structural-change
# review — there are no overlays over a release or a prebuilt binary).
#
# WHAT CHANGED AND WHY
# This script used to check only that six static repo files existed. It
# reported all six [PASS] and exited 0 against a completely un-audited tree,
# while eval check VA-04 presented it as "all audit layers complete".
# The audit_log argument was accepted by the signature and never read. That is
# a placebo gate: it cannot fail for the reason it claims to exist.
#
# It now requires the audit log the signature always advertised, and each
# required layer must carry its own marker line with a non-empty finding:
#
#   LAYER 1: engine prepared clean, 0 applied / 24 already in place
#   LAYER 2: no upstream structural moves affecting overlay anchors
#   ...
#
# The tool-availability checks are kept as a preflight — if the branding or
# component verifier is missing, the audit could not have been performed — but
# they are no longer the whole gate.
#
# Layers 2, 4 and 6 remain human-judgment layers. This gate cannot check that
# the judgment was *good*; it enforces that it was recorded, which is the part
# a script can honestly assert.
#
# For Ghostty and for the library (vt), the Layer 4 finding must also carry the
# feature-baseline receipt (_docs/04-security.md -> Ghostty Feature Baseline):
#
#   LAYER 4: <finding>; baseline: added=3 inherited=2 adopted=0 pending=0 opted-out=0 not-applicable=1 asked=0 vt=1.0.2
#
# `added` counts the upstream additions the review found in the Ghostty range or
# in the library releases. Every addition has exactly one disposition, so the
# five disposition counts must sum to `added`. A line with no receipt, a missing
# field or a sum that does not match fails: an addition with no disposition is
# the gap this check exists to catch.
# `vt` names the libghostty-vt release reviewed; only the Ghostty audit needs it.

set -euo pipefail

# Resolve this script's own directory PHYSICALLY before walking up. The skill
# dirs are symlinked into ~/.claude and ~/.codex, and a logical `cd` applies
# ".." to the symlink path, so invoking by skill path resolved REPO_ROOT to
# the home directory instead of the repo.
SCRIPT_DIR="$(cd -P "$(dirname "$0")" && pwd -P)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/../../../.." && pwd -P)"

vendor="${1:-}"
audit_log="${2:-}"

if [ -z "$vendor" ]; then
    echo "Usage: verify-audit-layers.sh <vendor> <audit_log_file>" >&2
    exit 2
fi

ERRORS=0
note_error() {
    echo "  [FAIL] $1"
    ERRORS=$((ERRORS + 1))
}
note_pass() {
    echo "  [PASS] $1"
}

echo "=== Audit Layer Verification: ${vendor} ==="

# Vendor type. The accepted list must stay in step with the targets
# 14-vendor.sh accepts; tests/119 asserts that parity, because a vendor missing
# here fails with "Unknown vendor" and looks like a tooling bug rather than the
# missing-coverage it actually is.
case "$vendor" in
    ghostty)
        vendor_type="source"
        required_layer_ids="1 2 3 4 5 6"
        ;;
    vt)
        vendor_type="library"
        required_layer_ids="3 4 5 6"
        ;;
    zmx)
        vendor_type="source-built"
        required_layer_ids="3 4 5 6"
        ;;
    yazi)
        vendor_type="binary"
        required_layer_ids="3 4 5 6"
        ;;
    *)
        echo "Unknown vendor: ${vendor}" >&2
        exit 2
        ;;
esac

required_layers=0
for _layer_id in $required_layer_ids; do
    required_layers=$((required_layers + 1))
done

echo "Vendor type: ${vendor_type}"
echo "Required layers: ${required_layers} (${required_layer_ids})"
echo ""

# --- Preflight: the audit log itself -----------------------------------------
# Fail closed on a missing, unreadable, or empty log. "Nothing to check" is the
# failure this gate exists to catch, not a pass.
echo "Preflight: audit log"
if [ -z "$audit_log" ]; then
    note_error "no audit log supplied — pass the log this run appended layer markers to"
elif [ ! -f "$audit_log" ]; then
    note_error "audit log not found: ${audit_log}"
elif [ ! -s "$audit_log" ]; then
    note_error "audit log is empty: ${audit_log}"
else
    note_pass "audit log present: ${audit_log}"
fi

# --- Preflight: tools the audit depends on ------------------------------------
echo "Preflight: audit tooling"
for tool_path in \
    "yen-terminal/prepare-engine.sh" \
    "scripts/04-verify-branding.sh" \
    "scripts/03-verify-components.sh" \
    "_docs/04-security.md" \
    "yen-app/YEN.xcodeproj/project.pbxproj" \
    "yen-app/engine.json" \
    "yen-app/engine-share.json" \
    "scripts/lib/host-app.sh" \
    "scripts/rebuild/35-inherited-bump.ts" \
    "scripts/rebuild/36-upstream-surface.ts"
do
    # The overlays and the host that links the engine matter only for the
    # source vendor.
    case "$vendor_type:$tool_path" in
        source:*) ;;
        *:yen-terminal/prepare-engine.sh|*:yen-app/*|*:scripts/lib/host-app.sh|*:scripts/rebuild/*) continue ;;
    esac
    if [ -f "${REPO_ROOT}/${tool_path}" ]; then
        note_pass "${tool_path}"
    else
        note_error "${tool_path} missing — the audit could not have been performed"
    fi
done

baseline_file="${REPO_ROOT}/yen-terminal/.${vendor}-baseline"
if [ -f "$baseline_file" ] && [ -s "$baseline_file" ]; then
    note_pass "yen-terminal/.${vendor}-baseline"
else
    note_error "baseline missing or empty: yen-terminal/.${vendor}-baseline"
fi

# --- The actual gate: one recorded finding per required layer ------------------
echo ""
echo "Recorded layer findings"
if [ -n "$audit_log" ] && [ -s "$audit_log" ]; then
    for layer_id in $required_layer_ids; do
        finding=$(grep -E "^[[:space:]]*LAYER[[:space:]]+${layer_id}[[:space:]]*:" "$audit_log" 2>/dev/null | head -1 || true)
        if [ -z "$finding" ]; then
            note_error "Layer ${layer_id}: no 'LAYER ${layer_id}: <finding>' line in the audit log"
            continue
        fi
        # Everything after the first colon, trimmed.
        detail="${finding#*:}"
        detail="$(printf '%s' "$detail" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
        if [ ${#detail} -lt 8 ]; then
            note_error "Layer ${layer_id}: finding is empty or too short to be a real record"
        else
            note_pass "Layer ${layer_id}: ${detail}"
        fi
    done
else
    for layer_id in $required_layer_ids; do
        note_error "Layer ${layer_id}: not verifiable without a readable audit log"
    done
fi

# --- Ghostty and vt: the Layer 4 finding carries the feature-baseline receipt --
# Print the integer after "<key>=" in the receipt text, or nothing.
baseline_field() {
    printf '%s\n' "$1" | awk -v key="$2" '{
        for(i=1;i<=NF;i++) if(index($i,key "=")==1){n++; value=substr($i,length(key)+2)}
    } END {if(n==1 && value ~ /^(0|[1-9][0-9]*)$/) print value}'
}

has_log=false
if [ -n "$audit_log" ] && [ -s "$audit_log" ]; then
    has_log=true
fi

if [ "$has_log" = true ] && { [ "$vendor" = "ghostty" ] || [ "$vendor" = "vt" ]; }; then
    echo ""
    echo "Feature baseline receipt (Layer 4)"
    layer4=$(grep -E "^[[:space:]]*LAYER[[:space:]]+4[[:space:]]*:" "$audit_log" 2>/dev/null | head -1 || true)
    case "$layer4" in
        *baseline:*)
            receipt="${layer4#*baseline:}"
            missing_fields=""
            for key in added inherited adopted pending opted-out not-applicable asked; do
                if [ -z "$(baseline_field "$receipt" "$key")" ]; then
                    missing_fields="${missing_fields} ${key}"
                fi
            done
            vt_version=$(printf '%s\n' "$receipt" | awk '{for(i=1;i<=NF;i++) if($i ~ /^vt=/){n++;v=substr($i,4)}} END {if(n==1 && v ~ /^[0-9]+[.][0-9]+[.][0-9]+$/) print v}')
            if [ -n "$missing_fields" ]; then
                note_error "baseline receipt is missing:${missing_fields}"
            elif [ "$vendor" = ghostty ] && [ -z "$vt_version" ]; then
                note_error "baseline receipt is missing vt=<libghostty-vt version reviewed>"
            else
                added=$(baseline_field "$receipt" added)
                disposed=$(( $(baseline_field "$receipt" inherited) + $(baseline_field "$receipt" adopted) + $(baseline_field "$receipt" pending) + $(baseline_field "$receipt" opted-out) + $(baseline_field "$receipt" not-applicable) ))
                opted_out=$(baseline_field "$receipt" opted-out)
                asked=$(baseline_field "$receipt" asked)
                if [ "$disposed" -ne "$added" ]; then
                    note_error "baseline receipt: ${added} upstream additions but ${disposed} dispositions; every addition needs exactly one"
                elif [ "$opted_out" -gt "$asked" ]; then
                    note_error "baseline receipt: ${opted_out} opted out but only ${asked} put to the operator; an opt-out is the operator's answer"
                elif [ "$vendor" = ghostty ]; then
                    note_pass "baseline receipt: ${added} additions, ${disposed} dispositions, ${asked} put to the operator, libghostty-vt ${vt_version} reviewed"
                else
                    note_pass "baseline receipt: ${added} additions, ${disposed} dispositions, ${asked} put to the operator"
                fi
            fi
            ;;
        *)
            note_error "Layer 4: no 'baseline:' receipt; record a disposition for every upstream addition"
            ;;
    esac
fi

# --- Ghostty only: the tracked-host upstream receipts --------------------------
# The tracked host copies upstream files instead of regenerating them, so no
# upstream change arrives by itself (_docs/16-rebuild.md -> Upstream tracking
# for the tracked host). The audit log must carry the last line of both checks,
# run against the new pin:
#
#   RAN|upstream-inherited-bump|from=<12> to=<12> changed=<n> renamed=<n> removed=<n> added=<n> disposed=<n> findings=0
#   RAN|upstream-surface-bump|from=<12> to=<12> added=<n> removed=<n> changed=<n> disposed=<n> findings=0
#
# `to` must be the pin in yen-terminal/.ghostty-baseline. `from` must be the
# revision rebuild/host/inherited-files.tsv pins and differ from `to`: a check
# run from any later revision reports fewer changes than the host has to
# absorb. Every reported change must be disposed.
tracked_manifest="${REPO_ROOT}/rebuild/host/inherited-files.tsv"

receipt_field() {
    printf ' %s\n' "$1" | sed -n "s/.*[[:space:]]${2}=\([0-9a-f][0-9a-f.]*\).*/\1/p" | head -1
}

# check_upstream_receipt <name> <sum keys> <pin> <tracked>
check_upstream_receipt() {
    local name="$1" sum_keys="$2" pin="$3" tracked="$4" line to from key total disposed
    line=$(grep -F "RAN|${name}|" "$audit_log" 2>/dev/null | tail -1 || true)
    if [ -z "$line" ]; then
        note_error "no RAN|${name}| receipt; run the ${name} check against the new pin and append its last line"
        return
    fi
    line=" ${line#*RAN|"${name}"|}"
    to=$(receipt_field "$line" to)
    from=$(receipt_field "$line" from)
    if [ "$(receipt_field "$line" findings)" != "0" ]; then
        note_error "${name} receipt does not end with findings=0"
        return
    fi
    if [ -z "$pin" ] || [ "$to" != "$pin" ]; then
        note_error "${name} receipt is for to=${to:-none}, not the baseline pin ${pin:-none}"
        return
    fi
    if [ -z "$tracked" ]; then
        note_error "${name}: ${tracked_source}, so the tracked revision is unknown"
        return
    fi
    if [ "$from" != "$tracked" ]; then
        note_error "${name} receipt starts at from=${from:-none}, not the tracked revision ${tracked}"
        return
    fi
    if [ "$from" = "$to" ]; then
        note_error "${name} receipt has no earlier from= revision"
        return
    fi
    total=0
    for key in $sum_keys; do
        if [ -z "$(receipt_field "$line" "$key")" ]; then
            note_error "${name} receipt is missing ${key}="
            return
        fi
        total=$((total + $(receipt_field "$line" "$key")))
    done
    disposed=$(receipt_field "$line" disposed)
    if [ -z "$disposed" ] || [ "$disposed" -ne "$total" ]; then
        note_error "${name} receipt: ${total} changes but ${disposed:-no} dispositions"
        return
    fi
    note_pass "${name} receipt: ${total} changes disposed, ${from}..${to}"
}

# The first match of a sed expression in a file. A missing file gives nothing,
# so that it reaches a named error and does not end the script through pipefail.
first_match() {
    sed -n "$1" "$2" 2>/dev/null | head -1 || true
}

if [ "$has_log" = true ] && [ "$vendor" = "ghostty" ]; then
    echo ""
    echo "Tracked-host upstream receipts"
    pin=$(first_match 's/^upstream_commit=\([0-9a-f]\{12\}\).*/\1/p' "$baseline_file")
    tracked=$(first_match 's/^# revision=\([0-9a-f]\{12\}\)[0-9a-f]*$/\1/p' "$tracked_manifest")
    tracked_source="rebuild/host/inherited-files.tsv names no '# revision='"
    check_upstream_receipt "upstream-inherited-bump" "changed renamed removed added" "$pin" "$tracked"
    check_upstream_receipt "upstream-surface-bump" "added" "$pin" "$tracked"
fi

# --- vt only: the additions of the release, and the tests of the pane on it ----
# The log must carry the last line of `49-vendor-vt.ts --audit`, and the line
# that 133-vt-pane.ts prints when every pane test passed in a mode.
if [ "$has_log" = true ] && [ "$vendor" = "vt" ]; then
    echo ""
    echo "Library release receipts"
    pin=$(first_match 's/^upstream_version=//p' "$baseline_file")
    tracked=$(first_match 's/^additions_since=//p' "$baseline_file")
    tracked_source="yen-terminal/.vt-baseline names no additions_since="
    check_upstream_receipt "vt-additions" "added" "$pin" "$tracked"
    additions=$(grep -F 'RAN|vt-additions|' "$audit_log" || true)
    if [ "$ERRORS" -eq 0 ]; then
        if [ "$(grep -Ec '^[[:space:]]*LAYER[[:space:]]+4[[:space:]]*:' "$audit_log")" -ne 1 ] ||
            ! [[ "$additions" =~ ^RAN\|vt-additions\|from=[0-9.]+\ to=[0-9.]+\ added=[0-9]+\ removed=[0-9]+\ changed=[0-9]+\ disposed=[0-9]+\ findings=0$ ]]; then
            note_error "expected one complete vt-additions receipt and one baseline"
        elif [ "$(baseline_field "$additions" added)" != "$added" ]; then
            note_error "baseline and vt-additions receipt addition counts differ"
        elif ! surface=$(bun --no-env-file "$REPO_ROOT/scripts/49-vendor-vt.ts" --audit) ||
            [ "${surface##*$'\n'}" != "$additions" ]; then
            note_error "vt-additions must match the current signed sources"
        fi
    fi
    tests=""
    for mode in strict tsan; do
        run=$(grep -E "^VT [^ ]+ ${mode} passed " "$audit_log" || true)
        if ! [[ "$run" =~ ^VT\ ${pin//./\\.}\ ${mode}\ passed\ ([1-9][0-9]*)\ tests,\ isolated\ control\ verified$ ]]; then
            note_error "no ${mode} pane run on ${pin:-the pinned release}; append exactly one result line"
        elif [ -n "$tests" ] && [ "$tests" != "${BASH_REMATCH[1]}" ]; then
            note_error "pane test counts differ"
        else
            tests="${BASH_REMATCH[1]}"
            note_pass "${mode} pane run on ${pin}"
        fi
    done
    if [ "$ERRORS" -eq 0 ]; then
        recorded=$(grep -F 'RAN|vt-proof|' "$audit_log" || true)
        if ! verified=$(bun --no-env-file "$REPO_ROOT/scripts/lib/vt-proof.ts") ||
            [ "$verified" != "$recorded" ] ||
            ! [[ "$verified" =~ ^RAN\|vt-proof\|version=${pin//./\\.}\ tests=${tests}\ replay=[0-9a-f]{64}\ pair=[0-9a-f]{64}$ ]]; then
            note_error "vt-proof must match the verified replay and pane pair"
        else
            note_pass "vt-proof matched the replay and both pane runs"
        fi
    fi
fi

echo ""
if [ "$ERRORS" -gt 0 ]; then
    echo "Audit layer verification: ${ERRORS} issue(s) found"
    echo "Required layers: ${required_layers} | Checks failed: ${ERRORS}"
    exit 1
fi

echo "Audit layer verification: all checks passed"
echo "Required layers: ${required_layers} | All recorded"
exit 0
