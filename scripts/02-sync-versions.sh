#!/bin/bash
# Version Synchronization Script
#
# Automatically syncs version from public/stable/version.json (canonical source)
# to all other version locations in the codebase.
#
# Usage: ./scripts/02-sync-versions.sh

set -e

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$REPO_ROOT/scripts/lib/gate-receipt.sh"
VERSION_JSON="$REPO_ROOT/public/stable/version.json"

# Source shared utilities
source "$REPO_ROOT/scripts/lib/version-utils.sh"
source "$REPO_ROOT/scripts/lib/python-utils.sh"

require_python3 "for JSON version syncing" || exit 1

# Check if version.json exists
if [ ! -f "$VERSION_JSON" ]; then
    echo "ERROR: version.json not found"
    exit 1
fi

# Extract version using shared utilities
gate_begin 02-sync-versions

VERSION=$(get_version "$VERSION_JSON")

if [ -z "$VERSION" ] || [ "$VERSION" = "null" ]; then
    echo "ERROR: Could not extract version"
    gate_unit_skipped version-validation "precondition failed"
    gate_unit_skipped file-sync "not reached"
    gate_end 1
fi

# Validate version format before syncing it into bundle metadata.
if ! is_valid_release_version "$VERSION"; then
    echo "ERROR: Invalid version format: $VERSION (expected X.XXX)"
    gate_unit_skipped version-validation "precondition failed"
    gate_unit_skipped file-sync "not reached"
    gate_end 1
fi

# Calculate derived versions using shared utilities
VERSION_INT=$(get_version_int "$VERSION")

echo ""
echo "Version Sync: $VERSION"

UPDATED=()

# 1. Update package.json
if [ -f "$REPO_ROOT/package.json" ]; then
    OLD_VER=$(get_version "$REPO_ROOT/package.json" 2>/dev/null || echo "")
    python3 "$REPO_ROOT/scripts/lib/json-utils.py" set "$REPO_ROOT/package.json" version "$VERSION" || {
        echo "ERROR: Failed to update package.json"
        gate_unit_skipped version-validation "precondition failed"
        gate_unit_skipped file-sync "not reached"
        gate_end 1
    }
    if [ "$OLD_VER" != "$VERSION" ]; then
        UPDATED+=("package.json: $OLD_VER → $VERSION")
    fi
fi

# 2. The tracked host: its project and the model 53-tracked-host.ts renders
# that project from.
for host_file in "rebuild/tracked/project-model.json" "yen-app/YEN.xcodeproj/project.pbxproj"; do
    if [ ! -f "$REPO_ROOT/$host_file" ]; then
        echo "ERROR: $host_file is missing, so the host version cannot be synced"
        gate_unit_skipped version-validation "precondition failed"
        gate_unit_skipped file-sync "not reached"
        gate_end 1
    fi
done
HOST_MODEL="$REPO_ROOT/rebuild/tracked/project-model.json"
HOST_PROJECT="$REPO_ROOT/yen-app/YEN.xcodeproj/project.pbxproj"
sed -i '' -E "s/\"MARKETING_VERSION\": \"[0-9]+\.[0-9]+\"/\"MARKETING_VERSION\": \"$VERSION\"/g; s/\"CURRENT_PROJECT_VERSION\": \"[0-9]+\"/\"CURRENT_PROJECT_VERSION\": \"$VERSION_INT\"/g" "$HOST_MODEL"
sed -i '' -E "s/MARKETING_VERSION = [0-9]+\.[0-9]+;/MARKETING_VERSION = $VERSION;/g; s/CURRENT_PROJECT_VERSION = [0-9]+;/CURRENT_PROJECT_VERSION = $VERSION_INT;/g" "$HOST_PROJECT"
if grep -Eq "\"MARKETING_VERSION\": \"([^\"]*)\"" "$HOST_MODEL" &&
    ! grep -E "\"(MARKETING_VERSION|CURRENT_PROJECT_VERSION)\": " "$HOST_MODEL" | grep -Ev "\"MARKETING_VERSION\": \"$VERSION\"|\"CURRENT_PROJECT_VERSION\": \"$VERSION_INT\"" > /dev/null &&
    grep -q "MARKETING_VERSION = $VERSION;" "$HOST_PROJECT" &&
    ! grep -E "(MARKETING_VERSION|CURRENT_PROJECT_VERSION) = " "$HOST_PROJECT" | grep -Ev "MARKETING_VERSION = $VERSION;|CURRENT_PROJECT_VERSION = $VERSION_INT;" > /dev/null; then
    UPDATED+=("tracked host")
else
    echo "ERROR: a version field of the tracked host was not set to $VERSION ($VERSION_INT)"
    gate_unit_skipped version-validation "precondition failed"
    gate_unit_skipped file-sync "not reached"
    gate_end 1
fi

# Note: CLI version is now dynamic (reads from bundled version.json at runtime)
# No need to update yen-cli/lib/common.sh or yen-cli/bin/yen

# Note: Download links in home-client.tsx are now dynamic (computed from version prop)
# No longer need to update them here

gate_unit_ran version-validation "version=$VERSION"
gate_unit_ran file-sync "updated=${#UPDATED[@]}"

echo "Updated: ${UPDATED[*]}"
echo ""

gate_end 0
