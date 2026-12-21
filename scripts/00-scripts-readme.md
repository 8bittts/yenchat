# YEN Scripts

Catalog of the automation in `scripts/`; invoke Bun entry points with `bun` and shell entry points with `bash`.
Procedures live in the `/update-yen` skill (`.agents/skills/update-yen/`, vendor phase and release), build rules in `_docs/05-infrastructure.md`, and gate contracts in `_docs/04-security.md`.
Run repo scripts by absolute path; never rely on `cd`.

## Release

| Script                        | Purpose                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-verify-release-target.sh` | Fails before a build when `gh` cannot reach the public release repository or cannot push to it                                                                                                                        |
| `02-sync-versions.sh`         | Copies `public/stable/version.json` into `package.json`, the Xcode project and `YEN-Info.plist`; `build-release.sh` runs it when mirrors drift                                                                        |
| `03-verify-components.sh`     | Pre-build component gate (details below)                                                                                                                                                                              |
| `04-verify-branding.sh`       | Branding gate; 2 declared units, reports `guarded subjects` present/total                                                                                                                                             |
| `05-detect-failures.sh`       | Post-build failure detection (details below)                                                                                                                                                                          |
| `06-verify-download-links.sh` | Download-link parity, called by `05`                                                                                                                                                                                  |
| `07-stage-release.sh`         | Stages `version.json`, `version.sig`, `appcast.xml`, the DMG checksum and `package.json` only                                                                                                                         |
| `gen-release-notes.ts`        | Rebuilds `lib/release-notes/release-notes-data.ts` from `release-notes-copy.ts`, the frozen `lib/release-notes/release-ledger.ts` and `version.json` bump commits; run `bun run build` after it to refresh CSP hashes |

## Vendor

| Script                                         | Purpose                                                                                                                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `14-vendor.sh`                                 | Checks and updates every vendor; `--check` exits non-zero when any vendor is behind, unknown or missing; `--check --release` accepts a Ghostty `behind` inside the release window; `<vendor> [--force]` targets one |
| `08-check-upstream.sh`, `09-analyze-impact.sh` | Manual Ghostty upstream check and impact analysis; `14-vendor.sh` does not call them                                                                                                                                |
| `10-update-ghostty.sh [ref]`                   | Updates Ghostty and applies overlays                                                                                                                                                                                |
| `11-sync-vendor-audit.sh`                      | Syncs the `_docs/04-security.md` snapshot from the baselines                                                                                                                                                        |
| `12-verify-vendor-audit.sh [--app <YEN.app>]`  | Verifies that doc against the baselines and, with `--app`, the built bundle, its tools and Sparkle's executables                                                                                                    |
| `13-scan-artifact-fingerprints.sh`             | Scans every file of a built app for lineage and provenance residue, including the bundled shell CLI and locale catalogs                                                                                             |
| `gen-sparkle-pins.ts [--check]`                | Writes `release/sparkle-pins.json` from the Swift package the app project resolves; run it when that Sparkle changes                                                                                                |
| `release/macho-code.py`                        | Digest of a Mach-O file without its signature, and Sparkle's executables against their pins, for `12`                                                                                                               |
| `release/scan-text.py`                         | Upstream name in app files that are not Mach-O, against `release/text-allowances.json`, for `13`                                                                                                                    |
| `40-vendor-parity-snapshot.sh`                 | No-write parity harness around `14-vendor.sh --check` (`--baseline <path>`, then `--verify <path>`)                                                                                                                 |
| `41-lint-swift-view-modifiers.sh`              | Fails on a SwiftUI modifier missing its leading dot                                                                                                                                                                 |
| `42-lint-overlay-recurrence-gates.sh`          | Overlay recurrence baselines: non-DEBUG `print()`, timers without tolerance, god-file line counts, `apply-overlays.sh` heredocs, window-derived controller lookups                                                  |

### Vendor Registry

`scripts/lib/vendor-manifest.sh` is the single roster; this table mirrors it.

| Vendor    | Type                  | Baseline File         | Update Script            |
| --------- | --------------------- | --------------------- | ------------------------ |
| Ghostty   | Source (Zig)          | `.ghostty-baseline`   | `10-update-ghostty.sh`   |
| Yazi      | Binary (pre-built)    | `.yazi-baseline`      | `15-vendor-yazi.sh`      |
| fd        | Binary (pre-built)    | `.fd-baseline`        | `16-vendor-fd.sh`        |
| ripgrep   | Binary (pre-built)    | `.ripgrep-baseline`   | `17-vendor-ripgrep.sh`   |
| lazygit   | Binary (pre-built)    | `.lazygit-baseline`   | `32-vendor-lazygit.sh`   |
| btop      | Binary (source-built) | `.btop-baseline`      | `34-vendor-btop.sh`      |
| fastfetch | Binary (pre-built)    | `.fastfetch-baseline` | `33-vendor-fastfetch.sh` |
| zmx       | Binary (source-built) | `.zmx-baseline`       | `48-vendor-zmx.sh`       |

Baselines are git-tracked; vendor artifacts are gitignored.
Every vendored binary is arm64-only, because YEN requires macOS 27 and that runs only on Apple silicon.
Pre-built vendors are thin wrappers over `vendor_binary()` in `scripts/lib/vendor-binary.sh`, which downloads the arm64 asset; `fastfetch` ships one universal asset, so its arm64 slice is kept and the rest dropped.
`btop` builds from source through `vendor_source_build()` (CMake) because upstream ships no macOS binary; `zmx` builds the same way with Zig against the vendored engine (`_docs/04-security.md`).

### Verification Pipeline (vendor-binary.sh)

| Stage        | Check                                                                                                                                | Severity                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Download     | Published checksum verification (8 filename patterns tried, including underscore variants) plus GitHub release-asset digest metadata | Fatal on mismatch; trust-on-first-use is recorded when upstream publishes no checksum |
| Install      | `vendor_install_arm64` copies a thin arm64 binary or keeps the arm64 slice of a fat one; no arm64 slice fails                        | Fatal                                                                                 |
| Post-install | `assert_arm64_only_binary` (`lipo -archs` prints exactly `arm64`), before any baseline write                                         | Fatal                                                                                 |
| Post-create  | `--version`, `-V` or `version` answers                                                                                               | Fatal                                                                                 |
| No-op run    | Source-built vendors revalidate the bundled output against `output_sha256`                                                           | Fatal                                                                                 |
| Orchestrator | Baseline has `upstream_version=` before any read                                                                                     | Fatal                                                                                 |

### Adding a Vendor

Reference: `scripts/17-vendor-ripgrep.sh` for a pre-built vendor and `scripts/34-vendor-btop.sh` for a source build.

1. Create `scripts/NN-vendor-<name>.sh` (next free number) over `vendor_binary()`, or a source build when upstream ships no macOS arm64 asset.
2. Append one record to `scripts/lib/vendor-manifest.sh` (`key|type|title|subtitle|repo|binary|script|companion|require_companion`); `14-vendor.sh`, `11-sync-vendor-audit.sh` and `12-verify-vendor-audit.sh` iterate it.
3. Never hand-write the baseline; the first run writes it with the integrity fields the gates read back.
4. Wire `.gitignore`, `bundle-yen-resources.sh`, `finalize-build.sh` signing, `05-detect-failures.sh`, `scripts/lib/required-app-bins.sh`, the `13-scan-artifact-fingerprints.sh` scope, shell-integration `PATH`, this table, and `_docs/04-security.md`.
   Add the tool's license file at the vendored version as `yen-terminal/customizations/notices/<key>.txt`; `03-verify-components.sh` fails while a baseline has no notice.
5. Commit the baseline.

## Gate Details

### `03-verify-components.sh`

Runs before every build with 17 declared units in `scripts/lib/units/03-verify-components.units`, ending in a `RECEIPT` line: shell compatibility, `version.json`, CLI syntax, terminal prerequisites, native helper sources, Lua plugin syntax, Yazi flavor assets, Yazi launch surface, the removed `gh` guard, regression tests, the targeted `xcodebuild` slice, privileged-action surface drift, the non-concurrency allowlist, the weather-removal guard, the curated theme manifest, SwiftUI view-modifier hygiene, and Overlay recurrence gates.
The regression unit runs `tests/35`, `45` and `51` plus the guardrail suites.
`YEN_COMPONENT_XCODE_REGRESSION_MODE=auto` runs the `xcodebuild` slice only when native macOS inputs changed since the latest `[deploy]` release; set `always` to force it or `off` to skip it.
`--native-slice-only` runs the slice alone ([_docs/05-infrastructure.md](../_docs/05-infrastructure.md)).

### `05-detect-failures.sh`

Post-build checks in seven categories:

1. Artifacts: main binary architecture and macOS floor, arm64-only bundled binaries, plist keys, bundled CLI, DMG and checksum, signed metadata, shell integration; DMG URL and SHA-256 parity, `hdiutil verify`, `spctl` and `stapler validate`.
   The built binary must resolve `copy-on-select = true` to `both`, and the bundle must hold every tracked license notice unchanged.
2. Security: hardened runtime, timestamps, Sparkle and app signatures, `codesign --verify --strict` on every required `Resources/bin` binary, and the audio-input entitlement.
3. Critical files present and non-empty.
4. Consistency: download links and well-formed appcast XML.
5. Artifact credential and URL scan (`YEN_ARTIFACT_URL_SCAN_GATE_MODE`, default `enforce`; allowlist `YEN_ARTIFACT_URL_ALLOWLIST_FILE`).
6. Artifact fingerprint scan (`YEN_FINGERPRINT_GATE_MODE`, default `enforce`), which force-scans the bundled shell CLI at `Contents/Resources/bin/yen` even though it is not Mach-O; local ad-hoc scans may pass `--skip-codesig`.
7. Git state, informational only.

It also runs the DMG layout gate (`YEN_DMG_LAYOUT_GATE_MODE`, default `enforce`); any non-`enforce` mode needs `YEN_ALLOW_GATE_DOWNGRADE=1`.

## Other Scripts

| Script                                                                                     | Purpose                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native/01-macos-smoke.sh`                                                                 | Native build and test loops (`_docs/05-infrastructure.md` → Local Build Loops)                                                                                                                                                          |
| `native/source-fixtures.py`                                                                | Byte-verified native source-test inputs outside protected folders (`_docs/09-quality.md`)                                                                                                                                               |
| `native/02-dictation-live-matrix.sh`                                                       | Dictation live matrix capture and report (`_docs/09-quality.md`)                                                                                                                                                                        |
| `30-eval-svgthumb.sh`, `31-soak-svgthumb.sh`                                               | Self-validating eval and fail-closed soak for the SVG helper                                                                                                                                                                            |
| `36-eval-pdfthumb.sh`, `37-soak-pdfthumb.sh`, `38-eval-vidthumb.sh`, `39-soak-vidthumb.sh` | Self-validating evals and fail-closed soaks for the PDF and video helpers                                                                                                                                                               |
| `44-build-web-csp.ts`                                                                      | Web build with converged CSP hashes (`bun run build`)                                                                                                                                                                                   |
| `46-scan-bundle-leaks.ts`                                                                  | Last step of `bun run build`: byte-scans browser artifacts for every server credential value in raw, JSON, RSC, JS-escape, HTML-entity, URI and base64 forms; reports names and paths only; fails on zero credentials or zero artifacts |
| `run-pinned-bun.cjs`                                                                       | Vercel install and build entry point in `vercel.json`: bootstraps the `packageManager` Bun and verifies it                                                                                                                              |
| `setup-hooks.ts`                                                                           | `prepare` step of `bun install`: points `core.hooksPath` at `.githooks` (`tests/156-commit-msg-hook.test.ts`)                                                                                                                           |
| `theme-contrast.js`                                                                        | Theme contrast math for `bundle-yen-resources.sh` and `tests/76-theme-contrast-gates.test.ts`                                                                                                                                           |

Manual utilities, outside the release and vendor gates:

| Script                                                                         | Purpose                                                          |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `manual/08-check-notification-names.sh`                                        | Notification names stay in sync across Swift and the build hook  |
| `manual/11-verify-sparkle-signing.sh`                                          | Sparkle signing and key consistency against the DMG and appcast  |
| `manual/12-check-recent-crashes.sh --days 3`                                   | Blocks shipping on recent `yen` or installed-`zmx` crash reports |
| `manual/14-verify-dmg-layout.sh [--skip-finder-check]`                         | DMG structure, backgrounds and Finder geometry                   |
| `manual/15-verify-applescript.sh`, `manual/16-verify-applescript-if-needed.sh` | AppleScript and workspace verifier, and its stamp-driven wrapper |
| `manual/17-verify-sparkle-delta-dryrun.sh`                                     | Delta generation against the live DMGs, with no writes           |
| `manual/18-make-verify-copy.sh`                                                | Signed `YENVerify.app` copy of the local build at a fixed path   |
| `manual/26-sync-theme-catalog.sh`                                              | Regenerates the catalog in `_docs/02-design-system.md`           |
| `manual/27-run-settings-memory-benchmark.sh`                                   | Settings memory benchmark, retain versus release                 |
| `manual/28-run-file-browser-preview-benchmark.sh`                              | File-browser preview benchmark                                   |
| `manual/29-run-settings-hitch-benchmark.sh`                                    | Settings hitch benchmark (`_docs/13-desktop-features.md`)        |
| `manual/30-check-outline-corners.py`                                           | Check both lower outline arcs in a shadowless window capture     |
| `manual/31-check-pane-top.py`                                                  | Compare the top outline in single-pane and split-pane captures   |
| `manual/32-check-pane-clearance.py`                                            | Check terminal grid corners against a thick pane outline         |
| `manual/33-check-native-launch-defaults.py`                                    | Verify app defaults, config reload, and child arguments on macOS |
| `manual/34-measure-key-latency.swift`                                          | Key-to-frame latency of a running copy (`_docs/09-quality.md`)   |
| `manual/35-verify-remote-attach-loopback.sh`                                   | Remote attach against a loopback sshd (`_docs/09-quality.md`)    |
| `manual/36-check-zmx-shutdown.sh [--runs N]`                                   | zmx daemons exit cleanly at session end (`_docs/09-quality.md`)  |

## Rebuild

Generators and the validator for `rebuild/`, the libghostty rebuild's acceptance data; `_docs/16-rebuild.md` owns the schema and the run order.

| Script                                                               | Purpose                                                                                                                                                    |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rebuild/01-capture-artifact.ts --work <dir>`                        | Downloads the release DMG, requires its SHA-256, and records its bundle facts and path list                                                                |
| `rebuild/02-reference-record.ts --work <dir> --ghostty-repo <clone>` | Writes `rebuild/reference.json` from git at the reference commits, the verified engine archive, the latest `libghostty-vt` release and the local toolchain |
| `rebuild/03-upstream-vt-commits.ts --ghostty-repo <clone>`           | Lists upstream commits between the `libghostty-vt` tag and the engine pin that touch the VT paths                                                          |
| `rebuild/04-capture-runtime.ts --work <dir>`                         | Provisional runtime capture of the verify copy against a synthetic fixture; `--control` only hashes operator state; `--guest` runs only for `102`          |
| `rebuild/05-source-inventory.ts --work <dir>`                        | Replays the overlay pipeline with a line trace and reads the Xcode and Zig build records; writes the source inventory sets                                 |
| `rebuild/06-bundle-inventory.ts --work <dir>`                        | Traces each release bundle path, `Info.plist` key and entitlement to its producer and origin                                                               |
| `rebuild/07-rollback-archive.ts --collect <dir> ...`                 | Archives every input of 1.313 by its pin; `--verify <dir>` checks a copy against the manifest, `--controls` runs three changed copies (`tests/244`)        |
| `rebuild/07-rollback-archive.ts --build --archive <dir> ...`         | Rebuilds the app and zmx from the archive with the network denied; `--compare` explains each byte that differs from 1.313, `--check` judges the records    |
| `rebuild/10-official-artifact.ts --work <dir> [--check]`             | Downloads the pinned `libghostty-vt` release, verifies `SHA256SUMS` with minisign and the pinned key, then each file, its license and slices (`tests/203`) |
| `rebuild/11-gate-predicates.ts [--check]`                            | Re-finds every gate predicate on a generated-tree path, classifies it by rule and fails on a silent skip or an unclassified site (`tests/203`)             |
| `rebuild/100-offline-matrix.ts [--run --work <dir>] [--check]`       | Runs the offline tests of the matrix rows on the candidate's files, on 1.313's and on none; `--check` judges the record (`tests/256`)                      |
| `rebuild/14-state-isolation.ts [--check]`                            | Writes the `ISO` state isolation rows and record; re-checks each citation, fails on a UPS row with no row, an empty cell or an unhashed path (`tests/204`) |
| `rebuild/15-run-guard.ts <command> --state <f> [--plan <f>]`         | Run guards of a harness run: refuses a shared writer or operator path, compares writes and the record's class paths, finds leftovers (`tests/207`)         |
| `rebuild/16-run-guard-rows.ts [--junit <f>] [--check]`               | Writes the `RGD` run-guard rows from the rules and a junit run of `tests/207`; fails on a rule whose test is missing or did not pass                       |
| `rebuild/17-guest-evaluation.ts [--check] [--forbid <names>]`        | Validates the macOS guest record and writes its `GST` rows; fails on a missing capability, a host or user name or an IP address (`tests/205`)              |
| `rebuild/18-guest-setup.ts --ssh <target> [--kickstart]`             | Turns on auto-login in the Lima macOS guest from inside it, or re-runs Lima's boot daemon; the guest password never leaves the guest                       |
| `rebuild/19-guest-baseline.ts --ssh <target> [--check]`              | Creates the stopped Lima baseline `yen-ref-base` and records that it holds no YEN state; `--check` validates the record offline (`tests/208`)              |
| `rebuild/20-baseline-capture.ts --work <dir> --yen-app <app> ...`    | Lists the surfaces of pristine Ghostty and YEN 1.313; also needs `--ghostty-app <app> --ghostty-source <tree>` (`_docs/16-rebuild.md`)                     |
| `rebuild/21-baseline-parse.ts`                                       | Parsers for the baseline capture: config docs, keybinds, NIBArchive menus, App Intents, `sdef`, palette entries and fixed shortcuts                        |
| `rebuild/22-baseline-compare.ts [--check]`                           | Writes the Ghostty feature-baseline comparison and summary, with `122` judging each opted-out row; `--check` fails on a stale row (`tests/192`)            |
| `rebuild/23-baseline-judgments.ts`                                   | Reviewed recommendation and user effect for each baseline gap; an unjudged gap fails the comparison                                                        |
| `rebuild/28-guest-run.ts --ssh <target> --run-id <id> ...`           | Runs the app in a clone of the guest baseline and writes its run record; `--probe` (`--built`: a host build) and `--recollect` (`tests/208`, `229`)        |
| `rebuild/29-guest-reconcile.ts [--check] [--forbid <names>]`         | Matches each file, key and keychain item the runs wrote to a UPS row, an RWS row or an exemption; writes GRN and RWS rows; fails on an unmatched item      |
| `rebuild/24-clean-root.ts --work <dir> --inputs <dir> --name <a>`    | Builds the reference app and zmx in an empty root with its own home, temp and caches, and only the declared host tools on PATH (`tests/206`)               |
| `rebuild/25-build-audit.ts --root <dir> --other <dir> --name <a>`    | Audits a built root: absolute paths, symlinks, search paths, link map, resources, stale outputs and sources; writes the `DLM` maps                         |
| `rebuild/26-root-compare.ts --work <dir> --compare`                  | Compares two roots' bundles file by file without signatures; `--controls` runs the build-side controls; `--rows` writes `CRB`                              |
| `rebuild/27-offline-rebuild.ts --root <dir> --release <dir>`         | Rebuilds libghostty-vt from the two signed tarballs with the network denied and compares symbols, headers and version with the official slice              |
| `rebuild/30-engine-used-surface.ts --upstream <ghostty-<pin> tree>`  | Lists the embedder functions, action tags, callbacks, binding actions, config keys and CLI actions the app uses, with Swift sites by owner                 |
| `rebuild/31-vt-release-surface.ts --work <dir>`                      | Downloads the pinned `libghostty-vt` XCFramework and docs, requires their digests, and lists every public header symbol and optional feature               |
| `rebuild/32-vt-build-info.ts --work <dir>`                           | Builds and runs a C probe against the pinned XCFramework and records every `ghostty_build_info()` key                                                      |
| `rebuild/33-engine-classification.ts`                                | Classifies each used engine item as `library`, `host-callback` or `host-owned` from the committed sets (`tests/193`)                                       |
| `rebuild/34-inherited-manifest.ts --ghostty-repo <clone> [--check]`  | Writes the `UIF` manifest of upstream files the 1.313 app uses, with pin, blob, license and use; fails on a used file no manifest covers                   |
| `rebuild/35-inherited-bump.ts --ghostty-repo <clone> --to <rev>`     | Fails unless each changed, renamed, removed or new inherited file between the pin and `--to` has a disposition; `--template` lists the missing lines       |
| `rebuild/36-upstream-surface.ts --ghostty-repo <clone> [--to <rev>]` | Writes the `USF` upstream surface list at the pin, or with `--to` fails on each new config key, action or function with no disposition                     |
| `rebuild/37-admission-order.ts [--check]`                            | Writes the `ADM` steps that admit each non-retired Xcode file into the tracked project in dependency order; fails on a file in no step or two              |
| `rebuild/38-baseline-source-keys.ts --ghostty-repo <clone>`          | Adds config keys the docs dump omits to both baseline sets from `Config.zig` at the pin and in the mirror; `--check` fails on a stale set                  |
| `rebuild/40-entry-universe.ts [--check]`                             | Writes the six entry-point universe sets from tracked files only; `--check` fails on a stale set (`tests/194`)                                             |
| `rebuild/41-entry-coverage.ts [--format]`                            | Fails unless every universe item is cited by an acceptance row or exempted as `no-contract`, and each `EIF` row's test names what it cites                 |
| `rebuild/42-adapter-operations.ts --guides <dir> [--check]`          | Writes the `ADP` rows: each used engine item in one adapter operation with callers, threads and source lines, and each unused one with its reason          |
| `rebuild/43-capability-assignments.ts --ghostty-repo <clone>`        | Measures upstream groups at the engine pin and writes one proposed `CAP` row per host-owned capability and configuration facet (`tests/210`)               |
| `rebuild/44-adapter-tradeoff.ts [--check]`                           | Writes the owned-code tradeoff: extracted-host lines against the upstream lines direct VT replaces per capability, with method and limits (`tests/210`)    |
| `rebuild/45-adapter-contract.ts [--check]`                           | Writes the adapter thread and ordering contract; fails on an invariant with no resolved source line or guide section, or no test (`tests/210`)             |
| `rebuild/46-build-duties.ts [--check]`                               | Writes the `BRS` build responsibilities from the authored ledger; fails unless every bundle path is claimed by exactly one row (`tests/213`)               |
| `rebuild/47-path-gates.ts [--check]`                                 | Writes `PDG` path gates; runs each predicate and each moving gate's own lines with the path present and absent; fails a moving row with no negative test   |
| `rebuild/48-two-pipelines.ts [--check] [--lock]`                     | Writes which pipeline ships until cutover and how each input class reaches both; fails on a stale citation, patch lock or host version (`tests/223`)       |
| `rebuild/50-native-lanes.ts --work <dir> --lane <name>`              | Runs one native lane on a prebuilt test bundle and reads each identifier from the result bundle; `--listing` launches nothing                              |
| `rebuild/51-native-test-record.ts --work <dir>`                      | Writes the native test record: lanes, executed identifiers, unrun lanes and declared tests no lane ran                                                     |
| `rebuild/52-compare-native-lane.ts --lane <name> --result <f>`       | Fails when a later lane run misses, skips or fails a recorded identifier, fails or skips a new one, or is empty (`tests/195`)                              |
| `rebuild/52-compare-native-lane.ts --dispositions`                   | Fails when a declared test no lane ran has no disposition or two, names a lane that is missing or blocked, or is not in the record (`tests/195`)           |
| `rebuild/53-tracked-host.ts [--check] [--write --ghostty-repo <d>]`  | Writes the tracked host's project, inherited copies and derivations; `--check` fails when either pipeline's copy of a file differs                         |
| `rebuild/54-tracked-build.ts --work <dir> --through <orders>`        | Builds the tracked host at each admission step in scratch and records the compiled Swift per target; fails on a target with zero sources                   |
| `rebuild/55-tracked-order.ts [--check] [--learn <log> --through N]`  | Writes each file admitted later than its recorded order with the names that move it; `--learn` adds a move from a build's errors                           |
| `rebuild/56-tracked-ledger.ts [--check] [--snapshot]`                | Writes the `THA` admission ledger and compares the host's full build with the reference build; fails on an unexplained difference                          |
| `rebuild/57-host-bundle.ts [--check] [--snapshot --work <dir>]`      | Compares the tracked host bundle with the reference bundle path by path and writes the `HBN` set; fails on a difference without a recorded cause           |
| `rebuild/58-host-exit.ts [--check] [--control <name> --work <dir>]`  | Writes the `HEX` Phase 3 exit rows from committed records and the owner docs; run modes record signatures, the removal controls and the menu edit          |
| `rebuild/59-unregister-runs.ts [--check] [--sample] [--record]`      | Records the real runs of 24, 27 and 82 with LaunchServices counts read around each and writes the `LSR` set; fails on a record left or another source      |
| `rebuild/60-persisted-state.ts [--check]`                            | Extracts every persisted key and path of 1.313 and writes the `UPS` set; fails on a token without a row (`tests/196`)                                      |
| `rebuild/61-below-floor.ts [--check]`                                | Writes the `UPF` set of migrations and legacy readers; fails when a cited file loses its anchor                                                            |
| `rebuild/62-fixture-home.ts --work <dir> [--check]`                  | Builds each synthetic 1.313 home (current and older forms) twice, prints the digest manifests and writes the record with each row's coverage               |
| `rebuild/63-upgrade-acceptance.ts [--check]`                         | Writes the `UPG` upgrade acceptance rows from the `UPS` and `UPF` sets and the fixture coverage, with outcomes from `lib/upgrade-outcomes.ts`              |
| `rebuild/64-shipping-commits.ts [--check]`                           | Records each product commit after `app.commit` that has an upgrade decision; `--check` is the phase-exit form and fails on a commit without one            |
| `rebuild/65-zmx-trace.ts --work <dir> [--check]`                     | Traces the zmx build from the pinned archive and each recipe edit to the bundled binary; recomputes the engine input id (`tests/216`)                      |
| `rebuild/66-zmx-options.ts --work <dir> [--check]`                   | Writes the `ZDP` engine options for zmx from its call sites, the release headers and promises; fails when the recommendation's evidence changes            |
| `rebuild/67-zmx-experiment.ts --work <dir> [--check]`                | Builds zmx from the signed release source in scratch; fails when an input lies in the checkout or generated tree, or the patch is unneeded                 |
| `rebuild/68-linked-engines.ts --bundle <app> [--direct]`             | Classifies the engine each Mach-O file links (`--work` judges 1.313); fails on two engines, a private import, a missing engine or an extra copy            |
| `rebuild/69-zmx-replay.ts --experiment-receipt <f> [--check]`        | Replays seven streams in shipped and experiment zmx sessions under `--work`; fails unless each replay is byte-equal and the control differs                |
| `rebuild/70-inventory-coverage.ts [--write] [--format]`              | Fails unless each source and bundle fact row is in exactly one inventory group with a valid disposition and acceptance (`tests/197`)                       |
| `rebuild/71-reconciliation.ts [--check]`                             | Writes the `REC` rows and the reconciliation record; fails on a source, group or feature with no acceptance row and no reasoned exemption (`tests/202`)    |
| `rebuild/72-baseline-defects.ts [--check]`                           | Writes the `BDF` baseline defect rows; re-checks each cited line, search, row count and field, and fails on a row with no proof (`tests/202`)              |
| `rebuild/73-manual-prerequisites.ts [--check]`                       | Writes the `MPR` manual prerequisite rows; fails when a `human` or `hardware` acceptance row or a skipped reference test names none (`tests/202`)          |
| `rebuild/80-budget-sizes.ts --work <dir> --dmg <dmg>`                | Budget sizes of the verified release DMG: the app, its parts, each bundled tool, zmx, its source archive and the Zig toolchain                             |
| `rebuild/81-budget-history.ts --work <dir> --ghostty-repo <clone>`   | Budget counts from git (also needs `--zmx-repo <clone>`): owned non-product lines, and per bump the upstream, VT and patch-pipeline changes                |
| `rebuild/82-budget-build.ts --work <dir> --engine-archive <archive>` | Times cold, warm and one-file-edit builds of the reference commit, zmx, the compiled helpers and the engine bump steps in a scratch clone                  |
| `rebuild/83-budget-runtime.ts --work <dir> --dmg <dmg>`              | Times launch, a key-latency proxy, scrolling, memory and idle CPU of the signed verify copy against a synthetic fixture                                    |
| `rebuild/84-budget-user-cache.ts --since <s> --until <s>`            | Lists the per-user tool-cache files a build family changed; a compiled module or object file there makes the cold build rows inconclusive                  |
| `rebuild/85-budget-build-recount.ts --logs <dir>`                    | Derives per-run other-work mean and peak and the probe limiters from build step logs for the `other-work-recorded` recount                                 |
| `rebuild/86-candidate-root.ts --work <dir> --inputs <dir>`           | Builds the engine and tracked host in an empty root from a commit; `--trace-tools`, `--engine-structure`, `--pack`, `--remove`, `--build 2` (`tests/231`)  |
| `rebuild/87-candidate-audit.ts --root <dir> --other <dir>`           | Audits the candidate root as `25` does, plus header copies, plan sources and the debug map; `--controls` runs its four negative controls                   |
| `rebuild/88-candidate-maps.ts [--check]`                             | Writes the `CLM` maps beside the reference `DLM` rows with a cause per difference; fails on a record of other host inputs or a refused engine              |
| `rebuild/89-budget-record.ts [--check]`                              | Writes the budget set and record from the run files under `rebuild/budget-runs/`; `--check` fails on a stale file (`tests/198`)                            |
| `rebuild/90-pane-record.ts [--check]`                                | Writes `rebuild/pane.json` from the committed pane source, report, frames and capability set; `--check` fails on a stale record (`tests/199`)              |
| `rebuild/91-pane-run.ts --work <dir>`                                | Builds the throwaway pane on the pinned XCFramework, runs its headless script and copies the report, frames and provisional measurements into `evidence/`  |
| `rebuild/92-pane-capabilities.ts`                                    | Writes the `PAN` capability set; fails on an unknown `ESR-` ID or an `executed` proof the committed report lacks (`tests/199`)                             |
| `rebuild/validate.ts`                                                | Validates every row set and file under `rebuild/` (`tests/190`)                                                                                            |
| `rebuild/74-pane-budget-comparison.ts [--check]`                     | Writes the `PXD` rows: each pane measurement and budget row with comparability, values, threshold and verdict; fails on an unjudged row (`tests/214`)      |
| `rebuild/75-phase1-decision.ts [--check]`                            | Writes the Phase 1 stop decision from the `PXD` verdicts and pane capabilities; fails on continue past a failing or pending row (`tests/214`)              |
| `rebuild/76-vt-replay.ts [--run --work <dir>] [--check]`             | Builds both VT cores in scratch, replays streams at ten chunkings, writes the `VRP` and `VRO` rows; fails on a foreign record or an unexplained difference |
| `rebuild/93-vt-pane-run.ts --work <dir>`                             | Verifies the pinned release, builds `yen-vt` in scratch, runs its suite three times in strict libdispatch and once in TSan, and records memory workloads   |
| `rebuild/94-vt-effect-decisions.ts [--check]`                        | Writes the `EFD` rows: each effect option's callback or off decision, checked against the package source and the reference lines (`tests/217`)             |
| `rebuild/95-vt-pane-ledger.ts [--check]`                             | Writes the `VTP` rows and `ADP` coverage; fails on a run record for other sources or archive, or a row citing a test or control the record did not pass    |
| `rebuild/77-vt-update-rehearsal.ts [--run --work <dir>] [--check]`   | With `--from` and `--to`, verifies two releases, diffs headers, builds and tests `yen-vt` on each, and replays; `--check` reads the record (`tests/230`)   |
| `rebuild/96-app-replies.ts --direct --work <dir>`                    | Runs the app-reply fragment in the `yen-vt` pane's login zsh on a real PTY in scratch, offscreen; writes `rebuild/vt-replies/direct.json` (`tests/235`)    |
| `rebuild/96-app-replies.ts [--check]`                                | Compares the 1.313 replies (sessions off and on) with the direct pane's and writes the `AQR` rows; fails on a foreign record or an unexplained difference  |
| `rebuild/78-direct-app.ts --work <dir> --keep <dir> [--check]`       | Builds the direct pane app on the verified release in scratch, and a version-mismatch control; judges engines, arch and paths; packs both bundles          |
| `rebuild/79-direct-guest.ts --ssh <t> --keep <dir> [--check]`        | Runs both direct app bundles in one guest clone: the mismatch refusal and the self-test; writes the record and `VDA` rows; `--check` judges them           |
| `rebuild/49-candidate-parity.ts --bundle <dir> --tar <tar>`          | Unpacks the candidate tar into scratch and writes `parity-bundle.json`, or the second build's files with `--build 2`; executes nothing (`tests/237`)       |
| `rebuild/49-candidate-parity.ts [--check]`                           | Compares the candidate with the host snapshot and the release's probes; fails on a foreign record, an unexplained difference or an unequal second build    |
| `rebuild/97-phase4-exit.ts [--check]`                                | Writes the Phase 4 exit outcome and `PFE` rows from the inputs' states; fails on proceed past an open row, a stale input or a missing record (`tests/239`) |
| `rebuild/39-guest-survival.ts --run <sv-run> --ssh <t> --work <dir>` | Puts a live 1.313 session under the candidate and back in one guest clone; records daemon, shell, trap, counter and client facts (`tests/238`)             |
| `rebuild/39-guest-survival.ts [--check]`                             | Writes the `SSV` rows from the survival records; `--check` fails on a foreign app, a missing fact, a lost session or a negative control that passed        |
| `rebuild/98-guest-cli.ts --run [--reverse] --ssh <t> --work <dir>`   | Runs one command list, 20 config fixtures and 21 launches for 1.313 and the candidate in one guest clone; writes a record in `rebuild/guest/cli/`          |
| `rebuild/98-guest-cli.ts --run --compat --ssh <t> --work <dir>`      | Runs only the 1.313 config fixture `settings-1313` and its launch for both apps; writes `cli-compat.json` for `IAC-config-file-compat`                     |
| `rebuild/98-guest-cli.ts [--fixtures] [--check]`                     | Writes the fixture folder or the `GCL` rows; `--check` fails on a missing result, a difference with no named cause or an unstated crash (`tests/240`)      |
| `rebuild/99-guest-sessions.ts --run <se-run> --ssh <t> --work <dir>` | Runs one plan of session contracts, faults, interrupted recovery or the adoption limit in a guest clone and records what it saw (`tests/241`)              |
| `rebuild/99-guest-sessions.ts [--check]`                             | Writes the `SCF` rows from the session-case records; `--check` fails on a missing run, an unnamed failure or difference, or a control that held            |
| `rebuild/101-guest-isolation.ts --run --app <app> --ssh <t> ...`     | Runs one app's verify copy and release-identifier copy through the run guards in a guest clone with decoys; writes `rebuild/guest/isolation/<app>.json`    |
| `rebuild/101-guest-isolation.ts --check`                             | Fails when a stored isolation judgment differs from the one recomputed from its record's facts, or a record has a finding (`tests/288`)                    |
| `rebuild/102-guest-runtime-capture.ts --run --app <app> ...`         | Runs `04-capture-runtime.ts --guest` in a guest clone with a pushed verify copy and no web step; writes `rebuild/captures/guest/<record>.json`             |
| `rebuild/102-guest-runtime-capture.ts --mark`                        | Derives each guest record's provisional mark again from its own facts and the isolation record, without a run                                              |
| `rebuild/102-guest-runtime-capture.ts --check`                       | Fails on a guest record whose digest, `host: guest`, provisional mark or privacy is wrong (`tests/289`, `tests/290`)                                       |
| `rebuild/103-guest-upgrade.ts --run <up-run> --ssh <t> --tar <tar>`  | Runs one upgrade plan of 1.313 and the signed candidate on a fixture home in a guest clone; writes `rebuild/guest/upgrade/<run>.json` (`tests/292`)        |
| `rebuild/103-guest-upgrade.ts [--check \| --checklist]`              | Judges every `UPG` row from the upgrade records and writes no row; `--checklist` writes the display checklist; `--check` fails on a failed row or control  |
| `rebuild/103-guest-upgrade.ts --regenerate <up-run> --archive <tgz>` | Adds wallpaper entries and an archive pin to a committed record only when the run's own archive reproduces the fields derived from it                      |
| `rebuild/104-guest-pane-contracts.ts --run <pc-run> --ssh <t> ...`   | Runs the pane contracts of a pushed verify copy with sessions off in a guest clone; writes `rebuild/guest/pane-contracts/<run>.json` (`tests/305`)         |
| `rebuild/104-guest-pane-contracts.ts [--check]`                      | Writes the 12 ECA rows and the EPV row its tables name from the pane records; `--check` judges the records and fails on a stale row, without writing       |
| `rebuild/105-guest-telemetry-watch.ts --run <tw-run> --ssh <t> ...`  | Watches a pushed verify copy an hour (control: 5 min) and counts stand-in Tailscale runs; writes `rebuild/guest/telemetry-watch/<run>.json` (`tests/306`)  |
| `rebuild/105-guest-telemetry-watch.ts [--check]`                     | Writes EPV-no-account-no-telemetry and EPV-discovery-on-request from the watch records; `--check` judges the records and fails on a stale row              |
| `rebuild/106-guest-session-dir.ts --run <sd-run> --ssh <t> ...`      | Plants a widened session folder, starts a pushed verify copy with sessions on (control: off); writes `rebuild/guest/session-dir/<run>.json` (`tests/307`)  |
| `rebuild/106-guest-session-dir.ts [--check]`                         | Writes the two session-folder EPV rows from its records and the 99 CLI record; `--check` judges the records and fails on a stale row, without writing      |
| `rebuild/107-link-variant.ts --first <exe> --later <exe>`            | Judges two executables, without their signatures, by the link-variant rule and prints both link forms; writes nothing (`tests/310`)                        |
| `rebuild/107-link-variant.ts --first-tar <a> --later-tar <b> ...`    | Unpacks the executable, Info.plist and signature record of two archives into `--dir`; judges them as the equality rule does (`tests/310`)                  |
| `rebuild/113-guest-web-fix.ts --run <wf-run> --ssh <t> ...`          | Runs the bundled CLI's `yen web` commands from a pane of the candidate's copy (control: 1.313) in a guest clone without the developer tools (`tests/316`)  |
| `rebuild/113-guest-web-fix.ts [--check]`                             | Judges the records in `rebuild/guest/web-fix/` and writes no row; fails on a candidate fact that fails or a control fact that holds                        |
| `rebuild/116-upstream-themes.ts [--mirror <dir>] [--check]`          | Writes `rebuild/upstream-themes.json` from the mirror's pinned theme package; `--check` fails when it is stale or the mirror is absent                     |
| `rebuild/117-theme-set.ts --run <th-run> --ssh <t> ...`              | Sweeps every bundled theme through `yen reload` in a pane of a pushed verify copy in a guest clone; writes `rebuild/guest/themes/<run>.json`               |
| `rebuild/117-theme-set.ts [--check]`                                 | Writes the GFB rows with the 1,226 adopted theme rows judged from the manifest, upstream and theme records; `--check` fails on a stale row or a finding    |
| `rebuild/119-guest-tests.ts --run <gt-run> --ssh <t> --tar <tar>`    | Runs 8 CLI reference tests with a pushed `bun` on the signed candidate in a guest with no developer tools; writes `rebuild/guest/tests/<run>.json`         |
| `rebuild/119-guest-tests.ts [--check]`                               | Writes the 11 rows its table names; `--check` fails on a record that does not stand or a stale row, without writing (`tests/328` to `tests/330`)           |
| `rebuild/122-baseline-judges.ts [--check]`                           | Judges the opted-out `GFB` rows and the `REC` rows for `22` and `71`, and writes three entry rows; `--check` fails on a stale row (`tests/336`)            |
| `rebuild/12-guest-privacy.ts --run --ssh <t> --work <dir>`           | Watches sockets, files, an offline launch, 20 restarts and host-key refusal of 1.313 and the candidate in one guest clone; writes `rebuild/guest/privacy/` |
| `rebuild/12-guest-privacy.ts [--check]`                              | Writes the `GPV` rows; `--check` fails on a missing control, a short launch, an unnamed broken rule or a difference with no cause (`tests/242`)            |
| `rebuild/13-guest-automation.ts --run <run> --ssh <t> --work <dir>`  | Runs shells, `yen ide`, resize, loopback attach and cycles, or AppleScript, undo-close and saved windows, of one app in a guest clone (`tests/252`)        |
| `rebuild/13-guest-automation.ts --run au-holders-<app>`              | Looks for the object that keeps a closed pane, from memory graphs of the app in a guest clone; writes only to scratch (`tests/254`)                        |
| `rebuild/13-guest-automation.ts [--check]`                           | Writes the `GAU` rows; `--check` fails on a missing record, an unnamed failure or difference, an unused cause or a passed control; counts kept terminals   |
| `rebuild/08-candidate-gates.ts --run --work <dir> --tar <tar>`       | Runs the release gates on the candidate and on one change at a time, executing no bundle file; writes `rebuild/build/gates/` and the `CGT` rows            |
| `rebuild/08-candidate-gates.ts [--check]`                            | Writes the `CGT` rows; `--check` fails on a changed gate, another candidate or a control that did not fail for its own reason (`tests/245`)                |
| `rebuild/09-signed-candidate.ts --sign --tar <tar> ...`              | Signs a stripped copy of the candidate with the release's own phase, offline and with no timestamp; `--rehearse` uses no certificate (`tests/253`)         |
| `rebuild/09-signed-candidate.ts --check`                             | Fails unless `signed.json` proves the copy from the ad hoc archive and its signatures are 1.313's; guest runs install only that copy                       |
| `rebuild/100-offline-matrix.ts [--run --work <dir>] [--check]`       | Runs the offline tests of the matrix rows on the candidate's files, on 1.313's and on none; `--check` judges the record (`tests/256`)                      |

## Shared Library (`scripts/lib/`)

`overlay-phases/`, `build-release-phases/`, `bundle-resource-phases/`, and `finalize-build-phases/` hold the ordered pipeline steps.
Their orchestrators and shared-state contracts are described in `_docs/05-infrastructure.md`.

| File                                                                                                                                                | Role                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `vendor-manifest.sh`, `vendor-binary.sh`, `required-app-bins.sh`                                                                                    | Vendor roster, download and build helpers, required `Resources/bin` list                                                             |
| `upstream.sh`                                                                                                                                       | Every Ghostty upstream URL and the forge adapter                                                                                     |
| `ghostty-paths.sh`                                                                                                                                  | Upstream paths the branding gate depends on                                                                                          |
| `sparkle-runtime-floor.sh`                                                                                                                          | `SPARKLE_RUNTIME_FLOOR` and its assertion                                                                                            |
| `zig-sdk-workaround.sh`                                                                                                                             | Probe-gated synthetic sysroot for Zig on Xcode 26.4+                                                                                 |
| `zig-toolchain.sh`                                                                                                                                  | The one `zig version` versus `.minimum_zig_version` comparison, shared by `14-vendor.sh` and `validate-environment.sh`               |
| `release-vendor-window.sh`                                                                                                                          | `/update-yen` Step 1 rule that accepts a Ghostty `behind` for a recent, published `vendor:` baseline                                 |
| `gate-receipt.sh`, `gate-roster.txt`, `units/`                                                                                                      | Gate receipt contract                                                                                                                |
| `copy-on-select-compat.sh`                                                                                                                          | Asks a built binary what `copy-on-select = true` resolves to, in a temporary home                                                    |
| `third-party-notices.sh`                                                                                                                            | Requires a license notice per vendor baseline, and each notice in the built app                                                      |
| `bundle-required-resources.sh`, `bundle-required-resources.txt`                                                                                     | Resource paths the built app must hold, checked by `05-detect-failures.sh`                                                           |
| `build-paths.sh`                                                                                                                                    | Symbol archive, strip and build-path check of YEN's own executables (`tests/248`)                                                    |
| `verify-bundled-themes.py`, `verify-decomposed-paths.py`                                                                                            | Theme files of the built app against their sources; no composed path name before a signature (`tests/246`, `tests/249`)              |
| `patch-file.py`, `patches/`                                                                                                                         | Fail-closed source patches for `apply-overlays.sh`                                                                                   |
| `apple-script-action-policy.py`, `native-fullscreen-helper.py`, `remove-wrapper-sendable.py`, `rewrite-pbxproj-membership-exclusions.py`            | `apply-overlays.sh` patchers: AppleScript action policy, fullscreen transition state, wrapper `Sendable` removal, pbxproj membership |
| `remove-pbxproj-target.py`                                                                                                                          | Removes the retired Dock tile plug-in target from the generated project, for `03-project.sh` (`tests/361`)                           |
| `xcode-policy.sh`                                                                                                                                   | Stable-Xcode release gate by install path and version line                                                                           |
| `workflow-lock.sh`                                                                                                                                  | The shared vendor, build-release and finalize-build lock described below                                                             |
| `non-concurrency-utils.sh`, `privileged-surface-utils.sh`                                                                                           | Warning-allowlist metadata validation and the privileged-action surface diff for the component gates                                 |
| `verify-signed-file.sh`, `zip-notify.sh`                                                                                                            | Signature check on a release file; `/update-yen` milestone notifications                                                             |
| `rebuild-data.ts`, `rebuild-reference.ts`, `rebuild-literals.ts`                                                                                    | Rebuild data validator and canonical JSON; reference drift and upstream coverage; test-file literal scan                             |
| `web-build-id.ts`                                                                                                                                   | Content-derived Next build ID for `next.config.ts`                                                                                   |
| `version-utils.sh`                                                                                                                                  | The only source of derived version values                                                                                            |
| `signing-constants.sh`, `signature-utils.sh`, `release-constants.sh`, `mount-utils.sh`                                                              | Signing identity, Ed25519 and arm64-only checks, release URLs, stale DMG mounts                                                      |
| `json-utils.py`, `python-utils.sh`, `yen-cli-resolve.sh`, `build-thumb.sh`                                                                          | JSON edits, Python discovery, `yen` CLI resolution, thumbnail helper builds                                                          |
| `fingerprint-allowlist.txt`, `artifact-url-domain-allowlist.txt`, `non-concurrency-warning-allowlist.txt`, `privileged-action-surface-baseline.txt` | Gate allowlists and baselines                                                                                                        |

`build-release.sh`, `finalize-build.sh` and `14-vendor.sh` share `$TMPDIR/yen-workflow-<cksum>.lock` plus per-script locks; remove a lock only when it is stale and no workflow PID is alive.

## Web performance budgets

`bun run check:perf-budget` checks `perf-budget.json` after CSP compilation and before the final browser-secret scan.
It compares uncompressed first-load JavaScript bytes and manifest rendering classes, failing closed on missing or malformed inputs.
Fallback routes without generated examples use `on-demand`; their regeneration interval is not present in the manifest.
Review intended changes before running `bun scripts/perf-budget.ts --baseline` after a clean build.
The canonical logic lives in 8leeai's `scripts/perf-budget.ts`.
The build script remains allowed through `.vercelignore`.

Nested `bun` commands resolve through a temporary alias to the verified executable, including pinned downloads named `bun.exe`.
