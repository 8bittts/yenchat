#!/bin/bash
# release-route.sh — Does this release need the candidate route?
# A change of YEN's own engine patches, Sparkle or signing can break what only a
# guest run and an update rehearsal show, so it ships through
# `/update-yen publish`. Every other release takes the ordinary route, also with
# a Ghostty bump, which then needs the whole native lane before the Package step.
# Compares HEAD with the last release commit, so commit the deps and vendor
# phases first. Prints one REASON line per change, then
# RAN|release-route|route=<ordinary|candidate> since=<commit> reasons=<n> ghostty=<same|bumped>
# Exit 1 when it cannot judge.
# Bash 3.2 compatible.

set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "$0")" && pwd -P)"
cd "$SCRIPT_DIR/../../../.."

GHOSTTY_PIN="yen-terminal/.ghostty-baseline"
WATCHED="
engine yen-terminal/prepare-engine.sh
engine scripts/lib/engine-prep
engine yen-terminal/overlays/build.zig
engine yen-terminal/overlays/src
sparkle yen-app/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved
sparkle tools/sparkle/VERSION
sparkle yen-app/inherited/macos/YEN-Info.plist
signing yen-app/inherited/macos/YEN.entitlements
signing scripts/lib/signing-constants.sh
signing scripts/lib/build-paths.sh
signing scripts/lib/finalize-build-phases/03-sign.sh
"

fail() {
    echo "FAIL|release-route|$1" >&2
    exit 1
}
ghostty_commit() { git show "$1:$GHOSTTY_PIN" | sed -n 's/^upstream_commit=//p'; }

last="$(git log --extended-regexp --grep='^v[0-9]+\.[0-9]{3}: .*\[deploy\]$' -1 --format=%H)"
[ -n "$last" ] || fail "no release commit in the history"

reasons=0
reason() {
    echo "REASON|release-route|$1"
    reasons=$((reasons + 1))
}
# shellcheck disable=SC2046 # the paths hold no space
dirty="$(git status --porcelain -- "$GHOSTTY_PIN" $(awk 'NF { print $2 }' <<< "$WATCHED"))"
[ -z "$dirty" ] || fail "uncommitted: $dirty"

now="$(ghostty_commit HEAD)"
[ -n "$now" ] || fail "$GHOSTTY_PIN names no upstream_commit"
ghostty=same
[ "$now" = "$(ghostty_commit "$last")" ] || ghostty=bumped
while read -r kind path; do
    [ -n "$kind" ] || continue
    git cat-file -e "HEAD:$path" 2>/dev/null || fail "$path is gone; correct the list in this script"
    git diff --quiet "$last" HEAD -- "$path" || reason "$kind: $path"
done <<< "$WATCHED"

route=ordinary
[ "$reasons" -eq 0 ] || route=candidate
echo "RAN|release-route|route=$route since=${last:0:12} reasons=$reasons ghostty=$ghostty"
