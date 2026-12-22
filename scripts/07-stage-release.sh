#!/bin/bash
# Stage Release Files Script
# Used in /update-yen Step 7: Stage Release
#
# Stages release metadata and version bump files for commit.
# DMG is hosted on GitHub Releases (uploaded by finalize-build.sh).
#
# Usage: ./scripts/07-stage-release.sh

set -e

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$REPO_ROOT/scripts/lib/gate-receipt.sh"
cd "$REPO_ROOT"

# Source shared utilities
source "$REPO_ROOT/scripts/lib/version-utils.sh"
source "$REPO_ROOT/scripts/lib/release-files.sh"

gate_begin 07-stage-release

echo ""
echo "Stage Release"

# Get versioned filename from version.json
VERSION_JSON="public/stable/version.json"
VERSION_SIG="public/stable/version.sig"
if [ ! -f "$VERSION_JSON" ]; then
    echo "  X version.json not found"
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi
if [ ! -f "$VERSION_SIG" ]; then
    echo "  X version.sig not found"
    echo "  Run: ./yen-terminal/customizations/finalize-build.sh"
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi

VERSION=$(get_version "$VERSION_JSON")
if [ -z "$VERSION" ]; then
    echo "  X Could not extract version from version.json"
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi

DMG_FILENAME=$(get_dmg_filename "$VERSION")

echo "  v$VERSION"

# The release commit takes the whole index, so a file that another task staged
# would be published with it.
if ! STAGED=$(git -c core.quotePath=false diff --cached --no-renames --name-status); then
    echo "  X git cannot list the staged files"
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi
FOREIGN=""
while IFS=$'\t' read -r STAGED_KIND STAGED_PATH; do
    case "$STAGED_KIND $STAGED_PATH" in
        " " | "D public/stable/yen-"*.dmg | "D public/stable/yen-"*.dmg.sha256) ;;
        [AM]" public/stable/version.json" | [AM]" public/stable/version.sig" | [AM]" public/stable/appcast.xml") ;;
        [AM]" public/stable/$DMG_FILENAME.sha256") ;;
        "M package.json" | "M rebuild/tracked/project-model.json" | "M yen-app/YEN.xcodeproj/project.pbxproj") ;;
        *) FOREIGN="$FOREIGN    $STAGED_PATH"$'\n' ;;
    esac
done <<< "$STAGED"
if [ -n "$FOREIGN" ]; then
    echo "  X These staged files are not part of a release:"
    printf '%s' "$FOREIGN"
    echo "  Commit them on their own or unstage them (git restore --staged <file>), then run this again."
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi

# A feed whose image GitHub does not serve breaks the update of every user.
DMG_SHA256_URL="$(github_release_asset_url "$VERSION" "$DMG_FILENAME").sha256"
PUBLISHED_SHA256=$(curl -fsSL "$DMG_SHA256_URL" 2>&1) || PUBLISHED_SHA256=""
if [ -z "$PUBLISHED_SHA256" ] || [ "$PUBLISHED_SHA256" != "$(cat "public/stable/${DMG_FILENAME}.sha256" 2>/dev/null)" ]; then
    echo "  X v$VERSION is not published: $DMG_SHA256_URL is not the checksum in public/stable"
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi

# The finalizer kept the digests of the files it published; a later edit of one
# must not be committed.
JUDGED_FILES=$(cat tmp/released-files.sha256 2>/dev/null) || JUDGED_FILES=""
if ! require_judged_files public/stable; then
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi

# The digests follow a link, and git would commit the link itself.
for STAGED_FILE in public/stable/{version.json,version.sig,appcast.xml,"$DMG_FILENAME.sha256"} \
    package.json rebuild/tracked/project-model.json yen-app/YEN.xcodeproj/project.pbxproj; do
    if [ -L "$STAGED_FILE" ] || [ ! -f "$STAGED_FILE" ]; then
        echo "  X $STAGED_FILE is not a regular file"
        gate_unit_skipped staged-artifacts "precondition failed"
        gate_end 1
    fi
done

# Remove any tracked DMG files from git (DMGs never belong in the repository)
OLD_DMGS_REMOVED=0
for OLD_DMG in $(git ls-files 'public/stable/yen-*.dmg' 2>/dev/null); do
    if git rm --quiet "$OLD_DMG" 2>/dev/null; then
        OLD_DMGS_REMOVED=$((OLD_DMGS_REMOVED + 1))
    fi
done

# Remove old sha256 files (keep only current version)
for OLD_SHA in $(git ls-files 'public/stable/yen-*.dmg.sha256' 2>/dev/null); do
    BASENAME=$(basename "$OLD_SHA")
    if [ "$BASENAME" = "${DMG_FILENAME}.sha256" ]; then
        continue
    fi
    git rm --quiet "$OLD_SHA" 2>/dev/null || true
done

# Stage release metadata (DMG is on GitHub Releases, not in git)
git add "public/stable/${DMG_FILENAME}.sha256"

# Verify appcast references current version
if ! grep -q "$DMG_FILENAME" public/stable/appcast.xml; then
    echo "  ERROR: appcast.xml does not reference current DMG ($DMG_FILENAME)"
    gate_unit_skipped staged-artifacts "precondition failed"
    gate_end 1
fi

git add public/stable/version.json public/stable/version.sig public/stable/appcast.xml

# Stage the version bump files that 02-sync-versions.sh writes
git add package.json rebuild/tracked/project-model.json yen-app/YEN.xcodeproj/project.pbxproj

# Summary
gate_unit_ran staged-artifacts "files=$(git -C "$REPO_ROOT" diff --cached --name-only | grep -c . || true)"

echo "Staged:"
if [ "$OLD_DMGS_REMOVED" -gt 0 ]; then
    echo "  - Removed $OLD_DMGS_REMOVED old DMG file(s) from git"
fi
echo "  - Checksum: ${DMG_FILENAME}.sha256"
echo "  - Metadata: version.json, version.sig, appcast.xml"
echo "  - Version files: package.json, project-model.json, project.pbxproj"
echo "  - DMG: hosted on GitHub Releases (not in git)"
echo ""

git diff --cached --stat

echo ""
echo "Ready to commit:"
echo "  git -C \"$REPO_ROOT\" commit -m \"v${VERSION}: Brief description [deploy]\""
echo "  git -C \"$REPO_ROOT\" push origin main"
echo ""

gate_end 0
