---
name: update-yen
description: Full YEN maintenance update and release cut. Update YEN's Bun packages and Sparkle, then every vendored dependency (Ghostty source plus the tools in scripts/lib/vendor-manifest.sh) with a 6-layer breaking-change audit, then build once, sign, notarize, and ship a new YEN desktop release with its blog.yen.chat release notes in one commit, with fail-fast gates and machine-evaluable verification. Runs on autopilot, taking majors and minors by default, with breaking-change review and fixes; its one question asks the operator to adopt or opt out of each upstream feature YEN lacks. Invoke with /update-yen or $update-yen for the deps phase, the vendor phase and a full release, /update-yen publish to publish a build that is already signed, notarized and rehearsed, with no updates and no new build, or /update-yen local for an incremental compile and verify that ships nothing.
---

# YEN Update Skill

**One skill, one path.** `yenchat/.agents/skills/update-yen` is the file set. Claude discovers it as a project skill inside this repo and reaches it from any other directory through the global pointer command `~/.claude/commands/update-yen.md`; Codex reaches it through the `~/.codex/skills/update-yen` symlink. There is deliberately no `~/.claude/skills/update-yen` link, because a user-scope link into this repo lists the skill twice in the picker here, while a same-name command does not. The pointer carries no workflow content.
Publish mode reads this skill in the checkout of the release branch until Step P1 has merged it, because the skill on `main` can lack the mode.

**Runs from any directory.** The invoking session may start in any project. Before Step D1, `cd $HOME/Documents/yenchat`; the CWD guard below then holds, and every script and git call already uses that absolute root.

**One entry point.** `/update-yen` is the only maintenance path for yenchat: the deps phase (Steps D1 to D6) runs first, then the vendor phase (Steps V1 to V4), then the release cut. `/update-projs` does not cover yenchat. YEN is in maintenance mode (`AGENTS.md` → Maintenance Mode), and this skill is its update and release path.

**Mirror Update Rule:** Any change to `/update-yen` behavior, gates, counts, phase names, eval requirements, local/full mode routing, deps guidance, vendor guidance, or release guidance lands in `.agents/skills/update-yen/SKILL.md` and the affected `references/*` file in the same commit. `tests/119-vendor-process-guardrails.test.ts` pins the deps and vendor phases and `tests/120-zip-process-guardrails.test.ts` pins the release; when this rule itself changes, update `AGENTS.md` and those tests in the same commit.

**Runtime Sync Rule:** `~/.claude/commands/update-yen.md` is the one short pointer, and `8leeai/_global/claude-commands/update-yen.md` is its committed backup; refresh the backup in the same change (`cp`, then `cmp`) whenever the pointer text changes.

## Success Criteria

**Outcome:** every Bun package, the Sparkle tools and the app's Sparkle package at their latest allowed versions with the `deps:` commit pushed, then every manifest vendor at its latest upstream with overlays verified and the `vendor:` commit pushed, then a signed, notarized, Sparkle-ready DMG uploaded to its GitHub Release with matching version metadata committed and pushed to main.

**Process:**
- 6-layer audit for Ghostty; layers 3-6 for every other vendor, with an audit log handed to `verify-audit-layers.sh`
- Every full run compares Ghostty themes and requires VC-01 and VC-02 before leaving V1, including when all vendors are current.
- Every full run reads the changes of the [community project list](../../../_docs/04-security.md#community-terminal-projects) at V1 and puts its ideas in the final summary (`references/vendor-check.md`)
- Layer 4 reads both upstream projects, the Ghostty compare range in the audit of `ghostty` and the new `libghostty-vt` release in the audit of `vt`, gives each upstream addition one disposition, and asks the operator to adopt or opt out of each one YEN lacks, hides or changes; its finding carries the `baseline:` receipt, and `verify-audit-layers.sh` fails without it (`_docs/04-security.md` → Ghostty Feature Baseline)
- Layer 4 also runs the tracked-host checks against the new pin: `scripts/rebuild/35-inherited-bump.ts` needs a disposition for every changed, renamed, removed or new inherited upstream file, and `scripts/rebuild/36-upstream-surface.ts` needs one for every added config key, keybind action, action tag, CLI action and exported function; the run asks the operator about each addition, and `verify-audit-layers.sh` fails without both `RAN|` receipts (`_docs/16-rebuild.md` → Upstream tracking for the tracked host)
- Every hard gate must pass before the next phase begins
- Eval checks run after each phase; any FAIL stops the workflow
- `verify-agent-work.sh` confirms the staged release set and the published, clean result
- Artifact fingerprint coverage includes paths, code-signature metadata, Mach-O strings, the symbol tables of YEN's own executables, the bundled shell CLI (`Contents/Resources/bin/yen`), and locale catalogs

**Style:**
- Commit message format: `deps: <summary>` for the deps phase, `vendor: ...` for the vendor phase, `v<version>: <description> [deploy]` for the release
- Explicit file staging only (never `git add .` or `git add -A`)
- CWD guards respected (repo root for most steps; build entrypoints invoked by absolute path)
- Claude Code default-branch pushes must pass `dangerouslyDisableSandbox: true` on the Bash call; the sandbox heuristic can block `git push origin main` even when broad permissions are enabled.

**Efficiency:**
- **Minimal repair.** When an overlay anchor drifts, make the smallest change that restores the gate: re-anchor the `.old`/`.new` pair, or retire the patch with the checklist in `references/vendor-audit.md` Layer 6. Hardening the gate does not need — new shared libraries, extra release gates, broader suites, tool refreshes — stays out of the run and out of `_docs/todos.md`; name it in the final summary. Investigate only the compare-range files and the anchored file.
- **One build per run.** The vendor phase never builds the app; it builds `zmx`, and the engine library for its record. Release Step 5's clean build is the only app build in a full run and the compile gate for the `vendor:` commit; Steps 4 to 8 also own the component gate, the native slice, the artifact scans and the AppleScript check, so the vendor phase repeats none of them.
- **One gate run.** Step 8 runs the `AGENTS.md` Required Gates once (RL-04) on the final tree, which holds the `vendor:` commit. The vendor phase runs only the suites that read what it writes (VA-02).
- **One release commit and push.** The weekly story, the generated notes and the CSP hashes ride in the `v<version>` commit, so one push and one production deploy publish the build and its notes.
- `/update-yen local` skips the deps phase, the vendor phase, signing, notarization, DMG, and upload, and uses `scripts/native/01-macos-smoke.sh --local` as the canonical non-shipping loop
- `YEN_PREBUILD_COMPONENT_GATE_MODE=off` when Step 4 already ran verification
- Step 4 of a release sets `YEN_COMPONENT_XCODE_REGRESSION_MODE=always`, so its native `xcodebuild` slice always runs; it fails without the engine library, which Step V4 builds after a Ghostty bump. The default, `auto`, skips the slice when no native file changed since the last release, and local mode keeps it

## Mode Routing

| Invocation | Mode | Behavior |
|-----------|------|----------|
| `/update-yen` | full | Deps phase (Bun packages, `bun audit`, Sparkle, gates, `deps:` commit, push), then the vendor phase (check, update, audit, `vendor:` commit, push), then a new release cut: build + sign + notarize + DMG + verify + upload + release notes + gates + commit + push |
| `/update-yen publish <files> <release>` | publish | No updates and no new build. Takes the release files that a rehearsal used, proves that they are the signed, notarized and rehearsed build, merges and pushes the source, publishes the files, then runs release notes + gates + commit + push + live checks |
| `/update-yen local` | local | Incremental build only: compile + verify. No signing, no ship. |

Local mode uses `bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --local` and never ships or updates packages or vendors. Vendor status alone, with no downloads, is `bash $HOME/Documents/yenchat/scripts/14-vendor.sh --check`; it is a read, not a mode.
Publish mode follows `references/zip-publish.md` alone, which names each step it borrows from the other references.
PF-12 checks acceptance before the source push, and RL-06 verifies both deferred rows against the published release.
The plain command never publishes a rehearsed build: it updates, builds and signs another one, so Step D1 stops when a rehearsed version waits.

**Two routes for a full run.** Step 1b runs `scripts/release-route.sh`. A change of YEN's own engine patches, Sparkle or signing makes a candidate release: it is built, judged and rehearsed in the order of `_docs/16-rebuild.md`, and ships with `/update-yen publish`. Every other release takes the ordinary route through Steps 2 to 12, with no guest run. A Ghostty bump alone stays ordinary, and then the whole native lane runs before the Package step.

## Phase Map

| Phase | Steps | Reference | Scripts Called |
|-------|-------|-----------|---------------|
| deps | D1-D6 | `references/deps-update.md` | `bunx npm-check-updates`, `bun audit`, Sparkle refresh, `bun run check:full`, git commit/push |
| vendor check | V1 | `references/vendor-check.md` | `14-vendor.sh --check` |
| vendor update | V2 | `references/vendor-update.md` | `14-vendor.sh`, individual vendor scripts |
| vendor audit | V3 | `references/vendor-audit.md` | 6-layer audit (Ghostty), layers 3-6 (others), vendor-output suites |
| vendor commit | V4 | `references/vendor-commit.md` | git add/commit/push, vendor summary, upstream changelog |
| preflight | 0-1 | `references/zip-preflight.md` | `manual/12-check-recent-crashes.sh`, `01-verify-release-target.sh`, `14-vendor.sh --check --release`, `release-route.sh` |
| build | 2-5 | `references/zip-build.md` | `03-verify-components.sh` (teed), `build-release.sh`, `rebuild/20-baseline-capture.ts`, `rebuild/22-baseline-compare.ts`, `finalize-build.sh --no-upload`, `scripts/native/01-macos-smoke.sh` |
| verify | 6-7 | `references/zip-verify.md` | `manual/16-verify-applescript-if-needed.sh`, `finalize-build.sh --publish` (runs `05-detect-failures.sh` first), `07-stage-release.sh` |
| publish (publish mode only) | P1-P5 | `references/zip-publish.md` | `rebuild/125-guest-rehearsal.ts`, `rebuild/09-signed-candidate.ts`, `finalize-build.sh --publish`, then Steps 7 to 12 |
| release | 8-12 | `references/zip-release.md` | `scripts/gen-release-notes.ts`, `bun run check:full` + react-doctor (RL-04), git commit/push (`finalize-build.sh` runs earlier: Step 5 makes the release files, and Step 6b publishes them) |

Load only the reference file for the current phase. Do not preload all references.
Step D2 decides the deps phase: nothing outdated skips Steps D3 to D6 and goes to Step V1. After both V1 checks and the community review, exit 0 (all current) skips Steps V2 to V4 and requires the vendor summary to pass before Step 0. Recovery patterns live in `references/vendor-troubleshooting.md`, and audit conflict resolution in `references/vendor-audit-decision-matrix.md`; Yazi title recovery follows the `ind-app-title` subscriber, not the retired static key.
Step 5 compiles the app for arm64 only, the one architecture macOS 27 runs on; a Swift isolation error surfaces there.

**Release notes are a required part of the release commit, not optional docs.** Step 2 writes the version's factual line in `RELEASE_COPY`, which the signed feed carries, and Step 8 creates or refreshes the current Monday-start `RELEASE_WEEK_COPY` story, one theme for the week; do not concatenate every build into a feature inventory. `references/zip-release.md` Step 8 owns how to write it.
Step 8 generates the notes against the pending release commit, runs the gates once, and commits the copy, the generated data and the CSP hashes with the release artifacts in the `v<version>` commit. RL-01 and `verify-agent-work.sh release` read the newest matching versioned release commit, not `HEAD`, so a commit on top cannot hide a missing release commit. See `_docs/10-gtm.md` -> "Release Notes".
Verify the published manual on the homepage and the permanent redirect from the former docs route.

## Vendor Roster

`scripts/lib/vendor-manifest.sh` is the single roster; this skill does not restate it. Read it with `command grep -E '^[[:space:]]*"?[a-z]+\|' scripts/lib/vendor-manifest.sh`. Each record gives key, type, and update script; the baseline is `yen-terminal/.<key>-baseline` and binaries land in `yen-terminal/customizations/vendor/<key>/`. The human-readable table lives in `scripts/00-scripts-readme.md` → Vendor Registry.

## Vendor Phase Gates

Automatic fail-fast gates in `14-vendor.sh` and `10-update-ghostty.sh`:

- **Toolchain preflight** (`14-vendor.sh`, Ghostty branch, through `scripts/lib/zig-toolchain.sh`): resolves the newest signed commit on Ghostty `main` (a rebase merge can leave the head unsigned; none signed in the newest 100 fails closed), reads its `build.zig.zon` through `scripts/lib/upstream.sh`, and compares the incoming pin with local `zig version` before downloading that same commit. Fetch failures, missing pins, and unreadable local versions fail closed. On mismatch, install the toolchain with the printed `zigup fetch` command instead of setting `YEN_VENDOR_SKIP_TOOLCHAIN_PREFLIGHT=1`. `validate-environment.sh` shares the pin comparison before each build.
- **Stale binary recovery** (`14-vendor.sh`): an installed `.version` differing from the baseline requires a verified download of the baseline version. Check mode reports it as missing readiness. Matching-version digest mismatches still fail closed, including with `--force`.
- **Upstream provenance** (`vendor-binary.sh`, `10-update-ghostty.sh`): binary assets must match GitHub release-asset digest metadata, source tags resolve to immutable commit archives, and Ghostty commits must carry verified forge status. A forge-verified new commit pins its archive digest on first fetch (`reason=pin-on-first-fetch` in `tmp/vendor-integrity-audit.log`); unavailable or mismatched provenance fails closed through the audited integrity override. The pin lives in `.ghostty-baseline`, which a rollback restores, so a retried fetch of the same commit is pinned again as a first fetch — compare the two `pin-on-first-fetch` digests in the audit log before trusting a retry.
- **Signed library release** (`scripts/49-vendor-vt.ts`): the key in `yen-vt/vt-inputs.json` must have signed the release's checksum list and framework, and every file must have its listed digest. The script never writes the key, refuses an older version, and changes no file after a failure. It runs before zmx, which is built from the library.
- **Rollback-history check** (`14-vendor.sh`, Ghostty branch): compares the fetched `current...main` range against `_docs/04-security.md` → `Ghostty Rollback History` and warns on overlap. Warning-only by default; audit Layer 4 is the real gate. Hard block: `YEN_VENDOR_BLOCK_ON_ROLLBACK=1`. The compare body goes to the matcher as a file, never the environment, because a wide range overflows `ARG_MAX`; a check that cannot run prints `Rollback-history check failed` and blocks under the same flag.
- **Pre-overlay structural diff** (`10-update-ghostty.sh` `[3a/5]`, only when a fresh tree was downloaded): normalizes YEN's documented `overlays/build.zig` customizations (`// YEN:` comments, `libyen-vt.a` / `yen-vt-static.lib`, `include/yen`, `<yen/vt.h>`) with `scripts/lib/normalize-overlay-buildzig.py`, diffs the result against pristine upstream `build.zig`, and enumerates file-replacing overlays that diverge — before `prepare-engine.sh` hides the drift. `build.zig` drift is a hard fail; bypass `YEN_VENDOR_SKIP_BUILDZIG_DRIFT=1`. Post-overlay diffs of `ghostty/` against `overlays/` are always empty and prove nothing; read the `[3a/5]` receipt lines instead.
- **Build-overlay upstream tripwire** (same phase): `yen-terminal/.overlay-upstream-pairs.txt` pins the SHA256 of upstream's copy of every engine file a whole-file overlay replaces (the Zig build files, including `src/build/LibtoolStep.zig`); `scripts/rebuild/35-inherited-bump.ts` watches the app's upstream files. Read the live pair count with `command grep -cvE '^[[:space:]]*(#|$)' yen-terminal/.overlay-upstream-pairs.txt`, never `wc -l`. Structural breaks (overlay or upstream counterpart missing) are not covered by the content-drift waiver and need `YEN_VENDOR_ACCEPT_OVERLAY_PAIR_LOSS=1` after review; content drift is waived via `YEN_VENDOR_ACCEPT_OVERLAY_CONTENT_DRIFT=1` after review. Port drift from the forge compare range (`<baseline>...<new>`), never from a local diff, because an aborted run leaves the previous tree with overlays applied. Immediately before Step V4 confirm the port survived with `git status --porcelain -- yen-terminal/overlays`; another agent can stash a dirty tree.
- **Engine patch plan** (`scripts/lib/engine-prep/patch-plan.py`, run by `yen-terminal/prepare-engine.sh`): checks every patch of `scripts/lib/engine-prep/patch-plan.json` before it writes a file, so one run reports every missing target, moved anchor and half-patched file. Count the patches from the plan, never from a remembered number. Guarded by `tests/475-engine-preparation.test.ts`.
- **Baseline snapshot/revert hint** (`scripts/native/01-macos-smoke.sh --local|--build-only`): snapshots `.ghostty-baseline`, `VENDOR_INFO.txt`, `_docs/04-security.md` before the build and prints the exact `git checkout --` command on failure. No auto-revert.
- **Ghostty upstream plumbing** (`scripts/lib/upstream.sh`): single source of Ghostty upstream coordinates (`forge_github` adapter today). `YEN_UPSTREAM_HOST` / `OWNER` / `REPO` / `FORGE` exist for parity testing and forge cutover only.
- **No-write parity snapshot** (`scripts/40-vendor-parity-snapshot.sh`): `--baseline <path>` before a no-op plumbing edit, `--verify <path>` after, to prove `14-vendor.sh --check` decisions did not drift.
- **Output pin on a no-op run** (`14-vendor.sh`): a run with nothing to download checks each vendored tool (`yazi`, `zmx`) against its baseline `output_sha256`; a missing or mismatched pin fails through the integrity gate.

## Release Preflight Gates

The release inherits the vendor phase's hardening via `build-release.sh` and `14-vendor.sh --check --release`:

- **GitHub release-target check** (`scripts/01-verify-release-target.sh`): verifies the release repository is reachable, public, and pushable by the current `gh` session before build and notarization.
- **Notarization credential check** (PF-06): requires successful, non-empty `notarytool history` output and the Sparkle key before compile work; `finalize-build.sh` repeats both before its first signature. `build-release.sh` checks them only without `--build-only`.
- **Zig version check (toolchain preflight)** (`validate-environment.sh`, Step 1/9 of `build-release.sh`): compares local `zig version` to `yen-terminal/ghostty/build.zig.zon` `.minimum_zig_version`; fails fast with a `zigup fetch <version>` recovery command on mismatch. Bypass: `YEN_SKIP_ZIG_VERSION_CHECK=1`.
- **Stable Xcode policy** (`validate-environment.sh`; guards every smoke and release build, as the SDK linker probe does): rejects beta and release-candidate Xcode selections before any build work. Select `/Applications/Xcode.app`, or use `YEN_ALLOW_PRERELEASE_XCODE=1` only for an explicit non-release experiment.
- **SDK linker probe** (`build-release.sh`, before every `zig build`): compiles a trivial libSystem-using program to confirm the Xcode SDK resolves Zig's linker symbols; activates the synthetic-sysroot + xcrun-wrapper workaround on probe failure even when the top-`targets:` heuristic says the SDK looks fine. Bypass: `YEN_SKIP_ZIG_SDK_WORKAROUND=1`.
- **Step 1 vendor gate** (`14-vendor.sh --check --release`; `references/zip-preflight.md` owns the details): the rollback-history warning (a fetched `current...main` range overlapping `_docs/04-security.md` → `Ghostty Rollback History`) is informational; the release window accepts a Ghostty `behind` only for a pushed, clean `vendor:` baseline inside the constant 24h window in `scripts/lib/release-vendor-window.sh`; the pinned-by-rollback exception covers a baseline that matches a rollback-history row. Everything else that is behind, unknown or missing blocks, with no env override.
- **Baseline revert hint**: the smoke wrapper's snapshot (Vendor Phase Gates above) does not fire for shipping Step 5, because `build-release.sh` is called directly and Step 1 already blocks in-flight vendor changes.

## Eval Protocol

The deps phase, the vendor phase and the release keep separate eval namespaces, so a release restart from Step 0 never re-runs or borrows an earlier phase's evidence. `yen-deps` and `yen-vendor` name those phases' records and `tmp/skill-telemetry/yen-deps-*` and `yen-vendor-*` files; they are not skills.

```bash
E=$HOME/Documents/yenchat/.agents/skills/update-yen/scripts/eval-phase.sh
bash "$E" begin yen-deps                                         # once, at Step D1
bash "$E" check yen-deps <CHECK_ID> "<description>" "<command>"   # references/deps-update.md Eval Checks
bash "$E" summary yen-deps                                       # after Step D6, or after DP-03 when nothing is outdated
bash "$E" begin yen-vendor                                       # once, at Step V1
bash "$E" check yen-vendor <CHECK_ID> "<description>" "<command>" # the vendor reference's Eval Checks table
bash "$E" summary yen-vendor                                     # after Step V4, or after V1 when all vendors are current
bash "$E" begin update-yen                                          # once, at Step 0
bash "$E" check update-yen <CHECK_ID> "<description>" "<command>"   # the current phase's Eval Checks table
bash "$E" summary update-yen                                        # after Step 12
```

Each phase reference owns its checks in an Eval Checks table; run each operation through its check on its first execution, never a second time only to record it.
On any FAIL, stop the workflow; do not proceed to the next phase.
A check can last longer than one foreground call. Start such a check in the background with its output in a file, and read its `[PASS]` or `[FAIL]` line there, never the completion notice. Never end VF-02 or VF-05 yourself.
Release IDs match `^(PF|BD|VF|RL)-[0-9][0-9]$`, vendor IDs `^(VC|VU|VA|VK)-[0-9][0-9]$` and deps IDs `^DP-[0-9][0-9]$`; each `summary` must print `Result: PASS`; it fails on an empty set, a missing file, or a failure of the same run from before local midnight. A check that reads a saved file or a build product (DP-02, DP-05, VC-01, VU-01, BD-03) first tests it `-nt` the run id file `begin` wrote, so an earlier run's artifact cannot pass this one.
`/update-yen local` runs PF-01, PF-03 and BD-01 to BD-03 only, so its summary covers fewer IDs, never zero.
`/update-yen publish` runs PF-01, PF-03, PF-05, PF-07 to PF-10, PF-12, VF-03, VF-05, RL-01, RL-03, RL-05 and RL-06, and opens no `yen-deps` or `yen-vendor` run.
The script prints `[RUN]`, a `[RUNNING]` heartbeat (`YEN_SKILL_EVAL_HEARTBEAT_SECONDS`; `0` disables it), and the output tail on failure; its header documents run scoping and JSON rules.

## Audit Verification

Append one `LAYER n: <finding>` line per audit layer to an audit log during Step V3, then hand it to the verifier — it fails closed without it:

```bash
bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/verify-audit-layers.sh <vendor> "$AUDIT_LOG"
```

Ghostty requires layers 1-6; every other vendor requires 3-6.

## The 6-Layer Audit (Ghostty)

1. **Overlay health** — did every engine patch apply, and does a second `prepare-engine.sh` run change nothing?
2. **Structural changes** — did upstream rename, split, or move files overlays depend on? Read the `[3a/5]` receipts.
3. **Branding residue** — `04-verify-branding.sh` passes with its subject and manifest counts intact.
4. **Config, feature and baseline audit** — new keys, changed defaults, removed features, keybind conflicts, and every AppKit hit-test / coordinate / responder-chain / local-monitor change (P1 until reviewed). Ghostty is YEN's feature baseline: every user-facing addition gets one disposition (inherited, adopted, pending, opted out, not applicable), the run asks the operator to adopt or opt out of each one YEN lacks, hides or changes, and the finding ends with the `baseline:` receipt.
5. **Compile risk** — name what in the range can break the compile (Swift isolation, renamed APIs, Zig std renames, bool-to-enum migrations). The vendor phase builds no app; release Step 5's clean build is the compile gate.
6. **Decision and documentation** — `_docs/04-security.md` (snapshot metadata and overlap header auto-sync through `11-sync-vendor-audit.sh`; confirm with `12-verify-vendor-audit.sh`; hand-edit the patch table and overlap notes), memory files, and the retirement checklist when a patch retires.

The library, binary and source-built vendors run layers 3-6 plus the vendor-specific checks in `references/vendor-audit.md`.

## Agent Verification

```bash
bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/verify-agent-work.sh verify    # after Step 7a
bash $HOME/Documents/yenchat/.agents/skills/update-yen/scripts/verify-agent-work.sh release   # after Step 10
```

`verify` asserts that the 4 `public/stable` files are staged and the 3 version files are staged or committed; `release` asserts the release commit format, remote `main` at `HEAD`, and a clean tree.

## CWD Guards

- **Default CWD:** the repo root (`$HOME/Documents/yenchat`) for every step; verify it before every script invocation.
- **During build (Step 5):** Full releases invoke `bash $HOME/Documents/yenchat/yen-terminal/customizations/build-release.sh ...`; local mode invokes `bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --local`. Never `cd yen-terminal` for a build.
- **Repo-root scripts + git:** Use `bash $HOME/Documents/yenchat/scripts/...` and `git -C $HOME/Documents/yenchat ...` so post-failure investigation in subdirectories cannot drift later steps
- The operator shell aliases `sed`, `grep`, `find`, `ls`, `ps`, and `diff` on a terminal; in Bash-tool one-liners use `command <tool>` or `/usr/bin/<tool>`.

## Lock Handling

Scripts use directory-based locks in `$TMPDIR`:
- `yen-vendor-<cksum>.lock` and `yen-ghostty-vendor-<cksum>.lock` — held by `14-vendor.sh` and `10-update-ghostty.sh` during Steps V1 and V2
- `yen-workflow-<cksum>.lock` — shared by `14-vendor.sh`, `10-update-ghostty.sh`, `build-release.sh` and `finalize-build.sh`; Step 1's `14-vendor.sh --check` fails with `Another workflow is running` while any of them runs, which is a lock conflict, not a vendor state
- `yen-build-release-<cksum>.lock` — build phase
- `yen-finalize-build-<cksum>.lock` — held by `finalize-build.sh` during the Package step and Step 6b

If a lock exists, check if the owning PID is alive with `command ps -p <pid>` (the aliased `ps` rejects the flags and looks like "dead"). Stale locks (dead PID) are auto-cleaned. Never force-remove a live lock.

## Restart Policy

Deps phase: restart from the step that failed; once Step D6 pushed, the deps phase is done and a later failure does not repeat it. Vendor phase: restart from the step that failed. `10-update-ghostty.sh` re-checks upstream itself, so V1 is not repeated after an overlay repair. Once Step V4 pushed, the vendor phase is done; a later release failure does not repeat it, because Step 1's release window accepts the pushed `vendor:` baseline. A release gate that fails because of the bump (the Step 4 component gate, the Step 5 compile, or the Step 8 gates) is repaired per `references/vendor-troubleshooting.md` and pushed as a `vendor:` commit before the restart.

Release: on failure, restart from Step 0 (preflight). No mid-release resume. The release is atomic — partial results are not shippable. Once Step 6b made the image public, a new build needs the next version, because no script replaces a public file. Exceptions: a network failure in Step 6b repeats that step alone, because `--publish` makes no file again and sends only the files that GitHub does not hold yet; and `/update-yen local` failures can be retried from the failed step since no external state is mutated.

Publish mode has its own restart rules in `references/zip-publish.md`; it never goes back to a build step.

## Output Files

| Artifact | Path |
|----------|------|
| Deps detection and gate output | `tmp/skill-telemetry/yen-deps-ncu.out`, `yen-deps-audit.out`, `yen-deps-gates.out` |
| Vendor check / update output | `tmp/skill-telemetry/yen-vendor-check.out`, `tmp/skill-telemetry/yen-vendor-update.out` |
| Release component gate and gate receipts | `tmp/skill-telemetry/update-yen-components.out`, `tmp/skill-telemetry/update-yen-gates.out` |
| Integrity audit log | `tmp/vendor-integrity-audit.log` |
| Updated baselines | `yen-terminal/.*-baseline` |
| Eval results | `tmp/skill-telemetry/yen-deps-eval-<date>.jsonl`, `tmp/skill-telemetry/yen-vendor-eval-<date>.jsonl`, `tmp/skill-telemetry/update-yen-eval-<date>.jsonl` |
| Build log | `$YEN_HOST_WORK/logs/ReleaseLocal-build.log` (`scripts/lib/host-app.sh`) |
| DMG | Uploaded to the `v<version>` GitHub Release on `8bittts/yenchat` |
| Release metadata | `public/stable/version.json`, `version.sig`, `appcast.xml`, current DMG checksum |
