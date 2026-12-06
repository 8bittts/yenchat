#!/usr/bin/env bash
# Overlay/upstream pair check for yen-terminal/.overlay-upstream-pairs.txt.
#
# scripts/10-update-ghostty.sh step [3a/5] calls overlay_pairs_check against
# the freshly downloaded pristine tree, before any overlay is applied. Tests
# call it against fixture trees, so the check is proven without a download.
#
# Manifest rows are tab-separated:
#   overlay_rel  upstream_sha256  [upstream_rel]
# upstream_rel is present only when the overlay file has a different name from
# the upstream file it replaces (the branding step renames the upstream file
# before the overlay copy overwrites it). Without it the upstream path is the
# overlay path.
#
# overlay_pairs_check <manifest> <overlays_dir> <upstream_dir>
# Sets OVERLAY_PAIR_COUNT, OVERLAY_LOST_COUNT, OVERLAY_DRIFT_COUNT and
# OVERLAY_REPIN (the manifest rows re-pinned to the upstream hashes it saw).
# Returns 0 when every pair is intact and unchanged, 1 when a pair is lost or
# its upstream content changed, and 2 when the manifest is missing or empty.

overlay_pairs_check() {
    local manifest="$1" overlays_dir="$2" upstream_dir="$3"
    local tab rel pinned_sha upstream_rel extra overlay_file upstream upstream_sha
    tab="$(printf '\t')"
    OVERLAY_PAIR_COUNT=0
    OVERLAY_LOST_COUNT=0
    OVERLAY_DRIFT_COUNT=0
    OVERLAY_REPIN=""

    if [ ! -s "$manifest" ]; then
        echo "  ERROR: overlay/upstream pair manifest missing or empty: $manifest"
        return 2
    fi

    while IFS="$tab" read -r rel pinned_sha upstream_rel extra; do
        [ -n "$rel" ] || continue
        case "$rel" in \#*) continue ;; esac
        OVERLAY_PAIR_COUNT=$((OVERLAY_PAIR_COUNT + 1))
        [ -n "$upstream_rel" ] || upstream_rel="$rel"
        overlay_file="$overlays_dir/$rel"
        upstream="$upstream_dir/$upstream_rel"

        if [ -n "$extra" ]; then
            echo "  ERROR: manifest row has more than three fields: $rel"
            OVERLAY_LOST_COUNT=$((OVERLAY_LOST_COUNT + 1))
            continue
        fi
        if [ ! -f "$overlay_file" ]; then
            echo "  ERROR: manifest lists an overlay that no longer exists: $rel"
            OVERLAY_LOST_COUNT=$((OVERLAY_LOST_COUNT + 1))
            continue
        fi
        if [ ! -f "$upstream" ]; then
            if [ "$OVERLAY_LOST_COUNT" -eq 0 ]; then
                echo "  ERROR: upstream counterparts vanished for overlays that replace them:"
            fi
            echo "    $upstream_rel"
            OVERLAY_LOST_COUNT=$((OVERLAY_LOST_COUNT + 1))
            continue
        fi

        upstream_sha=$(shasum -a 256 "$upstream" | awk '{print $1}')
        if [ "$upstream_rel" = "$rel" ]; then
            OVERLAY_REPIN="${OVERLAY_REPIN}${rel}${tab}${upstream_sha}
"
        else
            OVERLAY_REPIN="${OVERLAY_REPIN}${rel}${tab}${upstream_sha}${tab}${upstream_rel}
"
        fi

        if [ -z "$pinned_sha" ]; then
            echo "  ERROR: no upstream content pin recorded for $rel"
            OVERLAY_DRIFT_COUNT=$((OVERLAY_DRIFT_COUNT + 1))
        elif [ "$pinned_sha" != "$upstream_sha" ]; then
            if [ "$OVERLAY_DRIFT_COUNT" -eq 0 ]; then
                echo "  ERROR: upstream CHANGED files that YEN replaces wholesale."
                echo "  The overlay copy silently discards these upstream edits — no diff, no compile error:"
            fi
            echo "    $upstream_rel"
            echo "      pinned:  $pinned_sha"
            echo "      current: $upstream_sha"
            OVERLAY_DRIFT_COUNT=$((OVERLAY_DRIFT_COUNT + 1))
        fi
    done < "$manifest"

    if [ "$OVERLAY_PAIR_COUNT" -eq 0 ]; then
        echo "  ERROR: overlay/upstream pair manifest has no rows: $manifest"
        return 2
    fi
    if [ "$OVERLAY_LOST_COUNT" -gt 0 ] || [ "$OVERLAY_DRIFT_COUNT" -gt 0 ]; then
        return 1
    fi
    return 0
}
