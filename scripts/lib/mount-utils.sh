#!/bin/bash
# mount-utils.sh — shared helpers for cleaning up stale YEN DMG mounts

# `hdiutil info` names an image once, then its partitions one a line; the mount
# point is the last tab-separated column of the partition's line.
detach_stale_yen_mounts() {
    { hdiutil info 2>/dev/null || true; } | awk '
        /^image-path[[:space:]]*:/ {
            image_path = $0
            sub(/^image-path[[:space:]]*:[[:space:]]*/, "", image_path)
            is_yen_dmg = (tolower(image_path) ~ /\/yen[^\/]*\.dmg$/)
            next
        }
        /^\/dev\/disk/ {
            count = split($0, columns, "\t")
            mount_point = columns[count]
            if (is_yen_dmg && mount_point ~ /^\/Volumes\/YEN( [0-9]+)?$/) {
                print mount_point
            }
        }
    ' | while IFS= read -r stale_vol; do
        [ -z "$stale_vol" ] && continue
        hdiutil detach "$stale_vol" -force 2>/dev/null || true
    done
}
