#!/bin/bash
# release-route.sh — Does this release need the candidate route?
# A new engine, Sparkle or signing change can break what only a guest run and
# an update rehearsal show, so it ships through `/update-yen publish`. Every
# other release takes the ordinary route. Compares HEAD with the last release
# commit, so commit the deps and vendor phases first.
# Prints RAN|release-route|route=<ordinary|candidate> since=<commit> reasons=<n>
# after one REASON line per change. Exit 1 when it cannot judge.
# Bash 3.2 compatible.

set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "$0")" && pwd -P)"
cd "$SCRIPT_DIR/../../../.."

ENGINE_RECORD="yen-terminal/.zmx-baseline" # its build_input_id is the engine input id
WATCHED="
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
engine_id() { git show "$1:$ENGINE_RECORD" | sed -n 's/^build_input_id=//p'; }

last="$(git log --extended-regexp --grep='^v[0-9]+\.[0-9]{3}: .*\[deploy\]$' -1 --format=%H)"
[ -n "$last" ] || fail "no release commit in the history"

reasons=0
reason() {
    echo "REASON|release-route|$1"
    reasons=$((reasons + 1))
}
# shellcheck disable=SC2046 # the paths hold no space
dirty="$(git status --porcelain -- "$ENGINE_RECORD" $(awk 'NF { print $2 }' <<< "$WATCHED"))"
[ -z "$dirty" ] || fail "uncommitted: $dirty"

now="$(engine_id HEAD)"
[ -n "$now" ] || fail "$ENGINE_RECORD names no build_input_id"
[ "$now" = "$(engine_id "$last")" ] || reason "engine: input id $now"
while read -r kind path; do
    [ -n "$kind" ] || continue
    git cat-file -e "HEAD:$path" 2>/dev/null || fail "$path is gone; correct the list in this script"
    git diff --quiet "$last" HEAD -- "$path" || reason "$kind: $path"
done <<< "$WATCHED"

route=ordinary
[ "$reasons" -eq 0 ] || route=candidate
echo "RAN|release-route|route=$route since=${last:0:12} reasons=$reasons"
