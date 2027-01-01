# Infrastructure

Desktop toolchain, build loops, overlay rules, signing, DMG, release hosting, Sparkle, versioning, the web release practice, media retention and environment variables for YEN.

The `/update-yen` skill owns the release procedure, and `.agents/skills/update-yen/references/zip-build.md` is the only copy of the build-step list.
Web deploys follow Public Web Release Practice below and never need `/update-yen`.

## Sources of truth

- `yen-terminal/customizations/build-release.sh`, `finalize-build.sh`, `generate-appcast.sh`, `bundle-yen-resources.sh`
- `yen-terminal/prepare-engine.sh`, `scripts/lib/engine-prep/`
- `scripts/lib/build-paths.sh`, `version-utils.sh`, `signing-constants.sh`, `release-constants.sh`, `sparkle-runtime-floor.sh`
- `public/stable/version.json`
- `yen-app/inherited/macos/YEN-Info.plist` and `yen-app/inherited/macos/YEN*.entitlements`

## Requirements and Toolchain

YEN requires macOS 27.0 or later on Apple silicon.
The build uses the minimum in `yen-cli/lib/macos-version.sh` for Xcode targets, Launch Services, the history decoder and the thumbnail helpers.
Direct invocation of the app or a thumbnail helper checks the running OS against the compiled deployment target before entering main.
Before signing metadata or generating the Sparkle feed, the release gate verifies the macOS platform and minimum version in every packaged YEN binary slice.
Libghostty and bundled vendor tools can target earlier systems.

| Tool | Rule |
|------|------|
| Zig | Must equal `.minimum_zig_version` in `ghostty/build.zig.zon`; `build-release.sh` fails fast with a `zigup fetch <version>` hint |
| Xcode | Release on stable Xcode 27.x, which links the macOS 27 SDK. Gates reject beta and RC selections by install path and the `xcodebuild -version` line, never by a trailing letter in `ProductBuildVersion` (GM builds such as `27A266a` end in one). `YEN_ALLOW_PRERELEASE_XCODE=1` is for experiments only |
| Sparkle runtime | Upstream pins the SPM package exactly; `scripts/lib/sparkle-runtime-floor.sh` asserts it stays at or above `SPARKLE_RUNTIME_FLOOR` at vendor time and in the branding gate. Raise the floor and `tests/123` together |
| Sparkle CLI tools | `sign_update`, `generate_appcast`, `BinaryDelta`, `generate_keys` live in `tools/sparkle/`. Refresh on any security release after checking the release-asset SHA-256. `tools/sparkle/VERSION` names the SHA-256 of each tool, and a release stops before it runs a tool that is missing or another one (`scripts/lib/sparkle-tools.sh`) |
| gettext | `msgfmt` compiles the catalogs that the engine build still makes; YEN ships no translation |

XcodeBuildMCP (needs Node; it bundles its own AXe, so no Homebrew `axe` is needed) is optional for deeper native automation; `scripts/native/01-macos-smoke.sh` stays the default build entry point.

### Release SDK: macOS 27

Do not make a beta macOS SDK the default `xcode-select` or release path.
On macOS 27, AppKit decides whether a menu item's image is shown and typically hides it.
YEN follows that system default on purpose: `setImageIfDesired` sets the image and leaves `NSMenuItem.preferredImageVisibility` at automatic.
Setting `.visible` is a product decision, not a fix; it would also need every menu icon checked by eye.
On an SDK change, run `scripts/native/01-macos-smoke.sh` (`--fast`); its slice covers menus, the Tab Sidebar and Scratchpad panels, clipboard snapshot and restore, and dictation paste.
The component gate's forced slice (`YEN_COMPONENT_XCODE_REGRESSION_MODE=always`) runs only the command-palette, Settings and utility-window suites, so it does not replace that run.
The only Quick Terminal suite is `QuickTerminalScreenStateCacheTests`, so open and close the Quick Terminal by hand.

## Local Build Loops

| Command | Use |
|---------|-----|
| `scripts/native/01-macos-smoke.sh` (`--fast`, default) | Runs the source lints, then the targeted `xcodebuild` regression slice on the tracked host; needs a complete `YENKit.xcframework` |
| `scripts/native/01-macos-smoke.sh --local` | `build-release.sh --local --skip-vendor` |
| `scripts/native/01-macos-smoke.sh --build-only` | `build-release.sh --build-only --skip-vendor` |
| `build-release.sh` | Full release: clean, build, sign, notarize, DMG, upload |

`build-release.sh` retains argument handling and locks, then sources six ordered phases from `scripts/lib/build-release-phases/`.
Missing build phases fail before sourcing, and exit traps preserve build failures and interrupt status.
The host build keeps its DerivedData in its own work folder (`YEN_HOST_WORK` in `scripts/lib/host-app.sh`).
`finalize-build.sh` sources seven ordered phases from `scripts/lib/finalize-build-phases/`, retaining signing, notarization, upload, and appcast checks.
With `--publish` it sources only the publish, services and upload phases.
Its staging cleanup preserves failure and interrupt status while releasing the workflow lock.
`bundle-yen-resources.sh` sources six ordered phases from `scripts/lib/bundle-resource-phases/` for themes, CLI resources, binaries, Yazi, shell integration and Sparkle's language.
Missing bundling phases fail before sourcing, including after theme cleanup installs its exit trap.
`--without-engine` builds the app on the released `libghostty-vt` and reads no engine tree ([Build without the engine](16-rebuild.md#build-without-the-engine)).
`--local` keeps caches and never ships; `--build-only` cleans but skips packaging.
Xcode signs both builds ad hoc, so the host app (`YEN_HOST_APP` in `scripts/lib/host-app.sh`) launches, which is why `05-detect-failures.sh` needs a full Developer ID build.
`--skip-vendor` skips only `14-vendor.sh --check`; the vendor-audit doc check still runs before and after the build.
`14-vendor.sh --check --release` is the `/update-yen` Step 1 form: `scripts/lib/release-vendor-window.sh` accepts a Ghostty `behind` when the committed baseline was pushed by a `vendor:` commit within 24h, the vendor, engine and app files hold no uncommitted work besides the version numbers of the release, and the commit is on `origin/main`; nothing else that is behind, unknown, or missing is accepted, and the window is a constant rather than an env override.
`scripts/lib/zig-toolchain.sh` is the one comparison of `zig version` against `.minimum_zig_version`; `14-vendor.sh` and `validate-environment.sh` both call it with their own bypass variables.
`YEN_PREBUILD_COMPONENT_GATE_MODE=off|report|enforce` controls the pre-build `03-verify-components.sh` run; turn it off only when the caller already ran it.
The build stops on a concurrency or App Intents warning in the app's build log, and no variable turns that off: fix the warning in the source.
`YEN_VERBOSE_OVERLAYS=1` shows every line of `prepare-engine.sh`.

A fresh git worktree has no `yen-terminal/ghostty/`, because it is gitignored and regenerated.
To run `xcodebuild` there without a Zig build, copy the canonical mirror in as real files: `yen-terminal/ghostty/` without `.zig-cache` and `.yen-zig-global-cache`.
Copy with `cp -cRp`, an APFS clone that uses no extra disk space, and never link the tree: through a symlink `prepare-engine.sh` writes the worktree's engine changes into the canonical mirror, and the clean step of a release build removes the canonical `zig-out` and `YENKit.xcframework`.
The host links `macos/YENKit.xcframework` from it, and the build stops when that is missing or differs from its declaration ([Engine](16-rebuild.md#engine)).
The app's resources need no mirror: `54` makes them in `yen-app/share` from their pinned sources ([Direct pane resources](16-rebuild.md#direct-pane-resources)).
The unit suite also needs the mirror's `src/config/Config.zig` and the vendored `zmx` (`tests/164`, `tests/165`).
Copy those prerequisites into a fresh worktree before starting the suite.

The release scripts above build the app from the tracked host in `yen-app/` through `scripts/lib/host-app.sh`.
`scripts/rebuild/54-tracked-build.ts` builds it from tracked sources in a scratch folder with its own `HOME`, `CFFIXED_USER_HOME` and `TMPDIR`, links the engine artifact in place, and refuses to start when a file of `yen-app/engine.json` is missing, extra or has another size or SHA-256, unless the clean-root flag the owner section names admits a rebuilt library ([Engine](16-rebuild.md#engine)).
`53-tracked-host.ts --check` fails until the host copies and their derivations are written again after a vendor bump.
The host build signs ad hoc; Developer ID signing, notarization, the DMG, the Sparkle feed and the arch and fingerprint gates belong to the release scripts.

## Engine Preparation and Overlay Rules

`yen-terminal/prepare-engine.sh` changes the engine sources of a fresh mirror in one script: it brands them, renames the branded files, copies `yen-terminal/overlays/build.zig` and `yen-terminal/overlays/src/` over them, and applies `scripts/lib/engine-prep/patch-plan.json`.
It leaves the mirror's `macos/` and `images/` folders as upstream ships them, because the app takes only the engine library and its header from the mirror.
Each step fails when upstream moved what it changes, and a second run leaves a prepared mirror as it is (`tests/475-engine-preparation.test.ts`).
`scripts/lib/engine-prep/brand-urls.sed` corrects the hosts that branding made up, and `patch-plan.py` checks every patch before it writes a file.
These files are the inputs of the app's engine alone: `zmx` builds from the [signed library release](04-security.md#high-priority-watch-items).

- Edit `yen-terminal/overlays/`, `yen-terminal/customizations/`, the inherited copies in `yen-app/inherited/` or the engine patch plan; `yen-terminal/ghostty/` is regenerated.
- New overlay `.swift` files compile without a project edit, because the host reads the overlay folders as synchronized groups.
- `cp -Rp` only adds and overwrites, so a deleted Zig overlay stays in a mirror that was prepared before.
  When the deletion is the change, remove the copy under `yen-terminal/ghostty/src/` in the same pass, and again in every other checkout once it has the commit: each checkout's mirror is separate and untracked, and a stale copy keeps compiling.
- Code behind `#if DEBUG` also needs a `--build-only` Release compile.
- The two bulk `sed` passes in `prepare-engine.sh` run through `rewrite_sources`, which edits only the files that hold a token, because an unconditional `sed -i ''` bumps every mtime and turns each engine build into a full recompile.
  Its token pattern must name every left-hand side of that pass's rules, the list must stay NUL-delimited with `--null` (BSD `grep` ignores `-Z`), and an empty candidate list fails.
- Branding and URL scans exclude `.zig-cache/` and `zig-pkg/` so incremental builds cannot rewrite cached or fetched dependencies.
- Branding never touches `build.zig.zon` (its `.name = .ghostty` builds dependency paths) or `build.zig.zon.json` (pinned upstream URLs); branding them fails the build with `yen/pkg/zlib: FileNotFound`.
- `04-verify-branding.sh` fails when a non-`AppDelegate` file calls an `appDelegate` method the `AppDelegate*.swift` overlays no longer define.
- A helper in `Resources/bin/` with a sibling `<binary>.entitlements` file is signed with those entitlements.

## Build Ownership and Toolchain Guardrails

- `build-release.sh` owns `YENKit.xcframework` recreation and every Zig/Xcode workaround.
  Never substitute raw `zig build`, and never read a missing xcframework as a test regression.
- The build passes `-Dxcframework-target=native`, so `YENKit.xcframework` holds one arm64 engine library.
  The universal target compiles a second, x86_64 copy that the arm64-only app never links; `tests/384-host-build-inputs.test.ts` fails if it returns.
- `03-verify-components.sh` skips its `xcodebuild` slice when the xcframework is incomplete, or when `YEN_COMPONENT_XCODE_REGRESSION_MODE=auto` finds no native macOS change since the latest `[deploy]` release; `off` skips it.
  `always` forces it and fails without the xcframework; `/update-yen` Step 4 sets it for each release.
- The component gate declares 15 pre-build units in `scripts/lib/units/03-verify-components.units` and ends in `RECEIPT gate=03-verify-components ... result=PASS`, after one `RAN|` or `SKIP|` line per unit.
  The native slice reports `RAN|xcode-regression|suites=<n> executed=<N>` from `xcodebuild`'s own output.
- `03-verify-components.sh --native-slice-only` runs just that slice under its own one-unit roster, `scripts/lib/units/03-verify-components-native-slice.units`, and `scripts/lib/component-xcode-regression.sh` holds the slice for both runs.
  It is the `native-component-slice` lane of `scripts/rebuild/lib/native-lanes.ts`.
- Before every `zig build`, a three-valued SDK link probe (`pass`, `fail`, `inconclusive`) decides the synthetic-sysroot workaround; `pass` overrides the SDK `targets:` heuristic, and only `undefined symbol` output is `fail`.
  The probe imports no `std`, so it cannot fail at compile time and be misread as a linker failure (`tests/138-zig-sdk-probe.test.ts`).
  Bypass: `YEN_SKIP_ZIG_SDK_WORKAROUND=1`.
- `overlays/src/build/LibtoolStep.zig` extracts `.o` members from input archives before `libtool -static`; passing archives directly drops `vt.o`, `zig_macos.o` and `spirv_cross_c.o`.
- The native slice fails when a run executes zero tests, because `xcodebuild` reports success for a suite name that resolves to nothing.
- `build-release.sh`, `finalize-build.sh` and `14-vendor.sh` share `$TMPDIR/yen-workflow-<cksum>.lock` plus a per-script lock.
  Remove a lock only when it is stale and no workflow PID is alive.
- Xcode records each built app in the LaunchServices database, a scratch `HOME` does not move that record, and the record outlives the build folder, so an open by bundle identifier can reach a scratch copy.
  The rebuild's build scripts remove the records under their work folder and fail when one stays ([Engine](16-rebuild.md#engine), [Clean-root builds](16-rebuild.md#clean-root-builds-and-maps)).
- Finder-prone clean targets go through `remove_dir_robust`, which sweeps `.DS_Store` and retries; a plain `rm -rf` of `zig-out` races Finder and aborts under `set -e`.
- `scripts/manual/12-check-recent-crashes.sh --days 3` blocks a release while recent `yen` crash reports exist: macOS `.ips` reports, and the `~/.local/state/yen/crash/*.yencrash` files of an installed `/Applications/YEN.app` that links the engine.
  With the engine's handler, a framework abort such as an AttributeGraph precondition writes only the `.yencrash`, so the `.ips` scan alone misses it.
  The check rejects unreadable report folders and matching reports even with an override.
  It checks both the default and `$XDG_STATE_HOME/yen/crash` when they differ, unless `YEN_CRASH_DIR` selects one folder.
  It also counts `zmx*.ips` reports whose `slice_uuid` is a UUID of the installed `Contents/Resources/bin/zmx` (`dwarfdump --uuid`), which covers the per-session `zmx-<digest>` copies; the report path is redacted, and local zmx builds have other UUIDs.
  Installing a new release changes that UUID, so the previous build's reports stop counting (guard: `tests/151-recent-crash-gate.test.ts`).
  Override only with `YEN_ALLOW_RECENT_CRASHES=1` after triage.
- Release cost model: the clean compile and notarization are irreducible.
  The shipping artifact never reuses a prior build, the SDK probe is never cached, and the release tree runs its own native slice in `/update-yen` Step 4.
  The vendor phase runs no app build, slice or artifact scan of its own, so each runs once per `/update-yen`.

Test the host app (`YEN_HOST_APP`), and never quit or kill `/Applications/YEN.app` during a build, test or release.
The agent session and the running `/update-yen` are often hosted inside it, so killing it kills them (`exit 137`).
`yen-terminal/customizations/clear-app-cache.sh` stops every process named `yen` and deletes YEN's preferences, data and caches, so only the operator runs it, and never from inside YEN.
It brings back the files that the user wrote, the Scratchpad text included, unless it runs with `--fresh`.

**Release-push ordering.** `vercel.json`'s `ignoreCommand` reads only the HEAD commit of a push, so the `[deploy]` release commit must be the newest commit of its push.
A production build on Vercel stops when `public/stable/` lacks the checksum of the version in `version.json` (`requireReleaseFiles` in `scripts/44-build-web-csp.ts`), so no site deploy can offer a release before `07-stage-release.sh` staged it.
`07-stage-release.sh` does not stage baselines, `VENDOR_INFO.txt` or `_docs/04-security.md`; commit a vendor bump before `/update-yen` starts.

## Signing and Notarization

Identity and team come from `scripts/lib/signing-constants.sh`; the notary profile is `YEN-Notarization` in the keychain.
Sign bottom-up: vendored binaries, then every nested Sparkle binary, `.app` and XPC service, then the framework, then the main app with `--entitlements`.
Never use `--deep`, which re-signs nested code with the wrong entitlements.
Without `--entitlements` on the main app, the microphone and speech prompts never appear.

`finalize-build.sh` then verifies that the app has exactly the 4 entitlements of `YEN.entitlements`, and that every Mach-O found with BSD `find -perm +111` (never GNU `/111`) has a Developer ID signature with the right team.
That scan misses dylibs without the executable bit; add any such file to the signing loop explicitly.
It also asserts `REPO_ROOT` is the repo root before packaging.

**An app from a candidate pack.** `finalize-build.sh --app <YEN.app> --commit <commit>` signs and packages an app that was built and tested earlier, in place of the host build.
The pack's `YEN-candidate-dSYMs.tar` lies beside the app, and `rebuild/build/candidate/pack.json` names that archive, the commit and the manifest of the app.
An app with another file or another byte is refused before it is signed; unpack the candidate again for a second run.
Give `05-detect-failures.sh` the same 2 options, because without them it reads the host build of `HEAD`.

**Release files without a release.** `finalize-build.sh … --no-upload <folder>` signs, notarizes and staples as a release does, and writes the image, its checksum, `version.json`, `version.sig`, `appcast.xml` and the deltas to a new or empty folder outside every git checkout.
It skips the upload phase, `ensure_github_release` and `upload_github_release_asset_retry` refuse to run, and `public/stable` stays as it is.
It still reads the past images from GitHub for the deltas.
A run does not start when the caller exported `FINALIZE_NO_UPLOAD` or another variable of an option.
Its last line is `RAN|finalize-build|uploaded=no files=<n> sha256=<image> folder=<folder>`, and the feed already names the GitHub addresses of the version (`tests/549-finalize-no-upload.test.ts`).

**The live files change last.** The finalizer judges the finished folder with `scripts/release/check-feed.ts` before the upload, whatever status the phases gave.
After the upload it makes the whole new `public/stable` in `tmp/` and swaps the 2 folder names, so a run that stops leaves the old set or the new one, never a mix.
A run that fails after it began to upload the image keeps its files and prints the `--publish` command that ends the release (`tests/550-finalizer-fails-closed.test.ts`).
It keeps the digests of the published files in `tmp/released-files.sha256`, and `07-stage-release.sh` stages nothing when a file of `public/stable` differs from them or a file to stage is a link, so stage in the checkout that published.

**Publish the files that were rehearsed.** `finalize-build.sh --app <the signed YEN.app> --commit <commit> --publish <folder>` uploads the files of a `--no-upload` folder and signs or makes nothing again, so the published image has the digest that the rehearsal judged.
It needs both options, copies the folder, runs `05-detect-failures.sh --app … --commit … --release-dir <copy>` on the copy, uploads the copy, and moves it to `public/stable`; the folder stays as it was (`tests/552-publish-rehearsed-release.test.ts`).
The folder must hold the image, its checksum, `version.json`, `version.sig`, `appcast.xml` and the deltas of the feed, as regular files and nothing else.
The finalizer digests the files before the judge reads them, and stops when a file differs after the judge, before an upload or in the new `public/stable` (`scripts/lib/release-files.sh`).
The commit that `rebuild/build/candidate/pack.json` names decides the route: when it holds the version that is being published, only `--publish` uploads it, and only when `125-guest-rehearsal.ts --check --release <copy>` finds the rehearsal records of this image and these deltas.
Each run for that version needs `--app` and the commit of the pack, and `--publish` proves with `09-signed-candidate.ts --shipped` that the given app and the app in the image are the app of the pack with new signatures, and that the image holds nothing else than `04-dmg.sh` puts there.
A run of that version that would make its files and upload them stops before it signs and names the 2 commands; a pack record that cannot be read, or whose version is not in the form `<major>.<3 digits>`, stops every run, and another version than the pack's needs no rehearsal.
Gate 05 may skip only `git-state`; any other skipped unit stops the upload.
The finalizer does not start while its caller exports a `YEN_*` name that `require_full_gates` does not list, or a `YEN_*_GATE_MODE` other than `enforce`, because gate 05 counts a check that is switched off as run.
The list holds the names that a YEN pane gives to its shell and the few that a real run may need.
Its last receipt is `RAN|finalize-build|uploaded=yes files=<n> sha256=<image> folder=<public/stable>`, as in a run that makes its files.

**Before the first signature.** A run without `--publish` never runs `05-detect-failures.sh`, so the finalizer's first phase refuses an app that must not ship.
It requires the expected commit, version, build number and macOS floor, each path of `scripts/lib/bundle-required-resources.txt`, no file outside `scripts/lib/bundle-entries.txt`, plain file modes and no foreign extended attribute, the vendored tools and Sparkle that `12-verify-vendor-audit.sh` pins, and the public key of the signing key in the keychain.
macOS adds `com.apple.macl` to an app that someone opened, and the check refuses it: remove it with `xattr -d com.apple.macl` on a copy, and finalize the copy.

**Release credential preflight.** Before the Zig build, `build-release.sh` checks signing access and requires successful, non-empty `notarytool history` output.
It runs `scripts/01-verify-release-target.sh`, which fails when `gh` is missing, the release repository is unreachable or not public, or the session cannot push to it.
`finalize-build.sh` repeats the notarization check as a backstop.

**Refused notarization.** When Apple does not return `Accepted`, `04-dmg.sh` prints the output of `xcrun notarytool log <submission id>`, which names each file and reason, and exits 1 before it staples or uploads (guard: `tests/153-release-phase-fixtures.test.ts`).

**Entitlements.** `YEN.entitlements` (Release), `YENDebug.entitlements` and `YENReleaseLocal.entitlements` carry `com.apple.security.device.audio-input`, `com.apple.security.personal-information.speech-recognition`, `com.apple.security.personal-information.photos-library` and `com.apple.security.automation.apple-events`.
The hardened runtime denies a protected resource without its entitlement and shows no prompt, so Shuffle from Photos needs the Photos entry.
`05-detect-failures.sh` requires exactly the entitlements of the Release file, so an unsigned build's `get-task-allow` fails it.
The Debug and ReleaseLocal files also carry `com.apple.security.cs.disable-library-validation`; the Release file does not.
No file carries another `personal-information.*` entitlement; upstream's do, so do not copy one in at a vendor bump.

**Info.plist.**

| Key | Rule |
|-----|------|
| `SUFeedURL` | `https://yen.chat/stable/appcast.xml` |
| `SUPublicEDKey` | EdDSA public key; updates fail without it |
| `SUEnableInstallerLauncherService` | `true`; installs fail silently without it |
| `SUEnableAutomaticChecks` | `true`, so the daily check is on and Sparkle asks no question at launch |
| `SUAllowsAutomaticUpdates` | `false`, so nothing downloads before the user chooses Download; `SUAutomaticallyUpdate` stays absent (`scripts/lib/sparkle-update-keys.sh`) |
| `NSMicrophoneUsageDescription`, `NSSpeechRecognitionUsageDescription` | Required for dictation prompts |
| `NSPhotoLibraryUsageDescription` | Required for the Shuffle from Photos prompt |
| `NSScreenCaptureUsageDescription` | Must stay absent; YEN records no screen |
| `NSContactsUsageDescription`, `NSLocation*` | Must stay absent; macOS needs an entitlement for each that YEN does not carry, so it refuses without a prompt, also for a program in a pane (`tests/611`) |
| `NSRemindersUsageDescription` | Must stay; macOS names no entitlement for reminders, so this text is what lets a program in a pane ask |

`YEN-Info.plist` owns the three usage strings above.
Never add the matching `INFOPLIST_KEY_*` build setting, because a build setting overrides the file and ships upstream's generic prompt text.

`INFOPLIST_PREPROCESS = NO` must stay set, because the preprocessor treats `//` in `https://` as a comment and truncates `SUFeedURL`.

**New machine.** Import Apple's `DeveloperIDG2CA.cer` into the login keychain, then `xcrun notarytool store-credentials "YEN-Notarization" --apple-id <id> --team-id GRNGR33Z8A --password <app-specific>`.

**Build paths and symbol archive.** Xcode links the app with a debug map, which names a folder of the build machine for each source and object file.
A release ships no such path, and keeps the dSYMs of each build in a private archive.
`scripts/lib/build-paths.sh` holds the one implementation, and it takes any app with its folder of dSYMs.

`finalize-build-phases/03-sign.sh` runs these steps, and each failure stops the release:
1. Archive the dSYMs of the build, which lie beside the host app (`YEN_HOST_PRODUCTS` in `scripts/lib/host-app.sh`), or in the candidate's symbol archive with `--app`.
2. Strip the app, and check every own executable for a build path.
3. Check that no path name in the app is composed (`scripts/lib/verify-decomposed-paths.py`).
4. Sign, from the tools to the app, and verify the signatures.
5. Run `13-scan-artifact-fingerprints.sh` on the signed app.

The notarization request and the upload are in the later phases `04-dmg.sh` and `07-upload.sh`, so nothing leaves the Mac before the scan passes.
The feed is made before the upload, for an image that `codesign`, `stapler` and `spctl` accept and `version.json` names.
Each file is made in a new folder under `tmp/`, and the files replace those of `public/stable` together after the upload, so a run that fails leaves the live release files as they were.
The folder of a failed run stays, and its path is in the log.
`05-detect-failures.sh` repeats the scan on the app and the DMG before `--publish` uploads them.
Its receipt gives the text files that the scan read (`text_files`) and the Sparkle files and slices that match their pins (`sparkle_files=5 sparkle_slices=10`).
`finalize-build.sh` can run again on the app it signed: the archive is checked, and an app with no build path is not stripped again.
A build with `--local` or `--build-only` does not sign for release, so it keeps its debug map and needs no archive.

**Path names.** The release image is HFS+, which stores an accented name decomposed (NFD), and a signature seals the bytes of each name.
An app signed with a composed name verifies in the build folder and is invalid on the image and after a copy from it, so the phase stops on one; `tests/249-bundle-path-names.test.ts` shows both through a real image.

**Strip.** `strip` removes the debug map and every name that macOS does not need to load the file.
It changes the files of `STRIPPED_EXECUTABLES` only, because the bytes of the vendored tools and Sparkle are pinned, and it refuses a file that a certificate signed.
After the strip it requires the same UUID, none of those names, and no home folder path, build root path or other absolute path in the symbol table.

**Archive.** The dSYMs go to `~/Library/Application Support/YEN Release Symbols/<version>-<build>/<app UUID>/` with a `SHA256SUMS` file, and only the owner can read them.
`YEN_SYMBOL_ARCHIVE_DIR` names another root.
The step fails when a dSYM is missing, is of another build or holds no line table, and when the archive is in a git checkout or in temporary storage.
A second build of one version gets its own folder, so no build replaces the symbols of another.
A dSYM holds the same paths as the debug map: never upload one, and never attach one to a GitHub Release or an issue.
No script copies the archive to another disk, so it needs its own backup.

**Crash reports.** A report from a user's Mac holds addresses and no function name of YEN's executable; the archived dSYM gives the function, the file and the line.
- A `.yencrash` record of a YEN that links the engine holds a minidump and the path, load address and UUID of each loaded image, and no function name (`yen-terminal/ghostty/src/crash/sentry.zig` and its Breakpad backend).
- An `.ips` report shows YEN's frames as the image name and an offset.

Find the archive folder by the app's UUID in the report (`debug_id` in a `.yencrash`, `slice_uuid` in an `.ips`), then give `atos` the app's load address and the addresses of the frames:

```bash
xcrun atos -arch arm64 -l <load address> \
  -o "$HOME/Library/Application Support/YEN Release Symbols/<version>-<build>/<UUID>/YEN.app.dSYM/Contents/Resources/DWARF/yen" \
  <address> ...
```

`tests/248-release-build-paths.test.ts` runs the real signing phase on a compiled fixture with stand-ins for the signer and the scan.
Only a signed release, which the operator starts, shows the whole path.
Its log must hold `RAN|archive-symbols|`, `RAN|strip-build-paths|files=1` and `RAN|release-build-paths|executables=4 findings=0` before the first signature.

## DMG

Frozen installer layout, enforced by `scripts/manual/14-verify-dmg-layout.sh`:

- Icon view with toolbar and status bar hidden, arrangement `not arranged`, window `600x660`.
- Icon size `108`, label size `12`.
- `YEN.app {300,241}`, `Applications {300,420}`; `.background {300,760}` and `.fseventsd {300,800}` parked below the frame.
- `background.png` (600x600, an animated PNG with one pulsing chevron) and `background@2x.png` (1200x1200 still) from `public/dmg-frame.png`, with no baked labels.
  The recipe lives in `yen-terminal/customizations/dmg-resources/README.md`.
- Finder draws icon labels in the system text color (black in Light Mode, white in Dark Mode), and a DMG cannot change it.
  The art puts a mid-gray pill under each label so both stay readable; without a backing, Light Mode labels vanish on the dark art.
- An `/Applications` symlink for drag install.

Packaging rules:

- Backgrounds must be opaque RGB.
  With RGBA, Finder's `set background picture` exits 0 but stores a background color instead of the image.
- Hide `.background`, scrub `.fseventsd`, and remove `.metadata_never_index` from the mounted image before Finder layout, or Finder shifts the icon column.
- Strip any `Icon\r` custom-icon override from the staged `YEN.app`.
- Survive `/Volumes/YEN 1` name collisions, and fail visibly when Finder scripting fails instead of shipping the default layout.
- `scripts/lib/mount-utils.sh` detaches stale `/Volumes/YEN*` mounts.

`05-detect-failures.sh` requires `version.json.url` to match the version's GitHub Release asset URL, both checksums to match the DMG, and `hdiutil verify`, `spctl -a -t open --context context:primary-signature` and `xcrun stapler validate` to pass.
It mounts the image and requires the app inside to be the app that it checked, by code hash (`image_app` in the `security` receipt).
It runs the layout verifier as the authoritative gate; `YEN_DMG_LAYOUT_GATE_MODE` is `enforce` by default, and any other mode also needs `YEN_ALLOW_GATE_DOWNGRADE=1`.
`YEN_DMG_LAYOUT_SKIP_FINDER_CHECK=1` is an emergency structure-only override for when Finder readback is unavailable.
The `build-artifacts` receipt then says `dmg_layout=structure-only` in place of `full`.
Before shipping, open the DMG on Retina and non-Retina displays, check both labels, drag-install once, and reopen to confirm the layout holds.

## Branding and Automation Gates

`04-verify-branding.sh` reports `guarded subjects` present/total; its checks live in the script, and every upstream path it guards is declared in `scripts/lib/ghostty-paths.sh`.
`05-detect-failures.sh` checks the tiered `+action` policy and App Intents allowlists on the built binary; their contracts are in `_docs/12-commands.md`.

**AppleScript smoke gate.** `scripts/manual/16-verify-applescript-if-needed.sh` runs the verifier when AppleScript or workspace contract paths changed in the worktree or since the commit stamped in `yen-terminal/.applescript-verified`, or when the stamp is missing.
Judge it by `RAN|verifier|` versus `SKIP|verifier|`, never by the exit code; a clean pass on a clean tree advances the stamp.
It verifies absolute-path launch, `new window`, `new tab`, `split`, `YEN_SURFACE_ID` against the AppleScript terminal `id`, working directories, counts, and the `perform action` allowlist.
`--keep-open` leaves the split scenario up for the physical `Cmd + Option + 2` check; scripted keys and computer-use input cannot reach the app-wide layout-shortcut monitor.
The verifier refuses to run while the app it checks is already running, because that process holds an older config.

#### Validating the local build without quitting your own YEN.app

Launching the host app by hand can activate the installed app because both use `com.yenchat.yen`.
Give the build its own identity, which the verifier requires on a Mac that has YEN settings:

```bash
bash $HOME/Documents/yenchat/scripts/manual/18-make-verify-copy.sh
APP=$HOME/.local/state/yen/verify/YENVerify.app
bash $HOME/Documents/yenchat/scripts/manual/16-verify-applescript-if-needed.sh --app "$APP" --keep-open
```

`18-make-verify-copy.sh` writes one copy at a fixed path, with the bundle identifier `com.yenchat.yenverify`, the executable `yenverify`, and the release Developer ID signature plus the build's entitlements.
Always use it; never build the copy by hand in a `mktemp` folder, re-sign it ad hoc, or invent another name or identifier.
macOS keys an Accessibility or Automation grant to the code requirement, so an ad-hoc copy asked the operator for access on every build, and a deleted temp copy left System Settings with no row to toggle.
The fixed identifier and Team ID let one grant cover every later copy; the script refuses while a copy is running.
The builder checks for a running `yenverify` and for processes using the destination executable, including a copy relaunched as `yen`.
Wait for the session that owns the running copy.
Give each retained build its own `YEN_VERIFY_DIR` so the next build cannot replace its copy.
Follow the rules for [testing on the second Mac](09-quality.md#testing-on-the-second-mac) when scheduling concurrent work.
Identify the scripted window by its scratch-directory tab titles and confirm it with `lsappinfo`.
The verifier writes over only the `config.yen` in the copy's own Application Support folder, and it refuses `com.yenchat.yen` while that app has a settings file.
It puts the file back at the end, also after Ctrl-C, and keeps its backup and names the folder when it cannot; only a killed run or a power cut leaves its file in place.

For a manual or scripted UI pass, launch the same copy with a scratch config instead of running the verifier:

```bash
SCRATCH=$(mktemp -d)
defaults export com.yenchat.yenverify "$SCRATCH/yenverify-defaults.plist"
open -n -a "$HOME/.local/state/yen/verify/YENVerify.app" --env YEN_CONFIG_PATH="$SCRATCH/config.yen"
```

- Launch the copy from a shell with no `YEN_*` variable of its own: `open` hands the shell's environment to the copy, so one started from a pane of the installed app takes the folders of that app.
- Confirm the process before the first observation: its start time, the `txt` mapping from `lsof -p`, and `lsappinfo info -app com.yenchat.yenverify`.
- Settings in the copy reads and writes only the scratch config, and its preferences live in the `com.yenchat.yenverify` domain.
  Restore that domain with `defaults delete` followed by `defaults import`, because import alone merges.
- The copy keeps its Scratchpad, Settings config and background images under `com.yenchat.yenverify`.
  A copy built from source that carries `app-support-main-bundle` keeps the engine's Application Support and Caches folders, and its bundled CLI's `yen config reset`, there too ([Persisted state](16-rebuild.md#persisted-state)).
  Hash the installed `config.yen`, `backgrounds/` and `scratchpad.txt` before and after the pass.
- Do not toggle Launch at Login, which registers the scratch bundle as a login item, or pick a notification sound, which plays aloud.
- The installed app, Debug host and verification app store Moving Wallpaper settings in separate preference domains.
  All verification copies share one domain.
  A copy with the switch on covers the operator's desktop while their own Settings show it off.
  Leave the copy's switch off when the pass ends, delete the `com.yenchat.yen.movingWallpaper.*` keys you wrote, and never write `enabled` again for a copy the operator may have switched off.
- Launching the copy or activating it with `open -a` takes keyboard focus, and the operator's keystrokes then land in its terminal.
  On the primary Mac, tell the operator before the pass.
  Keep activations few on either Mac.
- A launch can put a `UserNotificationCenter` alert and then System Settings in front of the copy.
  Neither shows in an app-filtered screenshot, so read `lsappinfo front` when input stops landing.
- `18-make-verify-copy.sh` takes the Release host app, or another one with `--app`.
  A Debug build from `--fast` keeps `Contents/MacOS/yen.debug.dylib` under its old signature, and dyld aborts the copy at launch with "different Team IDs".
  To check a Debug build, launch that build itself: its identifier is already `com.yenchat.yen.debug`.
- Address every System Events element through `first process whose unix id is <pid>` in the same expression.
  A reference saved in a variable resolves again by the process name `yen` and reaches the installed app.
- System Events reads only `AXDescription`.
  SwiftUI buttons inside a grid expose their name as `AXAttributedDescription`, so read names with `AXUIElementCopyAttributeValue` before reporting a button unnamed.
  Grid cells outside the visible part of the scroll area are not in the tree until they are scrolled into view.
- Synthetic Escape does not reach the copy: neither a computer-use key press nor `System Events` `key code 53` canceled the shortcut recorder, whose Esc handling ships and is unit-tested.
  Judge Esc behavior only from a real key press.
- Leave 2 seconds between synthetic clicks; a click within about 1.5 seconds of the previous one was dropped repeatedly.
- For a pass isolated from the operator's files, add `--env CFFIXED_USER_HOME="$SCRATCH/home"`.
  The engine then reads the config under `$SCRATCH/home/Library/Application Support/`, in the copy's own identifier folder, sessions go to `$SCRATCH/home/.local/state/yen/zmx`, and the token readers see only that home's tool records.
  A `theme` line in that config changes the terminal and the app appearance, where the same line in a `YEN_CONFIG_PATH` file does not.
  The preferences domain and the window restore state do not move, and Foundation's temporary folder follows neither `CFFIXED_USER_HOME` nor `TMPDIR` ([State isolation](16-rebuild.md#state-isolation)).
  `UserDefaults.standard` still reads and writes the real `com.yenchat.yenverify` domain, and macOS restores the windows saved for the bundle identifier.
  Export the domain before the pass and restore it afterwards, and set `window-save-state = never` in the scratch config when the pass must start with no restored window.
  The shell inside a pane does not move either, because `login(1)` sets `HOME` from the account.
  CLI state then uses the account's home unless the launch sets each variable of the shared-Mac list, and that list cannot move every shell startup file ([State isolation](16-rebuild.md#state-isolation)).
- No override isolates the install location, the system privacy grants or the clipboard on a shared Mac, and the keychain item, ssh configuration and the release preference domain stay unsafe there ([State isolation](16-rebuild.md#state-isolation)).
  The rebuild's reference and candidate runs therefore launch the app under test in a disposable macOS guest: a clone of a stopped Lima `macos-27` baseline on a second Mac, deleted after each run ([Reference runs in the guest](16-rebuild.md#reference-runs-in-the-guest), [Disposable macOS guest](16-rebuild.md#disposable-macos-guest)).
- A pass that starts a persistent pane always uses `CFFIXED_USER_HOME`, with a short home such as `/tmp/<name>`, because a socket path over 103 bytes keeps the pane ephemeral.
  Without it the copy starts its sessions in the operator's `~/.local/state/yen/zmx`.
  Turn `com.yenchat.yen.persistentSessions` on in the copy's domain for the pass only, end every session the pass started, and delete the key afterwards.
  Write it with `defaults write … -bool YES`: `PersistentSessions.isEnabled` accepts only a stored Boolean, so the launch argument `-com.yenchat.yen.persistentSessions YES` leaves sessions off in a copy.
  Prove that shell integration loaded inside a session with `$+functions[_yen_precmd]` in zsh; the hook functions are branded, so the upstream name is absent.
  A pass that expects nothing to reopen first proves that sessions were on: `com.yenchat.yen.persistentSessionReaperLastSweep` changed and a new window created a socket.
- A status-item panel can be checked without taking focus: launch with `open -g`, press the menu bar item through the Accessibility API (`AXExtrasMenuBar`, `AXPress`), and capture the panel by window id with `screencapture -x -o -l <id>`.
- `kill -USR2 <pid>` reloads the copy's configuration, for a live-update check with no click.
- A copy started with `open -g` creates its initial terminal window only at its first activation (`handleInitialActivationIfNeeded`), so open a window with `new window` before the first capture.
- To read a copy's `print` output, launch it with `open --stdout <file> --stderr <file>`.
- To prove a launch crash without the screen, run the copy's executable directly with `CFFIXED_USER_HOME` and `HOME` set to a scratch home and read the exit status: 134 is an abort, and 143 is your own `kill`.
  `/usr/bin/log show --predicate 'processIdentifier == <pid>'` around the time of death names the cause; in zsh, a bare `log` is a builtin.
- Prove the engine applied the scratch config with a visible canary before judging a config-driven behavior.
  `working-directory`, `window-theme` and `window-padding-x` from a scratch file have shown no effect in the copy's terminals while Settings read and wrote the same file.
- The Settings preview always draws the focused outline, so a border effect can be checked in a background copy; a terminal window shows Spark and Aura only while the app is active and its window is key.
- `tell application "<path>" to new window` sometimes activates the copy and sometimes does not.
  Put `command = /bin/sleep 3600` in the scratch config so stray keystrokes run nothing, send an explicit `activate` when a check needs focus, capture at once, and return focus to the app that had it.
- `System Events` can resize the Settings window in the background (`set size of window 1`), which shows the rows below the fold without a scroll.
- The Settings accessibility tree is empty to `System Events`, so drive it from screenshots.
  Claude Code's computer-use tools accept the copy by bundle identifier and refuse a click that would land on another app's window.
- Quit the copy by its process identifier (`osascript -l JavaScript -e 'Application(<pid>).quit()'`), never with a signal sent by name.
  A quit by path is `tell application "$APP" to if it is running then quit`; the run-guard lint refuses a path tell without the running check ([Run guards](16-rebuild.md#run-guards)).
  Every session's copy shares the bundle identifier, so `tell application id` also reaches a copy another session is running.
- A scripted pass passes the target guard before every Apple Event, quit and signal, and a command to the app's own dictionary passes the run-guard lint ([Run guards](16-rebuild.md#run-guards)).
- Identify the pid of a copy with `proc_pidpath`, never with `ps -o comm=`, which reports argv[0] after an exec ([Run guards](16-rebuild.md#run-guards)).
- The operator's live YEN writes its `~/.local/state/yen/zmx` folder and its preference file while the operator works, so a change there during a pass may not be the pass's own ([Run guards](16-rebuild.md#run-guards)).
- Run `scripts/rebuild/15-run-guard.ts before --quiet <seconds>` before a pass on a shared Mac, so it starts only after the operator's roots stay unchanged for that long ([Run guards](16-rebuild.md#run-guards)).

## Release Hosting

Every desktop release is a GitHub Release on the public `8bittts/yenchat` repository, tagged `v<version>` (for example `v2.000`).
`scripts/lib/release-constants.sh` owns the repository and the URL shape, and `lib/release-host.ts` mirrors it for the `/download` allowlist.
The release holds `yen-<v>.dmg`, `yen-<v>.dmg.sha256`, and that release's Sparkle deltas; nothing is pruned, because older DMGs are the delta sources.
`finalize-build.sh` creates the release when it is missing, with its tag on the commit the app was built from, which must be on GitHub before the run, and retries only network and server errors.
It never replaces a public file: a tag on another commit, a release without a tag, or a file with another digest stops the run before a signature and before each upload.
A file that GitHub holds with the same digest is not sent again, so `--publish` with the kept folder completes a run that stopped; a second full run signs another image and is refused.
After the last upload it asks GitHub again for the tag's commit and every digest: the image and its checksum must be there, a missing delta is a warning, and any other byte fails the run.
It then verifies the public URL and the byte size of each asset, following GitHub's redirect to its asset host.
The status probe retries up to `YEN_RELEASE_URL_VERIFY_ATTEMPTS` times (default 18, `YEN_RELEASE_URL_VERIFY_DELAY_SECONDS` apart, default 10, so about three minutes), because the asset host can answer 404 for a short time after an upload, then fails closed.
A private repository would make every download and update fail, so the release-target preflight rejects one.

## Sparkle Updates

YEN uses `SPUUpdater` with one public feed, `/stable/appcast.xml`, and its own user driver (`YENUpdateDriver`).
The user-visible flow is in [13-desktop-features.md](13-desktop-features.md#updates): one Updates section in Settings > General, and no update window or sheet.
Explicit `auto-update = check|download|off` overrides Sparkle's stored choice in `AppDelegate.yenConfigDidChange`, and `download` acts as `check`.
Try Again waits until Sparkle has acknowledged a failed session before another check starts.
In a copy built for verification, `YEN_UPDATE_FIXTURE` (`available`, `downloading`, `preparing`, `ready`, `error`, `current`) shows one state of the flow without a feed.
YENVerify can check the public feed; its update delegate refuses the production build.
The [verify-copy builder](../scripts/manual/18-make-verify-copy.sh) also removes Sparkle’s installer before signing.
If panes look wrong after a test relaunch, compare both PIDs and executable paths, bring the installed instance forward, and confirm its layout before touching saved state.
Quit only the identified test process after confirming its sessions can close.
With the default `tabs` titlebar style, a known update leads the titlebar beside the window buttons as a capsule in the row of workspace tabs (`UpdateTitlebarStatus`), and the tabs start after it.
It is a leading titlebar accessory, so AppKit places the window title after it.
A toolbar item would move into the overflow menu once the tab bar fills the toolbar.
The [Updates section](13-desktop-features.md#updates) says what the other titlebar styles and full screen show.

Delta updates: `generate-appcast.sh` downloads the DMGs of up to five prior GitHub Releases, runs the vendored `generate_appcast` in a scratch directory, and splices only `<sparkle:deltas>` into YEN's hand-built appcast item.
Every delta step is non-fatal and falls back to a full-DMG update, so an optional file never stops a release.
Sparkle may emit multiple items when the minimum macOS version changes.
Select only the item matching the target build and copy its signed patches into the release directory.
To exercise installation mechanics, run `bash scripts/manual/17-verify-sparkle-delta-dryrun.sh <new-version> <old-version>`.
It applies a generated delta to a disposable copy from two published DMGs and verifies the result without launching either app.
`appcast.xml` generation fails closed on an invalid `minOS`, and `scripts/release/check-feed.ts` judges the feed as an installed YEN does: one item, its version and minimum system, and the GitHub address, length and signature of the image and of each delta, each in the place where Sparkle reads it.
It also requires the checksum file to hold the digest of the image, `version.sig` to sign `version.json`, and a release date from the day of the app's commit to today.
The finalizer accepts the judge only with its receipt line, not on an exit status alone.
The finalizer runs it before the upload and `05-detect-failures.sh` runs it again; `--release-dir <folder>` makes that gate read another folder than `public/stable` (`tests/551-release-feed-judge.test.ts`).

Release notes are a required release step owned by `_docs/10-gtm.md` → Release Notes.

## Version Management

`public/stable/version.json` is the only version source, in `X.XXX` form; `0.999` is followed by `1.000`.
`scripts/lib/version-utils.sh` alone derives `CFBundleVersion`, `sparkle:version`, the DMG and checksum file names; never strip dots by hand.
Non-shell mirrors such as `lib/version.ts` must fail closed on an invalid version and stay under runtime parity tests.
`02-sync-versions.sh` writes `package.json`, `yen-app/YEN.xcodeproj/project.pbxproj` and `rebuild/tracked/project-model.json`, from which that project is written.
Both host files must declare the release version and build number exactly once in Debug, Release and ReleaseLocal for both YEN and YENTests.
The check follows the Xcode target references so a value in the wrong configuration cannot replace a missing one.
`07-stage-release.sh` stages the 3 files for the release commit, and refuses a version whose image GitHub does not serve.
`finalize-build.sh` writes `version.sig`, an Ed25519 signature over `version.json` made with the Sparkle key.
A signature that does not verify against the key of the app stops the run before the upload.
The homepage and `yen version` read `version.json` at build or run time and need no sync.
The shell's `TERM_PROGRAM_VERSION` and `YEN_VERSION` come from the engine's build version ([12-commands.md](12-commands.md#shell-integration)).

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Wrong version or old UI | Confirm the running bundle (`09-quality.md` → Native Test Suite); the operator can then run `clear-app-cache.sh` |
| `ProcessInfoPlistFile` fails or "Update Error!" | `INFOPLIST_PREPROCESS` was re-enabled or `SUFeedURL` is wrong |
| Repeated update checks after a timeout | Inspect the running process’s Sparkle log for a feed timeout and an active session. Choose Try Again in Settings > General > Updates. If an older app cannot retry, use the signed DMG from `/download` when ready to quit. |
| Zig dependency fetch fails (`HttpConnectionClosing`, `TlsInitializationFailed`, transient `FileNotFound`) | `build-release.sh` retries three times with cache cleanup; then check `deps.files.ghostty.org` |
| The build cannot run `metal` (missing Metal Toolchain) after an Xcode update | `xcodebuild -downloadComponent MetalToolchain`; the build retries cannot help, because the tool is absent |
| Undefined `vt.o`, `zig_macos.o` or `spirv_cross_c.o` symbols | `LibtoolStep.zig` stopped flattening archives; correct the overlay and build with `build-release.sh` |
| "Improperly signed" update | `scripts/manual/11-verify-sparkle-signing.sh` |
| Install flickers and fails | The DMG must be notarized and stapled |
| No microphone prompt | `--entitlements` missing from main-app signing; check `codesign -d --entitlements -` |
| Vendor check shows UNKNOWN (403) | Rate limit; retry, or `14-vendor.sh <vendor> --force` for an urgent local build |
| Swift concurrency error after a vendor bump | Fix the overlay source, not the build tree: mark helpers `nonisolated static`, read `UserDefaults` directly, and keep `.main` observers synchronous with `MainActor.assumeIsolated {}` instead of a `Task { @MainActor }` hop |
| `covariant 'Self' type cannot be referenced from a stored property initializer` | Use the explicit type name, or set the value in `init` |
| SourceKit "Cannot find type" in an overlay file | Editor noise; build the host to check the file |

The Release build compiles arm64 only.
Patterns it has rejected:

- Call `private static` methods with an explicit `Self.` from instance context.
- `deinit` is nonisolated, so cleanup it calls must be `nonisolated`, even as a no-op.
- Annotate closure parameter and return types in `compactMap`, `sorted` and `map` chains.

## Environment Variables

The web app reads no environment variable beyond `NODE_ENV`; contributors need no secrets to run `bun run dev`.
`next dev` appends a `nextjs-agent-rules` block to `AGENTS.md` on every start (`node_modules/next/dist/server/lib/generate-agent-files.js`); restore the file before committing.
`next.config.ts` sets `experimental.agentUpgrade` to `false`, so `next dev` appends no upgrade-reminder block and no reminder stops a build.
The Vercel project holds no environment variable, and the project's Infisical `dev` and `prod` hold no web key; a stale gitignored `.env.local` is harmless because nothing reads it.
Add a variable only with the code that reads it, through Infisical, which auto-syncs to Vercel Production as a Sensitive variable; this file then lists its name and reason, never a value.
The rules for changing a value are in [AGENTS.md](../AGENTS.md#infisical).

### Vercel Behavior

Vercel hosts yen.chat and blog.yen.chat in the `yenchat` project on team `8lee`.

- Bun and Node are pinned the way the fleet stack table says (`8leeai/_docs/13-starter-kit.md` → Web stack).
- Functions read the env snapshot of their deployment: a new or rotated variable takes effect only after the next `[deploy]` build.
- blog.yen.chat is a domain on the same Vercel project; its Cloudflare record is a DNS-only CNAME to the target Vercel assigns, so Vercel terminates TLS.
  `proxy.ts` routes it ([10-gtm.md](10-gtm.md#blog-blogyenchat)).

### Bundle Secret Scan

`scripts/46-scan-bundle-leaks.ts` fails closed when no credential value resolves.
On Vercel it always has one: the project's OIDC federation is on, so every build carries `VERCEL_OIDC_TOKEN`, which the scan list includes.
A contributor build with no credentials fails that last step by design, so `bun run build` is a maintainer gate (`CONTRIBUTING.md`).

## Public Web Release Practice

Web, SEO and legal changes ship separately from `/update-yen`:

1. Verify the edited route, `lib/seo.ts`, `app/sitemap.ts`, `app/robots.ts`, `public/llms.txt` and the owning docs.
2. Run `tests/121-seo-guardrails.test.ts` and the blog archive and host-routing tests.
3. Run the required gates in `AGENTS.md`.
4. Render the touched routes at desktop and 390x844: one `h1`, skip link, `main#main-content`, named controls, visible legal links, no band after the footer, no horizontal overflow.
5. Ship with a `[deploy]` subject, verify production by commit SHA and `READY`, then live-check representative URLs, `/sitemap.xml`, `/robots.txt` and the retired route redirects.

`.vercelignore` keeps local-only workspaces out of the upload.

## Public Media Retention

Never delete a `public/` asset because nothing references it.
`public/mascot/` is kept as backup material; a sweep may report unreferenced media, but removal is the operator's call.
`public/doc-images/` holds the pictures that the site and `README.md` show; keep an old file that a published page still names.
`public/yeni/` is kept by the operator's decision: it is the Yeni character sheet and its renders, held for future Yeni videos.
Nothing on the site links to it on purpose, and the `/yeni` page path is a retired route, so never delete the folder as unused.
No gate reports it today, because `knip` reads only `.ts` and `.tsx` files and no test lists that folder; a media sweep that reports it as unreferenced does not justify removal.
Keep the `public/mascot/*.mp4` entry in `outputFileTracingExcludes` and `/mascot` in `HEADER_BYPASS_PREFIXES`; they keep that media out of the serverless bundle.
`public/blog-media/` holds every blog.yen.chat image and video, and has the same tracing exclude and bypass entry ([10-gtm.md](10-gtm.md#blog-blogyenchat)).
