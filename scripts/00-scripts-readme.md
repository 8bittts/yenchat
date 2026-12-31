# YEN Scripts

Catalog of the automation in `scripts/`; invoke Bun entry points with `bun` and shell entry points with `bash`.
Procedures live in the `/update-yen` skill (`.agents/skills/update-yen/`, vendor phase and release), build rules in `_docs/05-infrastructure.md`, and gate contracts in `_docs/04-security.md`.
Run repo scripts by absolute path; never rely on `cd`.

## Release

| Script                        | Purpose                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-verify-release-target.sh` | Fails before a build when `gh` cannot reach the public release repository or cannot push to it                                                                                                                        |
| `02-sync-versions.sh`         | Copies `public/stable/version.json` into `package.json` and the host project; `build-release.sh` runs it on every build                                                                                               |
| `03-verify-components.sh`     | Pre-build component gate (details below)                                                                                                                                                                              |
| `04-verify-branding.sh`       | Branding gate; 2 declared units, reports `guarded subjects` present/total                                                                                                                                             |
| `05-detect-failures.sh`       | Post-build failure detection (details below)                                                                                                                                                                          |
| `06-verify-download-links.sh` | Download-link parity, called by `05`                                                                                                                                                                                  |
| `07-stage-release.sh`         | Stages `version.json`, `version.sig`, `appcast.xml`, the DMG checksum and the 3 version files of `02-sync-versions.sh` only, when `public/stable` holds the files that the finalizer published                        |
| `gen-release-notes.ts`        | Rebuilds `lib/release-notes/release-notes-data.ts` from `release-notes-copy.ts`, the frozen `lib/release-notes/release-ledger.ts` and `version.json` bump commits; run `bun run build` after it to refresh CSP hashes |
| `verify-home-downloads.tsx`   | The home page's download links against `version.json`, called by `06`                                                                                                                                                 |

## Vendor

| Script                                        | Purpose                                                                                                                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `14-vendor.sh`                                | Checks and updates every vendor; `--check` exits non-zero when any vendor is behind, unknown or missing; `--check --release` accepts a Ghostty `behind` inside the release window; `<vendor> [--force]` targets one |
| `10-update-ghostty.sh [ref]`                  | Updates Ghostty and prepares the engine with `yen-terminal/prepare-engine.sh`                                                                                                                                       |
| `11-sync-vendor-audit.sh`                     | Syncs the `_docs/04-security.md` snapshot from the baselines                                                                                                                                                        |
| `12-verify-vendor-audit.sh [--app <YEN.app>]` | Verifies that doc against the baselines and, with `--app`, the built bundle, its tools and Sparkle's executables                                                                                                    |
| `13-scan-artifact-fingerprints.sh`            | Scans every file of a built app for lineage and provenance residue, including the bundled shell CLI                                                                                                                 |
| `gen-sparkle-pins.ts [--check]`               | Writes `release/sparkle-pins.json` from the Swift package the app project resolves; run it when that Sparkle changes                                                                                                |
| `gen-third-party-notices.ts`                  | Writes the notice of the engine's libraries, fonts and third-party files, and of Sparkle; run it when `tests/171` reports a changed pin                                                                             |
| `gen-tool-library-notices.ts`                 | Writes the notice of the libraries inside the vendored yazi and zmx binaries from their pinned sources; run it after a vendor update moved either pin                                                               |
| `release/macho-code.py`                       | Digest of a Mach-O file without its signature, and Sparkle's executables against their pins, for `12`                                                                                                               |
| `release/check-feed.ts`                       | Judges a release folder and its feed as an installed YEN does, for the finalizer and `05`                                                                                                                           |
| `release/check-packed-app.ts`                 | The app to sign has the manifest that `pack.json` names                                                                                                                                                             |
| `release/scan-text.py`                        | Upstream name in app files that are not Mach-O, against `release/text-allowances.json`, for `13`                                                                                                                    |
| `40-vendor-parity-snapshot.sh`                | No-write parity harness around `14-vendor.sh --check` (`--baseline <path>`, then `--verify <path>`)                                                                                                                 |
| `41-lint-swift-view-modifiers.sh`             | Fails on a SwiftUI modifier missing its leading dot                                                                                                                                                                 |
| `42-lint-overlay-recurrence-gates.sh`         | Overlay recurrence baselines: non-DEBUG `print()`, timers without tolerance, god-file line counts, engine driver heredocs, window-derived controller lookups                                                        |

### Vendor Registry

`scripts/lib/vendor-manifest.sh` is the single roster; this table mirrors it.

| Vendor  | Type                  | Baseline File       | Update Script          |
| ------- | --------------------- | ------------------- | ---------------------- |
| Ghostty | Source (Zig)          | `.ghostty-baseline` | `10-update-ghostty.sh` |
| vt      | Library (signed)      | `.vt-baseline`      | `49-vendor-vt.ts`      |
| Yazi    | Binary (pre-built)    | `.yazi-baseline`    | `15-vendor-yazi.sh`    |
| zmx     | Binary (source-built) | `.zmx-baseline`     | `48-vendor-zmx.sh`     |

Baselines are git-tracked; vendor artifacts are gitignored.
Every vendored binary is arm64-only, because YEN requires macOS 27 and that runs only on Apple silicon.
Pre-built vendors are thin wrappers over `vendor_binary()` in `scripts/lib/vendor-binary.sh`, which downloads the arm64 asset; a universal asset keeps only its arm64 slice.
`vt` is the signed `libghostty-vt` release that the app and `zmx` build from: `49-vendor-vt.ts <version>` verifies it and writes its digests to `yen-vt/vt-inputs.json`, `--newest` prints the newest release, and `--audit` lists what the pinned one adds.
`zmx` builds from source through `vendor_source_build()` with Zig against the signed `libghostty-vt` release, which `lib/vt-release.py` verifies and unpacks (`_docs/04-security.md`).

### Verification Pipeline (vendor-binary.sh)

| Stage        | Check                                                                                                                                | Severity                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Download     | Published checksum verification (8 filename patterns tried, including underscore variants) plus GitHub release-asset digest metadata | Fatal on mismatch; trust-on-first-use is recorded when upstream publishes no checksum |
| Install      | `vendor_install_arm64` copies a thin arm64 binary or keeps the arm64 slice of a fat one; no arm64 slice fails                        | Fatal                                                                                 |
| Post-install | `assert_arm64_only_binary` (`lipo -archs` prints exactly `arm64`), on a staged copy, before the installed tool is replaced           | Fatal                                                                                 |
| Post-create  | `--version`, `-V` or `version` answers, on the staged copy                                                                           | Fatal                                                                                 |
| No-op run    | Source-built vendors revalidate the bundled output against `output_sha256`                                                           | Fatal                                                                                 |
| Orchestrator | Baseline has `upstream_version=` before any read                                                                                     | Fatal                                                                                 |

### Adding a Vendor

Reference: `scripts/15-vendor-yazi.sh` for a pre-built vendor and `scripts/48-vendor-zmx.sh` for a source build.

1. Create `scripts/NN-vendor-<name>.sh` (next free number) over `vendor_binary()`, or a source build when upstream ships no macOS arm64 asset.
2. Append one record to `scripts/lib/vendor-manifest.sh` (`key|type|title|subtitle|repo|binary|script`); `14-vendor.sh`, `11-sync-vendor-audit.sh` and `12-verify-vendor-audit.sh` iterate it.
3. Never hand-write the baseline; the first run writes it with the integrity fields the gates read back.
4. Wire `.gitignore`, `bundle-yen-resources.sh`, `finalize-build.sh` signing, `05-detect-failures.sh`, `scripts/lib/required-app-bins.sh`, the `13-scan-artifact-fingerprints.sh` scope, this table, and `_docs/04-security.md`.
   Add the tool's license file at the vendored version as `yen-terminal/customizations/notices/<key>.txt`; `03-verify-components.sh` fails while a baseline has no notice.
5. Commit the baseline.

## Gate Details

### `03-verify-components.sh`

Runs before every build with 15 declared units in `scripts/lib/units/03-verify-components.units`, ending in a `RECEIPT` line: shell compatibility, `version.json`, CLI syntax, terminal prerequisites, native helper sources, Lua plugin syntax, Yazi flavor assets, Yazi launch surface, the removed `gh` guard, regression tests, the targeted `xcodebuild` slice, privileged-action surface drift, the curated theme manifest, SwiftUI view-modifier hygiene, and Overlay recurrence gates.
The regression unit runs `tests/35`, `45` and `259` plus the guardrail suites.
`YEN_COMPONENT_XCODE_REGRESSION_MODE=auto` runs the `xcodebuild` slice only when native macOS inputs changed since the latest `[deploy]` release; set `always` to force it or `off` to skip it.
`--native-slice-only` runs the slice alone ([_docs/05-infrastructure.md](../_docs/05-infrastructure.md)).

### `05-detect-failures.sh`

Post-build checks in seven categories; `--app <YEN.app> --commit <commit>` checks an app that `finalize-build.sh --app` signed, and `--release-dir <folder>` the files that `--no-upload` made:

1. Artifacts: main binary architecture and macOS floor, arm64-only bundled binaries, plist keys, bundled CLI, DMG and checksum, signed metadata, shell integration; DMG URL and SHA-256 parity, `hdiutil verify`, `spctl` and `stapler validate`.
   The built binary must resolve `copy-on-select = true` to `both`, and the bundle must hold every tracked license notice unchanged.
2. Security: hardened runtime, timestamps, Sparkle and app signatures, `codesign --verify --strict` on every required `Resources/bin` binary, the exact release entitlements, and the same app in the DMG.
3. Critical files present and non-empty.
4. Consistency: download links and well-formed appcast XML.
5. Artifact credential and URL scan (`YEN_ARTIFACT_URL_SCAN_GATE_MODE`, default `enforce`; allowlist `YEN_ARTIFACT_URL_ALLOWLIST_FILE`).
6. Artifact fingerprint scan (`YEN_FINGERPRINT_GATE_MODE`, default `enforce`), which force-scans the bundled shell CLI at `Contents/Resources/bin/yen` even though it is not Mach-O; local ad-hoc scans may pass `--skip-codesig`.
7. Git state, informational only.

It also runs the DMG layout gate (`YEN_DMG_LAYOUT_GATE_MODE`, default `enforce`); any non-`enforce` mode needs `YEN_ALLOW_GATE_DOWNGRADE=1`.

## Other Scripts

| Script                                         | Purpose                                                                                                                                                                                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native/01-macos-smoke.sh`                     | Native build and test loops (`_docs/05-infrastructure.md` → Local Build Loops)                                                                                                                                                          |
| `native/source-fixtures.py`                    | Byte-verified copies of the documents that a native test reads (`_docs/09-quality.md`)                                                                                                                                                  |
| `native/02-dictation-live-matrix.sh`           | Dictation live matrix capture and report (`_docs/09-quality.md`)                                                                                                                                                                        |
| `30-eval-svgthumb.sh`, `31-soak-svgthumb.sh`   | Self-validating eval and fail-closed soak for the SVG helper                                                                                                                                                                            |
| `36-eval-pdfthumb.sh`, `38-eval-vidthumb.sh`   | Self-validating evals for the PDF and video helpers                                                                                                                                                                                     |
| `44-build-web-csp.ts`                          | Web build with converged CSP hashes (`bun run build`)                                                                                                                                                                                   |
| `46-scan-bundle-leaks.ts`                      | Last step of `bun run build`: byte-scans browser artifacts for every server credential value in raw, JSON, RSC, JS-escape, HTML-entity, URI and base64 forms; reports names and paths only; fails on zero credentials or zero artifacts |
| `run-pinned-bun.cjs`                           | Vercel install and build entry point in `vercel.json`: bootstraps the `packageManager` Bun and verifies it                                                                                                                              |
| `setup-hooks.ts`                               | `prepare` step of `bun install`: points `core.hooksPath` at `.githooks` (`tests/156-commit-msg-hook.test.ts`)                                                                                                                           |
| `theme-contrast.js`                            | Theme contrast math for `bundle-yen-resources.sh` and `tests/246-bundled-themes.test.ts`                                                                                                                                                |
| `gen-blog-slugs.ts`, `gen-blog-week-cards.tsx` | Route index and social cards of the weekly blog issues; run both after adding a week (`tests/158-blog-archive.test.ts`)                                                                                                                 |

Manual utilities, outside the release and vendor gates:

| Script                                                                         | Purpose                                                          |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `manual/08-check-notification-names.sh`                                        | Build stream: one name, one Swift observer, hook in sync         |
| `manual/11-verify-sparkle-signing.sh`                                          | Sparkle signing and key consistency against the DMG and appcast  |
| `manual/12-check-recent-crashes.sh --days 3`                                   | Blocks shipping on recent `yen` or installed-`zmx` crash reports |
| `manual/14-verify-dmg-layout.sh [--skip-finder-check]`                         | DMG structure, backgrounds and Finder geometry                   |
| `manual/15-verify-applescript.sh`, `manual/16-verify-applescript-if-needed.sh` | AppleScript and workspace verifier, and its stamp-driven wrapper |
| `manual/17-verify-sparkle-delta-dryrun.sh`                                     | Delta generation against the live DMGs, with no writes           |
| `manual/18-make-verify-copy.sh`                                                | Signed `YENVerify.app` of the local build                        |
| `manual/26-sync-theme-catalog.sh`                                              | Regenerates the catalog in `_docs/02-design-system.md`           |
| `manual/27-run-settings-memory-benchmark.sh`                                   | Settings memory benchmark, retain versus release                 |
| `manual/28-run-file-browser-preview-benchmark.sh`                              | File-browser preview benchmark                                   |
| `manual/30-check-outline-corners.py`                                           | Check both lower outline arcs in a shadowless window capture     |
| `manual/31-check-pane-top.py`                                                  | Compare the top outline in single-pane and split-pane captures   |
| `manual/32-check-pane-clearance.py`                                            | Check terminal grid corners against a thick pane outline         |
| `manual/33-check-native-launch-defaults.py`                                    | Verify app defaults, config reload, and child arguments on macOS |
| `manual/34-measure-key-latency.swift`                                          | Build with `34-key-marker.swift` for key-to-screen runs          |
| `manual/35-verify-remote-attach-loopback.sh`, `35-remote-attach-probe.pl`      | Remote attach against a loopback sshd (`_docs/09-quality.md`)    |
| `manual/36-check-zmx-shutdown.sh [--runs N]`, `36-zmx-shutdown-probe.py`       | zmx daemons exit cleanly at session end (`_docs/09-quality.md`)  |
| `manual/37-check-token-panel-position.swift <pid>`                             | Token overview stays by its menu bar item (`09-quality.md`)      |
| `manual/38-check-update-menu.sh <pid>`                                         | One Check for Updates… request in a running copy                 |
| `manual/39-build-app-icns.sh [--check]`                                        | Builds `Yen.icns` from the icon PNGs, or fails when it differs   |
| `manual/40-check-app-intents.swift <bundle id> <folder>`                       | Runs each Shortcuts action if Automation Mode is on; unproven    |
| `manual/41-capture-settings.swift`                                             | Captures Settings display latency for a signed verify PID        |
| `manual/41-settings-latency.ts`                                                | Compares alternating captures from both releases                 |

## Rebuild

The tracked host, the candidate build, the guest runs, and the generators and validator of the acceptance data in `rebuild/`; `_docs/16-rebuild.md` owns the rules and the run commands.

| Script                                                                  | Purpose                                                                                                                                                                                |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rebuild/04-capture-runtime.ts --guest --copy <app> --work <dir>`       | Runtime capture of a verify copy against a synthetic fixture; runs only in a guest clone, started by `102`                                                                             |
| `rebuild/100-offline-matrix.ts [--run --work <dir>] [--check]`          | Runs the offline tests of the matrix rows on the candidate's files and on none; `--check` judges the record (`tests/256`)                                                              |
| `rebuild/15-run-guard.ts <command> --state <f> [--plan <f>]`            | Run guards of a harness run: refuses a shared writer or operator path, compares writes and the shared paths, finds leftovers (`tests/207`)                                             |
| `rebuild/17-guest-evaluation.ts [--check] [--forbid <names>]`           | Validates the macOS guest record and writes its `GST` rows; fails on a missing capability, a host or user name or an IP address (`tests/205`)                                          |
| `rebuild/18-guest-setup.ts --ssh <target> [--kickstart]`                | Turns on auto-login in the Lima macOS guest from inside it, or re-runs Lima's boot daemon; the guest password never leaves the guest                                                   |
| `rebuild/19-guest-baseline.ts --ssh <target> [--check]`                 | Creates the stopped Lima baseline `yen-ref-base` and records that it holds no YEN state; `--check` validates the record offline (`tests/208`)                                          |
| `rebuild/20-baseline-capture.ts --work <dir> --yen-app <app>`           | Lists the surfaces of this version of YEN; `--ghostty-app <app> --ghostty-source <tree>` does so for pristine Ghostty, and `--check` names a changed input                             |
| `rebuild/21-baseline-parse.ts`                                          | Parsers for the baseline capture: config docs, keybinds, NIBArchive menus, App Intents, `sdef`, palette entries and fixed shortcuts                                                    |
| `rebuild/22-baseline-compare.ts [--check]`                              | Writes the Ghostty feature-baseline comparison and summary; `--check` fails on a stale row (`tests/192`)                                                                               |
| `rebuild/23-baseline-judgments.ts`                                      | Reviewed recommendation and user effect for each baseline gap; an unjudged gap fails the comparison                                                                                    |
| `rebuild/28-guest-run.ts`                                               | The steps every guest run shares: clone, boot, install, push, run, delete. A library: it has no command (`tests/208`)                                                                  |
| `rebuild/34-inherited-manifest.ts --ghostty-repo <clone> [--check]`     | Pins the list of upstream files the host took at the reference engine; `--set` and `--drop` change a line; fails on a file that is gone                                                |
| `rebuild/35-inherited-bump.ts --ghostty-repo <clone> --to <rev>`        | Fails unless each changed, renamed, removed or new inherited file between the pin and `--to` has a disposition; `--template` lists the missing lines                                   |
| `rebuild/36-upstream-surface.ts --ghostty-repo <clone> [--to <rev>]`    | Writes the `USF` upstream surface list at the pin, or with `--to` fails on each new config key, action or function with no disposition                                                 |
| `rebuild/40-entry-universe.ts [--check]`                                | Writes the six entry-point universe sets from tracked files only; `--check` fails on a stale set (`tests/194`)                                                                         |
| `rebuild/41-entry-coverage.ts [--format]`                               | Fails unless every universe item is cited by an acceptance row or exempted as `no-contract`, and each `EIF` row's test names what it cites                                             |
| `rebuild/50-native-lanes.ts --work <dir> --lane <name>`                 | Runs one native lane on a prebuilt test bundle and reads each identifier from the result bundle; `--listing` launches nothing                                                          |
| `rebuild/53-tracked-host.ts --write --to <rev> --ghostty-repo <d>`      | Merges upstream changes into inherited copies before a pin change and stops on conflicts                                                                                               |
| `rebuild/53-tracked-host.ts [--check] [--write --ghostty-repo <d>]`     | Writes the derivations, links and project from the tracked copies, a clone only for a new pin; `--check` fails on a copy or derivation not true to its pin                             |
| `rebuild/54-tracked-build.ts --work <dir>`                              | Builds the tracked host and checks the compiled Swift file lists. See [Debug VT](../_docs/16-rebuild.md#check-vt-at-debug-startup) for the opt-in build.                               |
| `rebuild/62-fixture-home.ts --work <dir> [--check]`                     | Builds the populated 1.313 home of the guest runs twice, prints the digest manifest and writes `rebuild/upgrade/fixture-manifest.json`                                                 |
| `rebuild/68-linked-engines.ts --bundle <app> [--built <app>]`           | Classifies the engine each Mach-O file links; fails on two engines, a private import, a missing engine or an extra copy; `08` runs it as a gate (`tests/216`)                          |
| `rebuild/80-app-size.ts --app <app>... --work <dir> [--dmg <dmg>]`      | Sizes of each app: the bundle, its executable, frameworks, plug-ins, resources and each bundled tool; compares the first app with the others                                           |
| `rebuild/83-app-runtime.ts --app <app>... --work <dir> [--smoke]`       | Times launch, keys, scrolling, new panes, memory and idle CPU of each app in turn, a YEN app as its signed verify copy (`tests/595`)                                                   |
| `rebuild/84-shell-startup.ts --app <app>... --work <dir>`               | Times the first prompt of zsh and bash with and without an app's bundled shell scripts, in a pty with no window (`tests/595`)                                                          |
| `rebuild/86-candidate-root.ts --work <dir> --inputs <dir>`              | Builds the engine and host in an empty root from a commit; `--engine-build`, `--engine-structure`, `--trace-tools`, `--without-engine`, `--pack`, `--remove` (`tests/231`)             |
| `rebuild/87-candidate-audit.ts --root <dir> --other <dir>`              | Audits the candidate root: paths, symlinks, links, vendored copies, headers, sources; `--controls` runs its negative controls (`tests/206`, `tests/231`)                               |
| `rebuild/88-candidate-maps.ts`                                          | Judges the committed receipt, audit and controls of the candidate root; fails on other host inputs, a refused engine or an unpinned vendored binary                                    |
| `rebuild/validate.ts`                                                   | Validates every row set and file under `rebuild/` (`tests/190`)                                                                                                                        |
| `rebuild/98-guest-config.ts --run --ssh <t> --work <dir> --tar <t>`     | Reads and launches the candidate on 18 config files, broken ones among them, in one guest clone; writes `rebuild/guest/config/config.json`                                             |
| `rebuild/98-guest-config.ts [--check]`                                  | Writes the outcome of the 2 authored rows the config record judges; `--check` fails on a missing record, a broken rule or a stale row (`tests/240`)                                    |
| `rebuild/99-guest-sessions.ts --run <se-run> --ssh <t> --work <dir>`    | Runs one plan of session contracts, faults, interrupted recovery or the adoption limit in a guest clone and records what it saw (`tests/241`)                                          |
| `rebuild/99-guest-sessions.ts [--check]`                                | Writes the `SCF` rows from the session-case records; `--check` fails on a missing run, an unnamed failure, a broken own rule, or a control that held                                   |
| `rebuild/101-guest-isolation.ts --run --ssh <t> --work <dir> ...`       | Runs the candidate's verify copy and release-identifier copy through the run guards in a guest clone with decoys; writes `rebuild/guest/isolation/candidate.json`                      |
| `rebuild/101-guest-isolation.ts --check`                                | Fails on a missing record, another candidate, a stored judgment its facts do not give, or a case that is broken or not settled (`tests/288`)                                           |
| `rebuild/102-guest-runtime-capture.ts --run --app candidate ...`        | Runs `04-capture-runtime.ts --guest` in a guest clone with a pushed verify copy and no web step; writes `rebuild/captures/guest/<record>.json`                                         |
| `rebuild/102-guest-runtime-capture.ts --check`                          | Fails on a guest record with a wrong digest, host, mark or token, and on a doubled, missing or changed query reply (`tests/289`, `tests/290`)                                          |
| `rebuild/13-runtime-capture-rows.ts --apply\|--check`                   | Judges the signed-app rows against the runtime captures of `102`; `--apply` writes them, and `--check` fails on a stale row                                                            |
| `rebuild/103-guest-upgrade.ts --run --ssh <t> --work <dir> --tar <tar>` | Installs the signed candidate over a populated 1.313 in a guest clone and runs both; writes `rebuild/guest/upgrade/up-install.json` (`tests/449`)                                      |
| `rebuild/103-guest-upgrade.ts --check`                                  | Fails when the upgrade record is absent, names another candidate, or shows an app that did not open a pane and quit                                                                    |
| `rebuild/104-guest-pane-contracts.ts --run <pc-run> --ssh <t> ...`      | Runs the pane contracts of a pushed verify copy with sessions off in a guest clone; writes `rebuild/guest/pane-contracts/<run>.json` (`tests/305`)                                     |
| `rebuild/104-guest-pane-contracts.ts [--check]`                         | Writes the 5 ECA rows and the EPV row its tables name from the pane records; `--check` judges the records and fails on a stale row, without writing                                    |
| `rebuild/105-guest-telemetry-watch.ts --run <tw-run> --ssh <t> ...`     | Watches a pushed verify copy an hour (control: 5 min) and counts stand-in Tailscale runs; writes `rebuild/guest/telemetry-watch/<run>.json` (`tests/306`)                              |
| `rebuild/105-guest-telemetry-watch.ts [--check]`                        | Writes EPV-no-account-no-telemetry and EPV-discovery-on-request from the watch records; `--check` judges the records and fails on a stale row                                          |
| `rebuild/106-guest-session-dir.ts --run <sd-run> --ssh <t> ...`         | Plants a widened session folder, starts a pushed verify copy with sessions on (control: off); writes `rebuild/guest/session-dir/<run>.json` (`tests/307`)                              |
| `rebuild/106-guest-session-dir.ts [--check]`                            | Writes the two session-folder EPV rows from its records and the 99 CLI record; `--check` judges the records and fails on a stale row, without writing                                  |
| `rebuild/119-guest-tests.ts --run <gt-run> --ssh <t> --tar <tar>`       | Runs 8 CLI reference tests with a pushed `bun` on the signed candidate in a guest with no developer tools; writes `rebuild/guest/tests/<run>.json`                                     |
| `rebuild/119-guest-tests.ts [--check]`                                  | Writes the 10 rows its table names; `--check` fails on a record that does not stand or a stale row, without writing (`tests/328` and `tests/329`)                                      |
| `rebuild/123-guest-queue.ts --ssh <t> --work <dir> --tar <tar> ...`     | Runs every guest step of the signed candidate behind a load gate, then the judges; resumes, and `--keep-going` passes a failed run (`tests/556`)                                       |
| `rebuild/123-guest-queue.ts --status --work <dir>`                      | Prints each step as done, failed, running or waiting, without ssh                                                                                                                      |
| `rebuild/12-guest-privacy.ts --run --ssh <t> --work <dir> --tar <t>`    | Watches sockets, files, processes, an offline launch, 20 restarts and host-key refusal of the candidate in one guest clone; writes `rebuild/guest/privacy/privacy.json`                |
| `rebuild/12-guest-privacy.ts --check`                                   | Fails on a missing record or control, a short launch or a broken product rule (`tests/242`)                                                                                            |
| `rebuild/125-guest-rehearsal.ts --base prepare\|finish --ssh <t>`       | Makes the guest base `yen-rh-base` with a certificate for a person to trust once, then checks that trust; sets none (`tests/576`)                                                      |
| `rebuild/125-guest-rehearsal.ts --release <dir>`                        | Judges the release folder (`yen-<build>.dmg`, `appcast.xml`, deltas) as an installed 1.313 will, with the public key only (`tests/575`)                                                |
| `rebuild/125-guest-rehearsal.ts --run <ur-run> --release <dir>`         | Updates a released YEN to that archive through its own updater in a guest clone; writes `rebuild/guest/rehearsal/<run>.json` (`tests/576`)                                             |
| `rebuild/125-guest-rehearsal.ts --check [--release <dir>]`              | Fails when a rehearsal record is absent, does not stand or names another archive than `version.json`, or than the image, appcast and deltas in `<dir>`                                 |
| `rebuild/124-row-waits.ts [--native <captures> --commit <sha>]`         | Gives each pending entry and inventory row its wait, passes the rows that tests prove, and ends the waits that the lane and gate records prove (`tests/569`)                           |
| `rebuild/124-row-waits.ts --seen`, `--ran`, `--reopen`                  | Records a positive run or observation, or takes one of them back, for the same signed image (`tests/709`, `724`)                                                                       |
| `rebuild/126-release-gates.ts --run --release <dir> --work <dir>`       | Runs `05`, `11` and the Gatekeeper checks on a copy of the finished files, with no window or key; writes `rebuild/release-gates.json` (`tests/643`)                                    |
| `rebuild/126-release-gates.ts [--check]`                                | Fails when that record is missing, is of another app or image than the candidate, or lacks a line that a gate prints when it passes                                                    |
| `rebuild/127-window-checks.ts --record --logs <dir> ... --work <dir>`   | Writes `rebuild/window-checks.json` from the logs of `33`, `27` and `14`, and compares the verify copy with the candidate; launches nothing (`tests/644`)                              |
| `rebuild/127-window-checks.ts [--check]`                                | Fails when that record is missing, or when a run judged another build than the candidate, stopped early or skipped a check                                                             |
| `rebuild/128-guest-rows.ts --run <rr-run> --ssh <t> --image <dmg> ...`  | Runs the Keychain, repair script or 1x display plan, or a control, in one guest clone; writes `rebuild/guest/rows/<run>.json` (`tests/577` to `579`)                                   |
| `rebuild/128-guest-rows.ts [--check]`                                   | Fails when one of the 5 records is absent, is of another image or of changed sources, or a control kept its facts                                                                      |
| `rebuild/129-render-compare.ts --app <a> --reference <a> --work <dir>`  | Compares the text of the verify copy with Ghostty at the engine pin, cell by cell; opens 5 windows in turn (`tests/553`)                                                               |
| `rebuild/129-render-compare.ts --judge <dir>`                           | Judges the captures of an earlier run again, with no window                                                                                                                            |
| `rebuild/130-person-checks.ts --group <N> --work <dir>`                 | Drives the verify copy on an idle Mac's screen for one group of rows, then quits it and restores its preferences; `--list` names the groups (`tests/646`, `tests/647`)                 |
| `rebuild/130-person-checks.ts --record --work <dir>`                    | Puts the group files of that folder into `rebuild/person-checks.json` (`tests/645`)                                                                                                    |
| `rebuild/130-person-checks.ts [--check]`                                | Fails when that record is of another build, stopped early or claims a value that no group reads; names each row that is still open                                                     |
| `rebuild/131-guest-config-path.ts --run cp-candidate --ssh <t>`         | Launches the candidate in a guest clone on 5 sets of config files and reads the cell size of its pane; writes `rebuild/guest/config/config-path.json` (`tests/648`)                    |
| `rebuild/131-guest-config-path.ts [--check]`                            | Judges that record offline; without one it passes and says so, because the row still waits                                                                                             |
| `rebuild/132-vt-replay.ts <release-dir> <ignored-audit-dir>`            | Verifies signed 1.1.0, rebuilds the reference and compares both drivers. See [the comparison guide](../_docs/16-rebuild.md#run-the-comparison).                                        |
| `rebuild/133-vt-pane.ts <release-dir> <ignored-audit-dir> <mode>`       | Links both engines in a probe and tests the isolated [VT pane](../_docs/16-rebuild.md#check-the-vt-pane).                                                                              |
| `rebuild/141-shader-library.ts`                                         | Builds or checks the [custom shader translator](../_docs/16-rebuild.md#custom-shaders) that the pane links; `--record` builds twice and writes its pins (`tests/790`).                 |
| `rebuild/134-key-screen-control.ts < session.json`                      | Checks whether a one-frame delay separates the two ranges in a [key-to-screen session](../_docs/09-quality.md#key-to-screen).                                                          |
| `rebuild/135-vt-app-tests.ts <vt> <out> [--direct-panes] [filter]`      | Runs the app's test suites that open panes, and the ones that compare with the engine, against the app sources and both engines, one process a suite, without launching the app.       |
| `rebuild/136-text-reference.ts <audit-dir> [--check\|--write]`          | Draws the text cases with the engine's font code and compares, or writes, the fixture of the pane's text comparison. Needs the mirror and the Metal toolchain (`tests/770`).           |
| `rebuild/137-gate-batch.ts <release-dir> <ignored-audit-dir> [receipt]` | Checks web, Bun, comparison and pane logs for a landing. See [the batch](../_docs/16-rebuild.md#run-the-gates-of-a-landing).                                                           |
| `rebuild/138-vt-cli-answers.ts`                                         | Asks the linked engine for the answers of its `+actions` in a private home; writes the record that `CLIAnswersTests.swift` compares, the help texts and the terminfo (`tests/761`)     |
| `rebuild/139-vt-config-answers.ts`                                      | Asks the linked engine for its values and errors on a set of configuration files; writes the record that `ConfigurationValuesTests.swift` compares (`tests/755`)                       |
| `rebuild/139-vt-config-answers.ts --live <dir> [--files] [--trees]`     | Writes one larger record there: every bundled theme, N damaged files and N folders of default files, from `--seed`. Put it beside the first record, run the Swift test, then delete it |
| `rebuild/140-nerd-font-table.ts [--check\|--write]`                     | Writes, or checks, the pane's icon rules from the engine's Nerd Font table. Needs the mirror (`tests/771`).                                                                            |
| `rebuild/142-pane-compare.ts --release <dir> --work <dir> [--smoke]`    | Compares a direct pane with a pane of the engine without a window: output, keys, updates, scrolling, start, idle CPU, memory (`tests/791`)                                             |
| `rebuild/143-app-share.ts`                                              | Prepares and verifies [direct pane resources](../_docs/16-rebuild.md#direct-pane-resources) independently of the app bundle (`tests/792`).                                             |
| `rebuild/144-vt-static.ts`                                              | Links, runs and judges a program with the [static libraries](../_docs/16-rebuild.md#build-without-the-engine), and refuses `YENKit` (`tests/795`).                                     |
| `rebuild/145-engine-answers.ts <135 run folder>`                        | Joins the engine's answers to the `record` tests of `135` into `EngineAnswers.json`, with which the panes are compared once the engine is gone (`tests/803`)                           |
| `rebuild/146-app-actions.ts <YEN.app>`                                  | Checks recorded actions, themes, fonts and crash reports in a [built app](../_docs/16-rebuild.md#build-without-the-engine) with private homes (`tests/805`)                            |
| `rebuild/146-key-screen.ts --app <app>... --work <dir> --may-sign`      | Times a key to the screen in both kinds of pane and a stock Ghostty, with a delayed control (`tests/807`).                                                                             |
| `rebuild/147-quiet-session.ts --work <dir> … [--check\|--dry]`          | Runs every timing that needs a quiet Mac in one [session](../_docs/16-rebuild.md#quiet-session) (`tests/808`, `tests/810`).                                                            |
| `rebuild/13-guest-automation.ts --run <run> --ssh <t> --work <dir>`     | Runs shells, the pane report, resize, loopback attach and cycles, or AppleScript, undo-close and saved windows, of the candidate in a guest clone (`tests/252`)                        |
| `rebuild/13-guest-automation.ts [--check]`                              | Writes the `GAU` rows; `--check` fails on a missing record, an unnamed failure, an unused cause or a passed control; counts kept terminals                                             |
| `rebuild/08-candidate-gates.ts --run --work <dir> --tar <tar>`          | Runs the release gates on the candidate and on one change at a time in 4 lanes, executing no bundle file; writes `rebuild/build/gates/` and `CGT` rows (`tests/658`)                   |
| `rebuild/08-candidate-gates.ts --control <id>[,<id>] --work --tar`      | Makes only the named changes on the packed candidate and writes no record, so an edited control is proven before a whole run (`tests/245`)                                             |
| `rebuild/08-candidate-gates.ts [--check]`                               | Writes the `CGT` rows; `--check` fails on a changed gate, another candidate or a control that did not fail for its own reason (`tests/245`)                                            |
| `rebuild/09-signed-candidate.ts --sign --tar <tar> ...`                 | Signs a stripped copy of the candidate with the release's own phase, offline and with no timestamp; `--rehearse` uses no certificate (`tests/253`)                                     |
| `rebuild/09-signed-candidate.ts --check`                                | Fails unless `signed.json` proves the copy from the ad hoc archive and its signatures are 1.313's; guest runs install only that copy                                                   |
| `rebuild/09-signed-candidate.ts --shipped <YEN.app>`                    | Fails unless the app in the notarized image is the signed copy's app in everything but its signatures, which all have a secure timestamp (`tests/608`)                                 |

## Shared Library (`scripts/lib/`)

`build-release-phases/`, `bundle-resource-phases/`, and `finalize-build-phases/` hold the ordered pipeline steps.
Their orchestrators and shared-state contracts are described in `_docs/05-infrastructure.md`.

| File                                                                                                       | Role                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `vendor-manifest.sh`, `vendor-binary.sh`, `required-app-bins.sh`                                           | Vendor roster, download and build helpers, required `Resources/bin` list                                                                  |
| `upstream.sh`                                                                                              | Every Ghostty upstream URL and the forge adapter                                                                                          |
| `ghostty-paths.sh`                                                                                         | Upstream paths the branding gate depends on                                                                                               |
| `sparkle-runtime-floor.sh`                                                                                 | `SPARKLE_RUNTIME_FLOOR` and its assertion                                                                                                 |
| `sparkle-tools.sh`                                                                                         | `require_pinned_sparkle_tools`: each tool in `tools/sparkle/bin/` has the SHA-256 that `tools/sparkle/VERSION` names                      |
| `sparkle-update-keys.sh`                                                                                   | Sparkle's update defaults in Info.plist: daily checks, no automatic download (`tests/409`)                                                |
| `zig-sdk-workaround.sh`                                                                                    | Probe-gated synthetic sysroot for Zig on Xcode 26.4+                                                                                      |
| `zig-toolchain.sh`                                                                                         | The one `zig version` versus `.minimum_zig_version` comparison, shared by `14-vendor.sh` and `validate-environment.sh`                    |
| `release-vendor-window.sh`                                                                                 | `/update-yen` Step 1 rule that accepts a Ghostty `behind` for a recent, published `vendor:` baseline                                      |
| `gate-receipt.sh`, `gate-roster.txt`, `units/`                                                             | Gate receipt contract                                                                                                                     |
| `copy-on-select-compat.sh`                                                                                 | Asks a built binary what `copy-on-select = true` resolves to, in a temporary home                                                         |
| `third-party-notices.sh`                                                                                   | Requires a license notice per vendor baseline and per library inside a vendored tool, and each notice in the built app                    |
| `bundle-entries.sh`, `bundle-entries.txt`                                                                  | Every top-level entry and executable file YEN.app may hold; fails on an unlisted one, an unsafe file mode or a foreign extended attribute |
| `bundle-english.sh`                                                                                        | English alone in YEN.app and in each bundle inside it, checked before the first signature and by `05-detect-failures.sh`                  |
| `bundle-required-resources.sh`, `bundle-required-resources.txt`                                            | Resource paths the built app must hold, checked before the first signature and by `05-detect-failures.sh`                                 |
| `bundled-script-tools.sh`, `bundled-script-tools-allowlist.txt`                                            | No bundled script starts python3, perl, ruby or a tool YEN stopped bundling, checked by `05-detect-failures.sh` (`tests/440`)             |
| `shell-integration-files.sh`                                                                               | YEN's shell addenda: phase 05 installs them, `05-detect-failures.sh` checks the bundled scripts                                           |
| `build-paths.sh`                                                                                           | Symbol archive, strip and build-path check of YEN's own executables (`tests/248`)                                                         |
| `host-app.sh`                                                                                              | `YEN_HOST_APP`, and the engine and host build steps, with 2 warning gates, shared with `86-candidate-root.ts` (`tests/384`)               |
| `build-cleanup.sh`, `finalize-cleanup.sh`                                                                  | Retried deletion of build outputs; the exit cleanup of `finalize-build.sh`                                                                |
| `component-xcode-regression.sh`, `native-component-paths.sh`                                               | The native slice of `03-verify-components.sh`, and the paths that make `auto` run it                                                      |
| `bundle-arch-policy.sh`, `verify-macos-floor.sh`                                                           | arm64 only and the minimum macOS of each Mach-O file in the app                                                                           |
| `overlay-upstream-pairs.sh`, `normalize-overlay-buildzig.py`                                               | The overlay pairs tripwire and the `build.zig` drift check of `10-update-ghostty.sh`                                                      |
| `select-release-deltas.py`                                                                                 | Picks the Sparkle deltas of the target build for `generate-appcast.sh`                                                                    |
| `release-bumps.ts`                                                                                         | Reads release versions and dates from Git history for `gen-release-notes.ts`.                                                             |
| `vt-proof.ts`                                                                                              | Checks replay and pane evidence against the pinned VT release.                                                                            |
| `yen-zstd.zig`                                                                                             | Decodes compressed session history from standard input.                                                                                   |
| `third-party-components.ts`                                                                                | Third-party files of the engine and their notices, for `gen-third-party-notices.ts` and `tests/171`                                       |
| `tool-libraries.ts`                                                                                        | The list format and license rules of `gen-tool-library-notices.ts` and `tests/610`                                                        |
| `verify-check-only-copy.sh`                                                                                | Refuses a verify copy that holds Sparkle's installer                                                                                      |
| `verify-bundled-themes.py`, `verify-decomposed-paths.py`                                                   | Theme files of the built app against their sources; no composed path name before a signature (`tests/246`, `tests/249`)                   |
| `engine-prep/`                                                                                             | Engine patch plan, its payloads, the applier and the URL rules of `yen-terminal/prepare-engine.sh` (`tests/475`)                          |
| `xcode-policy.sh`                                                                                          | Stable-Xcode release gate by install path and version line                                                                                |
| `workflow-lock.sh`                                                                                         | The shared vendor, build-release and finalize-build lock described below                                                                  |
| `privileged-surface-utils.sh`                                                                              | The privileged-action surface diff for the component gates                                                                                |
| `verify-signed-file.sh`, `zip-notify.sh`, `phase-timing.sh`                                                | Signature check on a release file; `/update-yen` milestone notifications; the time of each build and packaging phase                      |
| `rebuild-data.ts`, `rebuild-reference.ts`                                                                  | Rebuild data validator and canonical JSON; reference drift                                                                                |
| `web-build-id.ts`                                                                                          | Content-derived Next build ID for `next.config.ts`                                                                                        |
| `appcast-notes.sh`, `appcast-release-notes.ts`                                                             | Plain-text appcast notes from the release copy, and the check that each feed item carries them (`tests/408`)                              |
| `version-utils.sh`                                                                                         | The only source of derived version values                                                                                                 |
| `signing-constants.sh`, `signature-utils.sh`, `release-constants.sh`, `mount-utils.sh`                     | Signing identity, Ed25519 and arm64-only checks, release URLs, stale DMG mounts                                                           |
| `release-files.sh`                                                                                         | What the finalizer may publish: the judged files, the rehearsed app of the pack, and nothing that replaces a public file (`tests/552`)    |
| `json-utils.py`, `python-utils.sh`, `yen-cli-resolve.sh`, `build-thumb.sh`                                 | JSON edits, Python discovery, `yen` CLI resolution, thumbnail helper builds                                                               |
| `fingerprint-allowlist.txt`, `artifact-url-domain-allowlist.txt`, `privileged-action-surface-baseline.txt` | Gate allowlists and baselines                                                                                                             |

`build-release.sh`, `finalize-build.sh` and `14-vendor.sh` share `$TMPDIR/yen-workflow-<cksum>.lock` plus per-script locks; remove a lock only when it is stale and no workflow PID is alive.

## Web performance budgets

`bun run check:perf-budget` checks `perf-budget.json` after CSP compilation and before the final browser-secret scan.
It compares uncompressed first-load JavaScript bytes and manifest rendering classes, failing closed on missing or malformed inputs.
Fallback routes without generated examples use `on-demand`; their regeneration interval is not present in the manifest.
Review intended changes before running `bun scripts/perf-budget.ts --baseline` after a clean build.
The canonical logic lives in 8leeai's `scripts/perf-budget.ts`.
The build script remains allowed through `.vercelignore`.

Nested `bun` commands resolve through a temporary alias to the verified executable, including pinned downloads named `bun.exe`.
