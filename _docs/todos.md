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

The target is one tracked YEN macOS app on the pinned engine that has one owner for each behavior.
The engine's `YENKit` uses Ghostty’s internal macOS surface API for rendering, input composition and process integration.
This version keeps it, and a backend on the released `libghostty-vt` C API waits. [Direct `libghostty-vt` backend](#direct-libghostty-vt-backend)
Keep the shipping build available as the reference while proving each replacement. [Current build](../yen-terminal/overlays/build.zig)

Three rules hold in every phase.
Ghostty is the feature baseline: YEN keeps every user-facing Ghostty feature unless the baseline table records an opt-out. [Feature baseline](04-security.md#ghostty-feature-baseline)
The tracked host starts empty and admits code one matrix row at a time: move code that has a keep disposition and a passing test.
Nothing with a retire disposition crosses over, and no shim, fallback or wrapper enters without a row that names the user contract it protects.

Start with Phase 1 and complete each phase in order.
A public release uses the existing release process and its own acceptance decision.
The rebuild ships as the next major release; until then the current line gets routine updates and fixes only.
Full parity means every inventoried contract has passing evidence, including manual checks where required.
The three candidate capture records (sessions off, sessions on, bash) each come from one run of the Developer ID signed copy of the current product source, each on its first launch with no operator change and no process left; the capture row check judges 39 rows with no finding, and the terminal-links row is pending.
The reference capture record holds three shell fields that no capture run wrote (`yen_chpwd_loaded`, `yen_deferred_init_gone`, `yen_preexec_loaded`); a new run of that record replaces them.
Keep external browser and mail-handler delivery open until a capture records that each click started the default handler: in the recorded run neither the capture-off `https` hand-off nor the `mailto` hand-off was observed, so `ECA-terminal-links` stays pending.
The capture ends a hand-off process only when that process's own environment holds the run's fixture home, and no run has shown yet that a handler started by LaunchServices carries it; a handler without it fails the run and keeps the fixture home.
In the signed candidate a `yen web open --split` from the pane's shell opened the split in the one window that holds the pane, with sessions off and on; no run has observed it with a second window or with the terminal out of focus, and no run has observed 1.313 in that condition.
The 1.313 CLI in a verify copy posts `yen web` commands with no target and every running YEN acts on them, so a 1.313 copy runs web commands only in the guest; the candidate's CLI names its own copy.
The Developer ID signed candidate is built from `23c6734b`.
Its seven guest probes pass the candidate parity check across 1,710 paths.
The host exit has 14 proven rows and one open row.
Phase 5 guest acceptance is incomplete.
Resume at the second 1.313 shell run in [the guest acceptance checklist](#resume-guest-acceptance).
The reference runtime capture still needs a fresh 1.313 run.
The candidate gates hold 17 gates and 38 controls with no finding, and the offline matrix holds 189 rows with no finding: 185 ran on both builds, 3 read no product file and records judge 6.
A fact about the 1.313 reference is read from the reference replay, and a candidate's vendored binaries are judged against the pins of the commit it is built from ([16-rebuild.md](16-rebuild.md)).
The terminal-link capture clicks with the dictionary's `send mouse position` and `send mouse button`, and the sessions-off record holds each result: capture on opens the browser window, split on opens the split, and capture off and a `mailto` link open nothing in YEN.
Its scenarios that expect nothing to open need a positive control on the same point, because a click that misses the link also opens nothing.
An unknown result, an empty suite or an untested exception keeps the corresponding phase open.
The declared gates do not launch the app, so each phase exit from Phase 3 on also runs the native lanes.
The operator agreed to those lanes and to the on-screen verify copy.
They run after the runtime budgets, because both need the screen.
A native lane passes only when it executes every test identifier in the Phase 1 record with zero skips.
A test the reference run itself skipped may skip again only for the recorded reason, and it stays a listed prerequisite until a lane runs it. [Native test record](16-rebuild.md#native-test-record)
The lane runner also runs each invocation the shipping lane scripts gained after that record; the first is `WebPreviewRepresentableTests` alone in the browser lane, and its six tests stay in the not-executed set until the runner has it. [Lane definitions](../scripts/rebuild/lib/native-lanes.ts)
Each phase exit also runs `bun scripts/rebuild/64-shipping-commits.ts --check`, which fails while a product commit after the reference has no upgrade decision, or a decision leaves an upgrade surface its commit touches without a named row or an `unchanged` reason. [Shipping branch](16-rebuild.md#shipping-branch)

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
- [x] Set acceptance budgets before changing the engine.
  Record cold and warm builds, a one-file UI edit, an upstream bump, patch interventions, app and DMG sizes, launch, key latency, scrolling, memory and idle CPU.
  Add owned lines of non-product code and upstream commits triaged per bump.
  Count the zmx build, its toolchain and its upstream source pin inside every total.
  Define repeatable workloads, host load, run counts, ranges and tolerated regressions.
  Give each measured budget an owner and a numeric stop threshold.
  A waived budget has an owner and no numeric stop.
  Report bundled tools separately from the engine.
  The budget record is at stage `measured` with 51 rows: 47 measured, 4 waived and 0 pending (`bun scripts/rebuild/89-budget-record.ts --check`).
  The 10 build rows and the size rows are measured, each with an owner and a numeric stop threshold.
  The history rows are measured except `BUD-bump-zmx-upstream-commits`, which is waived.
  The 6 runtime rows have run.
  `BUD-launch-first-window`, `BUD-launch-open-to-window` and `BUD-memory-after-workload` are measured.
  `BUD-key-latency-send-key`, `BUD-scroll-throughput` and `BUD-idle-cpu` are waived, because each range is wider than its tolerated regression, and none of the three has a stop threshold.
  `BUD-bump-zmx-upstream-commits` is `waived`: history holds one zmx pin bump, and the operator set no numeric limit.
  There is no observation window.
  Update everyone when the release is ready.
  The previous artifact stays available so a bad release can be replaced.
  Details are in [Acceptance budgets](16-rebuild.md#acceptance-budgets).
- [ ] **Phase exit.** Reconcile every source and feature with a matrix row.
  Mark baseline defects and manual prerequisites explicitly.
  The reconciliation, defect and prerequisite records are in [Phase 1 exit records](16-rebuild.md#phase-1-exit-records).
  Build one throwaway pane on the released XCFramework in a scratch Swift package, within a fixed time box, from the upstream Swift example and reference host.
  The reference host draws with a 2D library and does no text shaping, so it answers the wiring question only.
  Record the pane’s owned code, missing capabilities and budget results.
  Stop at the extracted host when a threshold fails, and record the decision here.
  The pane is built and recorded: it passes its 42 headless checks on `libghostty-vt` 1.0.2 with 1,101 owned lines, and 30 of its 47 capability rows work. [Pane record](16-rebuild.md#throwaway-pane)
  Compared with the 51 budgets, none of the pane's 9 measurements is comparable, because each uses another workload, method or unit (`bun scripts/rebuild/74-pane-budget-comparison.ts --check`).
  The comparison has 60 rows, all `not-comparable`, and no row is `pending-operator`.
  The stop decision is `undecided`: no pane measurement is comparable with a budget, so no threshold can pass or fail; the two partial effect rows, `PAN-effect-program-status` and `PAN-effect-render-hold`, are named by `CAP-app-lifecycle` and `CAP-renderer` (`bun scripts/rebuild/75-phase1-decision.ts --check`). [Decision record](16-rebuild.md#phase-1-exit-decision)
  The operator's decision to ship on the extracted host answers the threshold question, because the pane budgets served only the direct backend. [Phase 4 exit decision](16-rebuild.md#phase-4-exit-decision)
  Align [architecture](01-architecture.md) and [quality](09-quality.md) with verified findings, check public docs for contract changes, and run the declared gates. [Swift example](https://github.com/ghostty-org/ghostty/tree/main/example/swift-vt-xcframework)
  The owner docs agree with the Phase 1 records, and `tests/214-rebuild-phase1-decision.test.ts` pins each corrected fact to the tracked source that proves it. [Decision record](16-rebuild.md#phase-1-exit-decision)
  Remaining: the stop decision stays `undecided` because no pane measurement is comparable with a budget.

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
  Compare the header version with the version the linked library reports in the build audit, and fail on a difference.
  List every gate predicate that depends on a generated-tree path, and make each fail when that path is absent.
  The release, its signature, file digests, source and dependency tarballs, licenses, slice architectures and header version are verified and recorded, with negative controls in `tests/203`. [Official distribution](16-rebuild.md#official-distribution-and-generated-tree-predicates)
  The offline rebuild from the dependency tarball passes with the network denied.
  Every generated-tree predicate found by `11-gate-predicates.ts` has a `GTP` row, including paths relative to `yen-terminal/` and the mirror; a predicate whose path is absent never passes or skips silently.
  A `fails` or `fails-unless-opt-out` row fails at the predicate, or prints the `YEN_ALLOW_MISSING_VENDOR_TREE=1` opt-out.
  Each one, or the shared helper it calls, has run with its path gone (`47-path-gates.ts`, `tests/203`, `tests/255`), except the two that check the products of a budget build.
  A `guarded` row names the later check that fails instead, often a `GHOSTTY_REQUIRED_PATHS` entry; an `absence-required` row fails when a retired path is present; `records`, `skips-recorded`, `not-a-gate` and `not-tree` rows state why the predicate is not a pass.
  Two clean roots of the reference built one at a time from the declared inputs, with their own home, temp folder, Zig, Xcode and Swift package caches, and only the five traced host tools on `PATH`; each tool named its folders inside the root, and neither wrote a file holding its path to the operator's caches or the checkouts.
  Each root's audit found no absolute checkout, home or other-root path, no symlink out of the root, no path argument or Zig input outside its allowed folders, no undeclared link, Mach-O file, copied-binary UUID or resource, and no stale output; the `DLM` rows hold its dependency and link maps.
  The two bundles match in 266 of 270 files without signatures: the app and Dock tile executables embed their own root path in debug symbol entries, `Assets.car` holds its build time, and the App Intents metadata differs only in list order.
  The two zmx builds differ too, although neither holds its root's path (`CRB-difference.zmx`).
  `libghostty-vt` 1.0.2 rebuilds from the two signed tarballs with the network denied, with the official headers and public symbols, so `OFD-deps.offline-rebuild` passes; its bytes differ from the official slice and between rebuilds. [Clean-root builds](16-rebuild.md#clean-root-builds-and-maps)
  The candidate root builds the engine from the declared inputs and the tracked host from one fetched commit, with the same isolation; its engine library is admitted by its 278 members and 71,778 symbol lines, its section sizes differ from the declared library's in two debug sections only (`88 --check` fails on any other), and its code bytes are not compared; `86-candidate-root.ts` compares them at the next build.
  Its audit finds no checkout, home or reference-root path, symlink out of the root, outside search path or Zig input, undeclared link, Mach-O file or resource, stale output, or source the admission plan does not admit; four negative controls each fail for their stated reasons. [Candidate root](16-rebuild.md#candidate-root)
  The candidate bundle holds the same 1,710 paths as the checkout-built host bundle, the release's 484 and 1,226 engine themes: 1,683 are equal, and each of the 27 others has one shown cause (ad hoc signatures, signature records, each root's debug map, the catalog build time, App Intents list order and `YENCommit`).
  In clones of the guest baseline the candidate, signed with the release identity and not notarized, runs the home, repo, docked-sidebar, shell and reply probes to the end with no dialog and no crash record, with the release's terminal identity and variable names and all 27 replies equal to 1.313's with sessions off and on; each of the 15 differing facts of 198 has a shown cause. [Candidate parity](16-rebuild.md#candidate-parity)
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
  The baseline stays on Setup Assistant.
  YEN's first launch shows the Accessibility prompt, and the guest cannot capture its own screen without a grant.
  A run shows a window on the host screen, and the 8 GiB host idles at the warning memory-pressure level while the guest is logged in. [Guest evaluation](16-rebuild.md#disposable-macos-guest)
  Every harness run on a shared Mac goes through the run guards: a plan check refuses two backends writing one PTY, session socket or session folder, a provider log in the operator's home and a fixture config without `auto-update = off`; the target guard refuses any pid but the recorded copy; and the write and leftover guards compare the control fixture, the canaries, the record's fixed and temporary class paths and the operator roots and inspect processes and sockets after the run; `04-capture-runtime.ts` and `83-budget-runtime.ts` both run through them. [Run guards](16-rebuild.md#run-guards)
  `04-capture-runtime.ts` cannot launch without the guards' `before` or write its capture without a passing `after`.
  `83-budget-runtime.ts` has run the same guards against the verify copy, and the recorded run finished with `operator_changed=0` and `stranded=0`.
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
  The runtime budget run through `83-budget-runtime.ts` has used the guards against the verify copy.
  `15-run-guard.ts mutate` makes the same byte-write mistake inside a real run, so a later harness run can fail for the expected reason.
  On a built root, a stale Sparkle binary, the `libghostty-vt` header in place of the engine's, an undeclared resource, a symlink into the other root, a build setting naming the other root and a removed overlay source each fail the whole audit for the stated reason.
  A removed overlay source stays in the generated mirror and is still compiled by the next incremental build; only a clean root drops it. [Clean-root builds](16-rebuild.md#clean-root-builds-and-maps)
- [ ] **Phase exit.** Rebuild on a clean checkout from declared inputs, record dependency and link maps, and verify that only the intended app and fixtures changed.
  Repeat the Phase 1 runtime capture after the isolation proof, with persistent sessions off and on, and clear its provisional mark.
  Align [infrastructure](05-infrastructure.md) and [security](04-security.md), check public contracts, and run the declared gates.
  Guest runs back 9 of the 11 facts of the Phase 1 runtime capture with sessions off and on (`rebuild/guest/runtime-backing.json`, `bun scripts/rebuild/29-guest-reconcile.ts --check --forbid <ssh-user>,<host>`): launch, window, process tree, sockets, written state, and the pane shell's variable names and identity. [Reference runs](16-rebuild.md#reference-runs-in-the-guest)
  The release's pane shell has the capture's `TERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `COLORTERM` and bundle `TERMINFO`, and each name difference has a cause: the capture harness's `open --env` variables, the SSH session's variables `open` passes on, and zmx's variables with sessions on.
  The provisional mark stays.
  A disposable clone showed that `open -g` of the signed release app brings it to the front, and that launch does not back the verify-copy fact. [Reference runs](16-rebuild.md#reference-runs-in-the-guest)
  `_docs/05-infrastructure.md` and `_docs/04-security.md` cite the Phase 2 facts their readers need: the fail-closed signature check of the official artifact, the guest as the place an app under test launches, the guest password rule, and what a shared Mac does not isolate.
  No public contract changes: `58-host-exit.ts --check` fails when `README.md`, `CONTRIBUTING.md`, `public/llms.txt`, the homepage, the manual, the docs page or the legal page names the rebuild.
  The tracked host rebuilds in a clean root from declared inputs (`rebuild/build/candidate/root.json`), and its `CLM` maps match the reference `DLM` maps except the two executables' UUIDs, which follow each root's path, and the zmx packages the candidate does not fetch; the bundle has the 1,710 paths of the checkout-built host bundle, 1,683 of them equal, and each of the 27 others has one shown cause. [Candidate root](16-rebuild.md#candidate-root) · [Candidate parity](16-rebuild.md#candidate-parity)
  In the shared folders no file that a root wrote holds its path, and YEN's one Swift package is unchanged in the operator's package cache since before the candidate was built.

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
  Keep the pinned reference artifact independent.
  Evidence so far: `rebuild/rows/host-inherited.jsonl` pins 325 inherited files by upstream path, revision, blob and license, `rebuild/rows/host-admission.jsonl` orders 649 admitted files into 67 steps, and `35-inherited-bump.ts` fails a bump on any undisposed change ([16-rebuild.md](16-rebuild.md#upstream-tracking-for-the-tracked-host)).
  Evidence so far: `yen-app/YEN.xcodeproj` builds from tracked sources at every admission step (`rebuild/tracked/admission-builds.json`), and the full builds pass: Debug with 400 app and 10 plug-in Swift files, the test build with 401 app, 11 plug-in, 155 unit-test and 8 UI-test files, and ReleaseLocal with 401 app and 11 plug-in files (`rebuild/tracked/host-build.json`); `56-tracked-ledger.ts --check` fails on any unexplained difference from the reference build ([16-rebuild.md](16-rebuild.md#tracked-host)).
- [ ] Link the exact same arm64 engine as the reference.
  Preserve callback ordering, thread ownership, cancellation, resize, focus and teardown with multiple panes.
  `rebuild/adapter/contract.json` lists 12 thread and ordering invariants with the test that would catch each; `main-thread-calls` and `userdata-outlives-surface` are unverified until a run settles them ([the adapter section](16-rebuild.md#terminal-adapter-and-capability-assignment)).
  Evidence so far: the tracked host links the reference engine artifact in place, and `54-tracked-build.ts` refuses to build when any file of it differs from `yen-app/engine.json` by size or SHA-256 ([16-rebuild.md](16-rebuild.md#engine)).
  The engine artifact is rebuilt from the regenerated mirror with the release's zig line, and `yen-app/engine.json` and `rebuild/build/candidate/engine-structure.json` pin it (278 members, 71,778 symbol lines).
  It differs from the 1.313 engine only by two tracked patches: the embedded cursor-mods patch and the background-image-decode patch of `src/renderer/generic.zig`.
  A scratch build with both patches reversed has the 1.313 library's members and symbols and byte-equal sections outside the debug information.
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
  `47-path-gates.ts` lists 445 path-dependent predicates and runs 238 of them with their path present and removed; each of the 130 moving rows has a negative test (118 executed on its own lines with the input present and absent, 7 cited), or a recorded reason for 5 whose guard needs a signed or compiled bundle, and a moving row without one fails the run ([16-rebuild.md](16-rebuild.md#negative-tests-of-moving-gates)).
  `48-two-pipelines.ts` records that the reference pipeline ships until cutover, and all six input classes hold: it fails when a patch pipeline input or a patched copy changes without the other since the patch lock, and when the host project would stamp another version or build than `02-sync-versions.sh` writes ([16-rebuild.md](16-rebuild.md#two-pipelines)).
  Evidence for the host bundle: the tracked host's ReleaseLocal build produces all 484 bundle paths of the release from tracked sources, the vendored tools and the pinned engine artifact, with the reference's Resources phases and one script phase that runs the unchanged bundle driver through a view of declared inputs ([16-rebuild.md](16-rebuild.md#bundle)).
  `57-host-bundle.ts --check` compares it with the reference bundle path by path: 444 paths equal, 24 equal under a named rule (the dock tile plug-in by structure, not by bytes), and 1,242 recorded differences: the 1,226 engine themes and 16 paths whose source changed after the reference build; the app executable is one of them, and its cause names each string it gained; every `BND` row has one host mechanism, and the required-resources gate passes on the host bundle and fails on a copy without terminfo.
  `56-tracked-ledger.ts --check` reports no difference from the reference build, so its three exceptions are gone, and every `BRS` row records what the host does and its check (five stay release-only).
  A fresh and an incremental host build each drop a removed overlay source (`rebuild/tracked/drop-builds.json`).
- [ ] **Phase exit.** Make a visible menu edit and remove a Swift source in the tracked host.
  Demonstrate both changes in a running verify copy without applying app overlays or rebuilding the engine.
  Run every matrix row that does not depend on the VT backend against both builds on the same engine.
  Diff the two signed bundles: `Info.plist` keys, entitlements, designated requirement, linked libraries, resource paths and App Intents metadata.
  Removing one test file from the target, or one `Info.plist` key, must fail this exit.
  Count the admitted files against the matrix: every file in the host has a row, and no row marked retire has a file.
  Align architecture, build instructions and affected public docs, then run the declared gates.
  The current host-exit check proves 14 of 15 rows with no failing row; the matrix row stays open for its native, signed-app, human and hardware rows. [Phase 3 exit check](16-rebuild.md#phase-3-exit-check)
  The previous build records cover the menu edit, source removal and guest checks.
  Repeat the comparisons and native lanes against a candidate built from the current inputs.
  The architecture, build and quality docs cite the tracked host facts they rely on, no public surface names the rebuild, and `58 --check` fails when a citing sentence, a cited anchor or a named path is gone, when a cited anchor names more than one heading, or when one of them states that the tracked host ships (`tests/227`); the declared gates are the run at the tip of the branch that aligned them ([16-rebuild.md](16-rebuild.md#docs-and-gates)).

#### Phase 4 — Prove the direct VT backend

This phase makes YEN worse if YEN owns a renderer, font stack or configuration layer that falls behind Ghostty.
The counter is the stop rule: a host-owned capability ships only with an owner, a comparison against the reference and a met budget, and otherwise the migration stops at the extracted host.
The operator decided that this version ships on the extracted host with the pinned engine, and that the direct `libghostty-vt` backend waits. [Direct `libghostty-vt` backend](#direct-libghostty-vt-backend)
The exit rule gives the same result, `keep-extracted-host`, so the phase has no open box and holds no later phase. [Phase 4 exit decision](16-rebuild.md#phase-4-exit-decision)

- [x] Close the reply gaps of the direct pane.
  Set mode 2027 and the blinking-cursor mode when the pane creates its terminal, and pass the theme's foreground, background, cursor color and palette.
  Exit: after a new `96 --direct` run, `scripts/rebuild/96-app-replies.ts --check` reports `findings=0` ([App query replies](16-rebuild.md#app-query-replies)).
  Evidence: the pane sets mode 2027, the default cursor blink and the theme when it creates its terminal ([Start modes and theme](16-rebuild.md#start-modes-and-theme)); after a new `96 --direct` run with YEN's default theme, `96 --check` reports `equal=23 differences=4 findings=0`, and `scripts/rebuild/lib/app-replies-compare.ts` declares no finding cause.
- [x] Bind the direct pane app's build receipt to the sources it compiled.
  `78-direct-app.ts` records the digest of the staged `yen-vt` and `yen-direct` sources, and `78 --check` fails when the tree's differ.
  Exit: a change to a Swift source of either package fails `78 --check` until `78` runs again, and the new receipt fails `79 --check` until `79` runs again ([Direct pane app](16-rebuild.md#direct-pane-app)).
  Evidence: `rebuild/vt-direct/build.json` names the digest of each staged package copy, `78 --check` fails with one message per package whose tree digest differs (`tests/233`), and `79 --check` fails on a new receipt until `79` runs again, because the archive digests differ ([Direct pane app](16-rebuild.md#direct-pane-app)).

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
  Evidence: `39-guest-survival.ts` keeps one 1.313 session alive in a guest clone across 1.313 to the signed copy of the candidate and back, by handled quit and by `SIGKILL`, with the same daemon and shell PID and start, the same trap digest from the same PID and an unbroken counter (`SSV` rows, [Session survival in the guest](16-rebuild.md#session-survival-in-the-guest)).
  Ending the daemon before the relaunch fails that session's check by its daemon, shell, trap and counter facts (`sv-killed`).
  `99-guest-sessions.ts` runs the login shell, the inherited environment, the folder, the pane UUIDs, an explicit command, an intentional end, two windows with splits across a quit, damaged client records, a stale socket, an interrupted recovery and eleven sessions past the adoption limit, on 1.313, on the signed copy and on an upgrade; every fact holds for the candidate (`SCF` rows, [Session contracts and faults in the guest](16-rebuild.md#session-contracts-and-faults-in-the-guest)).
  Evidence: `13-guest-automation.ts` runs 1.313 and the signed candidate in guest clones, three times for the shell family (`GAU` rows, [Shells, AppleScript and cycles in the guest](16-rebuild.md#shells-applescript-and-cycles-in-the-guest)).
  In every record a pane attaches over loopback through the peer copy that `YEN_REMOTE_APP` names, keeps the same shell across five cuts, and each remote failure case ends with its stated exit status.
  Undo in time brings back the split, the tab and the window, and a late undo leaves the pane closed and ends its session.
  In 1.313 the late undo still answers true (`BDF-app.undo-answers-with-none-due`), and the undone window comes back as a tab (`BDF-app.undone-window-joins-tabs`).
  The candidate has both fixes: the late, repeated and idle undo answer false, and the undone window comes back as a window of its own with its name.
  Password detection, mixed tabs, host discovery in the running app and a second Mac need a person.
- [ ] **Native workspace.** Reconcile the full desktop catalog with the matrix, including Quick Terminal, splits, tabs, fullscreen and multi-display restore, focus, layouts, palettes, sidebar, settings migrations, shortcuts, themes, wallpaper, borders, tokens, scratchpad, Git and review panels.
  Exercise keyboard and accessibility navigation, reduced motion, notifications, screenshots, browser isolation and file previews.
  Run dictation through permission grant, denial, Secure Input and fallback in the documented live matrix. [Desktop features](13-desktop-features.md) · [File browser](14-file-browser.md) · [Design system](02-design-system.md)
- [ ] **Shell, CLI and automation.** Test installed bundle paths, bash and zsh integration, external shell initialization, prompts, PATH, terminfo, clipboard, CLI exit codes and output, IDE commands, helper launches, AppleScript event codes and Shortcuts grants.
  Verify allowed, denied and disabled actions.
  Compare older user config, themes, keybindings, preferences and saved state, including malformed input and interrupted writes. [Command contracts](12-commands.md)
  Evidence: `98-guest-cli.ts` gives 1.313 and the signed copy of the candidate the same 52 commands, 22 config fixtures and 23 launches in a guest clone, once in each order, and finds no crash and the same exit status and output for every command and fixture, except for the themes that the candidate adds on purpose (`GCL` rows, [Config and CLI parity in the guest](16-rebuild.md#config-and-cli-parity-in-the-guest)).
  The fixtures cover older config keys, the older file name, themes, keybindings, malformed bytes, a cut line, a leftover temporary file and older preference keys.
  The bundled terminfo and scripting definition are byte-identical in both bundles, and the shell integration differs only in the two files that name the detect file.
  Evidence: in every `13` record of both apps, bash with the bundled integration and with `yen init bash`, zsh with `yen init zsh` and the default zsh get their wrappers, terminfo and tools and report their folder (`GAU`).
  The `yen ide` trust gate and environment load in a project, `yen pane cwd --dry-run` inside and outside a pane, every AppleScript event code and the allowed, blocked and unlisted actions give the stated results in both apps.
  The event script with `macos-applescript = false` is refused, and saved window state comes back as saved after a quit and a relaunch.
  With `macos-applescript = false` 1.313 also refuses macOS's quit request, so the run ends it by `SIGKILL` (`BDF-app.quit-request-without-applescript`); the candidate has the fix and quits.
  Both apps bring back the window of the pane that sent the AppleScript and the quit with its first tab selected.
  Automatic bash integration, `send key` and mouse events that take effect, Shortcuts grants, the clipboard and malformed saved window state need a person.
- [ ] **Privacy and reliability.** Exercise offline launch, SSH host-key refusal, clipboard authorization, private temporary files and session permissions.
  Verify the documented network activity for each opt-in feature, no terminal-content telemetry, and no new listeners or relays.
  Run repeated open, close, sleep, wake, resize, reconnect and app-restart cycles under load.
  Check for lost input, leaks, hangs, crashes and stranded processes.
  Evidence: `12-guest-privacy.ts` runs the offline launch, the host-key cases, the file snapshot and 20 restarts under load on 1.313 and the signed copy, once in each order (`GPV` rows, [Privacy and reliability in the guest](16-rebuild.md#privacy-and-reliability-in-the-guest)).
  Both apps give the same host-key results, add no crash record and expose no snapshot file to another user.
  The launch samples record no listener and no remote end.
  The only differences are the detect-file name and a detect file left after a restart.
  Evidence: in every `13` shell record both apps open and end 20 panes under load, take each of 12 resize requests and reattach the remote pane after each cut (`GAU`).
  The renewed shell records cover three candidate runs and one 1.313 run.
  All four recorded `restarts.kept` as `every one`.
  In both apps 2,000 lines sent through `input text` arrive all and in order while another pane prints.
  The first candidate run and the first 1.313 run counted six terminals for five logins and sockets before the cycles.
  After the cycles the third candidate run never settled, and the first 1.313 run again counted six terminals.
  The second candidate run met all 49 checks.
  The sixth terminal in each count is a closed pane's terminal that the app alone holds: the remote case's pane before the cycles, and in 1.313 the pane opened after them; a shell run opens no control pane.
  Both apps hold a closed pane's terminal for 23 s to more than 74 s, and the third candidate run let it go during the last four looks of the count, so `never settled` comes from the count window and not from the app.
  In 24 runs of both apps and both builds the quit after the cycles timed out exactly when the app still held the remote case's terminal at the first look before the cycles, three of them runs that let it go long before the quit.
  `BDF-app.kept-latest-pane` claims that first look: the quit after the cycles times out exactly when the app holds more terminals than panes at the first look before the cycles, and `72-baseline-defects.ts --check` reports no finding.
  A closed pane's terminal that the app alone holds and nothing uses stands in the counts before and after the cycles (`judgedValues` in `scripts/rebuild/lib/guest-auto-check.ts`), the cause `release-kept-after-cycles` is retired, and `kept-latest-pane` names only the quit timeout.
  What the app does during the 30 s quit wait is not recorded; the `au-quit-wait` runs in [guest acceptance](#resume-guest-acceptance) sample the app and list its windows during the wait.
  The memory graphs of one `au-holders` run of each app show the kept pane's view still as its window's first responder, and after one more pane as `TerminalController.focusedSurface`; which reference keeps it alive stays open ([Who keeps a closed pane](16-rebuild.md#who-keeps-a-closed-pane)).
  Sleep and wake, typed input and the clipboard need a person, memory leaks need an unhardened build, and the opt-in features at run time stay open.
- [ ] **Lost session at a restart.** Find why a kept session ends when the app starts again after a `SIGKILL` end.
  The earlier candidate lost one session in `au-shell-candidate-2`.
  The renewed run kept every session.
  The earlier judged records lost 1 session in 18 candidate restarts and 0 in 18 restarts of 1.313.
  Diagnostic runs with zmx logs alone lost 0 in 48.
  A poller alone lost 0 in 12.
  With both an exit hook and a poller, the candidate lost 0 in 72 restarts and 1.313 lost 2 in 72.
  One loss on 1.313 is a wedged pane shell, and a local repro of the harness fragment with no app proves its mechanism: a look that lands while the alarm tick's `print` holds a stdio lock runs a command substitution inside the signal handler, and the forked child waits for ever on the copied lock.
  The other losses, the judged candidate loss among them, are shells that exited with no exit-hook line and no zsh crash report; that mode has no mechanism, and every loss followed a `SIGKILL` end.
  The exit mode did not appear again in 84 later restarts, which also read the crash reporter's log for zsh at each restart and found no line.
  The re-armed runs made the app keep a terminal at 13 of 24 re-arms, but the quit after a re-arm timed out at 2 of those and at 2 of the 11 that kept nothing, so a re-arm does not reproduce the timed-out quit that came before the judged loss.
  The `au-restarts`, `au-rearm` and `au-nohook` runs of `13-guest-automation.ts` repeat the restarts with the session logs, an exit hook and a process poller, and they are no part of the judged set. [Shells, AppleScript and cycles in the guest](16-rebuild.md#shells-applescript-and-cycles-in-the-guest)
  Exit: the exit mode is reproduced with a mechanism, or the signal-safe harness with a control pane shows no loss over a stated number of restarts on both apps.
- [ ] **Open variances of the guest runs.** Each cause below states only what was seen, and its reason is not known.
  Find why a launch that kept a pane can open its next pane late: the first cycle pane opened more than 10 s late in 9 of 15 runs that kept a pane and in none of 11 that kept nothing, but not in every launch that kept one, so `BDF-app.kept-latest-pane` claims only the kept terminal and the quit timeout.
  Find why the app holds a closed pane's terminal for 23 s in one count and more than 74 s in another, in both apps; the rule for closed panes' terminals lets each stand without a reason.
  Find why 1.313's command home in `cli-reverse` kept the crash reporter's session file after its last command while the other three command homes kept only the lock (`crash-reporter-run-left`).
  The `release-zsh-left-at-kill` cause and its known-break entry are retired, because the renewed privacy records show no process left after any of 80 cycles; `tests/242` fails if either comes back.
  Exit: each variance has a reason from a run that shows it, or its cause is removed because a renewed record no longer shows it.
- [ ] **Open upgrade surfaces.** Each item below is an upgrade or downgrade outcome that no `UPG` row measures yet.
  Measure the Dock tile record after a downgrade: the candidate writes `CustomYENIcon2` each time it applies an icon, and 1.313 reads it in its Dock tile plug-in but never writes it, so a custom icon set under the candidate is expected to stay on the Dock tile after a reinstall of 1.313 and an icon change there.
  That scenario is derived from the code only: the guest runs wrote the record only with `macos-icon = official`, so no run has had a custom icon cross a downgrade.
  Run each accepted fix once in a built candidate: `BDF-app.split-opacity-line-dropped` and `BDF-app.icon-cache-key-removed` rest on the source and a unit test that no record shows run, so `UPG-floor.config.split-opacity-drop` and `UPG-floor.pref.custom-icon-v1` carry no measured candidate outcome.
  State and measure that a release build honors `YEN_CONFIG_PATH` for the engine: 1.313 passes it to the engine only in a Debug build and the candidate passes it in every build, and the candidate's one behavior in every build is kept, a call made under the operator's delegation.
  Prove the call from a kept 1.313 shell to the candidate's CLI: after the upgrade its next prompt runs the candidate's `yen ide detect --cached --format env`, whose arguments and output are unchanged since the reference, but `sv-upgrade` records the kept shell's counter and trap reply and no prompt.
  The surface map now names, in each `UPS` row's `runs`, the CLI files that the row's readers and writers run, derived from the CLI's own source and dispatch lines (`tests/285-upgrade-surface-reach.test.ts`); six decided commits gained decisions for the files it added, and `UPG-home.ide-records` and `UPG-home.agents` are now named by a commit and still carry no measured outcome.
  Exit: each outcome has a `UPG` row with a measured result or an operator decision.
<a id="resume-guest-acceptance"></a>

- [ ] **Finish guest acceptance for the signed candidate.** Keep the completed runs and resume at the first missing record.
  The source holds the changes: `debug_state_set_pid` is gone, the bundled CLI and the engine name a copy's folder from the running bundle's identifier (a plain identifier, else `com.yenchat.yen`), a CLI split names its pane and uses the key window when the app cannot find that pane, and `yen web` targets the executable its own bundle names and sends nothing when the bundle cannot name one.
  `yen reload` and `yen config reset` signal each of this user's app processes whose executable is the one the CLI's own bundle names, skip a CLI action of that executable (a first argument that starts with `+`), which `yen web` does not count as the app running either, and send nothing when the bundle cannot name its executable (`yen_executable_pids` in `yen-cli/lib/common.sh`, `tests/282`).
  The engine library, zmx, the host records, the clean-root candidate and its Developer ID signed copy exist for that source, and the signed-copy, offline matrix, host-exit and three candidate capture records hold; the Browser suites and the engine's Zig tests pass with the new tests.
  In built copies `+edit-config`, `+list-themes`, `yen update` and `yen config reset` use the folder of the copy's own identifier, and outside YEN `yen reload` refuses before it looks for any process; no run has shown `yen reload` inside a copy's pane, because the capture probe runs it only outside YEN.
  Observe the CLI split and renew the reference capture on a 1.313 verify copy where no other YEN runs, because its CLI names no target.
  The guest chain stopped at `au-shell-release-2`.
  Its marker log confirms `pv-ssh-stop` completed, then SSH timed out during `au-cycles` before the runner wrote a new record.
  Restore SSH access to the guest host and check its instance inventory before retrying that run.
  Run `au-quit-wait-release` and `au-quit-wait-candidate` four times each before any other guest run, because `BDF-app.kept-latest-pane` has the action `fix` and a product change voids every guest record ([What the app does during the quit wait](16-rebuild.md#what-the-app-does-during-the-quit-wait)).
  Give that defect a cause only from a pattern that every held run shows and no run without a hold shows; the operator then decides whether the fix lands before the remaining runs or after the release.
  Finish 1.313 shell runs 2 and 3, both script runs and the four control-pane restart runs (24 planned restarts per app).
  Then run survival, CLI and sessions on the same signed copy and regenerate the dependent rows.
  The automation check reports 6 findings, all from the four records that are not renewed yet (`au-shell-release-2`, `au-shell-release-3` and both script records).
  Survival, CLI and sessions still reject older records, and the guest reconciliation record is stale.
  Rerun the record checks and the declared gates before closing Phase 5.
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
  Verify approved dependency identifiers against the existing artifact fingerprint policy while retaining checks for user-facing branding, paths and secret values.
  Keep engine attribution and the upstream MIT notices intact.
  Evidence: the ad hoc candidate passes every release gate that can read it, and 35 single changes to it or its inputs each fail for exactly their own reason (`CGT`). [Candidate gates](16-rebuild.md#candidate-gates)
  Entitlements, nested signatures, the hardened runtime and notarization need a signed build, and four changes that no gate sees are recorded as gaps.
  `09-signed-candidate.ts --rehearse` runs the release's signing phase on the stripped candidate with no certificate: 18 code items signed from the inside out, entitlements and hardened runtime equal to 1.313's, every other file byte-equal, and a valid signature on an HFS+ image and after a copy from it. [Signed copy](16-rebuild.md#signed-copy)
  The copy that the release identity signs is for the guest runs only: it has no secure timestamp and no ticket, so it is not the release candidate.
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
  Do not hold the `TerminalRestorableState` and `QuickTerminalRestorableState` versions for a waiting period.
  An older app rejects a newer version, so a bad release is replaced by shipping the previous artifact again.
  Evidence: an in-place replacement of 1.313 by the signed copy of the candidate and back keeps a live session, and 1.313 reattaches after the candidate wrote its owner record, zmx copy and preferences (`sv-upgrade`, `sv-upgrade-kill`).
  The signed copy restores 1.313's saved window state and holds a client at the second one-second poll, as 1.313 does. [Session survival](16-rebuild.md#session-survival-in-the-guest)
- [ ] Make the release decision from the complete matrix, comparable performance results, a successful dependency bump and a rehearsed recovery.
  The operator will make that decision when the remaining matrix and gates pass.
  No release is cut before then, and there is no observation window.
  The operator starts the release by typing `/update-yen`, and that run is the first of the updated skill.
  Treat it as a test: stop on a skipped step, an empty receipt or a warning with no explanation, and confirm it asked every open baseline decision.
  Follow the existing desktop release process for signing, notarization, DMG, appcast and download checks.
  Keep the previous signed artifact and compatible session clients available.
  Archive the reference build inputs and rebuild the rollback once with no network.
  For Sparkle recovery, rehearse shipping the last known-good code with a higher build number through the staging feed.
  Halt rollout on data loss, failed reattach, permission drift or a missed acceptance budget.
  Name the recovery owner and verify the restored app and state.
  Use voluntary support reports and local diagnostics.
  Add no desktop telemetry.
  Evidence: an archive outside the repository holds the signed 1.313 DMG, the vendored zmx and the build inputs, each accepted by its pin; it only names Xcode, its SDK and the host tools. [Rollback archive](16-rebuild.md#rollback-archive)
  1.313 and zmx build once from that archive with the network denied, and each byte that differs between the rebuilt and the released executables has a decoded cause.
  The rebuilt app has an ad hoc signature and is not launched, and the archive has one copy on one Mac.
- [ ] Retire the old app-generation pipeline when the release is ready, after recovery is rehearsed.
  Inventory remaining consumers before removing each overlay, brand rewrite, private header, toolchain workaround or gate.
  Delete every item whose row says retire, then search the tree for each retired identifier; a hit fails the phase.
  The engine still builds from the generated mirror, so first correct `INV-overlay-pipeline` and `INV-branding-steps`, which say retire, to keep the overlay, patch and brand-rewrite steps that the engine or zmx reads.
  Update the project’s source-editing rule when the tracked host becomes authoritative.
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
It applies to the architecture that shipped, the extracted host.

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
  Remove or rewrite every statement about a retired input: each overlay phase, brand rewrite, patch, vendor step and toolchain rule that only the old app build read, and each rule-enforcement row whose guard is gone.
  Keep the statements about the generated mirror and the steps that the engine or zmx still reads.
  Search every tracked file for each retired path, script name, environment variable and identifier, and require zero references.
  Review Claude project memory for entries about the retired pipeline.
- [ ] **Release notes.** Name the user-visible fixes of the rebuilt app in the release entry in `lib/release-notes/release-notes-copy.ts`, then run `bun scripts/gen-release-notes.ts`.
  A late, repeated or idle undo answers false, an undone window comes back as a window of its own with its name, and the app quits on macOS's quit request when `macos-applescript = false`.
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
- [x] Retire the undo-timeout patch.
  Its marker matched text the unpatched `Ghostty.Config.swift` already held, so it never applied (`BDF-release.vacuous-patch-marker`), and `undo-timeout` is a non-optional `Duration` in the engine, so the Swift bridge always reads a value.
  `patch-file.py` now fails a marker that matches while the old block is unpatched, branding check 37c fails when the engine makes the setting optional, and zmx is vendored again from the regenerated mirror. [Source patches](04-security.md#source-patches-apply-overlayssh-anchors) · [zmx build recipe](../scripts/48-vendor-zmx.sh)
- [ ] Remove the build paths from the shipped executables.
  The app executable of the published 1.313 holds 1,067 home folder paths in its debug map and the Dock tile plug-in holds 17.
  The signing phase archives the dSYMs and strips both files before the first signature, and `13-scan-artifact-fingerprints.sh` reads the symbol tables of YEN's own executables before anything is uploaded.
  The scan refuses the published 1.313 and the candidate as built, and passes a stripped copy of each.
  The next signed release must show the three `RAN|` lines of the step before its first signature, the archive folder of its app's UUID, and a pass of `05-detect-failures.sh` on the signed app and the DMG. [Signing and notarization](05-infrastructure.md#signing-and-notarization) · [Candidate gates](16-rebuild.md#candidate-gates)
- [ ] Make the zmx recipe's string gates read the whole binary.
  `zmx_strings_count` in `scripts/48-vendor-zmx.sh` runs `strings -a <file>`, which reads the sections of a Mach-O file and not its symbol table, so a build path in the symbol table passes the path gate and the engine-name gate.
  Measured on an unstripped app executable: 0 path strings by that form and 1,071 with `strings -a - < file`; the vendored zmx holds none in either form, and the release scan reads the symbol tables.
  Change it with the next zmx vendor run, because the recipe is a build input and a change renews the binary; the test runs the gate on a binary whose only path is in its symbol table.
- [ ] Close the two other gaps the candidate gates record: the upstream name in a text file other than the bundled shell CLI, and a changed byte in a Sparkle executable, which no gate pins. [Candidate gates](16-rebuild.md#candidate-gates)
  `13-scan-artifact-fingerprints.sh` reads every file of the app and refuses the name outside the exact texts of `scripts/release/text-allowances.json`; 14 files have an entry.
  `12-verify-vendor-audit.sh --app` compares both slices of Sparkle's five executables with pins that `scripts/gen-sparkle-pins.ts` derives from the resolved Swift package.
  `08` runs `name-in-text` and `changed-sparkle` as controls, each gate refuses its change for its own reason, and the unchanged candidate passes.
  The pins also match the signed 1.313; the text scan refuses 1.313 for a notice and an IDE file that differ from the current sources.
  The next signed release must show `text_files=` and `sparkle_files=5 sparkle_slices=10` in the receipts of both scripts. [Upstream name in text files](04-security.md#upstream-name-in-text-files) · [Sparkle executable pins](04-security.md#sparkle-executable-pins)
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

- [x] Make the two shell tests that fail under host load deterministic.
  `tests/259-shell-integration-contracts.test.ts` "a second hang-up while detect files are removed" and `tests/75-ide-s2-controls.test.ts` "zsh shell detect clears stale PID temp files" each failed in some parallel runs, and the first also failed alone.
  259 was a test fault: its stand-in for login ended at the first hang-up, and that end hung up bash before the exit hook ignored it, which is the residual of `BDF-app.detect-file-left-at-hang-up`.
  The stand-in now outlives the first hang-up, and the test sends the second one after the hook has removed the first file, to every process group of the session, because the hook removes the files in a job of its own.
  75 was a product race: the prompt found the result file empty, the detect then wrote it and ended, and the prompt removed the full file.
  Both shells now check that the detect has ended before they read the file, and the stale-file test waits until the shell has used the file instead of polling 200 times.
  Evidence: with 8 copies of one test at a time, 5 rounds, 259 failed 19 of 40 runs, 75 zsh 7 of 40 and 75 bash 2 of 40 before, and all 120 passed after; with 16 copies beside 18 busy loops, all 96 runs of 259 and 75 zsh passed.
  The new test "applies a result that lands while the prompt checks the detect" forces that order in zsh and bash and fails on the old source, and 259 fails when bash, or zsh in both of its hooks, stops ignoring the hang-up. [Defect row](../rebuild/rows/baseline-defects.jsonl) · [Shell integration](12-commands.md)

- [ ] Make the guest pane shell's instrumentation signal-safe.
  The three pane fragments (sessions, survival, privacy) only count in a trap: the work runs from the line editor, woken through a FIFO the shell holds itself (`scripts/rebuild/lib/guest-pane-wake.ts`) and by a once-a-second `sched` beat, and each restart run opens one control pane whose shell sets no traps.
  In plain zsh with no app the new fragments answered 67,602 sessions looks and 58,931 survival looks with no wedge, no late answer and no duplicate, and they answer during a burst of signals (`tests/281`).
  A loss in the control pane points at the app or the daemon, and a loss only in trapped panes points at the harness.
  Exit: both apps complete the control-pane restart runs in [guest acceptance](#resume-guest-acceptance), and the renewed guest records pass their checks.

- [x] Make the offline matrix refuse a run that host load voids.
  `100-offline-matrix.ts --run` samples the 1 minute load average at its start, every 30 seconds and at its end, records the start, peak and end, and writes no record when a sample is above 60 or cannot be read; `--check` refuses a record that states no load or a peak above the limit (`tests/283-offline-matrix-host-load.test.ts`). [Offline matrix](16-rebuild.md)

- [x] Make `tests/262-cli-app-boundary.test.ts` independent of the host's processes.
  1.313's `yen web` asks `pgrep -x YEN` whether YEN runs, and the case "the notification names" stubbed only `ps`, so the first matrix run under the load gate failed it on the 1.313 side on a host with no YEN process.
  The case now stubs `pgrep`, it passes on both trees with a host `pgrep` that answers either way, no other matrix test reaches an unstubbed host-wide process lookup, and the next matrix run recorded no finding at a peak load of 7.69.

- [ ] Find why two tests failed once on the candidate side of an offline-matrix run.
  "IDE benchmark harness > benchmark run writes a fixture-backed baseline across all suites" (`tests/100`) and "yen sessions attach --host: statuses and backoff > an unset cap is 30 seconds and a lower cap holds" (`tests/177`) each failed once, and passed alone, in a rerun of the same 66 files and in every later matrix run.
  The `tests/100` case runs under a 120 second limit; the `tests/177` case ran under Bun's 5 second default, because no limit reached it, and takes 3.1 seconds on an idle host.
  The failure text was lost, because the run wrote one report for all sides; each side now keeps its own report.
  `tests/fixtures/sessions-remote-harness.ts` now sets a 60 second default for every file that imports it, above its own 15 second limit per CLI call (`tests/170-cli-test-limits.test.ts`).
  A first stress batch of 50 copies each at a 1 minute load of 77 to 104 failed 21 copies of `tests/100`, where the search suite took 5124 to 5176 ms against the case's 5000 ms limit, and 7 copies of `tests/177`, whose workers were killed by SIGKILL in the signal cases.
  Exit: a failing run names the cause and it is fixed, or 500 parallel copies under load pass.

- [ ] Find why `yen ide lsp trust` returned no output once in a parallel run.
  `tests/267-ide-server-contracts.test.ts` failed once in the offline matrix: the spawn in its setup gave no output and no error text, and it did not recur in 104 later copies.
  The fixture now reports the exit status, the signal and the spawn error (`tests/275-live-fixture-failure-text.test.ts`), so a repeat names its cause.
  The other failure of that test, the fixed 8 second limit for a server's answer to `initialize`, is closed: `YEN_IDE_LSP_INIT_TIMEOUT` sets the limit, the default stays 8, and the test sets 100. [Commands](12-commands.md)
  Its hooks are not the cause: `createIdeTemp()` sets a 30 second default above them, and a hook takes the default in force when it registers (`tests/170-cli-test-limits.test.ts`).
  The same stress batch failed 38 of 50 copies in "fails the start when the server does not answer within YEN_IDE_LSP_INIT_TIMEOUT": the case removes the hold after 3 seconds, so a start that has not reached its 1 second wait by then gets its answer and exits 0.
  Exit: the cause is named from a failing run and fixed, or 500 parallel copies under load pass.

### Shell integration

- [x] Stop the first prompt from opening the Command Line Tools install dialog on a Mac without them.
  In YEN 1.313 the first-prompt `yen ide detect` ran the `/usr/bin/python3` shim for the workspace identity and the descendant project scan.
  The detect now builds the identity with shell builtins and lists folders with `/usr/bin/find`, which is not a shim.
  `tests/215-ide-detect-no-developer-tools.test.ts` fails when the detect, the opt-in history and env hooks or the zsh and bash first prompt start a developer-tool shim. [Guest probes](16-rebuild.md#reference-runs-in-the-guest) · [Defect row](../rebuild/rows/baseline-defects.jsonl)
- [x] Stop the docked tab sidebar and the split labels from opening the Command Line Tools install dialog on a Mac without them.
  In YEN 1.313 the docked tab sidebar runs the `/usr/bin/git` shim for each pane's folder every 15 seconds, and the guest opened the dialog within about 6 seconds ([probe record](../rebuild/guest/probes/gs-app-repo-sidebar.json)); worktree naming in the split labels reaches the same client.
  `GitDrawerShellClient.run` now checks `DeveloperToolAvailability.gitIsInstalled` first, and `tests/221-app-developer-tool-shims.test.ts` fails when an automatic shim start skips the check; the tracked host build of `main` with the check opened no dialog in the guest with the docked sidebar or without it, while 1.313 opened it in the same sitting ([probe record](../rebuild/guest/probes/sg-built-repo-sidebar.json)).
  The split labels start git only through the same `GitDrawerShellClient.run`, so the same check covers them; no guest probe opens a split, so that path ran in no app. [Guest probes](16-rebuild.md#reference-runs-in-the-guest) · [Defect row](../rebuild/rows/baseline-defects.jsonl)

The next four items changed a host input, and the signed candidate that the guest runs installed is built from a commit that holds all four.

- [x] Ignore the hang-up while the exit hook removes the first prompt's detect file, in zsh and bash.
  A second hang-up can end zsh before the hook is done, in 1.313 and in the candidate, and the file stays in the user's temporary folder with mode 0600 (`BDF-app.detect-file-left-at-hang-up`).
  Measure bash first, because only zsh was measured.
  Write the failing test first, with a session leader between the terminal and the shell, as `login` is; a shell that leads its own session does not show the defect.
  Files lost before the hook starts remain: with the hang-up ignored in the hook, zsh still lost 10 of 600 for each app. [Privacy runs](16-rebuild.md#privacy-and-reliability-in-the-guest) · [Defect row](../rebuild/rows/baseline-defects.jsonl)
  Evidence: the source has the fix for both shells, and `tests/254-detect-file-hang-up.test.ts` sends the hang-up at fixed points of the exit and checks the user's hang-up trap, exit hooks and exit status.
  bash had the defect at almost every close, because bash-preexec ran the preexec functions before the exit hook.
  Of 1,600 interleaved ends for each version, zsh left 70 files with 1.313, 60 with the candidate and none with the fix, and bash left 1,575, 1,578 and 74.
  The 74 remain when the hang-up comes before the bash hook ignores it, and the signed candidate holds the fix.
  With the detect fix of the next item as well, bash left the file in 42 of 800 interleaved ends and in 37 of 800 without it, so about 5% of bash closes remain. [Privacy runs](16-rebuild.md#privacy-and-reliability-in-the-guest)
- [x] End a detect that still runs when its shell exits or changes the folder, in zsh and bash.
  The hook signals the background subshell and not the CLI it started, so the CLI lives on, in 1.313 and in the candidate (`BDF-app.detect-left-at-exit`).
  Exit: the two tests marked as failing in `tests/259-shell-integration-contracts.test.ts` pass without the marker. [Defect row](../rebuild/rows/baseline-defects.jsonl)
  Evidence: `/usr/bin/perl` makes the detect lead a process group of its own and then becomes the CLI, so the exit hooks and a newer detect signal that group, and the CLI ends with every program it started, in zsh and bash.
  A hook signals only a child of its own shell, so a process that got the PID of an ended detect gets no signal.
  The two tests pass without the marker, beside a test of a change of folder and a test that the user's traps, exit hooks and exit status stay.
  `tests/267-detect-ends-with-shell.test.ts` checks the exit, a hang-up, a newer detect, a reused PID, and that the user's jobs and job control stay; it fails when the hook signals the PID alone or skips the parent check.
  The signed candidate holds the fix, and its tests run on both builds. [Offline rows](16-rebuild.md#offline-rows-on-both-builds)
- [x] Correct three answers of `yen ide` that are wrong in 1.313 and in the candidate.
  `lint run --changed` fails when the linter reads none of the changed files (`BDF-app.changed-files-no-match`), `test status` and `verify` break without python3 and do not name it (`BDF-app.ide-needs-python3`), and `debug status` calls a running debugger stale (`BDF-app.debug-start-reads-stale`).
  Exit: the three tests marked as failing in `tests/265-ide-project-contracts.test.ts` pass without the marker. [Defect rows](../rebuild/rows/baseline-defects.jsonl)
  Evidence: the three tests pass without the marker, beside tests that `verify` records the skipped pytest step, that a watch interval needs no python3, and that `debug stop` ends a debugger in the foreground.
  The other `yen ide` commands still use python3 for their own work, and the signed candidate holds the fix. [Offline rows](16-rebuild.md#offline-rows-on-both-builds)
- [x] Correct the comment in `third-party-notices.sh` that says the fingerprint gate does not read text resources.
  The gate now reads every text file of the app, and `text-allowances.json` names the text it allows. [Notice checks](../scripts/lib/third-party-notices.sh) · [Allowed text](../scripts/release/text-allowances.json)
  Evidence: the comment in the source says so.

### Ghostty feature baseline decisions

Each line is a gap from the Phase 1 comparison of YEN 1.313 with pristine Ghostty; `/update-yen` asks the operator to adopt or opt out of an open one, and the opt-outs are in the baseline table. [Feature baseline](04-security.md#ghostty-feature-baseline) · [Comparison rows](../rebuild/rows/ghostty-baseline.jsonl)
The five ports are in the candidate, and tests cover each one without a window; a line stays open until a person has seen or heard its feature in a running app.
`tests/192-rebuild-ghostty-baseline.test.ts` requires one line for each row whose decision is `open` or `adopt`, so record an answer in the row in the same change ([Rebuild data](16-rebuild.md#ghostty-feature-baseline)).

- [ ] Built-in themes: YEN bundles 20 of Ghostty's 1,243, so `theme = <name>` fails for the rest. Decision: adopt. `GFB-theme.*`
- [ ] Bell sound: `bell-features = audio`, `bell-audio-path` and `bell-audio-volume` do nothing. Decision: adopt. `GFB-config-value.bell-features-audio.04eb21c0` `GFB-config-value.bell-audio-path-read-by-the-app.df27a0a8` `GFB-config-value.bell-audio-volume-read-by-the-app.ca393f44`
- [ ] System bell: `bell-features = system` plays no alert sound. Decision: adopt. `GFB-config-value.bell-features-system.4a0c158c`
- [ ] Make the app the default terminal: the menu item is missing. Decision: adopt. `GFB-menu.app-Make-app-the-Default-Terminal.0f8c0d2a`
- [ ] Secure Keyboard Entry: YEN labels it Encrypted Keyboard Entry; adopt the macOS name. Decision: adopt. `GFB-menu.app-Secure-Keyboard-Entry.3b957740`

---
## WATCH

- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
- Check each new `libghostty-vt` release for the conditions that reopen the direct backend: the reflow fix, or a renderer, font or configuration library with a stability promise. [Direct `libghostty-vt` backend](#direct-libghostty-vt-backend)

---
## POSSIBLE LATER

A change here is not active work, has no checkbox and holds no phase of the rebuild.
The operator moves it to ACTIVE or removes it.

### Direct `libghostty-vt` backend

This version ships on the extracted host: the tracked app on the pinned engine.
A direct backend links the released `libghostty-vt` C API instead.
That API provides terminal state, render state, input encoding, selection, search and snapshots.
It has no PTY, window, renderer, font shaping, configuration file or keybinding layer, so the host owns those. [Public API](https://lib.ghostty.org/vt/index.html) · [Stability promise](https://lib.ghostty.org/vt/stability.html) · [Upstream reference host](https://github.com/ghostty-org/ghostling)

What is proven:

- **The pane.** `yen-vt/` runs a real `zsh` on a real PTY through the verified pinned release and draws it offscreen; `rebuild/vt-pane/report.json` records three runs with strict libdispatch and one thread-sanitizer run in which every declared test passed, and the negative control of each. [Direct VT pane](16-rebuild.md#direct-vt-pane)
- **Its wiring.** `rebuild/rows/vt-pane-wiring.jsonl` proves three of the four pane sentences and fourteen of the seventeen wiring sentences below, and `rebuild/rows/vt-effect-decisions.jsonl` decides all 19 effects. [Direct VT pane](16-rebuild.md#direct-vt-pane)
- **The direct app.** `rebuild/vt-direct/build.json` builds it from `yen-vt` and the verified release with no checkout, overlay or generated tree; `68 --direct` finds one static release engine and no framework, and a build on a header naming 1.0.3 refuses to start in the guest with exit 3.
  `rebuild/vt-direct/guest-run.json` shows the pane in a real window in a guest clone, its self-test passing all ten steps; the window never became key there, and no person typed into it. [Direct pane app](16-rebuild.md#direct-pane-app)
- **Byte replay.** `scripts/rebuild/76-vt-replay.ts` replays 39 synthetic streams at ten chunkings through the 1.313 engine's library target and the 1.0.2 release; every chunking agrees within each core, 36 streams are equal, and the three differences map to `VTC-b3210e27a30e`, `VTC-7e87c995ddfc` and `VTC-9f5ca91112c9`, where 1.0.2 panics.
  `tests/226-rebuild-vt-replay.test.ts` fails on one changed cell, a style-only change, a missing reply, an extra reply byte, a dropped scrollback line and a chunking that differs inside a core, each by stream, position and kind, and on a change of each other field the comparison reads.
  The generator fails on a record of another driver, release or reference commit, a difference with no cause, a cause of another count, and a compared field or mode that no stream leaves away from its default.
  The key encoders agree on all 672 cells, and the option-as-alt flip changes the legacy bytes. [VT core replay](16-rebuild.md#vt-core-replay)
- **Query replies.** `scripts/rebuild/96-app-replies.ts` compares 27 query replies of 1.313 in the guest, with sessions off and on, with the direct pane's; sessions on changes no reply, 23 queries are equal, and the 4 differences have causes, none of them a finding (the DA3 reply, the window grid, the system appearance). [App query replies](16-rebuild.md#app-query-replies)
- **Linked engines.** `rebuild/rows/linked-engines.jsonl` judges the 18 Mach-O files of 1.313 with no problem, and the same bundle in direct mode fails on the internal framework in the main executable. [zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)
- **zmx.** `rebuild/rows/zmx-trace.jsonl` traces the shipped zmx from the pinned archive through nine edit anchors and the input id over 73 inputs to the bundled binary.
  `rebuild/rows/zmx-options.jsonl` recommends the release Zig module: 50 call sites stay as they are, while the C ABI lacks an equivalent for 3 of 18 needs.
  `rebuild/zmx/experiment.json` builds zmx from the signed 1.0.2 source with one module-name patch and no input from the checkout or generated tree, and `rebuild/zmx/replay.json` finds all seven replays byte-equal to the shipped zmx. [zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)
- **A library update.** `rebuild/vt-update/rehearsal.json` exercises the last real library update, 1.0.1 to the pinned 1.0.2, in scratch: both archives verify, no header declaration changes, the package builds and passes on both once `Library.swift`'s second pin moves with `vt-inputs.json`, and 370 of 390 replay runs leave equal states: both releases panic on the reflow fixture, and 1.0.1 answers OSC 72 where 1.0.2 does not. [Library update rehearsal](16-rebuild.md#library-update-rehearsal)

Why it waits:

- `libghostty-vt` 1.0.2 panics on a widening reflow that the 1.313 engine completes (`VTC-9f5ca91112c9`), and the panic ends the process that links the library.
- The exit rule does not allow proceed: `scripts/rebuild/97-phase4-exit.ts` computes `keep-extracted-host` from 272 `PFE` rows, with 79 met, 2 not met and 191 pending, and both rows not met are that panic. [Phase 4 exit decision](16-rebuild.md#phase-4-exit-decision)

Reasons to do it:

- The C API has a stability promise, and the internal surface API that `YENKit` uses has none.
- The direct app needs no generated tree, so the engine's share of the mirror, the patches and the brand rewrite could go.
- The rehearsed library update edits only two pin files.

Reasons not to do it:

- YEN would own a renderer, font stack and configuration layer that can fall behind Ghostty.
- Upstream plans public rendering and terminal-view libraries and has released neither, so prefer the pinned engine to a renderer YEN writes. [Upstream roadmap](https://mitchellh.com/writing/libghostty-is-coming)
- `rebuild/adapter/tradeoff.json` counts 94,553 upstream lines for macOS that direct VT replaces and the extracted host keeps as upstream code, against the 97,163 lines YEN owns for the extracted host: 66,943 in capabilities whose recommended option is YEN-owned code and 27,610 in capabilities that build on a maintained component.
  The count is the size of the code replaced, not of the code YEN would write; on owned code the numbers point to the extracted host.
- `yen-vt` does not provide 78 of the 98 adapter operations.

Reopen it when one of these is true:

- A `libghostty-vt` release passes `VTC-9f5ca91112c9`.
- Upstream releases a renderer, font or configuration library with a stability promise.
- An upstream change removes the internal surface API that `YENKit` uses.

What remains to be done is every clause below that no record above proves.
Use the approach the released documentation describes wherever it differs from the approach YEN used before, and record the reason in the owner doc when YEN keeps its own approach.
Before the work starts, read the release notes for the latest release and the guides in the documentation archive of the pinned release, so the text matches the headers YEN compiles against.
Rewrite only what the public library replaces. [Guides](https://lib.ghostty.org/vt/guides.html) · [Release notes](https://lib.ghostty.org/vt/release-notes.html) · [Examples](https://lib.ghostty.org/vt/example-programs.html)

- Assign one implementation to each capability the Phase 1 classification marks as host-owned.
  Define the terminal adapter from what product code calls, and recreate no embedder function or action tag the product does not use.
  Confine the engine's internal calls to that adapter for surface creation, lifecycle, events, rendering, input, configuration, callbacks and process state.
  Keep product features outside the adapter, and share product code between candidate backends.
  Prefer existing maintained components or licensed upstream code with a documented update path.
  Upstream’s renderer, font and process code import engine internals, so record their reuse as the extracted host, not as direct VT.
  Evaluate renderer, font shaping and accessibility reuse against a real pane before committing to their long-term maintenance.
  Assign config parsing, defaults, aliases, keybindings, reload and error reporting explicitly.
  Record the tradeoff if direct VT requires more owned code than the extracted host.
  Open: 8 product files outside `macos/Sources/YEN/` call the engine directly, which costs work at each engine update and not only at a change of backend, because each update has to check every one of them.
  `rebuild/rows/adapter-operations.jsonl` places each of the 299 used engine items in exactly one of 51 adapter operations across the 8 areas and excludes the 47 unused items with a reason.
  Open: the 19 assignments in `rebuild/rows/capability-assignments.jsonl` are proposals, one for each of the 12 host-owned capabilities, the six configuration facets and accessibility, with an extracted-host fallback for each. [The adapter section](16-rebuild.md#terminal-adapter-and-capability-assignment)
- Build one real interactive pane using the pinned public library.
  Feed PTY output into VT, read render state and damage, draw to a native surface, and send encoded input and terminal replies back to the PTY.
  Cover local process launch, environment, resize, backpressure, signals, exit and teardown.
  Keep parser, cell state, scrollback and protocol encoding in libghostty.
  Open in `rebuild/rows/vt-pane-wiring.jsonl`: the run in a shown window with a person typing.
- Wire that pane as the released guides describe, and port no engine-internal pattern where the library documents one.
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
  Open in `rebuild/rows/vt-pane-wiring.jsonl`: the paste and selection sentence needs a person in a shown window, the memory budget sentence needs `BUD-memory-after-workload` measured with its own method, and the first sentence stays open while either does.
- Compare the same workloads on both backends.
  Cover alternate screen, reflow, cursor and selection, search, links, colors, graphics, font fallback, ligatures, wide and combining characters, emoji, display scale and theme changes.
  Exercise real shell and full-screen TUI input, mouse capture, bracketed paste, keyboard layouts, dead keys, IME marked text and VoiceOver.
  Replay identical synthetic byte streams at varying chunk boundaries and compare screen, scrollback, outbound bytes and exit status.
  Verify the comparison fails on a deliberately changed cell or missing reply.
  Replay exercises the same parser on both sides, so add host comparisons.
  Compare captured frames at a fixed font and scale, and fail when ligatures are disabled.
  Compare the bytes that reach the PTY for a key matrix across layouts, dead keys and one IME commit, and fail when the option-as-alt setting is flipped.
  Redraw a full-screen program under synchronized output, and fail when the render-hold callback is removed.
  Detect a password prompt in a local pane and a persistent pane, and fail when the session’s tty record is removed.
  Open as `VRO` rows: frames, the host key matrix, synchronized-output redraw, password prompts and the app's query replies; the candidate links the engine through `YENKit` and gives 1.313's 27 replies, so `VRO-app-stream-handler` needs an app that links `yen-vt`.
- Verify which library each final executable links.
  The direct app must build with the internal framework, generated Ghostty app and overlay tree unavailable.
  Never set `YEN_ALLOW_MISSING_VENDOR_TREE` or `YEN_ALLOW_MISSING_ZIG` in a parity run; report the skipped-test count and require zero.
  Reject duplicate terminal engines in the app or accidental private imports.
  Compare the header version with the version the linked library reports at app start, and fail on a difference.
  Trace the zmx build from its branded Zig module and engine input digest to the bundled binary.
  Choose a supported dependency for that separate process, preserve its PTY and replay fixes, and reconcile its VT behavior with the app. [zmx build recipe](../scripts/48-vendor-zmx.sh)
  Build zmx from the signed release source tarball at the app’s library version.
  The stability promise covers the C ABI only, so record the Zig module and the Zig toolchain as unstable inputs with an owner.
  A session daemon outlives the app that started it: never pass snapshot bytes between a daemon and an app unless both check the snapshot format version and fall back to replay. [Snapshots](https://lib.ghostty.org/vt/guide-snapshots.html)
  Build zmx without the generated app tree and test replay against the app’s pinned VT release.
  Exercise an upstream library update without editing product features.
  Use upstream modules under their published names.
  Open: the zmx recipe's name check rejects a release-module zmx.
  Open as `OFD-version.app-start`: the start comparison in an app that replaces this version; the direct pane app makes it, and its mismatch build refuses to start in the guest (`VDA-start.version-match`, `VDA-start.version-mismatch`). [Direct pane app](16-rebuild.md#direct-pane-app)
- **Exit.** Compare correctness, maintenance work and the Phase 1 budgets.
  Proceed only when every needed capability has an owner and tested implementation.
  If coverage or cost fails, keep the extracted host on the pinned engine and record the unresolved decision here.
  Align architecture, security and public contracts, then run the declared gates.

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
