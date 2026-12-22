#!/bin/bash
# Sourced by build-release.sh and finalize-build.sh. The Sparkle tools read the
# signing key and make the update feed, so a release runs them only after each
# one has the digest that tools/sparkle/VERSION names.

# require_pinned_sparkle_tools <repository root>
require_pinned_sparkle_tools() {
    local root="${1:?}" tools=(BinaryDelta generate_appcast generate_keys sign_update)
    local name pin found faults=0
    for name in "${tools[@]}"; do
        pin=$(awk -v name="$name" '$2 == name { print $1 }' "$root/tools/sparkle/VERSION" 2>/dev/null) || pin=""
        if ! [[ "$pin" =~ ^[0-9a-f]{64}$ ]]; then
            echo "  ERROR: tools/sparkle/VERSION has no SHA-256 of $name"
        elif [ ! -f "$root/tools/sparkle/bin/$name" ] || [ ! -x "$root/tools/sparkle/bin/$name" ]; then
            echo "  ERROR: tools/sparkle/bin/$name is missing or not executable"
        elif found=$(shasum -a 256 "$root/tools/sparkle/bin/$name") && [ "${found%% *}" = "$pin" ]; then
            continue
        else
            echo "  ERROR: tools/sparkle/bin/$name is not the pinned one"
        fi
        faults=1
    done
    [ "$faults" -eq 0 ] || return 1
    echo "  Sparkle tools are the pinned ones: ${tools[*]}"
}
