# Preflight Phase (Steps 0-1)

## Step 0: Pre-flight Checks

### 0a. CWD Guard
The invoking session may start in any directory, so enter the repo root first, then verify it:
```bash
cd $HOME/Documents/yenchat
[ "$(basename "$(pwd)")" = "yenchat" ] || { echo "Not in repo root"; exit 1; }
```

### 0b. Keychain Unlock
```bash
security unlock-keychain ~/Library/Keychains/login.keychain-db
```
If this prompts for password, enter it. A locked keychain causes misleading "timestamp service not available" errors during signing.

### 0c. Crash Triage
```bash
bash $HOME/Documents/yenchat/scripts/manual/12-check-recent-crashes.sh --days 3
```
- Exit 0: No untriaged crashes. Proceed.
- It scans macOS `.ips` reports and the `~/.local/state/yen/crash/*.yencrash` files of a YEN that links the engine, counting a `.yencrash` only when its main executable is `/Applications/YEN.app`, and prints `Scanned <n> .ips and <n> .yencrash file(s)`. With the engine's handler, a framework abort writes only the `.yencrash`; read its JSON header with `head -c 4000` and the unified log near its timestamp to triage it.
- Exit 1 with `ERROR: cannot read`: the scan did not run. Repair the access; no override applies.
- Exit 1: Crashes found. Triage each with `--triage <report>` or set `YEN_ALLOW_RECENT_CRASHES=1` for emergency override.

After triaging a crash report, mark it so later runs do not block on it: `bash $HOME/Documents/yenchat/scripts/manual/12-check-recent-crashes.sh --triage <report>.ips` (or `<report>.yencrash`) for one report, or `--triage-all` for every current report. Previously triaged reports are skipped automatically. `YEN_ALLOW_RECENT_CRASHES=1` is an emergency override only.

### 0d. Git State
```bash
git -C $HOME/Documents/yenchat status
```
Note any uncommitted changes. The release commit (Step 8) must include only release artifacts.

### 0e. GitHub Release Target

```bash
bash $HOME/Documents/yenchat/scripts/01-verify-release-target.sh
```

This gate verifies that `gh` is installed and signed in, that `8bittts/yenchat` is public, and that the session can push to it, which creating a release requires.

Do not wait for the post-notarization upload to discover a missing login or permission.
PF-06 checks the notarization profile and the Sparkle key here, because Step 5 builds with `--build-only` and `build-release.sh` then skips both checks.
The finalizer checks them again before its first signature.

## Step 1: Vendor Status (HARD GATE)

```bash
bash $HOME/Documents/yenchat/scripts/14-vendor.sh --check --release
```

Checks every vendor in `scripts/lib/vendor-manifest.sh` for upstream updates. `--release` changes one reading: a Ghostty `behind` is accepted when the committed `.ghostty-baseline` was pushed by a `vendor:` commit within the 24h window in `scripts/lib/release-vendor-window.sh`, the vendor, engine and app files hold no uncommitted work besides the version numbers, and that commit is on `origin/main` after a fresh fetch. The output then carries a `Release Window` block and `RAN|release-window|accepted_behind_commits=N ...`; the release ships the audited baseline and the newer upstream commits wait for the next `/update-yen` vendor phase. Unknown status, errors, a missing binary, a binary vendor behind, and a Ghostty baseline older than the window still block.

Default behavior:
- Exit 0: every vendor is current. Proceed to build phase.
- Missing vendor binary: run `bash $HOME/Documents/yenchat/scripts/14-vendor.sh`, then restart `/update-yen` from Step 0.
- Behind/unknown vendor: run the vendor phase again (Steps V1 to V4, including its audit), then restart from Step 0.

Read a non-zero exit from the `Summary` block, because three different states produce it:
- `Behind: 1` for Ghostty with a `Release Window` block reading `Refused: <reason>` means upstream moved after the vendor phase ran and the baseline did not qualify: the reason names the dirty file, the non-`vendor:` subject, the age past the window, or the unpushed commit. Fix that condition or run the vendor phase again; there is no env override.
- `Unknown:` above zero is a GitHub API or token failure (`gh auth status`), not a vendor state; fix it and rerun the check.
- `ERROR: Another workflow is running` is the shared `yen-workflow` lock held by a live `14-vendor.sh`, `10-update-ghostty.sh`, `build-release.sh` or `finalize-build.sh`; wait for that PID, never remove a live lock.

Pinned-by-rollback exception:
- If a vendor is reported behind and the current baseline commit matches `_docs/04-security.md` -> `Ghostty Rollback History`, the pin is deliberate and `/update-yen` may proceed from that materialized baseline. The ledger table is empty while no range is pinned, so the exception is dormant until a row exists; do not read an ordinary upstream-moved `Behind: 1` as this case.
- PF-04 records the raw check, so a run that proceeds under the exception carries a PF-04 FAIL into `summary`; re-record PF-04 with the ledger match as its command (a `grep` of the baseline commit against the ledger row) before continuing, or the final summary fails.
- No `YEN_ZIP_ALLOW_STALE_VENDORS` bypass exists. If a sub-script starts enforcing currency despite the documented pin, fix that script or add the row to the rollback ledger; do not invent an env override.
- Any other behind state blocks shipping.

Rollback-history warning:
- `14-vendor.sh --check` can warn when the fetched `current...main` range overlaps the rollback ledger.
- The warning is informational only. It records prior bad ranges, not a current hard block.
- `YEN_VENDOR_BLOCK_ON_ROLLBACK=1` makes that warning fail closed for update audits, but normal `/update-yen` preflight treats it as a warning.

This is a HARD GATE. Do not proceed unless vendors are current, Ghostty is accepted by the release window, or the pinned-by-rollback exception applies.

## Step 1b: Choose the Route

```bash
bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/release-route.sh
```

It compares `HEAD` with the last release commit and prints 1 `REASON|` line for each change that makes this a candidate release:

- **Engine:** YEN's own changes to it: `prepare-engine.sh`, a file of `scripts/lib/engine-prep/`, or a Zig overlay.
- **Sparkle:** the app's package, the tools that sign the feed, or `YEN-Info.plist`, which holds the feed address and the public key.
- **Signing:** the entitlements, the identity, the strip of the binaries or the signing phase.

A Ghostty bump alone is no reason, and the last line then says `ghostty=bumped`.
A bump that needs a corrected patch changes the engine too, so it is a candidate release.

`route=ordinary`: go on with Step 2.
With `ghostty=bumped`, BD-06 runs the whole native lane before the Package step, never a slice.

`route=candidate`: the build must pass the candidate gates, the guest runs and the update rehearsal before it is public.

1. Do Steps 2 to 4, and write the story of the week as in Step 8a. Commit the version files and both layers of copy as `v<version>: <notes>`, without `[deploy]`, because the generator and `tests/121` know a version only by such a subject. Run `bun scripts/gen-release-notes.ts`, commit `lib/release-notes/release-notes-data.ts` as `Generate the notes of v<version>`, and push. Only the release commit has `[deploy]`, and its day is the ship day. The records of a candidate name a commit.
2. Follow `_docs/16-rebuild.md` from "From a commit to a candidate ready for signing" to "Records of a released candidate". Then run "One command for every guest record", the 5 runs of "Keychain, repair scripts and a 1x display in the guest" and "Update rehearsal", and commit the records.
3. Tell the operator that the release waits for `/update-yen publish`, and name the 2 folders. The plain command ends here.

Never pick the ordinary route by hand after a `REASON|` line; only the operator may.

## Eval Checks

| Check ID | Description | Command |
|----------|-------------|---------|
| PF-01 | CWD is repo root | `[ "$(basename "$(pwd)")" = "yenchat" ]` |
| PF-02 | Keychain unlocked and signing identity usable | `TEST_BIN=$(mktemp) && echo 'int main(){return 0;}' | clang -x c -o "$TEST_BIN" - && source $HOME/Documents/yenchat/scripts/lib/signing-constants.sh && codesign --sign "$SIGNING_IDENTITY" "$TEST_BIN" >/dev/null 2>&1; rc=$?; rm -f "$TEST_BIN"; exit $rc` |
| PF-03 | No untriaged crashes | `bash $HOME/Documents/yenchat/scripts/manual/12-check-recent-crashes.sh --days 3` |
| PF-04 | Every vendor current, or Ghostty behind inside the release window, or pinned by rollback | `bash $HOME/Documents/yenchat/scripts/14-vendor.sh --check --release` |
| PF-05 | GitHub release target public and pushable | `bash $HOME/Documents/yenchat/scripts/01-verify-release-target.sh` |
| PF-06 | Notarization profile and Sparkle key answer (full mode only) | `source $HOME/Documents/yenchat/scripts/lib/signing-constants.sh && test -n "$(xcrun notarytool history --keychain-profile "$NOTARIZATION_PROFILE" --keychain "$NOTARIZATION_KEYCHAIN" 2>/dev/null)" && test -n "$($HOME/Documents/yenchat/tools/sparkle/bin/generate_keys -p 2>/dev/null)"` |
| PF-11 | The route is chosen from the changes since the last release (full mode only) | `set -o pipefail; bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/release-route.sh 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-route.out` |
