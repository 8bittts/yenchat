# Build Phase (Steps 2-5)

## Step 2: Update Version File

Before bumping, check whether `public/stable/version.json` was already prepared but never shipped. If `sha256` is empty or no matching versioned DMG checksum exists in `public/stable/`, reuse that version. Only bump when the current version was already shipped.

Update `public/stable/version.json`:
- Use display versions `X.XXX` consistently.
- Versions are three-decimal and increment by one thousandth: `1.157` -> `1.158`, and a milestone rolls over cleanly (`0.999` -> `1.000` -> `1.001`).
- `is_valid_release_version` in `scripts/lib/version-utils.sh` is the contract; check the current version in `public/stable/version.json` rather than assuming a milestone.
- Never derive filenames by stripping dots manually. `scripts/lib/version-utils.sh` maps `0.999` -> `0999`, `1.000` -> `1000`, and `1.001` -> `1001`.
- Update `notes` to a short release note (max 8 words, no upstream technology names).
- Write the version's line in `RELEASE_COPY` (`lib/release-notes/release-notes-copy.ts`) now, by the rules of Step 8a. The Package step copies it into the signed feed, and an installed YEN shows it. Without it the app shows only `notes`.
- A bump also resets `url` to the new `yen-<mmmm>.dmg` and both `sha256` and `releaseDate` to `""`; the release fills them, and the app must not ship the day of the version before it. Edit with `jq` into a scratch file, then copy it over, and read the result back with `jq .`.
- A vendor-only release takes its note from the user-visible effect of the vendor commit's upstream changes, never from the vendor name or commit range.

```bash
jq . $HOME/Documents/yenchat/public/stable/version.json
# Edit version/notes only when a bump is actually required.
```

## Step 3: Sync Versions

Auto-handled by `build-release.sh` when it detects a version mismatch. The script reads `version.json` and syncs to:
- `package.json`
- `yen-app/YEN.xcodeproj/project.pbxproj`
- `rebuild/tracked/project-model.json`

No manual action is required, but this can still be run explicitly:

```bash
bash $HOME/Documents/yenchat/scripts/02-sync-versions.sh
```

## Step 4: Verify Components (15 declared units)

```bash
set -o pipefail; YEN_COMPONENT_XCODE_REGRESSION_MODE=always bash $HOME/Documents/yenchat/scripts/03-verify-components.sh 2>&1 | tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-components.out
```

Keep the `tee`: `eval-phase.sh` deletes a passing check's own log, so the saved file is the only copy of Step 4's receipt.

Its pre-build source-only units, in roster order (`scripts/lib/units/03-verify-components.units`); item 10 covers two units, `regression-tests` and `xcode-regression`:
1. Shell compatibility (bash 3.x, BSD-compatible)
2. version.json validity
3. YEN CLI structure
4. YEN Terminal structure
5. Native helper sources
6. Lua plugin syntax
7. Yazi flavor assets
8. Yazi launch-surface simplicity
9. Removed GitHub CLI guard
10. Overlay + workspace + CLI alias regression tests, plus the process and gate guardrail suites (`bun test tests/35-yazi-config.test.ts tests/45-overlay-patching.test.ts tests/259-shell-integration-contracts.test.ts tests/46 tests/119 tests/120 tests/123 tests/124 tests/127 tests/145 tests/169 tests/171`) plus a targeted `xcodebuild` slice for the command-palette, Settings and utility-window suites, which `always` forces
11. Privileged-action surface baseline
12. Curated theme manifest gate
13. SwiftUI view-modifier hygiene (`scripts/41-lint-swift-view-modifiers.sh`)
14. Overlay recurrence gates for non-DEBUG prints, timer tolerance, warning-only god-file line counts, and the preparation script's Python heredoc inventory (`scripts/42-lint-overlay-recurrence-gates.sh`)

Exit 0 required to proceed.

In a release, require `RAN|xcode-regression|suites=<n> executed=<n>` and `RECEIPT gate=03-verify-components … result=PASS`.
`always` fails when `yen-terminal/ghostty/macos/YENKit.xcframework` is missing, and when no test ran.
Step V2 replaces the whole mirror, and only Step V4's engine record builds the library again.
When it is missing, run `bun scripts/rebuild/86-candidate-root.ts --engine-build` in the repo root, then Step 4 again.
Only BD-06 runs native tests after this step, and only after a Ghostty bump; Step 6b runs none.
Local mode runs Step 4 without the variable, so a slice with nothing to test gives a `SKIP|xcode-regression|` line.
Build-path mechanics live in `_docs/05-infrastructure.md` -> `Build Ownership and Toolchain Guardrails`.

## Step 5: Build

A candidate release never reaches this step: Step 1b sent it to the order of `_docs/16-rebuild.md`.

### Full Mode
```bash
YEN_PREBUILD_COMPONENT_GATE_MODE=off bash $HOME/Documents/yenchat/yen-terminal/customizations/build-release.sh --build-only --skip-vendor
```

### Local Mode
```bash
bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --local
```

Key flags:
- `YEN_PREBUILD_COMPONENT_GATE_MODE=off` — Step 4 already ran verification
- `--skip-vendor` — Step 1 already confirmed vendor status
- `--build-only` — the same clean build, but it signs, packages and uploads nothing; the Package step below does that, so the release is judged before it is public
- `--local` — (local mode only) skips signing, notarization, DMG packaging

For local mode, the smoke helper applies the same non-shipping defaults automatically: vendor gate skipped, pre-build component gate off, local packaging path only.

**Build-phase single source:** the build-step list below is the only copy of it. `~/.claude/commands/update-yen.md` and its backup are pointers to this skill, so a step count, description, or skip-behavior change is made here and nowhere else; `_docs/05-infrastructure.md` owns the xcframework and Zig/Xcode workaround mechanics.

The build script prints 9 numbered steps, `[1/9]` to `[9/9]`:
1. Validate environment (Xcode, Zig, gettext), signing access, and positive notarization credentials for shipping builds.
2. Skip the internal vendor gate when `--skip-vendor` is set, but always run vendor-audit doc validation and the configurable pre-build component gate.
3. Clean artifacts in full mode; local mode preserves caches but removes the prior local `YEN.app`.
4. Verify prerequisites and auto-sync version mirrors if mismatched.
5. Prepare the engine source with `prepare-engine.sh`.
6. Build the arm64-only engine library (`-Dxcframework-target=native`).
7. Build `YEN.app` from the tracked host project `yen-app/YEN.xcodeproj`, with post-build diagnostic log gates.
8. Verify built-app vendor inventory and run branding verification (`04-verify-branding.sh`, 2 declared units; reports `guarded subjects` present/total).
9. Package full releases with `finalize-build.sh`: refuse an app of another commit or version, with a missing part, changed vendored code or another update key; then sign, notarize, create DMG, generate checksum/version signature/appcast, judge the feed, and upload DMG/checksum to the version's GitHub Release — appcast generation also computes Sparkle binary-delta patches against up to 5 prior versions when reachable (non-fatal, falls back to full-DMG-only), and the upload adds any resulting `.delta` files. Every GitHub Release keeps its DMG, so older releases stay available as delta sources and nothing is pruned.

Timing receipt: `build-release.sh` ends with one `TIMING|build-release|01-preflight=<n>s ... 06-package=<n>s total=<n>s` line, also when a phase fails.
With `--build-only`, step 9 only verifies the ad hoc signature; the Package step runs `finalize-build.sh`, which prints `TIMING|finalize-build|...` for its phases, and the notarization line carries the seconds from submission to a valid staple.
When Apple refuses the DMG, the script prints the notarization log and stops; report the files and reasons it names. [Refused notarization](../../../../_docs/05-infrastructure.md#signing-and-notarization)
Quote these lines for the Step 12 Build Time; they are the only durations a release log holds.

Milestone notifications: `scripts/lib/zip-notify.sh` posts macOS notifications (via the `com.yenchat.yen.buildNotification` DistributedNotification that YEN.app forwards to Notification Center) at major sections only — Build started (step 6), App verified (after step 8), Notarized, Release files ready (after the Package step), Release complete, and Release FAILED on packaging abort. Best-effort and never fail the build; silently dropped if YEN.app is not running. Disable with `YEN_ZIP_NOTIFY=off`. Per-command completion notifications remain owned by `.claude/hooks/notify-complete.sh`.

Toolchain hardening (Zig version check, `YEN_SKIP_ZIG_VERSION_CHECK=1`; stable Xcode policy, `YEN_ALLOW_PRERELEASE_XCODE=1`; SDK linker probe, `YEN_SKIP_ZIG_SDK_WORKAROUND=1`) is automatic inside `build-release.sh` and described once in `SKILL.md` -> Release Preflight Gates.

Local mode still runs the same source/build verification path; it only skips cleaning and release packaging/signing/upload. `build-release.sh` also owns xcframework recreation and the current Zig/Xcode workaround behavior; keep the detailed mechanics in `_docs/05-infrastructure.md` instead of duplicating them here.

**CWD:** Use absolute-path invocations for repo-root scripts, git commands, and the build command itself. Do not rely on `cd yen-terminal`.

**Test locally (local mode):** `REPO_ROOT=$HOME/Documents/yenchat; source "$REPO_ROOT/scripts/lib/host-app.sh"; open "$YEN_HOST_APP"`. In a release, open only a copy of the host app until Step 6b published it, for the reason in Step 6a. Never test `/Applications/YEN.app`; if the two conflict, run `bash $HOME/Documents/yenchat/yen-terminal/customizations/clear-app-cache.sh`.

### Record the Built App

The Ghostty feature comparison records YEN's version, engine input id, main menu, scripting dictionary and App Intents, and `tests/567` fails in Step 8c when one of them changed since the record.
Every version bump changes it, so in full mode record the app that this step built:

```bash
cd $HOME/Documents/yenchat && REPO_ROOT=$PWD && source scripts/lib/host-app.sh
bun scripts/rebuild/20-baseline-capture.ts --work "$(mktemp -d)" --yen-app "$YEN_HOST_APP"
bun scripts/rebuild/22-baseline-compare.ts
```

The capture runs the app's listing commands with a temporary home and opens no window.
A gap with no judgment fails `22`: put it to the operator as in Layer 4 of `vendor-audit.md`, because YEN lost or changed a Ghostty feature.
Step 8d commits the 4 files that these commands write.

### Native Lane After a Ghostty Bump (full mode only)

An ordinary release with a new Ghostty commit gets no guest run, so the whole native lane must pass on the engine library that Step 5 built, before anything is packaged.
BD-06 runs it unless `release-route.sh` says `ghostty=same`:

```bash
bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --fast
```

Require `RECEIPT gate=native-fast executed=<n> result=PASS`, and quote `<n>`.
The slice of Step 4 never replaces it.
The lane opens windows of the Debug app and can take the focus, so tell the operator before it starts.
A failure stops the release: fix the cause, commit it, and restart from Step 0.

### Package (full mode only)

Sign, notarize and make every release file in a folder outside each git checkout, and upload nothing:

```bash
cd $HOME/Documents/yenchat && FILES=/private/var/tmp/yen-release-$(jq -r .version public/stable/version.json)
bash $HOME/Documents/yenchat/yen-terminal/customizations/finalize-build.sh --no-upload "$FILES"
```

The folder must be new or empty: move the folder of a failed run to the Trash first.
Require `RAN|finalize-build|uploaded=no files=<n> sha256=<image> folder=<folder>` as the last receipt.
`public/stable` stays as it was, and Step 6b publishes these files without making one again.
Make no commit between Step 5 and Step 6b, because both name the app's commit by `HEAD`, and that commit must be on `origin/main`.
The release tag names that commit. It still holds the last version number, because Step 8d commits the new one.

## Eval Checks

Run Step 4 through BD-02 on its first execution.

| Check ID | Description | Command |
|----------|-------------|---------|
| BD-01 | `version.json` bumped, format valid | `source $HOME/Documents/yenchat/scripts/lib/version-utils.sh && is_valid_release_version "$(get_version $HOME/Documents/yenchat/public/stable/version.json)"` |
| BD-02 | Component verification passes with the native slice, receipt saved (local mode: leave the variable out) | `set -o pipefail; YEN_COMPONENT_XCODE_REGRESSION_MODE=always bash $HOME/Documents/yenchat/scripts/03-verify-components.sh 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-components.out` |
| BD-03 | Build artifacts exist and were built in this run | `REPO_ROOT=$HOME/Documents/yenchat && source "$REPO_ROOT/scripts/lib/host-app.sh" && test "$YEN_HOST_APP/Contents/MacOS/yen" -nt $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-eval-run.id` |
| BD-04 | The Ghostty feature comparison records this version (full mode only) | `cd $HOME/Documents/yenchat && bun scripts/rebuild/20-baseline-capture.ts --check && bun scripts/rebuild/22-baseline-compare.ts --check` |
| BD-06 | After a Ghostty bump, the whole native lane passes; run it before BD-05 (full mode only) | `set -o pipefail; SKILL=$HOME/Documents/yenchat/.agents/skills/update-yen; case "$(bash $SKILL/scripts/release-route.sh)" in *" ghostty=same") echo "SKIP: native lane, the Ghostty commit is that of the last release" ;; *) bash $HOME/Documents/yenchat/scripts/native/01-macos-smoke.sh --fast ;; esac 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-native-lane.out` |
| BD-05 | Release files made and not uploaded (full mode only) | `set -o pipefail; cd $HOME/Documents/yenchat && bash $HOME/Documents/yenchat/yen-terminal/customizations/finalize-build.sh --no-upload "/private/var/tmp/yen-release-$(jq -r .version public/stable/version.json)" 2>&1 \| tee $HOME/Documents/yenchat/tmp/skill-telemetry/update-yen-package.out` |
