# YEN TODOs

---
## MUST FOLLOW RULES and PROTOCOLS:

1. Never remove, delete, or modify this list unless directed to do so.
2. Active work only. Completed work lives in git history.
3. `_docs/todos.md` is the only backlog file.
4. Keep clear separation of concerns with phase-based checklists and zero task duplication.
5. Validate, review, and test each phase before moving to the next phase.
6. Stage and commit only files touched for the active phase. Ignore unrelated edits from other agents.
7. Write durable findings into the `_docs/` file that owns the topic, replacing any sentence they contradict; history and research go only in `00-foundation.md`.
8. End every phase with a docs-alignment step that updates internal and public documentation and runs the project's declared gates.
9. Fix correctness, accuracy, and routing gaps before design polish or cleanup work.
10. Update Claude project memory for reusable operational findings when novel implementation decisions are made; memory stays outside this public repository.
11. Keep review-only evidence out of persistent scratch docs; active follow-ups belong here and durable subsystem decisions belong in the owner doc.

---
## ACTIVE

Maintenance scope and approved exceptions are in [AGENTS.md](../AGENTS.md#maintenance-mode).
Routine releases and vendor updates run through `/update-yen`.

### Build YEN directly on libghostty

**Do not work from the plan below.**
The live list for `2.000` is [`_docs/todos.md` on the `rebuild` branch](https://github.com/8bittts/yenchat/blob/rebuild/_docs/todos.md#slices), which counts the slices that are left.
The plan below is the earlier one.
It stays only because the tests of `main` read it, and it goes when `2.000` merges.

The target is one tracked YEN macOS app that consumes the released `libghostty-vt` C API and has one owner for each behavior.
That API provides terminal state, render state, input encoding, selection, search and snapshots.
It has no PTY, window, renderer, font shaping, configuration file or keybinding layer, so the host owns those. [Upstream reference host](https://github.com/ghostty-org/ghostling)
The current `YENKit` uses Ghostty’s internal macOS surface API for rendering, input composition and process integration.
The target stays a hypothesis until the Phase 1 single-pane result; the fallback is the tracked host on the pinned engine.
Upstream plans public rendering and terminal-view libraries and has released neither, so prefer the pinned engine to a renderer YEN writes. [Upstream roadmap](https://mitchellh.com/writing/libghostty-is-coming)
Keep the shipping build available as the reference while proving each replacement. [Public API](https://lib.ghostty.org/vt/index.html) · [Stability promise](https://lib.ghostty.org/vt/stability.html) · [Current build](../yen-terminal/overlays/build.zig)

Use the approach the released documentation describes wherever it differs from the approach YEN used before.
At the start of each phase, read the release notes for the latest release and the guides in the documentation archive of the pinned release, so the text matches the headers YEN compiles against.
Record the reason in the owner doc when YEN keeps its own approach. [Guides](https://lib.ghostty.org/vt/guides.html) · [Release notes](https://lib.ghostty.org/vt/release-notes.html) · [Examples](https://lib.ghostty.org/vt/example-programs.html)

Three rules hold in every phase.
Ghostty is the feature baseline: YEN keeps every user-facing Ghostty feature unless the baseline table records an opt-out. [Feature baseline](04-security.md#ghostty-feature-baseline)
The tracked host starts empty and admits code one matrix row at a time: move code that has a keep disposition and a passing test, and rewrite only what the public library replaces.
Nothing with a retire disposition crosses over, and no shim, fallback or wrapper enters without a row that names the user contract it protects.

Start with Phase 1 and complete each phase in order.
A public release uses the existing release process and its own acceptance decision.
The rebuild ships as the next major release; until then the current line gets routine updates and fixes only.
Full parity means every inventoried contract has passing evidence, including manual checks where required.
An unknown result, an empty suite or an untested exception keeps the corresponding phase open.
The declared gates do not launch the app, so each phase exit from Phase 3 on also runs the native lanes.
A native lane passes only when it executes every test identifier in the Phase 1 record with zero skips.
A test the reference run itself skipped may skip again only for the recorded reason, and it stays a listed prerequisite until a lane runs it. [Native test record](16-rebuild.md#native-test-record)
The lane runner also runs each invocation the shipping lane scripts gained after that record; the first is `WebPreviewRepresentableTests` alone in the browser lane, and its six tests stay in the not-executed set until the runner has it. [Lane definitions](../scripts/rebuild/lib/native-lanes.ts)
Each phase exit also runs `bun scripts/rebuild/64-shipping-commits.ts --check`, which fails while a product commit after the reference has no upgrade decision. [Shipping branch](16-rebuild.md#shipping-branch)

#### Phase 1 — Establish the reference and the acceptance matrix

This phase makes YEN worse if a behavior gets no matrix row, because later phases test only what has a row.
The counter is an inventory that starts from the built bundle and from a pristine Ghostty build, not from YEN’s changes.

- [x] Pin the reference release, app and engine commits, zmx build ID, dependency hashes, compiler, SDK and test machine.
  Record the latest released `libghostty-vt` version beside the engine pin.
  List every upstream commit between that release tag and the pin that touches `src/terminal`, `src/input`, `src/simd`, `src/unicode` or `include/ghostty/vt`, and give each a matrix row.
  Capture the old app running against disposable fixtures.
  Treat a capture taken before the Phase 2 isolation proof as provisional; the Phase 2 exit repeats it. [Rebuild data](16-rebuild.md)
- [x] Inventory the tracked overlays, whole-file replacements, patch plan, branding phases, generated Xcode targets and resources, CLI, helpers and zmx patches.
  Include every overlay phase and its inline edits outside the patch plan.
  Start from the reference build as well as from YEN’s changes: list every compiled source file, `Info.plist` key, entitlement and bundle resource path, and mark each as YEN-owned, patched or inherited unchanged.
  An inherited item with no caller, test or doc still needs a behavior and an acceptance case, or a recorded decision to drop it.
  Map each to its upstream origin, YEN caller, behavior, owner, proposed disposition and acceptance case.
  The disposition is keep, replace with the documented library pattern, or retire.
  Retire only an item with no user contract: a build workaround, a brand rewrite, a compatibility path below the upgrade floor, archived code, a duplicate path, or source the shipped macOS app never runs.
  The upgrade floor is 1.313, the most recent release when the operator approved the plan: an upgrade accepts state, config and live sessions from 1.313 and every later release, and from nothing older.
  Reconcile the inventory with the actual build graph and the final signed bundle. [Replacement manifest](../yen-terminal/.overlay-upstream-pairs.txt) · [Patch plan](../scripts/lib/overlay-patch-plan.json) · [Security inventory](04-security.md) · [Inventory data](16-rebuild.md#authored-inventory)
- [x] Compare the reference app with a pristine Ghostty build at the same pin.
  List the config keys, keybind actions, menu and palette items, App Intents, AppleScript commands and CLI actions of each.
  Give every Ghostty feature that YEN lacks, hides or changes a matrix row and a recommendation.
  Record each as an item in this backlog marked `Decision: open`; `/update-yen` asks the operator to adopt or opt out of each one when it runs, and the answer goes in the baseline table. [Feature baseline](04-security.md#ghostty-feature-baseline)
  An open decision does not hold the rebuild, which keeps what YEN ships today.
  Removing one keybind action from the YEN list must make the comparison report it. [Comparison data](16-rebuild.md#ghostty-feature-baseline)
- [x] Classify the engine surface YEN uses against the released C headers and the optional-feature table.
  Cover each embedder function, action tag, binding action, config key, engine CLI action and effect callback.
  Mark each as provided by the library, provided through a host callback, or host-owned.
  Confirm each feature the app needs with `ghostty_build_info()` on the released XCFramework. [Optional features](https://lib.ghostty.org/vt/features.html) · [Effects](https://lib.ghostty.org/vt/guide-effects.html) · [Classification data](16-rebuild.md#engine-surface)
- [x] Enumerate every public and supported internal entry point from the manual, command catalog, owner docs, native suites and manual checks.
  Give each matrix row a stable ID, owner, fixture, expected result, reference evidence, candidate evidence and status.
  Mark automated, signed-app, hardware and human checks separately.
  Record the identifier of every native test the reference executes, per lane.
  Add terminal identity rows: `TERM`, the terminfo path, `TERM_PROGRAM`, the XTVERSION and device-attribute replies, and each `YEN_*` variable a shell receives.
  Track new fixes that land on the shipping branch until cutover.
  Build synthetic fixtures from supported historical formats.
  The synthetic fixture has two homes: `current` holds the forms 1.313 writes, and `older-forms` holds the older forms a 1.313 install can keep, so eight of the eleven `UPG-floor` rows name a synthetic home.
  A delivered notification, a saved Shortcuts entity and a colorized icon record without a version wait for the Phase 2 capture.
  State that only a running 1.313 can produce, such as saved windows, a live session, the keychain item and system grants, has capture steps instead and waits for the Phase 2 disposable user.
  Keep user data, private history, credentials, terminal transcripts and machine paths out of commits and evidence shared publicly. [Entry points](16-rebuild.md#entry-points) · [Native test record](16-rebuild.md#native-test-record) · [Upgrade data](16-rebuild.md#upgrade-from-1313)
- [ ] Set acceptance budgets and the rollback observation window before changing the engine.
  Record cold and warm builds, a one-file UI edit, an upstream bump, patch interventions, app and DMG sizes, launch, key latency, scrolling, memory and idle CPU.
  Add owned lines of non-product code and upstream commits triaged per bump.
  Count the zmx build, its toolchain and its upstream source pin inside every total.
  Define repeatable workloads, host load, run counts, ranges and tolerated regressions.
  Give each budget an owner and a numeric stop threshold.
  Report bundled tools separately from the engine.
  The budget record is at stage `partial` with 51 rows: 44 measured, 1 inconclusive and 6 pending (`bun scripts/rebuild/89-budget-record.ts --check`).
  The 10 build rows, the size rows and the history counts are measured, each with an owner and a numeric stop threshold.
  The 6 runtime rows wait for the operator at an unlocked, idle Mac, who runs `bun scripts/rebuild/83-budget-runtime.ts --work "$(mktemp -d)" && bun scripts/rebuild/89-budget-record.ts && bun scripts/rebuild/validate.ts` from the repository root.
  `BUD-bump-zmx-upstream-commits` has 1 run of the 5 required, because history holds only one zmx bump, and needs an operator decision on its threshold.
  The rollback observation window is a proposal the operator confirms or changes before Phase 6.
  Details are in [Acceptance budgets](16-rebuild.md#acceptance-budgets).
- [ ] **Phase exit.** Reconcile every source and feature with a matrix row.
  Mark baseline defects and manual prerequisites explicitly.
  The reconciliation, defect and prerequisite records are in [Phase 1 exit records](16-rebuild.md#phase-1-exit-records).
  Build one throwaway pane on the released XCFramework in a scratch Swift package, within a fixed time box, from the upstream Swift example and reference host.
  The reference host draws with a 2D library and does no text shaping, so it answers the wiring question only.
  Record the pane’s owned code, missing capabilities and budget results.
  Stop at the extracted host when a threshold fails, and record the decision here.
  The pane is built and recorded: it passes its 42 headless checks on `libghostty-vt` 1.0.2 with 1,101 owned lines, and 30 of its 47 capability rows work. [Pane record](16-rebuild.md#throwaway-pane)
  Compared with the 51 budgets, none of the pane's 9 measurements is comparable, because each uses another workload, method or unit, and the 6 runtime budgets are `pending-operator` (`bun scripts/rebuild/74-pane-budget-comparison.ts --check`).
  The stop decision is `undecided`: the 6 pending runtime rows and the absence of any comparable threshold hold it; the two partial effect rows, `PAN-effect-program-status` and `PAN-effect-render-hold`, are named by `CAP-app-lifecycle` and `CAP-renderer` (`bun scripts/rebuild/75-phase1-decision.ts --check`). [Decision record](16-rebuild.md#phase-1-exit-decision)
  Align [architecture](01-architecture.md) and [quality](09-quality.md) with verified findings, check public docs for contract changes, and run the declared gates. [Swift example](https://github.com/ghostty-org/ghostty/tree/main/example/swift-vt-xcframework)
  The owner docs agree with the Phase 1 records, and `tests/214-rebuild-phase1-decision.test.ts` pins each corrected fact to the tracked source that proves it. [Decision record](16-rebuild.md#phase-1-exit-decision)
  Remaining: the operator runs the runtime budgets with the command in `rebuild/exit/decision/comparison.json`, the operator decides whether this exit may close with no comparable threshold, and the operator words the public license sentences that `BDF-app.gplv3-shell-integration-no-notice` contradicts.

#### Phase 2 — Isolate the build, dependencies and user state

This phase makes YEN worse if a comparison passes because both builds share an input, or if a run writes the operator’s real state.
The counter is a negative control for each case: a wrong dependency, a wrong target process and an unintended write must each fail.

- [ ] Build the reference and candidate from separate clean roots.
  Isolate dependency versions, Zig and Xcode caches, DerivedData, Swift packages, generated headers, module maps, resources and output directories.
  Reject absolute checkout references, symlinks into the other tree and unexpected search paths.
  For the direct build, pin the official release artifact, verify its signed checksum and record its license and architecture. [Official distribution](https://lib.ghostty.org/vt/installing.html)
  Verify `SHA256SUMS` with minisign against upstream’s published key, then verify each file against `SHA256SUMS`, and fail closed when the signature tool is missing.
  Use the release XCFramework and the release source tarball: never a tip build, and never the archive GitHub generates for a tag.
  Pin the dependency tarball as well, so the library rebuilds with no network.
  Compare the header version with the version the linked library reports, in the build audit and at app start, and fail on a difference.
  List every gate predicate that depends on a generated-tree path, and make each fail when that path is absent.
  The release, its signature, file digests, source and dependency tarballs, licenses, slice architectures and header version are verified and recorded, with negative controls in `tests/203`. [Official distribution](16-rebuild.md#official-distribution-and-generated-tree-predicates)
  The offline rebuild from the dependency tarball passes with the network denied; the version comparison at app start is a pending `OFD` row.
  The direct pane app makes that comparison at start and its mismatch build refuses to start in the guest (`VDA-start.version-match`, `VDA-start.version-mismatch`); the row waits for the candidate app, which does not link the library yet ([Direct pane app](16-rebuild.md#direct-pane-app)).
  Every generated-tree predicate found by `11-gate-predicates.ts` has a `GTP` row, including paths relative to `yen-terminal/` and the mirror; a predicate whose path is absent never passes or skips silently.
  A `fails` or `fails-unless-opt-out` row fails at the predicate, or prints the `YEN_ALLOW_MISSING_VENDOR_TREE=1` opt-out.
  A `guarded` row names the later check that fails instead, often a `GHOSTTY_REQUIRED_PATHS` entry; an `absence-required` row fails when a retired path is present; `records`, `skips-recorded`, `not-a-gate` and `not-tree` rows state why the predicate is not a pass.
  Two clean roots of the reference built one at a time from the declared inputs, with their own home, temp folder, Zig, Xcode and Swift package caches, and only the five traced host tools on `PATH`; each tool named its folders inside the root, and neither wrote a file holding its path to the operator's caches or the checkouts.
  Each root's audit found no absolute checkout, home or other-root path, no symlink out of the root, no path argument or Zig input outside its allowed folders, no undeclared link, Mach-O file, copied-binary UUID or resource, and no stale output; the `DLM` rows hold its dependency and link maps.
  The two bundles match in 266 of 270 files without signatures: the app and Dock tile executables embed their own root path in debug symbol entries, `Assets.car` holds its build time, and the App Intents metadata differs only in list order.
  The two zmx builds differ too, although neither holds its root's path (`CRB-difference.zmx`).
  `libghostty-vt` 1.0.2 rebuilds from the two signed tarballs with the network denied, with the official headers and public symbols, so `OFD-deps.offline-rebuild` passes; its bytes differ from the official slice and between rebuilds. [Clean-root builds](16-rebuild.md#clean-root-builds-and-maps)
  The candidate root builds the engine from the declared inputs and the tracked host from one fetched commit, with the same isolation; its engine library is admitted by its 278 members and 71,773 symbol lines, its section sizes differ from the declared library's in two debug sections only (`88 --check` fails on any other), and its code bytes are not compared.
  Its audit finds no checkout, home or reference-root path, symlink out of the root, outside search path or Zig input, undeclared link, Mach-O file or resource, stale output, or source the admission plan does not admit; four negative controls each fail for their stated reasons. [Candidate root](16-rebuild.md#candidate-root)
  The candidate bundle holds the same 484 paths as the checkout-built host bundle: 457 are equal, and each of the 27 others has one shown cause (ad hoc signatures, signature records, each root's debug map, the catalog build time, App Intents list order and `YENCommit`).
  In clones of the guest baseline the candidate app runs the home, repo, docked-sidebar, shell and reply probes to the end with no dialog and no crash record, with the release's terminal identity and variable names and all 27 replies equal to 1.313's with sessions off and on. [Candidate parity](16-rebuild.md#candidate-parity)
- [ ] Use a disposable macOS user or VM for both app identities, with separate fixture state for each run.
  Evaluate a Lima macOS guest first, because `limactl` ships a template for the supported macOS, and measure its disk and memory before choosing its host.
  The operator’s second Mac can host the guest or run a test bundle; never touch an installed YEN or its state there.
  Use the documented signed verify copy for native interaction.
  Isolate preferences, saved windows, configuration, Keychain, clipboard, notifications, shell startup, token stores, session sockets, SSH configuration and updater feed.
  A second macOS user does not isolate fixed `/tmp` paths, system-scope privacy grants, `/Applications/YEN.app` lookups or the update feed, so give each a virtual machine or an explicit override.
  On a shared Mac, hash the operator’s config, Application Support and session directory before and after every run.
  Target the intended bundle and PID for automation.
  Never attach both backends as writers to one PTY or read real provider logs during a comparison.
  Compare the untouched control fixture and inspect running processes and sockets after each run.
  Run the 1.313 reference there on the synthetic home, and capture the state that home cannot hold: the `phase2` and `partial` entries of the fixture coverage.
  Reconcile every file, preference key and keychain item the reference writes with an `upgrade-state` row, because the source inventory cannot see a computed path. [Upgrade data](16-rebuild.md#upgrade-from-1313)
  The isolation design is checked data: each `upgrade-state` row and each other state class has a cell per host, and each override cites the line that reads it. [State isolation](16-rebuild.md#state-isolation)
  The rows show that only a guest isolates the install location, system privacy grants and the clipboard, and that a shared Mac is also unsafe for the keychain item, ssh configuration and the release preference domain.
  `YEN_CONFIG_PATH` redirects the engine's config load, and the shared-Mac hash list covers every root the rows name.
  The guest is the host for the reference runs and for the tracked host build's app probes (`rebuild/guest/probes/sg-built-*.json`).
  A Lima `macos-27` guest on the second Mac is evaluated: with 3 CPUs, 4 GiB and no host mounts it uses about 52 GiB of host disk with the image cache, and boots to a shell in 30 seconds.
  An agent turns on auto-login from inside the guest with the guest's own password, which never leaves it; the guest then downloads, verifies, installs and launches the signed 1.313 app, which shows a window and writes its state without a person.
  A clone of a stopped baseline instance resets the guest in about a second with no host disk; the baseline must be made before any YEN install.
  A person is still needed: Setup Assistant covers every window at each login, YEN's first launch shows the Accessibility prompt, and the guest cannot capture its own screen without a grant.
  A run shows a window on the host screen, and the 8 GiB host idles at the warning memory-pressure level while the guest is logged in. [Guest evaluation](16-rebuild.md#disposable-macos-guest)
  Every harness run on a shared Mac goes through the run guards: a plan check refuses two backends writing one PTY, session socket or session folder, a provider log in the operator's home and a fixture config without `auto-update = off`; the target guard refuses any pid but the recorded copy; and the write and leftover guards compare the control fixture, the canaries, the record's fixed and temporary class paths and the operator roots and inspect processes and sockets after the run; `04-capture-runtime.ts` and `83-budget-runtime.ts` both run through them. [Run guards](16-rebuild.md#run-guards)
  `04-capture-runtime.ts` cannot launch without the guards' `before` or write its capture without a passing `after`; no harness run has used them against a real app yet.
  The guest harness `28-guest-run.ts` uses no run guard: each run is a clone of a stopped baseline, deleted afterwards.
  The 1.313 reference runs in clones of a clean guest baseline without a person: fresh and synthetic homes, persistent sessions off and on, and a repeat, each recorded with its written state, process tree, sockets and logs.
  Every file, preference key and keychain item those runs wrote matches an `upgrade-state` row, a new `RWS` row or an exemption, and `29-guest-reconcile.ts` fails on an unmatched one; the `phase2` and `partial` fixture entries carry what the runs captured and why the rest stays unwritten.
  The runs found that the shell integration opens the developer-tools dialog through the `python3` shim, that an undecodable background PNG leaves no pane, and that the fixture's zmx copy name did not match 1.313's; the first two are `BDF` rows and the fixture matches 1.313's name. [Reference runs](16-rebuild.md#reference-runs-in-the-guest)
- [ ] Prove the isolation checks catch mistakes.
  Supply a stale framework, a header from the other build and an undeclared resource in separate fixtures.
  Aim automation at a decoy bundle and PID.
  Write one byte to the control fixture and one to a canary outside it.
  Require each build, audit or harness run to fail for the expected reason.
  Use fresh and incremental builds to catch stale files after a source is removed.
  The harness side has a negative control per guard rule in `tests/207`, each an `RGD` row: automation aimed at a decoy bundle, another process and a reused pid; script text that keys the frontmost app, names an app by a variable or escapes to a shell; one byte written to the control fixture and one to a canary; a file added under a stand-in operator root; a stray socket in the fixed LSP folder and a stray image in the clipboard-image folder; cleanup aimed at a foreign folder, a symlink or another session's canary; a stub, a socket and a reparented daemon left behind; and plans that share a writer or link into the operator's home. [Run guards](16-rebuild.md#run-guards)
  Each `ISO-rule` row takes the evidence of the `RGD` rows that cite it and says what they do not prove yet. [Run guards](16-rebuild.md#run-guards)
  `15-run-guard.ts mutate` makes the same byte-write mistake inside a real run, so a later harness run can fail for the expected reason.
  On a built root, a stale Sparkle binary, the `libghostty-vt` header in place of the engine's, an undeclared resource, a symlink into the other root, a build setting naming the other root and a removed overlay source each fail the whole audit for the stated reason.
  A removed overlay source stays in the generated mirror and is still compiled by the next incremental build; only a clean root drops it. [Clean-root builds](16-rebuild.md#clean-root-builds-and-maps)
- [ ] **Phase exit.** Rebuild on a clean checkout from declared inputs, record dependency and link maps, and verify that only the intended app and fixtures changed.
  Repeat the Phase 1 runtime capture after the isolation proof, with persistent sessions off and on, and clear its provisional mark.
  Align [infrastructure](05-infrastructure.md) and [security](04-security.md), check public contracts, and run the declared gates.
  Guest runs back 9 of the 11 facts of the Phase 1 runtime capture with sessions off and on (`rebuild/guest/runtime-backing.json`, `bun scripts/rebuild/29-guest-reconcile.ts --check --forbid <ssh-user>,<host>`): launch, window, process tree, sockets, written state, and the pane shell's variable names and identity. [Reference runs](16-rebuild.md#reference-runs-in-the-guest)
  The release's pane shell has the capture's `TERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `COLORTERM` and bundle `TERMINFO`, and each name difference has a cause: the capture harness's `open --env` variables, the SSH session's variables `open` passes on, and zmx's variables with sessions on.
  The provisional mark stays: the front app needs an `open -g` run after a person clears Setup Assistant, and window contents and the Accessibility answer need a Screen Recording grant or host pixels and a person, because the guest's window list gives no titles, `screencapture` fails and both privacy databases refuse a read.
  `_docs/05-infrastructure.md` and `_docs/04-security.md` cite the Phase 2 facts their readers need: the fail-closed signature check of the official artifact, the guest as the place an app under test launches, the guest password rule, and what a shared Mac does not isolate.
  No public contract changes: `public/llms.txt`, the manual, the privacy and terms pages and `README.md` state nothing about the rebuild, its guest or its isolation.
  The tracked host rebuilds in a clean root from declared inputs (`rebuild/build/candidate/root.json`), and its `CLM` maps match the reference `DLM` maps except the two executables' UUIDs, which follow each root's path, and the zmx packages the candidate does not fetch; the bundle has the 484 paths of the checkout-built host bundle (`rebuild/tracked/bundle-snapshot.json`) and 244 of its 276 files are byte-equal, `Assets.car` and the App Intents action data differ, and the 18 Mach-O files, 6 `Info.plist` files and 6 signature records are not compared, because no comparison without signatures has been run. [Candidate root](16-rebuild.md#candidate-root)

#### Phase 3 — Give the native app one source tree

This phase makes YEN worse if the tracked host stops receiving upstream fixes and features, or if legacy code crosses over because it compiled.
The counter is a pinned upstream hash for every inherited file, a disposition for every upstream change, and admission by matrix row.

- [ ] Create an empty tracked Xcode project and admit YEN-owned sources, tests, assets, menus, settings, entitlements and target memberships one matrix row at a time, in dependency order.
  Move a file unchanged with its tests; a file whose row says retire stays out, and the build must pass without it.
  Compile each file from one authoritative path.
  Identify inherited Swift by upstream path, revision and license.
  Preserve useful upstream fixes and document who reviews subsequent changes.
  Pin the upstream hash of every inherited file, as the replacement manifest does for replaced files, and fail a vendor bump until each changed file has a recorded disposition.
  Keep the Swift module name, executable name, restored class names and nib module references identical to the reference, or add a tested migration.
  Share product code between candidate backends and keep the pinned reference artifact independent.
  Update the project’s source-editing rule when the tracked host becomes authoritative.
  Evidence so far: `rebuild/rows/host-inherited.jsonl` pins 325 inherited files by upstream path, revision, blob and license, `rebuild/rows/host-admission.jsonl` orders 649 admitted files into 67 steps, and `35-inherited-bump.ts` fails a bump on any undisposed change ([16-rebuild.md](16-rebuild.md#upstream-tracking-for-the-tracked-host)).
  Evidence so far: `yen-app/YEN.xcodeproj` builds from tracked sources at every admission step (`rebuild/tracked/admission-builds.json`), and the full builds pass: Debug with 400 app and 10 plug-in Swift files, the test build with 401 app, 11 plug-in, 155 unit-test and 8 UI-test files, and ReleaseLocal with 401 app and 11 plug-in files (`rebuild/tracked/host-build.json`); `56-tracked-ledger.ts --check` fails on any unexplained difference from the reference build ([16-rebuild.md](16-rebuild.md#tracked-host)).
- [ ] Initially link the exact same arm64 engine as the reference.
  Confine its internal calls to a terminal adapter for surface creation, lifecycle, events, rendering, input, configuration, callbacks and process state.
  Keep product features outside the adapter.
  Preserve callback ordering, thread ownership, cancellation, resize, focus and teardown with multiple panes.
  `rebuild/rows/adapter-operations.jsonl` places each of the 299 used engine items in exactly one of 51 adapter operations across the 8 areas and excludes the 47 unused items with a reason ([the adapter section](16-rebuild.md#terminal-adapter-and-capability-assignment)).
  8 product files outside `macos/Sources/YEN/` call the engine directly, and `rebuild/adapter/contract.json` lists 12 thread and ordering invariants with the test that would catch each; two are unverified until a run settles them.
  Evidence so far: the tracked host links the reference engine artifact in place, and `54-tracked-build.ts` refuses to build when any file of it differs from `yen-app/engine.json` by size or SHA-256 ([16-rebuild.md](16-rebuild.md#engine)).
- [ ] Transfer build responsibilities explicitly.
  Account for the app and test hosts, Dock plug-in, App Intents, AppleScript dictionary, Sparkle, helper signing, shell integration, terminfo, locales, fonts, themes, shaders and CLI resources.
  Update path-dependent gates as their inputs move.
  Keep a negative test for each guard that changes.
  State which pipeline produces public releases until cutover, and how a vendor bump or a shipping fix reaches both pipelines in one commit.
  Keep the `/update-yen` baseline review working for the tracked host, where no upstream feature arrives without work.
  Generate the upstream surface list from upstream source at two revisions: config keys, keybind actions, action tags, CLI actions and library functions.
  Fail a bump on an addition with no disposition, and prove it with one added key.
  Evidence so far: `36-upstream-surface.ts` lists 699 surface items at the pin, its `--to` gate fails on a one-key fixture until a disposition exists (`tests/209`), and `verify-audit-layers.sh` requires both receipts ([16-rebuild.md](16-rebuild.md#upstream-tracking-for-the-tracked-host)).
  Evidence for the transfer: `46-build-duties.ts` claims all 484 bundle paths in 31 responsibility rows exactly once, and every row has a check; the shaders row cites the `zig build` exit check, because no bundle path holds them ([16-rebuild.md](16-rebuild.md#build-responsibilities)).
  `47-path-gates.ts` lists 394 path-dependent predicates and 37 reader files and runs 236 predicates with their path present and removed; each of the 130 moving rows has a negative test (12 by name, 110 executed on its own lines with the input present and absent, 3 cited), or a recorded reason for 5 whose guard needs a signed or compiled bundle, and a moving row without one fails the run ([16-rebuild.md](16-rebuild.md#negative-tests-of-moving-gates)).
  `48-two-pipelines.ts` records that the reference pipeline ships until cutover, and all six input classes hold: it fails when a patch pipeline input or a patched copy changes without the other since the patch lock, and when the host project would stamp another version or build than `02-sync-versions.sh` writes ([16-rebuild.md](16-rebuild.md#two-pipelines)).
  Evidence for the host bundle: the tracked host's ReleaseLocal build produces all 484 bundle paths from tracked sources, the vendored tools and the pinned engine artifact, with the reference's Resources phases and one script phase that runs the unchanged bundle driver through a view of declared inputs ([16-rebuild.md](16-rebuild.md#bundle)).
  `57-host-bundle.ts --check` compares it with the reference bundle path by path: 453 paths equal, 25 equal under a named rule (the dock tile plug-in by structure, not by bytes), and 6 recorded differences, each a file or key whose source changed after the reference build; the app executable is one of them, and its cause names the six strings it gained from a Swift file that changed after the reference commit; every `BND` row has one host mechanism, and the required-resources gate passes on the host bundle and fails on a copy without terminfo.
  `56-tracked-ledger.ts --check` reports no difference from the reference build, so its three exceptions are gone, and every `BRS` row records what the host does and its check (five stay release-only).
  A fresh and an incremental host build each drop a removed overlay source (`rebuild/tracked/drop-builds.json`).
- [ ] **Phase exit.** Make a visible menu edit and remove a Swift source in the tracked host.
  Demonstrate both changes in a running verify copy without applying app overlays or rebuilding the engine.
  Run every matrix row that does not depend on the VT backend against both builds on the same engine.
  Diff the two signed bundles: `Info.plist` keys, entitlements, designated requirement, linked libraries, resource paths and App Intents metadata.
  Removing one test file from the target, or one `Info.plist` key, must fail this exit.
  Count the admitted files against the matrix: every file in the host has a row, and no row marked retire has a file.
  Align architecture, build instructions and affected public docs, then run the declared gates.
  Evidence so far: `58-host-exit.ts --check` proves 14 of its 15 `HEX` rows from committed records: the bundle diff of `Info.plist` keys, resource paths, App Intents metadata and linked libraries, and of the entitlements, designated requirements and signing identity of all 18 code items, each difference with a cause, from a host build of the tree's current host inputs; the admission count (647 host files, 614 keep rows each with a file, the one retire row with none); and both removal controls, each recorded failing on a real build and replayed offline by `tests/225` ([16-rebuild.md](16-rebuild.md#phase-3-exit-check)).
  The menu edit built incrementally through `54` in one run of about 15 seconds with the generated tree and the engine artifact unchanged, and the source removal is the recorded drop build.
  The running verify copy is the guest observation in `verify_copy` of `rebuild/tracked/host-exit-runs.json`: the menu-edit copy showed the new title with Settings enabled, and the drop copy showed the old title with Settings disabled; the disposable guest was deleted and the baseline was left stopped ([16-rebuild.md](16-rebuild.md#phase-3-exit-check)).
  `HEX-matrix-non-vt-rows` stays open for the remaining signed-app, human, and hardware rows in the verify copy: 391 of 1,684 rows do not depend on the VT backend; offline tests of 130 rows and six record-judged rows are current in `rebuild/tracked/offline-matrix.json` through `100-offline-matrix.ts --check`; the three reference native lanes pass `52-compare-native-lane.ts` against the committed record; the tracked-host Debug suite passed on the tip (`54` `build-for-testing`, then full `test-without-building`, 1,707 tests); all 18 `entry-identity` signed-app rows and nineteen more judged signed-app rows (`ESS-default-off-in-other-identities`, `ESS-marker-never-reaches-shell`, `ESS-login-shell-under-zmx`, `ESS-surface-id-is-uuid`, `ECA-shell-entry-zsh`, `ECA-feature-path`, `ECA-feature-cursor`, `ECA-feature-title`, `ECA-feature-sudo`, `ECA-hook-osc133`, `ECA-hook-report-pwd`, `ECA-pane-report-applied`, `ECA-reload`, `ECA-web-open`, `ECA-web-open-split`, `ECA-web-stateful-targets`, `ECA-web-status`, `ECA-welcome-once`, `ECA-y-cd-on-quit`) pass through `13-runtime-capture-rows.ts --check`, which judges all eighteen `entry-identity` rows and those shell slices against the off or on capture for drift against `rebuild/captures/candidate-runtime.json` and `rebuild/captures/candidate-runtime-sessions-on.json` from `04-capture-runtime.ts --app` (and `--sessions on` for the sessions-on file) on a `54` ReleaseLocal bundle re-signed through `18-make-verify-copy.sh` ([16-rebuild.md](16-rebuild.md#native-test-record)).
  The architecture, build and quality docs cite the tracked host facts they rely on, and `58 --check` fails when a citing sentence, a cited anchor or a named path is gone, when a cited anchor names more than one heading, or when one of them states that the tracked host ships (`tests/227`); the declared gates are the run at the tip of the branch that aligned them ([16-rebuild.md](16-rebuild.md#docs-and-gates)).

#### Phase 4 — Prove the direct VT backend

This phase makes YEN worse if YEN owns a renderer, font stack or configuration layer that falls behind Ghostty.
The counter is the stop rule: a host-owned capability ships only with an owner, a comparison against the reference and a met budget, and otherwise the migration stops at the extracted host.

- [ ] Assign one implementation to each capability the Phase 1 classification marks as host-owned.
  Define the terminal adapter from what product code calls, and recreate no embedder function or action tag the product does not use.
  Prefer existing maintained components or licensed upstream code with a documented update path.
  Upstream’s renderer, font and process code import engine internals, so record their reuse as the extracted host, not as direct VT.
  Evaluate renderer, font shaping and accessibility reuse against a real pane before committing to their long-term maintenance.
  Assign config parsing, defaults, aliases, keybindings, reload and error reporting explicitly.
  Record the tradeoff if direct VT requires more owned code than the extracted host.
  `rebuild/rows/capability-assignments.jsonl` proposes one implementation for each of the 12 host-owned capabilities, the six configuration facets and accessibility, with an extracted-host fallback for each ([the adapter section](16-rebuild.md#terminal-adapter-and-capability-assignment)).
  `rebuild/adapter/tradeoff.json` counts 94,553 upstream lines for macOS that direct VT replaces and the extracted host keeps as upstream code, against the 97,163 lines YEN owns for the extracted host: 66,943 in capabilities whose recommended option is YEN-owned code and 27,610 in capabilities that build on a maintained component.
  The count is the size of the code replaced, not of the code YEN would write; on owned code the numbers point to the extracted host, and the Phase 4 exit decides.
- [ ] Build one real interactive pane using the pinned public library.
  Feed PTY output into VT, read render state and damage, draw to a native surface, and send encoded input and terminal replies back to the PTY.
  Cover local process launch, environment, resize, backpressure, signals, exit and teardown.
  Keep parser, cell state, scrollback and protocol encoding in libghostty.
  `yen-vt/` runs a real `zsh` on a real PTY through the verified pinned release and draws it offscreen; `rebuild/vt-pane/report.json` records three runs with strict libdispatch and one thread-sanitizer run in which every declared test passed, and the negative control of each ([Direct VT pane](16-rebuild.md#direct-vt-pane)).
  `rebuild/rows/vt-pane-wiring.jsonl` proves three of this checkbox's four sentences; the run in a shown window with a person typing is still open.
  `rebuild/vt-direct/guest-run.json` shows the pane in a real window of the direct app in a guest clone, its self-test passing all ten steps; the window never became key there, and no person typed into it ([Direct pane app](16-rebuild.md#direct-pane-app)).
- [ ] Wire that pane as the released guides describe, and port no engine-internal pattern where the library documents one.
  **Threads and results.** Serialize every call on one terminal handle, because the library creates no threads and does not detect a concurrent call; check every `GhosttyResult`.
  **Replies and effects.** Register the pty write callback first, then one callback or a recorded off decision for every effect, because an unregistered query gets no answer.
  A callback runs inside the write call on the calling thread: never write to the same terminal from one, never block, copy borrowed data, and move UI work to the main actor.
  Set the XTVERSION, device-attribute and terminfo answers to the Phase 1 identity rows, because the library defaults differ.
  **Rendering.** Draw from a render state in the order update, draw, clean.
  Hold the terminal lock only for `ghostty_render_state_begin_update()`, and call `ghostty_render_state_end_update()` outside it.
  Honor synchronized output through the render-hold callback with a host timeout, not by polling the mode.
  Key the shaped-text cache on row identity and dirty flags, and the texture cache on image generation.
  Read image placements from the render state only, and install the PNG decoder once at startup before another thread uses the library.
  **Input.** Sync the key and mouse encoders from the terminal before each encode, and set the option-as-alt option again after every sync.
  Give the mouse encoder the real surface geometry and button state, and send focus reports only while the program has enabled them.
  Paste through `ghostty_terminal_paste()` with its reject, confirm and retry flow, and use the selection gesture API for click counts and drags.
  **Memory and search.** Set the scrollback limits explicitly, because the default keeps about one page.
  Budget against the resident bytes in the library’s memory report, and adopt idle scrollback compression only when a Phase 1 budget needs it.
  Match the reference for Kitty file, temporary-file and shared-memory image loading, which the library leaves off.
  Tick search off the terminal lock and take the lock only to feed it. [Conventions](https://lib.ghostty.org/vt/conventions.html) · [Effects](https://lib.ghostty.org/vt/guide-effects.html) · [Rendering](https://lib.ghostty.org/vt/guide-rendering.html) · [Input](https://lib.ghostty.org/vt/guide-input.html) · [Selection](https://lib.ghostty.org/vt/guide-selection.html) · [Scrollback](https://lib.ghostty.org/vt/guide-scrollback.html) · [Images](https://lib.ghostty.org/vt/guide-images.html)
  `rebuild/rows/vt-pane-wiring.jsonl` proves fourteen of the seventeen wiring sentences, and `rebuild/rows/vt-effect-decisions.jsonl` decides all 19 effects ([Direct VT pane](16-rebuild.md#direct-vt-pane)).
  Of the three open rows in `rebuild/rows/vt-pane-wiring.jsonl`, the paste and selection sentence needs a person in a shown window, the memory budget sentence needs `BUD-memory-after-workload` measured with its own method, and the checkbox sentence stays open while either does ([Direct VT pane](16-rebuild.md#direct-vt-pane)).
- [ ] Compare the same workloads on both backends.
  Cover alternate screen, reflow, cursor and selection, search, links, colors, graphics, font fallback, ligatures, wide and combining characters, emoji, display scale and theme changes.
  Exercise real shell and full-screen TUI input, mouse capture, bracketed paste, keyboard layouts, dead keys, IME marked text and VoiceOver.
  Replay identical synthetic byte streams at varying chunk boundaries and compare screen, scrollback, outbound bytes and exit status.
  Verify the comparison fails on a deliberately changed cell or missing reply.
  Replay exercises the same parser on both sides, so add host comparisons.
  Compare captured frames at a fixed font and scale, and fail when ligatures are disabled.
  Compare the bytes that reach the PTY for a key matrix across layouts, dead keys and one IME commit, and fail when the option-as-alt setting is flipped.
  Redraw a full-screen program under synchronized output, and fail when the render-hold callback is removed.
  Detect a password prompt in a local pane and a persistent pane, and fail when the session’s tty record is removed.
  Evidence (executed): `scripts/rebuild/76-vt-replay.ts` replays 39 synthetic streams at ten chunkings through the 1.313 engine's library target and the 1.0.2 release; every chunking agrees within each core, 36 streams are equal, and the three differences map to `VTC-b3210e27a30e`, `VTC-7e87c995ddfc` and `VTC-9f5ca91112c9`, where 1.0.2 panics ([16-rebuild](16-rebuild.md#vt-core-replay)).
  Evidence (executed): `tests/226-rebuild-vt-replay.test.ts` fails on one changed cell, a style-only change, a missing reply, an extra reply byte, a dropped scrollback line and a chunking that differs inside a core, each by stream, position and kind, and on a change of each other field the comparison reads.
  The generator fails on a record of another driver, release or reference commit, a difference with no cause, a cause of another count, and a compared field or mode that no stream leaves away from its default.
  Evidence (executed): the key encoders agree on all 672 cells and the option-as-alt flip changes the legacy bytes; frames, the host key matrix, synchronized-output redraw, password prompts and the app's query replies stay open as `VRO` rows.
  Evidence (executed): `scripts/rebuild/96-app-replies.ts` compares 27 query replies of 1.313 in the guest, with sessions off and on, with the direct `yen-vt` pane's; sessions on changes no reply, 23 queries are equal, and the 4 differences have causes, none of them a finding (the DA3 reply, the window grid, the system appearance), and the candidate app, which links the engine through YENKit, gives 1.313's 27 replies, so the reply comparison of an app that links `yen-vt` stays open as `VRO-app-stream-handler` ([16-rebuild](16-rebuild.md#app-query-replies)).
- [x] Close the reply gaps of the direct pane.
  Set mode 2027 and the blinking-cursor mode when the pane creates its terminal, and pass the theme's foreground, background, cursor color and palette.
  Exit: after a new `96 --direct` run, `scripts/rebuild/96-app-replies.ts --check` reports `findings=0` ([App query replies](16-rebuild.md#app-query-replies)).
  Evidence: the pane sets mode 2027, the default cursor blink and the theme when it creates its terminal ([Start modes and theme](16-rebuild.md#start-modes-and-theme)); after a new `96 --direct` run with YEN's default theme, `96 --check` reports `equal=23 differences=4 findings=0`, and `scripts/rebuild/lib/app-replies-compare.ts` declares no finding cause.
- [x] Bind the direct pane app's build receipt to the sources it compiled.
  `78-direct-app.ts` records the digest of the staged `yen-vt` and `yen-direct` sources, and `78 --check` fails when the tree's differ.
  Exit: a change to a Swift source of either package fails `78 --check` until `78` runs again, and the new receipt fails `79 --check` until `79` runs again ([Direct pane app](16-rebuild.md#direct-pane-app)).
  Evidence: `rebuild/vt-direct/build.json` names the digest of each staged package copy, `78 --check` fails with one message per package whose tree digest differs (`tests/233`), and `79 --check` fails on a new receipt until `79` runs again, because the archive digests differ ([Direct pane app](16-rebuild.md#direct-pane-app)).
- [ ] Verify which library each final executable links.
  The direct app must build with the internal framework, generated Ghostty app and overlay tree unavailable.
  Never set `YEN_ALLOW_MISSING_VENDOR_TREE` or `YEN_ALLOW_MISSING_ZIG` in a parity run; report the skipped-test count and require zero.
  Reject duplicate terminal engines in the app or accidental private imports.
  Trace the zmx build from its branded Zig module and engine input digest to the bundled binary.
  Choose a supported dependency for that separate process, preserve its PTY and replay fixes, and reconcile its VT behavior with the app. [zmx build recipe](../scripts/48-vendor-zmx.sh)
  Build zmx from the signed release source tarball at the app’s library version.
  The stability promise covers the C ABI only, so record the Zig module and the Zig toolchain as unstable inputs with an owner.
  A session daemon outlives the app that started it: never pass snapshot bytes between a daemon and an app unless both check the snapshot format version and fall back to replay. [Snapshots](https://lib.ghostty.org/vt/guide-snapshots.html)
  Build zmx without the generated app tree and test replay against the app’s pinned VT release.
  Exercise an upstream library update without editing product features.
  `rebuild/rows/linked-engines.jsonl` judges the 18 Mach-O files of 1.313 with no problem, and the same bundle in direct mode fails on the internal framework in the main executable ([zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)).
  `rebuild/rows/zmx-trace.jsonl` traces the shipped zmx from the pinned archive through nine edit anchors and the input id over 73 inputs to the bundled binary.
  `rebuild/rows/zmx-options.jsonl` recommends the release Zig module: 50 call sites stay as they are, while the C ABI lacks an equivalent for 3 of 18 needs.
  `rebuild/zmx/experiment.json` builds zmx from the signed 1.0.2 source with one module-name patch and no input from the checkout or generated tree, and `rebuild/zmx/replay.json` finds all seven replays byte-equal to the shipped zmx.
  `rebuild/vt-update/rehearsal.json` exercises the last real library update, 1.0.1 to the pinned 1.0.2, in scratch: both archives verify, no header declaration changes, the package builds and passes on both once `Library.swift`'s second pin moves with `vt-inputs.json`, and 370 of 390 replay runs leave equal states: both releases panic on the reflow fixture, and 1.0.1 answers OSC 72 where 1.0.2 does not ([Library update rehearsal](16-rebuild.md#library-update-rehearsal)).
  `rebuild/vt-direct/build.json` builds the direct app from `yen-vt` and the verified release with no checkout, overlay or generated tree; `68 --direct` finds one static release engine and no framework, and a build on a header naming 1.0.3 refuses to start in the guest with exit 3 ([Direct pane app](16-rebuild.md#direct-pane-app)).
  Still open: the recipe's name check that rejects a release-module zmx.
- [ ] **Phase exit.** Compare correctness, maintenance work and the Phase 1 budgets.
  Proceed only when every needed capability has an owner and tested implementation.
  If coverage or cost fails, keep the extracted host on the pinned engine and record the unresolved decision here.
  Align architecture, security and public contracts, then run the declared gates.
  Unresolved decision: `scripts/rebuild/97-phase4-exit.ts` computes `keep-extracted-host` from 272 `PFE` rows, with 79 met, 2 not met and 191 pending, so the rule does not allow proceed and the phase's stop rule holds ([Phase 4 exit decision](16-rebuild.md#phase-4-exit-decision)).
  Both rows not met are the panic of `libghostty-vt` 1.0.2 on a widening reflow (`VTC-9f5ca91112c9`): the app stays on the extracted host and the pinned engine until a release carries the fix or the operator decides otherwise.

#### Phase 5 — Prove product parity and compatibility with installed releases

This phase makes YEN worse if a user loses a live session, saved state or a granted permission.
The counter is proof of the same shell, not a similar one, across upgrade, crash and rollback.

- [ ] **Sessions and remote attach.** Exercise login shells, explicit ephemeral commands, inherited environment, cwd, pane UUIDs, undo-close, quit, crash, restart, orphan recovery and intentional end.
  Restore old split trees and a live old-version zmx session using its recorded client.
  Verify scrollback, wrapped rows, password detection on the inner PTY and rollback after the candidate writes state.
  Cover old and new zmx protocol versions, missing or unreadable client records, stale sockets, and interrupted recovery without killing a recoverable daemon.
  Prove survival with the shell PID, the daemon PID, an unexported shell variable set before the transition, and a counter that kept counting.
  A new shell in the same directory is not evidence.
  Use more live sessions than the orphan adoption limit, across two windows with splits.
  Shorten the reaper interval and grace through their preference keys, so the adoption limit and the timed end both run.
  Killing one daemon before relaunch must fail that session’s check.
  In a session that predates the upgrade, start a full-screen program and query XTVERSION.
  Exercise local and remote failures, mixed tabs and host discovery only on request.
  Use the loopback SSH fixture and a consenting second Mac for end-to-end acceptance.
  Point `YEN_REMOTE_APP` at the candidate on the peer and record the peer process path; an attach served by the peer’s installed release does not count. [Session contracts](01-architecture.md) · [Remote threat model](04-security.md) · [Native verification](09-quality.md)
  Evidence: `39-guest-survival.ts` keeps one 1.313 session alive in a guest clone across 1.313 to the ad hoc candidate and back, by handled quit and by `SIGKILL`, with the same daemon and shell PID and start, the same trap digest from the same PID and an unbroken counter (`SSV` rows, [Session survival in the guest](16-rebuild.md#session-survival-in-the-guest)).
  Ending the daemon before the relaunch fails that session's check by its daemon, shell, trap, counter and client facts (`sv-killed`).
- [ ] **Native workspace.** Reconcile the full desktop catalog with the matrix, including Quick Terminal, splits, tabs, fullscreen and multi-display restore, focus, layouts, palettes, sidebar, settings migrations, shortcuts, themes, wallpaper, borders, tokens, scratchpad, Git and review panels.
  Exercise keyboard and accessibility navigation, reduced motion, notifications, screenshots, browser isolation and file previews.
  Run dictation through permission grant, denial, Secure Input and fallback in the documented live matrix. [Desktop features](13-desktop-features.md) · [File browser](14-file-browser.md) · [Design system](02-design-system.md)
- [ ] **Shell, CLI and automation.** Test installed bundle paths, bash and zsh integration, external shell initialization, prompts, PATH, terminfo, clipboard, CLI exit codes and output, IDE commands, helper launches, AppleScript event codes and Shortcuts grants.
  Verify allowed, denied and disabled actions.
  Compare older user config, themes, keybindings, preferences and saved state, including malformed input and interrupted writes. [Command contracts](12-commands.md)
  Evidence: `98-guest-cli.ts` gives 1.313 and the ad hoc candidate the same 52 commands, 20 config fixtures and 21 launches in a guest clone, once in each order, and finds the same exit status and output for every command and fixture and no crash (`GCL` rows, [Config and CLI parity in the guest](16-rebuild.md#config-and-cli-parity-in-the-guest)).
  The fixtures cover older config keys, the older file name, themes, keybindings, malformed bytes, a cut line, a leftover temporary file and older preference keys.
  The bundled shell integration, terminfo and scripting definition are byte-identical in both bundles.
  Bash panes, the clipboard, AppleScript and Shortcuts at run time, saved window state and the `ide` commands that need a project or a pane stay open.
- [ ] **Privacy and reliability.** Exercise offline launch, SSH host-key refusal, clipboard authorization, private temporary files and session permissions.
  Verify the documented network activity for each opt-in feature, no terminal-content telemetry, and no new listeners or relays.
  Run repeated open, close, sleep, wake, resize, reconnect and app-restart cycles under load.
  Check for lost input, leaks, hangs, crashes and stranded processes.
- [ ] **Phase exit.** Reconcile new shipping changes, run automated parity on identical fixtures and complete manual acceptance in the signed verify copy.
  Confirm there that Bring All to Front raises every terminal window, because its opt-out depends on it.
  Require a passing candidate result for every product contract and retain evidence for both upgrade and downgrade.
  Align the owning docs, manual, `public/llms.txt` and legal copy wherever a contract changed, then run the declared gates.

#### Phase 6 — Rehearse release, rollback and retirement

This phase makes YEN worse if a bad release cannot be recovered, or if retired inputs stay and leave two ways to build.
The counter is a rehearsal on the byte-identical artifact, a rollback build, and deletion of every item marked retire.

- [ ] Produce a clean arm64 release candidate through the real build entry point.
  Confirm the major version number with the operator before building it.
  Verify macOS floor, bundle identifiers, entitlements, nested signatures, hardened runtime, notices, fingerprints, helper inventory and the bundled shell CLI.
  Prove the replacement vendor and license checks fail on missing inputs, bad hashes or undeclared binaries.
  Use upstream modules under their published names.
  Verify approved dependency identifiers against the existing artifact fingerprint policy while retaining checks for user-facing branding, paths and secret values.
  Keep engine attribution and the upstream MIT notices intact.
  Evidence: the ad hoc candidate passes every release gate that can read it, and 29 single changes to it or its inputs each fail for exactly their own reason (`CGT`). [Candidate gates](16-rebuild.md#candidate-gates)
  Entitlements, nested signatures, the hardened runtime and notarization need a signed build, and four changes that no gate sees are recorded as gaps.
- [ ] Rehearse fresh install, in-place upgrade from supported releases, Sparkle full and delta updates, interrupted update and rollback on a disposable system.
  A supported release is the upgrade floor or later.
  Update an install older than the floor straight to the candidate as well, and require a tested outcome: a step through a supported release, or a recovery that ends no live session without telling the user.
  Use separate staging assets and the real release identity there to verify macOS grants and state continuity.
  The update delegate returns the production feed in code, so serve the staging assets by redirecting `yen.chat` inside the disposable system, and build no variant with another feed.
  The rehearsed bundle must be byte-identical to the release candidate.
  Start from the real previous release and quote the delta file Sparkle applied; a fallback to the full DMG is not a delta pass.
  An archive signed with another EdDSA key must be refused.
  Exercise the installed app on the minimum supported OS without checkout resources, developer tools or a development PATH.
  Keep the check-only verify copy installer-free.
  Prove the older app can reopen user state and reattach to the same live shell.
  Install the rollback build from the candidate, then repeat the Phase 5 survival proof.
  Use a reversible schema or a tested recovery path before shipping a state change.
  Hold the `TerminalRestorableState` and `QuickTerminalRestorableState` versions until the observation window ends, because an older app rejects a newer version.
  Evidence: an in-place replacement of 1.313 by the ad hoc candidate and back keeps a live session, and 1.313 reattaches after the candidate wrote its owner record, zmx copy and preferences (`sv-upgrade`, `sv-upgrade-kill`).
  The ad hoc candidate restores no saved window state and holds a client only at the orphan reaper's first sweep, about 30 s after launch; the cause is not established, and a candidate signed with the release identity must repeat `sv-upgrade` before this box closes.
- [ ] Make the release decision from the complete matrix, comparable performance results, a successful dependency bump and a rehearsed recovery.
  The operator starts the release by typing `/update-yen`, and that run is the first of the updated skill.
  Treat it as a test: stop on a skipped step, an empty receipt or a warning with no explanation, and confirm it asked every open baseline decision.
  Follow the existing desktop release process for signing, notarization, DMG, appcast and download checks.
  Keep the previous signed artifact and compatible session clients available.
  Archive the reference build inputs and rebuild the rollback once with no network.
  For Sparkle recovery, rehearse shipping the last known-good code with a higher build number through the staging feed.
  Halt rollout on data loss, failed reattach, permission drift or a missed acceptance budget.
  Name the recovery owner and verify the restored app and state.
  Use voluntary support reports and local diagnostics to assess the observation window without adding desktop telemetry.
  Evidence: an archive outside the repository holds the signed 1.313 DMG, the vendored zmx and the build inputs, each accepted by its pin; it only names Xcode, its SDK and the host tools. [Rollback archive](16-rebuild.md#rollback-archive)
  1.313 and zmx build once from that archive with the network denied, and each byte that differs between the rebuilt and the released executables has a decoded cause.
  The rebuilt app has an ad hoc signature and is not launched, and the archive has one copy on one Mac.
- [ ] Retire the old app-generation pipeline after the agreed observation window and recovery sign-off.
  Inventory remaining consumers before removing each overlay, brand rewrite, private header, toolchain workaround or gate.
  Delete every item whose row says retire, then search the tree for each retired identifier; a hit fails the phase.
  Migrate the release workflow, native test discovery, vendor audit and fingerprint checks before deleting the inputs they inspect.
  Replace obsolete checks with checks on the new build.
  Verify clean and incremental rebuilds, run one more upstream update, and retain only dependencies with a demonstrated consumer.
- [ ] **Phase exit.** Publish verified build, vendor, test, support and recovery instructions in their owner docs.
  Update project rules, the docs map and public release surfaces to match what shipped.
  Run the declared gates and release checks, record the resulting measurements, and remove completed items from this backlog.

#### Phase 7 — Sweep public surfaces and documentation, then ship

This phase makes YEN worse if a public page or a document describes an app that no longer exists.
Run this phase last.
Phases 1 to 6 align the document each change touches; this phase reads every surface end to end for a statement no change flagged.
It applies to the architecture that shipped, direct VT or the extracted host.

- [ ] **Homepage and manual.** Read `app/home-client.tsx`, the manual at `/#guide`, `public/llms.txt`, `app/manifest.ts` and the social previews against the shipped build.
  Correct every engine, renderer, build, toolchain and performance statement, including "Ghostty engine · Metal renderer" and "Ghostty renders the terminal with Metal" if the renderer changed owner.
  Recount every public count from its manifest, and replace each screenshot and recording that shows changed UI.
  The hero and taglines stay locked: propose wording for each one the shipped build makes inaccurate, with a recommendation and its reason, and change one only after the operator picks. [Public accuracy](10-gtm.md#public-accuracy-and-legal-copy)
  Verify each changed section at desktop and mobile widths in a real browser.
- [ ] **Legal copy and notices.** Compare the combined terms, privacy and cookie policy, `LICENSE` and the bundled notices with the shipped service map, data flows, dependencies and licenses.
  Update the engine statement, the derived-code clause and the third-party list wherever a dependency, license, provider or data flow changed.
  Change nothing where the comparison finds no difference, and name the surfaces compared in the commit message.
  Keep the update minimal: edit only a sentence the comparison proves wrong, and add no new clause.
  Keep the operator’s recorded legal decisions.
- [ ] **Documentation.** Run `/docs` across `_docs/`, `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, the script, test and CLI readmes, and the skill and command procedures.
  Remove or rewrite every statement about a retired input: the generated mirror, overlay phases, brand rewrite, patch plan, vendor steps, toolchain rules and each rule-enforcement row whose guard is gone.
  Search every tracked file for each retired path, script name, environment variable and identifier, and require zero references.
  Review Claude project memory for entries about the retired pipeline.
- [ ] **SEO.** Update `lib/seo.ts`, the layout metadata and structured data, `app/sitemap.ts`, `app/robots.ts`, `app/manifest.ts`, the social preview images, and the blog sitemap, feed and post descriptions.
  Remove each title, description, keyword and structured-data claim that names the old architecture, and search `tests/` for each phrase removed.
  Correct a published post that describes the engine, or label it historical.
  Keep the canonical URL, Open Graph and Twitter metadata and `index,follow` directives on every indexable page. [Public discovery](08-growth.md#public-discovery)
- [ ] **Phase exit.** Run the declared gates, then `/ship-it` with a deploy.
  Verify the production target by the pushed commit SHA and `READY` state.
  Run `bun run test:prod`, check the live pages at desktop and mobile widths, and remove this plan from the backlog.

### Shipping-line gate gaps

The Phase 1 inventory found these gaps in the gates of the current line, which ships until cutover. [Authored inventory](16-rebuild.md#authored-inventory) · [Native test record](16-rebuild.md#native-test-record)

- [x] Add the colorized icon file to the replacement manifest.
  The overlay `ColorizedYENIcon.swift` replaces upstream's `ColorizedGhosttyIcon.swift`, and it was the only one of 41 replaced files with no pair (`INV-overlay-colorized-icon-unpaired`).
  A manifest row now names the upstream path of a renamed overlay, and the pair check fails on a changed hash or a missing path. [Replacement manifest](../yen-terminal/.overlay-upstream-pairs.txt) · [Pair check](../scripts/lib/overlay-upstream-pairs.sh)
- [x] Run `WebPreviewRepresentableTests` in a native lane.
  `AGENTS.md` names that suite as the guard for browser preview isolation, and no lane script selected it at the reference release (`rebuild/rows/native-tests-not-executed.jsonl`).
  It now runs alone in the browser lane and in the release component slice, which fails when the suite fails or runs zero tests. [Local build loops](05-infrastructure.md#local-build-loops)
- [x] Make the arm64-only rule and its gate agree with the bundle.
  The release gate checked only the 11 tools in `Resources/bin` (`INV-bundle-ungated-executables`, `INV-bundle-sparkle-universal`).
  It now checks every Mach-O file in the bundle, requires `Contents/MacOS/yen` and the Dock tile plug-in, and exempts Sparkle's five universal files by name. [Bundled binary inventory](04-security.md#bundled-binary-inventory-resourcesbin)
- [ ] Make the undo-timeout patch apply, or retire it.
  The `undo-timeout-default-preservation` marker is a line the unpatched `Ghostty.Config.swift` already holds 36 times, so the already-applied check passes and the patch never applies (`BDF-release.vacuous-patch-marker`).
  The shipped app still gets the 5-second default from the engine, so the gap is the check and not the behavior.
  The patch plan is an input of the zmx engine id, so the change lands with a zmx re-vendor. [Patch plan](../scripts/lib/overlay-patch-plan.json) · [zmx build recipe](../scripts/48-vendor-zmx.sh)
- [ ] Remove the build paths from the shipped executables.
  The app executable of the published 1.313 holds 1,067 home folder paths in its debug map and the Dock tile plug-in holds 17, and no gate reads a symbol table.
  `strip -S` before signing removes them and keeps the UUID and the function names; file and line numbers in a crash report then need the dSYM of that release, which no script keeps.
  After the strip, make `13-scan-artifact-fingerprints.sh` read symbol tables, so that a home folder path or a forbidden name there fails. [Candidate gates](16-rebuild.md#candidate-gates)
- [ ] Close the two other gaps the candidate gates record: the upstream name in a text file other than the bundled shell CLI, and a changed byte in a Sparkle executable, which no gate pins. [Candidate gates](16-rebuild.md#candidate-gates)
- [x] Check every bundled resource class in a release gate.
  `05-detect-failures.sh` runs `verify_bundle_required_resources` (`scripts/lib/bundle-required-resources.sh`), which fails on each missing path of `scripts/lib/bundle-required-resources.txt`: terminfo, the 10 nibs, the engine share files and man folder, the icons, `PkgInfo`, `YEN.sdef`, the CLI resources and the locale catalogs.
  The fingerprint scan records a `locale:missing` finding, which fails `enforce` mode, for an app bundle with no `locale` folder or no catalog.
  `tests/218-bundle-resource-gate.test.ts` fails each class on a fixture bundle and requires a list entry for every inventory path of the gated duties.
  The check passes on a build of the 1.313 commit, and each 1.313 copy with one class removed fails for that class only. [Required resource list](../scripts/lib/bundle-required-resources.txt) · [Build responsibilities](16-rebuild.md#build-responsibilities)

### Test isolation

- [x] Stop the `yen ide` tests from writing into the real home directory.
  Run with the real `HOME`, the suite left trust lists, evidence files and logs in `~/.config/yen/ide`, which the rebuild's operator-state check reads.
  `tests/01-preload.ts` now gives every test run a scratch state directory, and `tests/201-test-home-isolation.test.ts` fails when a command the suite runs writes under `HOME`. [Test rules](../tests/00-tests-readme.md#philosophy) · [Quality](09-quality.md)

- [x] Unregister the app products of the clean-root and budget builds.
  Xcode records each built `YEN.app` in the LaunchServices database, and the record outlives the scratch folder, so an open by bundle identifier can reach a scratch copy.
  `54-tracked-build.ts` removes the records under its work folder and fails when one stays, and `24-clean-root.ts`, `27-offline-rebuild.ts` and `82-budget-build.ts` do the same through `lib/build-unregister.ts` after a successful build, a failed build and a thrown error, printing `unregistered=<n> remaining=0`.
  `tests/220-rebuild-app-registration.test.ts` proves each script's build seam with a fake cleanup, fails when a `main` builds outside its seam or deletes a build folder before its records, and a dummy bundle registered with `lsregister -f` left the database through the same function.
  One real run of each printed `remaining=0` (24 and 82 `unregistered=2`, 27 `unregistered=0`), and dumps read outside the scripts hold no record left under any work folder and the same count of bundle paths in the database before and after each run, which `59-unregister-runs.ts --check` and `tests/236-rebuild-unregister-runs.test.ts` hold. [App registration](../scripts/rebuild/lib/app-registration.ts) · [Tracked host engine](16-rebuild.md#engine) · [Clean-root builds](16-rebuild.md#clean-root-builds-and-maps) · [Unregister runs](16-rebuild.md#unregister-runs)

### Shell integration

- [x] Stop the first prompt from opening the Command Line Tools install dialog on a Mac without them.
  In YEN 1.313 the first-prompt `yen ide detect` ran the `/usr/bin/python3` shim for the workspace identity and the descendant project scan.
  The detect now builds the identity with shell builtins and lists folders with `/usr/bin/find`, which is not a shim.
  `tests/215-ide-detect-no-developer-tools.test.ts` fails when the detect, the opt-in history and env hooks or the zsh and bash first prompt start a developer-tool shim. [Guest probes](16-rebuild.md#reference-runs-in-the-guest) · [Defect row](../rebuild/rows/baseline-defects.jsonl)
- [x] Stop the docked tab sidebar and the split labels from opening the Command Line Tools install dialog on a Mac without them.
  In YEN 1.313 the docked tab sidebar runs the `/usr/bin/git` shim for each pane's folder every 15 seconds, and the guest opened the dialog within about 6 seconds ([probe record](../rebuild/guest/probes/gs-app-repo-sidebar.json)); worktree naming in the split labels reaches the same client.
  `GitDrawerShellClient.run` now checks `DeveloperToolAvailability.gitIsInstalled` first, and `tests/221-app-developer-tool-shims.test.ts` fails when an automatic shim start skips the check; the tracked host build of `main` with the check opened no dialog in the guest with the docked sidebar or without it, while 1.313 opened it in the same sitting ([probe record](../rebuild/guest/probes/sg-built-repo-sidebar.json)).
  The split labels start git only through the same `GitDrawerShellClient.run`, so the same check covers them; no guest probe opens a split, so that path ran in no app. [Guest probes](16-rebuild.md#reference-runs-in-the-guest) · [Defect row](../rebuild/rows/baseline-defects.jsonl)

### Ghostty feature baseline decisions

Each line is a gap from the Phase 1 comparison of YEN 1.313 with pristine Ghostty; `/update-yen` asks the operator to adopt or opt out of an open one, and the opt-outs are in the baseline table. [Feature baseline](04-security.md#ghostty-feature-baseline) · [Comparison rows](../rebuild/rows/ghostty-baseline.jsonl)
The ports change host inputs, so they go into the next candidate build, after the guest runs that are pinned to the present one.
`tests/192-rebuild-ghostty-baseline.test.ts` requires one line for each row whose decision is `open` or `adopt`, so record an answer in the row in the same change ([Rebuild data](16-rebuild.md#ghostty-feature-baseline)).

- [ ] Built-in themes: YEN bundles 20 of Ghostty's 1,243, so `theme = <name>` fails for the rest. Decision: adopt. `GFB-theme.*`
- [ ] Bell sound: `bell-features = audio`, `bell-audio-path` and `bell-audio-volume` do nothing. Decision: adopt. `GFB-config-value.bell-features-audio.04eb21c0` `GFB-config-value.bell-audio-path-read-by-the-app.df27a0a8` `GFB-config-value.bell-audio-volume-read-by-the-app.ca393f44`
- [ ] System bell: `bell-features = system` plays no alert sound. Decision: adopt. `GFB-config-value.bell-features-system.4a0c158c`
- [ ] Make the app the default terminal: the menu item is missing. Decision: adopt. `GFB-menu.app-Make-app-the-Default-Terminal.0f8c0d2a`
- [ ] Secure Keyboard Entry: YEN labels it Encrypted Keyboard Entry; adopt the macOS name. Decision: adopt. `GFB-menu.app-Secure-Keyboard-Entry.3b957740`

---
## WATCH

- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
- Check each new `libghostty-vt` release for a renderer, font or configuration library with a stability promise; one reopens direct VT if the migration stopped at the extracted host.

---
## POSSIBLE LATER

A change here is not active work, has no checkbox and holds no phase of the rebuild.
The operator moves it to ACTIVE or removes it.

### `xterm-ghostty` as `TERM`

YEN sets `TERM=xterm-yen` and the rebuild keeps it; Ghostty sets `xterm-ghostty`. [Opt-out](04-security.md#ghostty-feature-baseline) · `GFB-config.term`

Reasons to keep `xterm-yen`:

- It works on the Mac: the app bundles the entry, and each pane's `TERMINFO` names that folder.
- `xterm-ghostty` is not a name other computers know by default: macOS 27.2 has no such entry, and the ncurses database calls its entry `ghostty`. [ncurses terminfo source](https://invisible-island.net/datafiles/current/terminfo.src.gz)
- A host without the entry has two answers today: the opt-in `ssh-terminfo` helper installs `xterm-yen` there, or a user sets `term = xterm-256color`.
- A session that starts with `xterm-ghostty` finds no entry after a return to 1.313, so full-screen programs in it fail.
- The name is an input of the engine and of zmx, so the switch needs both built again and an allowance in the fingerprint scan.

Reasons to switch:

- A host that already has Ghostty's own `xterm-ghostty` entry would work with no setup.
- A program that turns on features when it reads `xterm-ghostty` would do so in YEN; no program is known to need it.
- YEN would have one less difference from its feature baseline.

Reopen it when one of these is true:

- Users report terminal errors over SSH that the helper and the `term` setting do not solve.
- macOS and the ncurses database ship an entry with the name `xterm-ghostty`.
- A program that YEN users rely on needs the name.

A switch takes two releases: the first ships both entries and keeps the default, and a later one changes the default, so that a rollback of one release keeps every session working.
Before the default changes, prove that the new zmx and the previous release's zmx work together in both directions, and that the SSH helper does not treat a host prepared for `xterm-yen` as ready.

### Move the local `yen-tunes/` folder out of the checkout

The operator's checkout still holds a `yen-tunes/` folder from the retired music pipeline ([00-foundation.md](00-foundation.md#timeline)).
It is a large local media folder that git excludes, so it is in no clone.
The operator chose to leave it in place for now.
When this becomes active, move the folder to a location outside this repository's directory.
