#!/bin/bash
# Finalize YEN.app Build
#
# Creates release packages from the host app that build-release.sh built
# (scripts/lib/host-app.sh), or from an app built and tested earlier (--app):
# 1. Signs the app with Developer ID
# 2. Notarizes with Apple
# 3. Creates DMG (primary distribution)
# 4. Generates the checksum, the version signature, the appcast (Sparkle update
#    feed) and its deltas
# 5. Uploads the DMG and the deltas to the version's GitHub Release
#
# Each file is made in a new folder under tmp/. They replace the ones in
# public/stable together, after the upload, so a run that fails before that
# leaves the live release files as they were.
#
# Output (local):
#   - yen-0XX.dmg (signed DMG containing signed/notarized app)
#   - yen-0XX.dmg.sha256
#   - appcast.xml (points to the GitHub Release DMG URL)
# Output (GitHub Release v<version> on 8bittts/yenchat):
#   - yen-0XX.dmg
#   - yen-0XX.dmg.sha256
#   - YENXXXX-YYYY.delta
#
# Usage: ./customizations/finalize-build.sh [--app <YEN.app> --commit <commit>] [--no-upload <folder> | --publish <folder>]
#   --app signs that app in place. It must come from a candidate pack
#   (rebuild/86-candidate-root.ts --pack): the pack's YEN-candidate-dSYMs.tar
#   must lie beside it, rebuild/build/candidate/pack.json must name that
#   archive and --commit, and its YENCommit must name --commit. Without --app,
#   the app must be the build of HEAD, with its dSYMs beside it.
#   --no-upload signs and notarizes as a release does, writes the image, its
#   checksum, the version files, the feed and the deltas to a new or empty
#   folder outside every git checkout, and stops. It uploads nothing and leaves public/stable as it is.
#   --publish uploads the files of such a folder and makes none of them again.
#   scripts/05-detect-failures.sh must pass on them first. It needs --app, the
#   app that the --no-upload run signed, and --commit. An app from a pack also
#   needs the records of the guest rehearsals of this image.

set -e
set -o pipefail

# These names are the options' own: a caller that exports one expects a run it
# does not get, such as a run that uploads.
for name in FINALIZE_APP FINALIZE_COMMIT FINALIZE_NO_UPLOAD FINALIZE_PUBLISH; do
    if [ -n "${!name+set}" ]; then
        echo "ERROR: $name is set in the environment; use the option" >&2
        exit 1
    fi
done
FINALIZE_APP=""
FINALIZE_COMMIT=""
FINALIZE_NO_UPLOAD=""
FINALIZE_PUBLISH=""
while [ $# -gt 0 ]; do
    case "$1" in
        --app)
            [ $# -ge 2 ] && [ -n "$2" ] || { echo "ERROR: --app needs a path" >&2; exit 1; }
            FINALIZE_APP="$2"
            shift 2
            ;;
        --commit)
            [ $# -ge 2 ] && [ -n "$2" ] || { echo "ERROR: --commit needs a commit" >&2; exit 1; }
            FINALIZE_COMMIT="$2"
            shift 2
            ;;
        --no-upload)
            [ $# -ge 2 ] && [ -n "$2" ] || { echo "ERROR: --no-upload needs a folder" >&2; exit 1; }
            FINALIZE_NO_UPLOAD="$2"
            shift 2
            ;;
        --publish)
            [ $# -ge 2 ] && [ -d "$2" ] || { echo "ERROR: --publish: no folder ${2:-given}" >&2; exit 1; }
            FINALIZE_PUBLISH="$(cd "$2" && pwd -P)"
            shift 2
            ;;
        *)
            echo "ERROR: Unknown argument: $1" >&2
            exit 1
            ;;
    esac
done
if [ -n "$FINALIZE_PUBLISH" ] && [ -n "$FINALIZE_NO_UPLOAD" ]; then
    echo "ERROR: --publish and --no-upload do not go together" >&2
    exit 1
fi
if [ -n "$FINALIZE_PUBLISH" ] && { [ -z "$FINALIZE_APP" ] || [ -z "$FINALIZE_COMMIT" ]; }; then
    echo "ERROR: --publish needs --app and --commit" >&2
    exit 1
fi
if [ -n "$FINALIZE_APP" ] && [ -z "$FINALIZE_COMMIT" ]; then
    echo "ERROR: --app needs --commit, the commit the app was built from" >&2
    exit 1
fi
if [ -n "$FINALIZE_APP" ]; then
    if [ ! -d "$FINALIZE_APP" ]; then
        echo "ERROR: --app: no app at $FINALIZE_APP" >&2
        exit 1
    fi
    FINALIZE_APP="$(cd "$FINALIZE_APP" && pwd -P)"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FINALIZE_CALLER_DIR="$PWD"
cd "$SCRIPT_DIR/.."
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Verify REPO_ROOT points to yenchat/ root (guards against CWD drift after zig build)
if [ ! -f "$REPO_ROOT/package.json" ] || [ ! -d "$REPO_ROOT/yen-terminal" ]; then
    echo "ERROR: REPO_ROOT mismatch (expected yenchat/, got $REPO_ROOT)"
    echo "Check that build-release.sh returns to yen-terminal/ after 'cd ghostty'"
    exit 1
fi
if [ -n "$FINALIZE_NO_UPLOAD" ]; then
    case "$FINALIZE_NO_UPLOAD" in /*) ;; *) FINALIZE_NO_UPLOAD="$FINALIZE_CALLER_DIR/$FINALIZE_NO_UPLOAD" ;; esac
    if ! NO_UPLOAD_PARENT="$(cd "$(dirname "$FINALIZE_NO_UPLOAD")" 2>/dev/null && pwd -P)"; then
        echo "ERROR: --no-upload: no folder $(dirname "$FINALIZE_NO_UPLOAD")" >&2
        exit 1
    fi
    FINALIZE_NO_UPLOAD="$NO_UPLOAD_PARENT/$(basename "$FINALIZE_NO_UPLOAD")"
    # One folder has many spellings, so ask the folders above it for a checkout.
    above="$NO_UPLOAD_PARENT"
    while :; do
        if [ -e "$above/.git" ]; then
            echo "ERROR: --no-upload: $FINALIZE_NO_UPLOAD lies in the git checkout $above" >&2
            exit 1
        fi
        [ "$above" != / ] || break
        above="$(dirname "$above")"
    done
    if [ -L "$FINALIZE_NO_UPLOAD" ] || { [ -e "$FINALIZE_NO_UPLOAD" ] && [ ! -d "$FINALIZE_NO_UPLOAD" ]; }; then
        echo "ERROR: --no-upload: $FINALIZE_NO_UPLOAD is not a folder" >&2
        exit 1
    fi
    mkdir -p "$FINALIZE_NO_UPLOAD"
    if [ -n "$(ls -A "$FINALIZE_NO_UPLOAD")" ]; then
        echo "ERROR: --no-upload: $FINALIZE_NO_UPLOAD is not empty" >&2
        exit 1
    fi
fi
source "$REPO_ROOT/scripts/lib/workflow-lock.sh"
source "$REPO_ROOT/scripts/lib/zip-notify.sh"
source "$REPO_ROOT/scripts/lib/release-files.sh"
init_shared_workflow_lock "$REPO_ROOT"

LOCK_KEY=$(printf '%s\n' "$REPO_ROOT" | cksum | awk '{print $1}')
FINALIZE_LOCK_DIR="${TMPDIR:-/tmp}/yen-finalize-build-${LOCK_KEY}.lock"
FINALIZE_LOCK_ACQUIRED=false

# Phase timing receipt, the same shape as build-release.sh prints:
#   TIMING|finalize-build|01-preflight=3s ... 04-dmg=214s ... total=301s
# release_finalize_lock prints it, because finalize-cleanup.sh replaces the
# EXIT trap once the staging paths exist and keeps only that call.
PHASE_TIMING_RECEIPT=""
PHASE_TIMING_CURRENT=""
PHASE_TIMING_STARTED=0
PHASE_TIMING_RUN_STARTED=$(date +%s)
phase_timing_open() {
    phase_timing_close
    PHASE_TIMING_CURRENT="$1"
    PHASE_TIMING_STARTED=$(date +%s)
}
phase_timing_close() {
    [ -n "$PHASE_TIMING_CURRENT" ] || return 0
    PHASE_TIMING_RECEIPT="${PHASE_TIMING_RECEIPT}${PHASE_TIMING_CURRENT}=$(( $(date +%s) - PHASE_TIMING_STARTED ))s "
    PHASE_TIMING_CURRENT=""
}
phase_timing_print() {
    phase_timing_close
    [ -n "$PHASE_TIMING_RECEIPT" ] || return 0
    echo "TIMING|finalize-build|${PHASE_TIMING_RECEIPT}total=$(( $(date +%s) - PHASE_TIMING_RUN_STARTED ))s"
    PHASE_TIMING_RECEIPT=""
}

release_finalize_lock() {
    phase_timing_print
    release_shared_workflow_lock
    if [ "$FINALIZE_LOCK_ACQUIRED" = true ] && [ -d "$FINALIZE_LOCK_DIR" ]; then
        rm -rf "$FINALIZE_LOCK_DIR"
    fi
}

acquire_finalize_lock() {
    acquire_yen_process_lock \
        "$FINALIZE_LOCK_DIR" \
        FINALIZE_LOCK_ACQUIRED \
        "finalize-build.sh" \
        "ERROR: Another finalize-build.sh process is running (pid {pid})
Wait for it to finish before starting a new packaging run." \
        "ERROR: Finalize lock exists without a PID file: $FINALIZE_LOCK_DIR
If no packaging process is running, remove the stale lock and retry." \
        "ERROR: Could not acquire finalize lock: $FINALIZE_LOCK_DIR" || exit 1
}

# Bash 3.2 gives the EXIT trap status 0 after a syntax error in a sourced file.
FINALIZE_DONE=""
IMAGE_IS_PUBLIC=""
finalize_exit_code() {
    if [ -n "$IMAGE_IS_PUBLIC" ]; then
        echo "ERROR: v$VERSION is already public, and public/stable still holds the files from before this run" >&2
        echo "  End the release with: finalize-build.sh --app $BUILD_PATH --commit $EXPECTED_COMMIT --publish $RELEASE_DIR" >&2
    fi
    if [ "$1" -eq 0 ] && [ -z "$FINALIZE_DONE" ]; then
        echo "ERROR: the run ended before its last step" >&2
        return 1
    fi
    return "$1"
}
trap 'FINALIZE_EXIT_CODE=$?; finalize_exit_code "$FINALIZE_EXIT_CODE" || FINALIZE_EXIT_CODE=$?; release_finalize_lock; exit "$FINALIZE_EXIT_CODE"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
acquire_shared_workflow_lock "finalize-build" || exit 1
acquire_finalize_lock

require_finalize_source() {
    if [ ! -f "$1" ] || [ ! -r "$1" ]; then
        echo "ERROR: Finalize source missing or unreadable: $1" >&2
        exit 1
    fi
}

FINALIZE_BUILD_PHASES=(
    "01-preflight.sh"
    "02-services.sh"
    "03-sign.sh"
    "04-dmg.sh"
    "05-metadata.sh"
    "06-appcast.sh"
    "07-upload.sh"
)
if [ -n "$FINALIZE_PUBLISH" ]; then
    FINALIZE_BUILD_PHASES=("01-publish.sh" "02-services.sh" "07-upload.sh")
fi
for phase in "${FINALIZE_BUILD_PHASES[@]}"; do
    require_finalize_source "$REPO_ROOT/scripts/lib/finalize-build-phases/$phase"
    bash -n "$REPO_ROOT/scripts/lib/finalize-build-phases/$phase" || exit 1
done
bash -n "$SCRIPT_DIR/generate-appcast.sh" || exit 1
for phase in "${FINALIZE_BUILD_PHASES[@]}"; do
    if [ "$phase" = "07-upload.sh" ]; then
        # Judge the files and not the status of the phases that made them. For
        # --publish, 05-detect-failures.sh has done this.
        if [ -z "$FINALIZE_PUBLISH" ]; then
            judge_release_files bun "$REPO_ROOT/scripts/release/check-feed.ts" "$RELEASE_DIR" "$BUILD_PATH" || exit 1
        fi
        [ -z "$FINALIZE_NO_UPLOAD" ] || continue
        require_rehearsal || exit 1
    fi
    phase_timing_open "${phase%.sh}"
    source "$REPO_ROOT/scripts/lib/finalize-build-phases/$phase"
done
phase_timing_close

# ============================================================================
# DONE
# ============================================================================

if [ -n "$FINALIZE_NO_UPLOAD" ]; then
    zip_notify "Release files ready" "v$VERSION $DMG_FILENAME, not uploaded"
    echo "  Release files for v$VERSION made, not uploaded"
    echo "RAN|finalize-build|uploaded=no files=$(ls -A "$RELEASE_DIR" | grep -c .) sha256=$DMG_SHA256 folder=$RELEASE_DIR"
    FINALIZE_DONE=1
    exit 0
fi

if [ "$RELEASE_DIR" != "$STABLE_DIR" ]; then
    echo "ERROR: the release files did not move to public/stable" >&2
    exit 1
fi
DMG_SIZE=$(du -sh "$DMG_PATH" | awk '{print $1}')
zip_notify "Release complete" "v$VERSION $DMG_FILENAME ($DMG_SIZE) uploaded; appcast published"
echo ""
echo "  Release packaged: v$VERSION ($DMG_FILENAME, $DMG_SIZE)"
echo "RAN|finalize-build|uploaded=yes files=$RELEASE_COUNT sha256=$DMG_SHA256 folder=$RELEASE_DIR"
FINALIZE_DONE=1
