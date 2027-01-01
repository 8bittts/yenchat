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
if python3 - "$HOST_MODEL" "$HOST_PROJECT" "$VERSION" "$VERSION_INT" <<'PY'
import json
import re
import subprocess
import sys

model, project, version, build = sys.argv[1:]
targets = ["YEN", "YENTests"]
configs = ["Debug", "Release", "ReleaseLocal"]

def check(scope, settings):
    if sorted(settings) != configs:
        sys.exit(f"Unexpected configurations in {scope}")
    for name, fields in settings.items():
        if fields.get("MARKETING_VERSION") != version or fields.get("CURRENT_PROJECT_VERSION") != build:
            sys.exit(f"Incorrect version in {scope}.{name}")

# JSON and plutil can discard a duplicate assignment while parsing.
def read(path):
    with open(path) as source:
        text = source.read()
    for key in ("MARKETING_VERSION", "CURRENT_PROJECT_VERSION"):
        if len(re.findall(rf'\b{key}"?\s*[:=]', text)) != len(targets) * len(configs):
            sys.exit(f"Unexpected number of {key} fields in {path}")
    return text

settings = json.loads(read(model))["settings"]
for name in targets:
    check(f"model.{name}", settings[name])

data = json.loads(subprocess.check_output(
    ["/usr/bin/plutil", "-convert", "json", "-o", "-", "-"], input=read(project).encode()
))

def resolve(key, kind):
    obj = data["objects"][key]
    if obj["isa"] != kind:
        sys.exit(f"Expected {kind} for {key}")
    return obj

root = resolve(data["rootObject"], "PBXProject")
if not isinstance(root["targets"], list):
    sys.exit("Expected an array of host targets")
native = [resolve(key, "PBXNativeTarget") for key in root["targets"]]
if sorted(target["name"] for target in native) != targets:
    sys.exit("Unexpected host targets")
seen = set()
for target in native:
    group = resolve(target["buildConfigurationList"], "XCConfigurationList")
    ids = group["buildConfigurations"]
    if not isinstance(ids, list) or len(ids) != len(configs) or seen.intersection(ids):
        sys.exit("Unexpected host configuration references")
    seen.update(ids)
    rows = [resolve(key, "XCBuildConfiguration") for key in ids]
    check(target["name"], {row["name"]: row["buildSettings"] for row in rows})
PY
then
    UPDATED+=("tracked host")
else
    echo "ERROR: a version field of the tracked host was not set to $VERSION ($VERSION_INT)"
    gate_unit_skipped version-validation "precondition failed"
    gate_unit_skipped file-sync "not reached"
    gate_end 1
fi

# The CLI reads the bundled version.json, and the website takes the version as a prop.

gate_unit_ran version-validation "version=$VERSION"
gate_unit_ran file-sync "updated=${#UPDATED[@]}"

echo "Updated: ${UPDATED[*]}"
echo ""

gate_end 0
