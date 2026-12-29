# Vendor Commit (Step V4)

Commit after Step V3 passed: VA-01 to VA-04. The vendor phase runs no app build and no project gates of its own, so nothing has compiled an adopted Swift change yet. Release Step 4's native slice and Step 5's build compile this commit minutes later, and Step 8 runs the `AGENTS.md` Required Gates on the tree that holds it before anything ships. The commit must exist and be pushed first, because Step 1's release window accepts a Ghostty baseline behind upstream only from a clean, pushed `vendor:` commit.

## Record the Engine

After a Ghostty bump, or a change to a patch or a Zig overlay, the app build refuses the engine until its record is renewed (`_docs/16-rebuild.md` → Engine).
A new library release already built zmx again in Step V2.
A later change in Step V3 to `yen-vt/vt-inputs.json`, `scripts/lib/vt-release.py` or `scripts/48-vendor-zmx.sh` changes the zmx build input id, so build zmx again first; the V2 run built it before that change:

```bash
bash $HOME/Documents/yenchat/scripts/48-vendor-zmx.sh
bash $HOME/Documents/yenchat/scripts/48-vendor-zmx.sh --print-input-id   # equals build_input_id in yen-terminal/.zmx-baseline
```

Then run VA-02 again, because its first result is older than the change.
Run these last, after every port and repair of Step V3, and stage what they write:

```bash
cd $HOME/Documents/yenchat && bun scripts/rebuild/86-candidate-root.ts --engine-build
bun scripts/rebuild/53-tracked-host.ts --write
bun scripts/rebuild/86-candidate-root.ts --engine-structure
bun scripts/rebuild/53-tracked-host.ts --check
```

Require these lines: `RAN|candidate-engine-build|version=<n> library=<digest>`, `RAN|tracked-host|write … engine=written`, `RAN|candidate-engine-structure|members=<n> symbols=<n>`, and a `RAN|tracked-host|check` line that ends in `findings=0`.
`engine=absent` in the last line means that the library was not judged.
The library holds the version of `public/stable/version.json` as code.
Release Step 5 builds it again after the version bump and admits it by its archive members and symbols, so the bump alone needs no new record.

Run VK-04 before staging to repeat [VC-02](vendor-check.md#eval-checks) against the resulting inventories with `python3 -I .agents/skills/update-yen/scripts/theme-review.py --check`.
Record the result through the same vendor eval.
Stop if the vendor update moved a theme pin or the comparison changed.

## Stage Explicitly

Stage what changed, by name. Baselines are the run's output; overlays, the pair manifest, and any repair edits are its source of truth and must land in the same commit, or a later `git checkout --` silently reverts the port.

```bash
git -C $HOME/Documents/yenchat status --porcelain
git -C $HOME/Documents/yenchat add -- ':(glob)yen-terminal/.*-baseline' yen-terminal/VENDOR_INFO.txt yen-terminal/.overlay-upstream-pairs.txt yen-terminal/overlays yen-terminal/customizations/notices/ThirdPartyComponents.txt yen-terminal/customizations/notices/ToolLibraries.txt yen-terminal/customizations/tool-libraries.json _docs/04-security.md yen-app rebuild/host rebuild/tracked rebuild/build/candidate/engine-structure.json yen-vt/vt-inputs.json
# plus every file a repair touched (yen-terminal/prepare-engine.sh, scripts/lib/engine-prep/, tests/, docs)
git -C $HOME/Documents/yenchat diff --cached --name-status
```

Confirm no sensitive files are staged (`.env*`, keys, credentials) and that `git status --porcelain` shows nothing left behind.
A changed baseline digest line can trip gitleaks `generic-api-key`, so run `gitleaks git --pre-commit --staged --no-banner` and require `no leaks found`.

## Commit and Push

Subject: `vendor: update <vendor-list> to <versions>` — for example `vendor: update ghostty to e8aa0986` or `vendor: update ghostty, yazi, zmx to latest`. Body bullets name the upstream range, any overlay repair, and the V2 and V3 receipts with their positive results. No AI attribution. Never put `[deploy]` in the subject; a vendor bump is native-only.

```bash
git -C $HOME/Documents/yenchat commit -F <message-file>
git -C $HOME/Documents/yenchat fetch -q origin && git -C $HOME/Documents/yenchat merge-base --is-ancestor origin/main HEAD
git -C $HOME/Documents/yenchat push origin main
```

On Claude Code the push to `main` needs `dangerouslyDisableSandbox: true` on that one Bash call (per-call override only); on Codex under `--yolo` it needs nothing. Verify with `git ls-remote origin refs/heads/main` equal to `git rev-parse HEAD`.

## Vendor Summary

Keep a summary for the final `/update-yen` report. All 4 vendors get a row every run — a vendor missing from the table reads as "not checked". Read the real values from `yen-terminal/.*-baseline`; the versions below are illustrative.

```
## Vendor Summary

| Vendor | Status | From | To |
|--------|--------|------|----|
| Ghostty | Updated | 8af6897c | e8aa0986 (4 commits) |
| libghostty-vt | Updated | 1.1.0 | 1.1.1 |
| Yazi | Current | v26.8.15 | — |
| zmx | Current | v1.0.1 | — |
```

For Ghostty, also state: commits ahead; whether overlays applied cleanly and what was repaired or retired; every V2 and V3 `RECEIPT gate=... result=PASS` line with its unit counts (a result is read from a positive field, never from a missing string); new Xcode targets or embedded bundles. The Step 12 release summary adds the Step 5 compile and the VF-01 AppleScript result for this bump.

## Upstream Changelog

Then report every upstream change in the range, per commit for Ghostty (`https://api.github.com/repos/ghostty-org/ghostty/compare/<old>...<new>`) and per release for binary vendors (GitHub release notes): a table with Commit/Version, Summary, Impact on YEN (NONE / LOW / MEDIUM / HIGH with one clause), and for each user-facing addition its Layer 4 disposition, followed by counts of fixes, features, and refactors and a list of anything touching an overlay anchor or customization.
Add one row per new `libghostty-vt` release, and quote the Layer 4 `baseline:` receipt of each audit under the table.
List each feature put to the operator with the answer, and each decision still open.

## Eval Summary

After the commit checks, run `bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/eval-phase.sh summary yen-vendor` and quote its `Result: PASS` line before the release starts at Step 0.

## Eval Checks

| Check ID | Description | Command |
|----------|-------------|---------|
| VK-01 | No untracked baselines | `[ "$(git -C $HOME/Documents/yenchat ls-files --others --exclude-standard -- 'yen-terminal/.*-baseline' \| wc -l \| tr -d ' ')" -eq 0 ]` |
| VK-02 | Tracked tree clean | `[ "$(git -C $HOME/Documents/yenchat status --porcelain \| /usr/bin/grep -v '^??' \| wc -l \| tr -d ' ')" -eq 0 ]` |
| VK-03 | Pushed | `[ "$(git -C $HOME/Documents/yenchat ls-remote origin refs/heads/main \| cut -f1)" = "$(git -C $HOME/Documents/yenchat rev-parse HEAD)" ]` |
| VK-04 | Before staging, require the resulting pins and inventories to match the reviewed themes | `cd "$HOME/Documents/yenchat" && python3 -I .agents/skills/update-yen/scripts/theme-review.py --check` |
