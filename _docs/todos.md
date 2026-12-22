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

The target for `2.000` is one tracked macOS app on the pinned engine.
The [rebuild guide](16-rebuild.md) holds the run instructions and the evidence for each item below.
The candidate runs use the Developer ID signed copy of app commit `89092a06`, built on Xcode 27.3 (27C47), unless a row specifies an older build; `rebuild/build/candidate/signed.json` names it, and 1.313 stays recorded facts on Xcode 27B52.
The shipping line remains on the [existing pipeline](../yen-terminal/overlays/build.zig) until cutover.
A public release uses the existing release process and its own acceptance decision.

`2.000` is a reset ([Decisions](00-foundation.md#decisions)): the product is judged as an app built from the ground up, and the only promise to a `1.313` user is that the update installs and the app runs.
No item below may add migration code, a compatibility path or a stub for an earlier version, and an item that only proves continuity of `1.313` state, parity with `1.313` or a return to `1.313` is retired, not worked.
The phases below predate this rule; the lead re-scopes each one against it before work starts on it, and records the result here.

#### Batch order

1. Finish what is left of the [IDE removal](#ide-removal--trim-the-product-before-the-candidate-is-built), the [2.000 trim](#2000-trim--remove-what-a-user-installs-in-one-command-and-what-is-not-terminal-work), the [one-view consolidation](#one-view--fold-separate-windows-into-the-place-the-user-already-is-then-review-the-design) and the [pipeline retirement](#pipeline-retirement--one-build-path-before-the-candidate-is-built); the removals themselves are on the rebuild branch, and no build of that tip or native test has run yet.
2. Rule on the [acceptance matrix](#acceptance-matrix--prove-what-2000-ships), then re-scope Phases 1 to 7 against the ruling before work starts on any of them.
3. Cut the candidate: vendor `zmx`, set the version, build the merged tip, run the declared gates and the native lanes, and walk the running app.
4. Sign that one build, renew every guest and build record against it once, and take the [measurements](#runtime-weight--an-idle-yen-does-no-work-the-stock-engine-app-does-not-do).
5. Reconcile the branches and rehearse the release in Phase 6, then complete Phase 7 against the accepted build and verify the published artifacts and pages.

For each batch, trace the changed contracts back to their source commits, tests and raw evidence.
Check new shipping commits with `64-shipping-commits.ts --check` and repeat affected runs after any input change.
Keep prior results tied to their exact artifact, harness and fixtures.
A missing result, empty suite or unexplained skip keeps the affected item open.
The declared gates do not launch the app, so each phase exit from Phase 3 on also runs the native lanes.
Run screen tests when the operator makes the screen available.
Use the signed verify copy and the [native test rules](09-quality.md#native-test-suite).

#### IDE removal — trim the product before the candidate is built

The operator decided that `2.000` ships without the IDE features: YEN is a terminal, and a user who needs a debugger, a language server or a review tool installs one. [Decisions](00-foundation.md#decisions)
The code is removed on the rebuild branch: the `yen ide` family and `yen agents`, their shell hooks and variables, the `IDE:` palette actions and the palette's project search, the pull request review and merge conflict workspaces, and the Git drawer code.
A removed command is an unknown command, `yen` routes only a plain command name, and the manual and `public/llms.txt` name none of these features.
Do not build a new check for a row this removal retires.

- [ ] **Retire the rows.** Apply the [matrix ruling](#acceptance-matrix--prove-what-2000-ships) to every row, script and test that names an IDE surface, in the generator that owns the row and never by hand in a row file; never reuse a retired id.
  `40-entry-universe.ts` reads the universe from the checkout, so retire the rows that cite a vanished item in the same change, or `41-entry-coverage.ts` fails.
  Rerun `validate.ts`, every `--check` and the source reconciliation, and require zero uncovered rows.
- [ ] **Finish the documents.** [12-commands.md](12-commands.md), [16-rebuild.md](16-rebuild.md) and [00-foundation.md](00-foundation.md) still name `yen ide` outside the decision record; remove each statement about a removed surface.
  Label the blog posts `ide`, `ide2` and `ide3` as history and change no claim in them; keep `/use-cases/terminal-ide-local-workflows` in the retired pages.
  Name the removal in the `2.000` release entry in `lib/release-notes/release-notes-copy.ts`.
  At the release, remove `public/whitepaper.pdf`, redirect its URL to the homepage and give `scripts/manual/28` another fixture.
  The hero and taglines stay locked: propose wording for each one the removal makes inaccurate, and change one only after the operator picks.
- [ ] **Exit.** A scan of the tracked tree for each removed path, command, variable and symbol finds zero references outside the decision record and the retired rows, and fails when its identifier list or its file set is empty.
  Measure what the removal bought against `1.313` with the `/benchmark` rules: the size of the bundled CLI and of the app bundle, and the time from pane start to first prompt in zsh and in bash.

#### 2.000 trim — remove what a user installs in one command, and what is not terminal work

The operator decided each removal by name on 2026-12-21, after an audit of every feature YEN adds to the engine ([Decisions](00-foundation.md#decisions)).
A removed command, wrapper or setting leaves nothing behind: no stub, no retirement line and no reader of its stored state.
Removed on the rebuild branch: `lazygit` with `yengit`, `btop`, `fastfetch` and `yen bios`; the file browser's `ya`, `fd` and `rg`; the native browser and `yen web`; Screenshot; `yen update`; the wallpaper's YouTube source; the welcome banner, the short wrapper names and the stubs over system commands; the `btc.email` links; the Dock tile plug-in with the custom app icon; two of the three alert sounds; the `git` poll behind worktree labels; Dictation's legacy recognizer; and the direct-backend prototype (`yen-vt/` and `yen-direct/`).
Dictation is off until the user turns it on, and it runs on the Mac only.
`yazi` and `zmx` are the only vendored tools, and no bundled script starts `python3`, `perl`, `ruby`, `ya`, `fd` or `rg`; the release checks fail on each.
Sessions with `zmx`, the split outline with Spark and Aura, the token menu, layouts, the tab sidebar, the Scratchpad, image paste, Settings, the bundled themes and the Build notification stream stay.

- [ ] **Simplify the shell integration.** Load the engine's zsh and bash scripts unchanged and keep YEN's additions in one addendum file each, after a line-by-line account of what the forks changed.
  The account classes each fork hunk as a brand rename, a YEN feature, a fix YEN made, an engine change the fork never took, or dead code; a fix stays only when the bug reproduces against the unmodified engine script in a real shell.
  The fork misses the engine's strip of control characters from the working-directory report, so a directory name can carry an escape sequence to the terminal; take that fix first.
  The fork's `ssh` wrapper calls `yen +ssh-cache`, which the CLI never handled, so the terminfo cache never hits; let `yen +ssh` and `yen +ssh-cache` reach the app executable, as the engine's scripts expect.
  A new pane starts no process at shell start or on `cd`, prints nothing, and leaves a user's own functions, aliases and `ZDOTDIR` intact.
  The engine's script sets a blinking bar cursor at the prompt when the config has no `shell-integration-features` line, which is every config that Settings never saved; the fork kept the default cursor, so decide the default before the fork goes.
  `scripts/rebuild/lib/duty-ledger.ts`, `host-inherited.ts`, `isolation-data.ts` and `upgrade-inventory.ts` cite the fork's `.zshenv` and move with it.
- [ ] **Record the custom app icon opt-out.** Add the `macos-icon` row to the [baseline decisions](#ghostty-feature-baseline-decisions) and to [04-security.md](04-security.md#ghostty-feature-baseline).
  No code resets an old record: a custom icon that a build before `1.271` stored can stay on the Dock tile until the next login, and the release note says so.
- [ ] **Edit the inherited files the removals left.** An inherited file is now edited in place (`53-tracked-host.ts --write`, then `--check`).
  The focus-follows-mouse guard in `SurfaceView_AppKit.swift` ends an inline rename when the pointer moves; add the one condition that leaves a field editor alone.
  The inherited context menu, titlebar, undo names and VoiceOver labels still say "Split" for the thing and carry the old rename titles.
  Delete `NSApplicationActivationCompat.swift` once its last 2 Dictation callers call `NSApp.activate()`.
- [ ] **Remove the code below the macOS 27 floor from the inherited host.** The Ventura titlebar window style, `Backport.swift` and the other paths below the floor under `yen-app/inherited/`, with the overlay casts that exist only for them.
  Then remove the `#if os(macOS)` wrapper from the 52 overlay files that still carry one.
- [ ] **Vendor `zmx` once.** The browser and session patches and the one-step preparation changed its input id, so vendor `zmx` again from the merged tree after the last engine input change and renew its build input id.
- [ ] **Rows, documentation and public pages.** Apply the [matrix ruling](#acceptance-matrix--prove-what-2000-ships) to each affected row.
  [04-security.md](04-security.md), [12-commands.md](12-commands.md), [13-desktop-features.md](13-desktop-features.md), `AGENTS.md`, the manual and `public/llms.txt` still describe the browser preview, `yen web` and the removed tools; align them in one pass and keep the public pages on the rebuild branch until the release.
  Set `LEGAL_LAST_UPDATED` when the privacy change ships.
  The release note names: Dictation must be turned on once and runs on the Mac only; the file browser's Trash view offers no Restore or Empty and refuses encrypted archives; alerts use one sound; the custom Dock icon is gone; a YouTube wallpaper is dropped; the Quick Terminal shortcut is local until the user makes it global; and updates never download without a press.
- [ ] **Exit.** Every declared gate passes, the merged tree compiles, and the native lanes pass on the main Mac.
  The operator approved one Developer ID signing of that build, local only, and one sitting at the second Mac's guest after it.
  Then renew the guest and build records, and measure the app and DMG sizes against the `1.313` budgets.

#### One view — fold separate windows into the place the user already is, then review the design

This work makes YEN worse if a consolidated view hides a step the system requires, if a moved control loses its keyboard or VoiceOver path, or if a new layout is invented where a shared component already fits.
The operator asked on 2026-12-21 for one view per task; use only the tokens and shared components of the [design system](02-design-system.md) and the [desktop surfaces](13-desktop-features.md).
On the rebuild branch, in code that no running app has shown yet: the Dictation permissions are rows in Settings > Dictation and the onboarding window is gone; updates are one "Updates" section, first in Settings > General, with a titlebar capsule and a menu badge as the signal; the blocked-notifications, Dictation and default-terminal alerts are toasts; the wallpaper's alerts, loading panel and file chooser live in its Settings rows; a pane label is renamed inline in its header; selection follows the system accent from one definition; and labels say "Pane", "Rename Tab…" and "Rename Pane…".

- [ ] **Prove the update flow.** Show each state in the verify copy with `YEN_UPDATE_FIXTURE` (`available`, `downloading`, `preparing`, `ready`, `error`, `current`): the section, the capsule, the menu badge, "Download" and "Restart to Update".
  Confirm that a window with native tabs shows one capsule, that a failed scheduled check stays quiet, and that a quit after "Download" installs the update.
  The real install path needs one run on the second Mac with a signed build below the released version.
  The manual, the terms and `public/llms.txt` say that a new install asks yen.chat for the newest version at first launch, with no question first.
  The palette's update badge text uses the contrast-safe text accent.
- [ ] **Fold the 3 inherited "cannot create tab" alerts** into a toast with an action, with a failing contract first.
- [ ] **Settle the Speech Recognition row.** Revoke that permission for the verify copy and dictate: if on-device recognition works without it, remove the row, its authorization calls, the entitlement and the usage string.
- [ ] **Review every surface the removals touched.** Read each Settings pane, each menu, the command palette, the Shortcuts list, the tab sidebar and About for an empty group, an orphaned row, a lone separator, a label that names a removed feature, and a pane that no longer earns its own entry.
- [ ] **Review the running app.** In the signed verify copy, on the main Mac's screen: walk every pane, menu and palette group at the default and the smallest window size, in light and dark, with reduced motion and increased contrast, and with the keyboard alone.
  Check the split outline with Spark and Aura first, because the operator treats it as the product's signature.
  Judge there: the swatch ring, the rename ring, the sidebar pin and the drop zone in the raw system accent, which is below 3:1 on white for 4 of the system accents; the inline pane rename; the session pane's activity icon; and each toast's placement.
  Record each finding with a capture, fix it, and repeat the walk until it finds nothing.
- [ ] **Exit.** No YEN code presents a window or modal that the inventory did not keep, the design review finds nothing in two walks in a row, and the manual and `public/llms.txt` describe the consolidated views.

#### Pipeline retirement — one build path before the candidate is built

This work makes YEN worse if the signed build comes from another path than the tested one, if a rewritten engine step changes the engine library, or if a gate keeps passing on files that are no longer shipped.
Every deletion lands before the commit of the next candidate, because the host inputs digest covers `scripts/lib/` and `yen-terminal/overlays/`, and the `zmx` input id hashes `yen-terminal/prepare-engine.sh`, `scripts/lib/engine-prep/` and the Zig overlays.
Compile only with `54-tracked-build.ts`, and add no row to `retired-paths.tsv`.
On the rebuild branch: the inherited copies under `yen-app/inherited/` are the source and the patch lock is gone; the release scripts build `yen-app` through `scripts/lib/host-app.sh`; `finalize-build.sh --app --commit` signs an admitted candidate in place; and `02-sync-versions.sh` carries `public/stable/version.json` into the host.
After a merge that adds or deletes a host Swift file, run `55-tracked-order.ts`, `53-tracked-host.ts --write` and `48-two-pipelines.ts`, then each with `--check`.

- [ ] **Build the merged tip.** A clean-root `build-release.sh --build-only` compiled the tree with 0 errors at an earlier commit and as `2.000`, build 2000; the merged tip has not been built.
  Run it again through phases 05 and 06, and record the commit, the app size and the `Resources/bin` listing.
- [ ] **Check each host tool by its digest.** `rebuild/build/candidate/host-tools-trace.json` pins `node` at a Homebrew path that a revision bump moved; identify each tool by its sha256 at the path it resolves to today and fail closed on a mismatch.
- [ ] **Carry the dSYMs in the pack.** `86 --pack` adds a second archive and a `symbols_sha256` line, and `03-sign` verifies it before use.
- [ ] **Set the version at the candidate cut.** Bump `public/stable/version.json` to `2.000` in the shape the `/update-yen` build reference gives, run `02-sync-versions.sh`, and add the `2.000` entry to `lib/release-notes/release-notes-copy.ts` in the same change, because `tests/121` requires an entry for the current version.
- [ ] **The gates read the host.** `03`, `04`, `05`, `13`, `42`, native test discovery, the verify copy script and `verify-audit-layers.sh` inspect the host's sources and bundle, each with a control that fails when its input is removed.
- [ ] **Records, tests and documents.** Delete the two-pipeline records (`46`, `47`, `48`, the duty files, `tests/213`, `222`, `223`), regenerate the records that cite pipeline lines, and rewrite the build sections of [05-infrastructure.md](05-infrastructure.md), [16-rebuild.md](16-rebuild.md), `AGENTS.md` and the `/update-yen` procedure, which still name the `zig-out` app.
  Search the tree for each retired identifier and require zero references.
- [ ] **Exit.** A clean-root build through `build-release.sh --build-only` gives the host app with the HEAD commit, and every gate prints a passing receipt on it.

#### Runtime weight — an idle YEN does no work the stock engine app does not do

This work makes YEN worse if a removed poll hides a state change a user relies on, or if a reordered key path changes what a key does.
On the rebuild branch, by code reading and contract tests only: a default install adds no session-wide key tap and asks for no Accessibility grant, and Settings > Shortcuts has the switch that makes the Quick Terminal shortcut global; pane activity follows the engine's signals; the session patch keeps the inner tty open; the key path tests the key first; a tab reads window events from one observer; the Scratchpad, the tab sidebar and the theme catalog set up on first use; and the alternate icon images are gone.
No speed claim is made before the measurement. [Decisions](00-foundation.md#decisions)

- [ ] **Confirm the kept session tty in the guest.** The session patch holds the inner tty descriptor between ticks; prove in the guest session runs on the new build that a session's end is still detected at once.
- [ ] **The titlebar status finds its view once.** `UpdateTitlebarStatus.attach()` searches the titlebar by class name on every layout pass; keep the found view and search again only when the titlebar moves.
- [ ] **`Yen.icns` carries the stock sizes.** `yen-terminal/customizations/icons/Yen.icns` is 836,551 bytes against the stock file's 96,373.
- [ ] **Measure.** On the signed build, against stock Ghostty and `1.313`, with the `/benchmark` rules: launch to first prompt, idle wakeups and CPU, memory with 1 and 10 panes, key to screen, scroll throughput with sessions on and off and with both pane styles, and the app and DMG sizes.
  Confirm that the main executable links neither WebKit nor ScreenCaptureKit.
  Sessions and the rounded pane clip stay; if either is the limiter, test a `ReleaseFast` `zmx` and corner covers instead of a clip.

- [ ] Closed pane kept open: after a pane closes and can no longer be undone, the app can keep that pane's terminal open until more panes open.
  1.313 did it too, and the cause is not found; the closed view stayed first responder and `focusedSurface`.
  Check it in a running copy of 2.000: close 1 of 2 panes, wait past the undo limit, and count the app's open terminals. Fix it if it still holds one.

#### Acceptance matrix — prove what 2.000 ships

This work makes YEN worse if a retired row hides a defect in a feature that ships, or if a kept row forces code for a promise the reset dropped.
The matrix and its guest harness were built to prove parity with `1.313` and continuity of its state.
The [reset](00-foundation.md#decisions) keeps one promise to a `1.313` user: the update installs and the app runs.

- [ ] **Rule on every row.** Class each acceptance row, with the script and the test that produce it, as `product` (a feature `2.000` ships), `release` (the build, the bundle and the update), `reference` (a fact about the engine or `1.313` that a kept row reads), `continuity` (state, parity or a return to `1.313`) or `removed-feature`.
  Keep the `product` and `release` rows and the `reference` rows a kept row reads.
  Retire the `continuity` and `removed-feature` rows by a decision table in the generator that owns them, never by hand in a row file, and delete a script or test that produces only retired rows.
  No classing of the rows exists yet.
- [ ] **Confirm the ship bar against that classing.** The declared gates and the native lanes pass on the trimmed tree.
  The guest runs of the kept features pass on the new signed build.
  One guest run replaces a populated `1.313` install with `2.000`, and the app launches and opens a pane.
  A fresh install works, and a Sparkle update from `1.313` works through staging.
  The release checks pass, and the operator does one sitting at the guest's screen.
  Then rewrite each item of Phases 1 to 7 below against the ruling: the upgrade rows, the rollback rehearsal, the kept-shell rows and the `1.313` parity comparisons are the first candidates to retire.
- [ ] **Finish the row retirement for the other removals.** The IDE rows are retired by a product decision table (`41-entry-coverage.ts` reads 445 retired items and 112 retired rows, with no item uncovered), and `validate.ts` has no finding on 20,294 rows.
  `40-entry-universe.ts` now gives 73 fewer CLI rows than the committed entry sets hold, for `bios`, `yengit` and `web`; regenerate the sets, then rerun `41`, `validate.ts`, `tests/194` and `tests/375`.
  `41` has 15 findings: rows of the browser, Screenshot, the wallpaper's YouTube source, the welcome banner and the update command, and `ECA-yengit-review`, which cites a deleted test.
  `64-shipping-commits.ts` has 90 product commits with no upgrade decision.
  The guest records that held IDE facts need a rerun on the new signed build: the two upgrade runs with the IDE state, the candidate runtime, the pane contracts, the 6 shell automation records, the CLI contracts and the candidate gates.
- [ ] **Remove the harness of removed features.** Delete `scripts/rebuild/113-guest-web-fix.ts`, `scripts/rebuild/lib/guest-web-fix.ts` and `tests/316-guest-web-fix.test.ts`.
  `tests/269` reads the `btop` vendor folder and passes only where an old vendored binary is still on disk; give it a tool that ships.
  `rebuild/rows/candidate-gates.jsonl` still names the prototype package until the next `08 --run`.
- [ ] **Fix the guest harness faults.** `119-guest-tests.ts` refuses its own record because the captured output holds addresses and a host name; strip them at capture.
  Give `105-guest-telemetry-watch.ts` a `--check`.
  Confirm that the telemetry control, which holds 1 of its 2 facts, and the session-directory control, which holds 2 of 5, meet the control rule.
- [ ] **Make the suite pass on the trimmed tree.** `bun run test` runs 5,994 tests there and 170 fail, in 25 files that check rebuild records or the guest harness; lint, types, the policy lane and every other test file pass.
  One of the 25, `tests/162`, times out only under the parallel run and passes alone.
  The `zmx` build input id drifted (`tests/119`, `216`); the one `zmx` vendor step clears it.
  A record names the earlier candidate or its receipts (`tests/212`, `237`, `253`, `256`); it renews with the new signed build.
  A generated row set or record differs from what the tracked sources give now (`tests/194`, `196`, `202`, `203`, `209`, `213`, `222`, `225`, `240`, `245`, `375`); regenerate each with its generator after the ruling, never by hand.
  A test reads a removed file or expects a removed behavior (`tests/219`, `252`, `271`, `278`, `304`, `305`, `328`); retire or retarget each with the ruling, and name the changed requirement in the commit.
  Never loosen an assertion to clear one of these.

#### Phase 1 — Establish the reference and the acceptance matrix

- [ ] Give the four waived budgets a passing measurement or a recorded decision.
  The full declared gates pass on the rebuild after the guest renewal; keep them passing.
  Keep the source reconciliation at zero uncovered rows and review changes against the defect and prerequisite lists.
  The budget record has 47 measured rows and four waivers.
  Idle CPU, key latency, scroll throughput and the zmx upstream commit count have no passing measurement under those waivers.
  Keep the pane comparison `undecided` because its workloads differ.
  The operator's [Phase 4 decision](#phase-4--prove-the-direct-vt-backend) settles the backend choice.

#### Phase 2 — Isolate the build, dependencies and user state

- [ ] Keep the guest records current, and renew each one whose harness, fixture or candidate changes.
  Every coded guest run has its record against the candidate: the 31 session records of `99-guest-sessions.ts`, and both records of `104`, `105` and `106`.
  All four checks pass, and their rows are written: 21 of 76 session entry rows, 53 of 92 shell and CLI rows and 6 of 22 privacy rows pass, and no row fails.
  The next signed build carries every removal, so renew every record against it once, after that build.
  The earlier guest records are renewed against the candidate; one build-toolchain cause covers the differences from the reference bundle, and [the rebuild guide](16-rebuild.md) lists its exact scope.
  A failed guest run prints `last_finished_step`, which names the step before the one that failed.
  Keep the two-reading load gate between guest runs: with one reading, the 1.313 run `up-u2a` sampled before the Dock's icon plug-in had read, and `UPG-floor.pref.custom-icon-v1` failed until that run was repeated.
- [ ] Decide whether a link-variant later build is admitted on Xcode 27.3.
  Two builds of one commit at one path differ in 1,071 bytes of the main executable: 16 in `LC_UUID` and 1,055 stub loads of two GOT slots that both bind `_objc_msgSend`.
  `sameBuildFindings` admits such a build only when both builds' bundle records hold equal link forms (`scripts/rebuild/lib/link-variant.ts`), and `107-link-variant.ts` admits the real pair.
  The pinned candidate's `parity-bundle.json` holds no link forms, so no second build is admitted until `49 --bundle` records the first build again.
  First test `-Xlinker -objc_stubs_small` in two builds of one commit at one path, with the build that carries the IDE removal; if the unsigned executables are byte-equal, prefer the setting and keep the proof as a guard.
  A Homebrew upgrade of `node` or `python3` makes the candidate host-tools pin stale; renew it with `86 --trace-tools` before the next build.
- [ ] Make the tools base for the guest rows that need developer tools.
  Mount the host's Xcode read-only into a guest clone and point `DEVELOPER_DIR` at it through a link named `Xcode.app`.
  A person runs `sudo xcodebuild -license accept` and `sudo xcodebuild -runFirstLaunch` once in that guest; without the accepted license every tool except `xcodebuild -version` exits 69.
  Keep that guest as a second base, then prove that the license carries to its clones and that XCTest runs there.
- [ ] Prove the last two isolation cells, clipboard and system grants for a second account, and the Keychain decoy, with a person at the guest's screen.
  A second account must be logged in to the guest's own screen, and a person answers each privacy prompt in the guest's System Settings.
  Adding the Keychain decoy over SSH fails with `User interaction is not allowed.`, so that check needs the guest's own session.
  The guest runs settled the preferences domain, both custom icon keys and config includes (`101-guest-isolation.ts`); keep each negative control failing for its fixed reason.
- [ ] Capture `ECA-terminal-links` on the new candidate with a front window; the four `ECA-web-*` rows retire with the browser.
  The guest base image holds Setup Assistant in front, so finish it there with a person or run the row on the Mac's screen.
  Observe both default handlers opening and prove each negative click hits the same target with a positive control; name each process LaunchServices starts for the hand-off, which is not a holder of the run.
  Judge `yen reload` from a pane in a row; the guest records hold the readings.
  Clean up only processes identified by the fixture home.
  Reconcile all written state and update the infrastructure, security and public contracts before phase exit.

#### Phase 3 — Give the native app one source tree

- [ ] Prove `main-thread-calls` and `userdata-outlives-surface` under multi-pane resize, focus, cancellation and teardown.
  Verify callback order, thread ownership and lifetime against the linked arm64 engine.
  Include the bundle path patch alongside cursor modifiers and background images when comparing the engine with 1.313.
- [ ] Run the 74 native tests routed to a lane and settle the 32 that need a prerequisite.
  Each of the 106 tests outside the executed reference set has one disposition (`52-compare-native-lane.ts --dispositions`).
  Add the 68 upstream unit tests to the `native-fast` allowlist and capture the lane; this needs the Mac's screen.
  The browser suite and its 6 isolated cases went with the browser, so give each a retired disposition.
  Run the 22 UI cases by hand in a disposable guest user, because two suites change the system appearance and clear the pasteboard.
  Run the 9 microphone cases as a hardware check, and keep `BenchmarkTests` as upstream's disabled profile case.
  Require every reference identifier and newly added invocation.
  Allow a reference skip only for its documented reason.
- [ ] Close `HEX-matrix-non-vt-rows`, the remaining host exit row out of 15.
  Repeat the two signed bundle comparisons, native lanes and outstanding manual and hardware checks on current inputs.
  Keep one authoritative source per file, inherited hashes, license notices and a disposition for every upstream addition.
  Check admission, target membership, menu and source removal, path guards and build duties when their inputs change.
  Require negative controls for a missing test file and a removed plist key.
  Align the architecture, build and quality docs and rerun the gates.

#### Phase 4 — Prove the direct VT backend

This phase makes YEN worse if YEN owns a renderer, font stack or configuration layer that falls behind Ghostty.
The counter is the stop rule: a host-owned capability ships only with an owner, a comparison against the reference and a met budget, and otherwise the migration stops at the extracted host.
The operator decided that this version ships on the extracted host with the pinned engine, and that the direct `libghostty-vt` backend waits. [Direct `libghostty-vt` backend](#direct-libghostty-vt-backend)

#### Phase 5 — Prove product parity and compatibility with installed releases

##### Product acceptance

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
  Verify password detection, mixed tabs, host discovery and the actual peer executable with a person.
  Every session run of `99` has its record against the candidate, and 21 of the 76 session entry rows pass.
  `scripts/rebuild/lib/guest-sessions-ess.ts` names what each pending row waits for: the tools base, a person, the second Mac, another signed identity or the 2.000 build.
  A remote pane opens only from the palette or the Hosts sidebar, so the three remote pane rows wait for a person.
  If zmx ends a session when its client hangs up, the `killed` fact of `se-zmx-build` fails; if the candidate's zmx has the bytes of 1.313's, its `copy-kept` fact fails by design and `same_as_current` in the record shows it.
- [ ] **Native workspace.** Reconcile the full desktop catalog with the matrix, including Quick Terminal, splits, tabs, fullscreen and multi-display restore, focus, layouts, palettes, sidebar, settings, shortcuts, themes, wallpaper, borders, tokens and the scratchpad.
  Exercise keyboard and accessibility navigation, reduced motion, notifications and file previews.
  Close a pane, quit within 30 s and relaunch with window restoration on: the closed pane must not return, because the restoration save holds a closed pane's view that long in the candidate.
  Compare the rendered picture of 1.313 and the candidate in a running app for text cells, images, backgrounds and full-screen passes: the Xcode 27.3 Metal compiler gives other shader bytecode from the same source, and bytes cannot show that the picture is the same.
  Run dictation through permission grant, denial and Secure Input in the documented live matrix. [Desktop features](13-desktop-features.md) · [File browser](14-file-browser.md) · [Design system](02-design-system.md)
- [ ] **Shell, CLI and automation.** Test installed bundle paths, bash and zsh integration, external shell initialization, prompts, PATH, terminfo, clipboard, CLI exit codes and output, helper launches, AppleScript event codes and Shortcuts grants.
  Verify allowed, denied and disabled actions.
  Compare older user config, themes, keybindings, preferences and saved state, including malformed input and interrupted writes. [Command contracts](12-commands.md)
  Confirm automatic bash integration, real key and mouse effects, Shortcuts grants, clipboard access and malformed saved windows in the running app.
  Of the 92 rows of this area, 53 pass and 39 are pending.
  The pending rows wait for the tools base or for the IDE removal, which retires the agent and IDE rows, and `ECA-terminal-links` stays with the runtime capture writer.
- [ ] **Privacy and reliability.** Exercise offline launch, SSH host-key refusal, clipboard authorization, private temporary files and session permissions.
  Verify the documented network activity for each opt-in feature, no terminal-content telemetry, and no new listeners or relays.
  Run repeated open, close, sleep, wake, resize, reconnect and app-restart cycles under load.
  Check for lost input, leaks, hangs, crashes and stranded processes.
  Check typed input, clipboard, sleep and wake with a person, leaks on an unhardened build and opt-in network activity outside the offline guest.
  Of the 22 rows of this area, 6 pass and 16 are pending; the token usage launch, the one-hour watch and the session directory run have their records.
  `EPV-session-dir-modes` needs the records of both `se-cli-contracts` and `106`.
  `EPV-session-dir-private` stays pending for a person until its clause about a file owned by another user is judged, because that file needs root or a second account.
  The clipboard read with `clipboard-read = ask` opens a prompt, so it waits for a person; the deny case is a fact in the `104` record.
- [ ] Close the 71 pending upgrade rows: 54 display rows, 12 checks with a person, three automated rows, one hardware row and one update transport row.
  The other 29 of the 100 rows pass in the guest, where the signed candidate replaces 1.313 in place.
  Walk `rebuild/upgrade/display-checklist.md` with a person at the guest's screen; the stored state of all 54 display rows already passes.
  Run the three automated rows (agent state, IDE records and IDE trust) in the tools base.
  Click a notification that 1.313 delivered after the update, and add a native test that decodes a legacy-only notification payload, because no test covers that route.
  Phase 6 repeats every passing row with the update delivered through Sparkle and closes the transport row. [Upgrade runs in the guest](16-rebuild.md#upgrade-runs-in-the-guest)
- [ ] **Phase exit.** Reconcile new shipping changes, run automated parity on identical fixtures and complete manual acceptance in the signed verify copy.
  Confirm there that Bring All to Front raises every terminal window, because its opt-out depends on it.
  Require a passing candidate result for every product contract and retain evidence for both upgrade and downgrade.
  Align the owning docs, manual, `public/llms.txt` and legal copy wherever a contract changed, then run the declared gates.

#### Phase 6 — Rehearse release, rollback and retirement

- [ ] Reconcile the audited rebuild with current main before cutting a candidate.
  Retain the undo-timeout patch retirement, the bounded zmx queue and the CLI targeting fixes.
  Recheck every new shipping decision and renew records invalidated by integration.
  Require clean gates and review the full merge before moving product changes onto the shipping line.
- [ ] Produce a clean arm64 release candidate through the real build entry point.
  Its version is `2.000`, build number 2000; `is_valid_release_version` refuses a form such as `2.0`.
  Verify macOS floor, bundle identifiers, entitlements, nested signatures, hardened runtime, notices, fingerprints, helper inventory and the bundled shell CLI.
  Prove the replacement vendor and license checks fail on missing inputs, bad hashes or undeclared binaries.
  Verify approved dependency identifiers against the existing artifact fingerprint policy while retaining checks for user-facing branding, paths and secret values.
  Keep engine attribution and the upstream MIT notices intact.
  Preserve the 17 gates and 38 controls of the candidate check.
  The guest copy lacks a secure timestamp and notarization ticket.
  Verify the final signed app and DMG separately, including the [shipping checks](#shipping-line-gate-gaps).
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
- [ ] Make the release decision from the complete matrix, comparable performance results, a successful dependency bump and a rehearsed recovery.
  The operator will make that decision when the remaining matrix and gates pass.
  No release is cut before then, and there is no observation window.
  The operator starts the release by typing `/update-yen`, and that run is the first of the updated skill.
  Treat it as a test: stop on a skipped step, an empty receipt or a warning with no explanation, and confirm it asked every open baseline decision.
  Follow the existing desktop release process for signing, notarization, DMG, appcast and download checks.
  Keep the previous signed artifact and compatible session clients available.
  Verify the archived rollback inputs from a second location and exercise the signed recovery artifact.
  For Sparkle recovery, rehearse shipping the last known-good code with a higher build number through the staging feed.
  Halt rollout on data loss, failed reattach, permission drift or a missed acceptance budget.
  Name the recovery owner and verify the restored app and state.
  Use voluntary support reports and local diagnostics.
  Add no desktop telemetry.
- [ ] Build the engine bump for inherited copies before the first engine update after `2.000`: `53 --write --to <rev>` makes each new copy as a three-way merge of the current copy and the old and new upstream blobs, and a conflict is an `adapt` disposition.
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

- [ ] Verify path removal on the next signed build.
  Require all three strip receipts before signing, the matching UUID in the dSYM archive and a passing `05-detect-failures.sh` on both app and DMG.
- [ ] Verify the candidate text and Sparkle controls on the shipping pipeline.
  Reject the upstream name outside the approved texts and any changed Sparkle executable slice.
  Require the text file count and `sparkle_files=5 sparkle_slices=10` from the signed release checks.

### Ghostty feature baseline decisions

The rebuild implements the five adopted features.
Verify them in a running signed copy before closing their [baseline rows](../rebuild/rows/ghostty-baseline.jsonl).

- [ ] Load a bundled Ghostty theme outside the original 20. Decision: adopt. `GFB-theme.*`
- [ ] Hear the configured audio bell and check its file and volume settings. Decision: adopt. `GFB-config-value.bell-features-audio.04eb21c0` `GFB-config-value.bell-audio-path-read-by-the-app.df27a0a8` `GFB-config-value.bell-audio-volume-read-by-the-app.ca393f44`
- [ ] Hear the system alert for the system bell. Decision: adopt. `GFB-config-value.bell-features-system.4a0c158c`
- [ ] Set the default terminal from the menu and verify the handler. Decision: adopt. `GFB-menu.app-Make-app-the-Default-Terminal.0f8c0d2a`
- [ ] Verify the Secure Keyboard Entry name and toggle. Decision: adopt. `GFB-menu.app-Secure-Keyboard-Entry.3b957740`
- `macos-icon`, the custom app icon. Decision: opt out. The reason is in the [baseline table](04-security.md#ghostty-feature-baseline).

---
## WATCH

- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
- Check each new `libghostty-vt` release for the conditions that reopen the direct backend: the reflow fix, or a renderer, font or configuration library with a stability promise. [Direct `libghostty-vt` backend](#direct-libghostty-vt-backend)

---
## POSSIBLE LATER

### Inherited copies at an engine bump

Build this after `2.000` ships and before the first engine bump.

- [ ] **Merge each inherited copy three ways.** `53-tracked-host.ts --write --to <revision>` builds the new copy from the current copy, the branded old upstream file and the branded new upstream file, with the brand rules of `yen-terminal/prepare-engine.sh`.
  A conflict stops the run and names the file, and `35-inherited-bump.ts` still asks for a disposition of each change.

A change here is not active work, has no checkbox and holds no phase of the rebuild.
The operator moves it to ACTIVE or removes it.

### Direct `libghostty-vt` backend

This version ships on the extracted host: the tracked app on the pinned engine.
A direct backend links the released `libghostty-vt` C API instead.
That API provides terminal state, render state, input encoding, selection, search and snapshots.
It has no PTY, window, renderer, font shaping, configuration file or keybinding layer, so the host owns those. [Public API](https://lib.ghostty.org/vt/index.html) · [Stability promise](https://lib.ghostty.org/vt/stability.html) · [Upstream reference host](https://github.com/ghostty-org/ghostling)

What is proven:

- **A prototype.** A package and a direct app ran one real `zsh` pane through the verified pinned release, in a real window in a guest clone, and a rehearsal exercised the library update from 1.0.1 to 1.0.2 by editing two pin files.
  The prototype and its records were removed for `2.000`; commit `74c1e731` is the last one that holds them.
- **Byte replay.** `scripts/rebuild/76-vt-replay.ts` replays 39 synthetic streams at ten chunkings through the 1.313 engine's library target and the 1.0.2 release; every chunking agrees within each core, 36 streams are equal, and the three differences map to `VTC-b3210e27a30e`, `VTC-7e87c995ddfc` and `VTC-9f5ca91112c9`, where 1.0.2 panics.
  `tests/226-rebuild-vt-replay.test.ts` fails on one changed cell, a style-only change, a missing reply, an extra reply byte, a dropped scrollback line and a chunking that differs inside a core, each by stream, position and kind, and on a change of each other field the comparison reads.
  The generator fails on a record of another driver, release or reference commit, a difference with no cause, a cause of another count, and a compared field or mode that no stream leaves away from its default.
  The key encoders agree on all 672 cells, and the option-as-alt flip changes the legacy bytes. [VT core replay](16-rebuild.md#vt-core-replay)
- **Query replies.** `scripts/rebuild/96-app-replies.ts` compares 27 query replies of 1.313 in the guest with sessions off and on; sessions on changes no reply. [App query replies](16-rebuild.md#app-query-replies)
- **Linked engines.** `rebuild/rows/linked-engines.jsonl` judges the 18 Mach-O files of 1.313 with no problem, and the same bundle in direct mode fails on the internal framework in the main executable. [zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)
- **zmx.** `rebuild/rows/zmx-trace.jsonl` traces the shipped zmx from the pinned archive through nine edit anchors and the input id over 79 inputs to the bundled binary.
  `rebuild/rows/zmx-options.jsonl` recommends the release Zig module: 50 call sites stay as they are, while the C ABI lacks an equivalent for 3 of 18 needs.
  `rebuild/zmx/experiment.json` builds zmx from the signed 1.0.2 source with one module-name patch and no input from the checkout or generated tree, and `rebuild/zmx/replay.json` finds all seven replays byte-equal to the shipped zmx. [zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)

Why it waits:

- `libghostty-vt` 1.0.2 panics on a widening reflow that the 1.313 engine completes (`VTC-9f5ca91112c9`), and the panic ends the process that links the library.
- The operator decided that this version ships on the extracted host, and that panic alone blocks a direct backend.

Reasons to do it:

- The C API has a stability promise, and the internal surface API that `YENKit` uses has none.
- The direct app needs no generated tree, so the engine's share of the mirror, the patches and the brand rewrite could go.
- The library update rehearsed on the prototype edited only two pin files.

Reasons not to do it:

- YEN would own a renderer, font stack and configuration layer that can fall behind Ghostty.
- Upstream plans public rendering and terminal-view libraries and has released neither, so prefer the pinned engine to a renderer YEN writes. [Upstream roadmap](https://mitchellh.com/writing/libghostty-is-coming)
- `rebuild/adapter/tradeoff.json` counts 94,553 upstream lines for macOS that direct VT replaces and the extracted host keeps as upstream code, against the 97,163 lines YEN owns for the extracted host: 66,943 in capabilities whose recommended option is YEN-owned code and 27,610 in capabilities that build on a maintained component.
  The count is the size of the code replaced, not of the code YEN would write; on owned code the numbers point to the extracted host.
- The prototype provided 20 of the 98 adapter operations.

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
  Open as `VRO` rows: frames, the host key matrix, synchronized-output redraw, password prompts and the app's query replies; the candidate links the engine through `YENKit` and gives 1.313's 27 replies, so `VRO-app-stream-handler` needs an app that links the released library.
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
  Open as `OFD-version.app-start`: the start comparison in an app that replaces this version.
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
