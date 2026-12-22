#!/bin/bash
# Sourced by finalize-build.sh. What goes out is what was judged and rehearsed,
# and a version that GitHub holds is never replaced. Uses RELEASE_DIR,
# EXPECTED_COMMIT and DMG_SHA256 of the run.

source "$(dirname "${BASH_SOURCE[0]}")/release-constants.sh"
source "$(dirname "${BASH_SOURCE[0]}")/version-utils.sh"

# require_full_gates: the caller exported no YEN name that a gate may read. A gate
# can count a check that such a name weakens as run, so an unknown name stops the
# run, and each name that a real run may carry is listed here.
require_full_gates() {
    local name
    for name in $(compgen -e | grep -E '^(_?YEN_|SIGNATURE_OPENSSL_BIN_CACHE$)'); do
        [ -n "${!name}" ] || continue
        case "$name" in
            # A pane of YEN gives these to its shell; no gate reads them.
            YEN_BIN_DIR | YEN_RESOURCES_DIR | YEN_SHELL_* | YEN_SURFACE_ID | YEN_VERSION | YEN_WELCOME_SHOWN) continue ;;
            YEN_IDE_LAST_* | YEN_QUICK_TERMINAL | YEN_PERSISTENT_SESSION | YEN_PERSISTENT_SESSION_ZMX) continue ;;
            # The places of the host build and the symbols, the notices, the wait
            # for GitHub's address, and the lock of build-release.sh or this run.
            YEN_HOST_WORK | YEN_SYMBOL_ARCHIVE_DIR | YEN_ZIP_NOTIFY | YEN_RELEASE_URL_VERIFY_* | YEN_SHARED_WORKFLOW_LOCK_TOKEN) continue ;;
            YEN_*_GATE_MODE) [ "${!name}" != enforce ] || continue ;;
        esac
        echo "  ERROR: $name=${!name} can weaken a gate, so this run does not start; unset it"
        return 1
    done
}

release_file_digests() {
    (cd "${1:?}" && find . ! -type d -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256)
}

# judge_release_files <command>: run the judge, and keep the digests of the
# files it read. An exit status alone proves no judgment, so the judge must
# leave its receipt: gate 05 its own and the count of the feed judge it runs.
# Gate 05 may skip only its summary of the git changes.
JUDGED_FILES=""
judge_release_files() {
    local output receipt skipped receipts=("^RAN\|release-feed\|build=$(get_version_int "$VERSION") files=[1-9][0-9]*\$")
    case "$*" in
        *05-detect-failures.sh*)
            receipts=('^RECEIPT gate=05-detect-failures ran=[1-9][0-9]* skipped=[01] .*result=PASS$'
                '^RAN\|consistency\|.* feed_files=[1-9][0-9]*$')
            ;;
    esac
    if ! JUDGED_FILES=$(release_file_digests "$RELEASE_DIR"); then
        echo "  ERROR: the files in $RELEASE_DIR cannot be read"
        return 1
    fi
    if ! output=$("$@" 2>&1); then
        echo "$output"
        return 1
    fi
    echo "$output"
    for receipt in "${receipts[@]}"; do
        if ! grep -Eq "$receipt" <<< "$output"; then
            echo "  ERROR: the judge of the release files left no receipt: $receipt"
            return 1
        fi
    done
    if skipped=$(grep '^SKIP|' <<< "$output" | grep -v '^SKIP|git-state|'); then
        echo "  ERROR: gate 05 skipped a check of the release: $skipped"
        return 1
    fi
    require_judged_files "$RELEASE_DIR"
}

judged_file_names() {
    sed 's#^[0-9a-f]*  \./##' <<< "$JUDGED_FILES"
}

require_judged_files() {
    if [ -z "$JUDGED_FILES" ] || [ "$(release_file_digests "$1")" != "$JUDGED_FILES" ]; then
        echo "  ERROR: the files in $1 are not the ones that were judged"
        return 1
    fi
}

# read_candidate: set CANDIDATE to the commit of the pack record when VERSION is
# the version that commit holds, and to nothing for an ordinary release. The
# record is tracked, so its absence is a fault and not an ordinary release.
CANDIDATE=""
read_candidate() {
    local pack="$REPO_ROOT/rebuild/build/candidate/pack.json" commit version
    CANDIDATE=""
    if ! is_valid_release_version "$VERSION"; then
        echo "  ERROR: '$VERSION' is no release version"
        return 1
    fi
    commit=$(/usr/bin/plutil -extract commit raw -o - "$pack" 2>/dev/null) || commit=""
    if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]] ||
        ! version=$(git -C "$REPO_ROOT" show "$commit:public/stable/version.json" 2>/dev/null | /usr/bin/plutil -extract version raw -o - - 2>/dev/null) ||
        ! is_valid_release_version "$version"; then
        echo "  ERROR: $pack does not say which version is the candidate (commit ${commit:-unreadable}, version ${version:-unreadable})"
        return 1
    fi
    [ "$version" != "$VERSION" ] || CANDIDATE="$commit"
}

# The candidate goes public only as the files that the guest rehearsals judged,
# so a run that makes files must not upload them. Each run for its version works
# on the app of the pack.
require_candidate_route() {
    read_candidate || return 1
    [ -n "$CANDIDATE" ] || return 0
    if [ -z "$FINALIZE_PUBLISH" ] && [ -z "$FINALIZE_NO_UPLOAD" ]; then
        echo "  ERROR: v$VERSION is the candidate that the pack record names, so this run must not upload it"
        echo "  Make its files: finalize-build.sh --app <YEN.app of the pack> --commit $CANDIDATE --no-upload <folder>"
        echo "  Rehearse them, then: finalize-build.sh --app <the same YEN.app> --commit $CANDIDATE --publish <folder>"
        return 1
    fi
    if [ -z "$FINALIZE_APP" ] || [ "$EXPECTED_COMMIT" != "$CANDIDATE" ]; then
        echo "  ERROR: v$VERSION is the candidate that the pack record names, so this run needs --app <YEN.app of the pack> --commit $CANDIDATE"
        return 1
    fi
}

# require_pack_app <signed app>: it is the app of the pack with new signatures.
require_pack_app() {
    local answer
    answer=$(bun "$REPO_ROOT/scripts/rebuild/09-signed-candidate.ts" --shipped "$1" 2>&1) || true
    if ! grep -Eq '^RAN\|signed-candidate\|shipped files=[1-9][0-9]* .*findings=0$' <<< "$answer"; then
        echo "  ERROR: $1 is not the app of the pack: $answer"
        return 1
    fi
    echo "$answer"
}

# What 04-dmg.sh puts in the image beside the app.
IMAGE_FILES=".
./.DS_Store
./.background
./.background/background.png
./.background/background@2x.png
./Applications"

# require_pack_image <image>: the app in the image is the app of the pack, and no
# other is there, because Sparkle installs the first YEN.app that it finds.
require_pack_image() {
    local mount output status=0
    mount=$(mktemp -d "${TMPDIR:-/tmp}/yen-release-image.XXXXXX") || return 1
    if ! output=$(hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$1" 2>&1); then
        rmdir "$mount"
        echo "  ERROR: could not mount $1: $output"
        return 1
    fi
    output=$(cd "$mount" && find . -path ./YEN.app -type d -prune -o -print | LC_ALL=C sort) || output=""
    if [ "$output" != "$IMAGE_FILES" ]; then
        echo "  ERROR: $1 holds other files than 04-dmg.sh puts there:"
        LC_ALL=C comm -3 <(echo "$IMAGE_FILES") <(echo "$output")
        status=1
    fi
    require_pack_app "$mount/YEN.app" || status=1
    hdiutil detach "$mount" -force >/dev/null 2>&1 || { echo "  ERROR: could not detach $mount"; return 1; }
    rmdir "$mount" 2>/dev/null || true
    return "$status"
}

# Asked before the first upload: the app given, the app in the image and the
# records of its rehearsals.
require_rehearsal() {
    local answer
    require_candidate_route || return 1
    [ -n "$CANDIDATE" ] || return 0
    require_pack_app "$FINALIZE_APP" || return 1
    require_pack_image "$RELEASE_DIR/$DMG_FILENAME" || return 1
    answer=$(bun "$REPO_ROOT/scripts/rebuild/125-guest-rehearsal.ts" --check --release "$RELEASE_DIR" 2>&1) || true
    if ! grep -Eq "^RAN\|guest-rehearsal\|.* archive=$DMG_SHA256 findings=0$" <<< "$answer"; then
        echo "  ERROR: no guest rehearsal of these files is recorded, so the candidate is not published: $answer"
        return 1
    fi
}

# The release tag names the commit the app was built from, so GitHub must have it.
require_commit_on_github() {
    local answer
    if ! answer=$(gh api "repos/$GITHUB_RELEASES_REPO/commits/$1" --jq .sha 2>&1) || [ "$answer" != "$1" ]; then
        echo "  ERROR: commit $1 is not on GitHub, so the release cannot name it: $answer"
        return 1
    fi
}

# require_github_agrees <tag>: GitHub holds nothing of this version, or a tag on
# the built commit and files equal to those in RELEASE_DIR. Sets GITHUB_RELEASE
# and GITHUB_ASSETS, a line "<name> <digest>" for each file.
require_github_agrees() {
    local tag="$1" refs commit name digest
    GITHUB_RELEASE=yes
    if ! GITHUB_ASSETS=$(gh release view "$tag" --repo "$GITHUB_RELEASES_REPO" --json assets \
        --jq '.assets[] | "\(.name) \(.digest)"' 2>&1); then
        if ! grep -qi "release not found" <<< "$GITHUB_ASSETS"; then
            echo "  ERROR: Could not read GitHub Release $tag: $GITHUB_ASSETS"
            return 1
        fi
        GITHUB_RELEASE=""
        GITHUB_ASSETS=""
    fi
    if ! refs=$(gh api "repos/$GITHUB_RELEASES_REPO/git/matching-refs/tags/$tag" \
        --jq ".[].ref | select(. == \"refs/tags/$tag\")" 2>&1); then
        echo "  ERROR: Could not read the tag $tag: $refs"
        return 1
    fi
    if [ -n "$refs" ]; then
        if ! commit=$(gh api "repos/$GITHUB_RELEASES_REPO/commits/$tag" --jq .sha 2>&1) || [ "$commit" != "$EXPECTED_COMMIT" ]; then
            echo "  ERROR: the tag $tag is on commit $commit, not on $EXPECTED_COMMIT"
            return 1
        fi
    elif [ -n "$GITHUB_RELEASE" ]; then
        echo "  ERROR: GitHub holds a release $tag without a tag"
        return 1
    fi
    while read -r name digest; do
        [ -n "$name" ] || continue
        if [[ "$digest" != sha256:* ]]; then
            echo "  ERROR: GitHub gives no digest of $name in release $tag; wait until it does"
            return 1
        fi
        if [ ! -f "$RELEASE_DIR/$name" ] || [ "$digest" != "sha256:$(shasum -a 256 < "$RELEASE_DIR/$name" | cut -c1-64)" ]; then
            echo "  ERROR: release $tag already holds another $name ($digest), and this run replaces nothing"
            echo "  If an upload of this release was cut off, delete that file and run again:"
            echo "    gh release delete-asset $tag $name --repo $GITHUB_RELEASES_REPO"
            echo "  If users could already download it, raise the version."
            return 1
        fi
    done <<< "$GITHUB_ASSETS"
}

# require_github_holds <tag> <name>...: ask GitHub again, and require the tag, the
# digests and these files.
require_github_holds() {
    local tag="$1" name
    shift
    require_github_agrees "$tag" || return 1
    for name in "$@"; do
        if ! grep -q "^$name " <<< "$GITHUB_ASSETS"; then
            echo "  ERROR: release $tag holds no $name after its upload"
            return 1
        fi
    done
}
