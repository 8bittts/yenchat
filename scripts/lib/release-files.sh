#!/bin/bash
# Sourced by finalize-build.sh. What goes out is what was judged and rehearsed,
# and a version that GitHub holds is never replaced. Uses RELEASE_DIR,
# EXPECTED_COMMIT and DMG_SHA256 of the run.

source "$(dirname "${BASH_SOURCE[0]}")/release-constants.sh"

release_file_digests() {
    (cd "${1:?}" && find . ! -type d -print0 | sort -z | xargs -0 shasum -a 256)
}

# judge_release_files <command>: run the judge, and keep the digests of the
# files it read.
JUDGED_FILES=""
judge_release_files() {
    if ! JUDGED_FILES=$(release_file_digests "$RELEASE_DIR"); then
        echo "  ERROR: the files in $RELEASE_DIR cannot be read"
        return 1
    fi
    "$@" || return 1
    require_judged_files "$RELEASE_DIR"
}

require_judged_files() {
    if [ -z "$JUDGED_FILES" ] || [ "$(release_file_digests "$1")" != "$JUDGED_FILES" ]; then
        echo "  ERROR: the files in $1 are not the ones that were judged"
        return 1
    fi
}

# An app that is not the host build comes from a candidate pack, and the guest
# rehearsals must have passed with this image. An ordinary release has none.
require_rehearsal() {
    local answer
    if [ -z "$FINALIZE_APP" ] || [ "$FINALIZE_APP" -ef "$YEN_HOST_APP" ]; then
        return 0
    fi
    answer=$(bun "$REPO_ROOT/scripts/rebuild/125-guest-rehearsal.ts" --check --release "$RELEASE_DIR" 2>&1) || true
    if ! grep -Eq "^RAN\|guest-rehearsal\|.* archive=$DMG_SHA256 findings=0$" <<< "$answer"; then
        echo "  ERROR: no guest rehearsal of this image is recorded, so the candidate is not published: $answer"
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
        if [ ! -f "$RELEASE_DIR/$name" ] || [ "$digest" != "sha256:$(shasum -a 256 < "$RELEASE_DIR/$name" | cut -c1-64)" ]; then
            echo "  ERROR: release $tag already holds another $name; publish the judged files with --publish, or raise the version"
            return 1
        fi
    done <<< "$GITHUB_ASSETS"
}
