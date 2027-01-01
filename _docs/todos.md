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

### Build YEN directly on `libghostty-vt`

Build one macOS app on the signed public library.
YEN owns rendering, fonts, configuration, key bindings and process management.
The [reset decision](00-foundation.md#decisions) promises a working update from `1.313`, without migration code or compatibility stubs.

#### Slices

Seven slices remain on `rebuild`.
Start with slice 9 in the one rebuild worktree.
The engine remains the default until slice 10.
Keep `main` for urgent `1.313.x` fixes until [publication](#publication).

| Slice | Remaining work | Start when |
|---|---|---|
| 9 | [Verify direct panes and resolve measured gaps](#phases) | Now |
| 10 | [Switch every build to direct panes](#switch-the-default) | Slice 9 passes |
| 11 | [Remove the engine and its dependencies](#remove-the-engine) | Prepare now, remove after 10 |
| 12 | [Read all shipping code and finish the independent audit](#final-audits) | After 11 |
| 13 | [Review the app and website](#checks-of-the-last-changes) and [prepare public copy](#public-surfaces-and-documentation) | After 11, alongside 12 |
| 14 | [Build the candidate](#the-build-that-ships), [verify it](#acceptance-matrix), [measure it](#runtime-weight) and [rehearse updates](#release-rehearsal) | After 12 and 13 |
| 15 | [Complete one hands-on session](#operator-session) and await the [release decision](#publication) | After automated checks on the final image |

#### Order

Group the remaining checks by the hardware they need.
Use the [second Mac rules](09-quality.md#testing-on-the-second-mac) and keep one source checkout for the rebuild.

| Where | Plan one session for | Finish when |
|---|---|---|
| Development Mac | [Backend tests](#tests-of-the-new-backend), Xcode launch, memory and CPU diagnostics | Each result identifies the build and the backend. |
| Disposable guest | [Appearance](#4-configuration-and-key-bindings), [login](#6-processes-and-sessions), blocked paste, crash checks and the privileged child test | Each check passes and the clone is gone. |
| Unlocked screen | [Pane transfer](#2-windows-and-performance), [both display scales](#3-text-and-display-scales), [input and accessibility](#5-input-and-accessibility), [features](#7-product-features) and [effects](#8-images-effects-and-actions) | Observe the result on each required display and backend. |
| Quiet Mac | [Final comparison](#slice-9-decision) for each design after the performance fixes | Every part has a valid measurement and its control passes. |

Release the second Mac after verifying cleanup and copying the evidence.
Any suitable Mac can run the remaining local checks.
Reserve a second Mac for actual remote attachment.
Keep [candidate evidence](#renew-the-records) separate.
Release signing, notarization, host installation, upload, feed changes, promotion to `main` and deployment remain on hold.

#### Ship bar

- [ ] Move from `libghostty-vt` 1.1.0 to a newer signed public release containing the fix for [issue 15464](https://github.com/ghostty-org/ghostty/issues/15464).
  Replay the issue stream in the comparison and both pane runs.
  Development can continue on the current pin.
- Require one terminal library, a build without the mirror, clean gates and native lanes, and passing checks and negative controls for the final image.
- Require a fresh guest install and a populated `1.313` Sparkle update that launches and opens a pane.
- Complete both audits, two clean design walks, the measurements, the public pages and the operator session.
  Only the two [live checks](#publication) wait for publication.

#### Rules of the phases

- Reproduce each suspected defect in the signed verification copy before fixing it.
  Write a failing check first, preserve its control and obtain independent review.
  Keep Ghostty features unless the operator decides otherwise.
  Leave library responsibilities in the library.
- Land reviewed batches on `rebuild` with a working app and evidence tied to the source and test inputs.
  Run the declared gates once per batch.
  Verify the [pane inventory and concurrency checks](16-rebuild.md#check-the-vt-pane) in both modes.
  A development checkpoint may carry only candidate failures with identical tests and diagnostics on the unchanged base.
  Record both revisions and comparisons.
  New failures, missing results and unexplained skips block the checkpoint.
- Freeze the engine pin and keep its native lanes working through the switch.
  After library, pane or runner changes, repeat [the comparison](16-rebuild.md#run-the-comparison), both pane runs and [Debug startup](16-rebuild.md#check-vt-at-debug-startup).
  Check linkage, the isolated probe and a live mixed split separately.
- Follow the [native test rules](09-quality.md#native-test-suite) for visible work.
  A private verification copy proves only the tested build.
  Repeat affected checks on changed inputs and collect release evidence against the final candidate.
- Stop the affected phase for an unexplained difference, a new crash or a stated stop condition.
  Report the evidence for the operator to decide whether to continue, wait or keep the engine.

#### Phases

Slice 9 covers phases 2 through 8 and the [backend tests](#tests-of-the-new-backend).

##### 2. Windows and performance

- [ ] Verify the [first key after Undo](09-quality.md#native-test-suite) on both backends in a new signed verification copy before continuing the window checks.
  The previous copy restored the readers and visible rows with the default timeout, but neither pane received `d`.
  Only the right pane received `e` after Command-Option-Right.
  The new regression failed before the close path passed the previous focus target to Undo and passed afterward in the native test host.
  Require the first key in exactly one focused reader without a focus shortcut, then check reload, resize and zoom.
- [ ] Physically drag the last pane into another window, then immediately reload and resize it.
  The automated drag stopped when another window covered the target.
  Check PTY and renderer width against the fitted grid after each change.
  Compare tear-off and Undo on screen.
  In hidden windows the restored tree lacked a window for the returning pane.
  Verify ownership, focus and input after the window becomes key, replacement with the same UUID, collapse, zoom and Undo.
  Preserve the native scroll view of each live pane and keep both delays in `closingANeighborDuringASplitLeavesTheKeysInTheNewPane` as regression tests.
- [ ] Run one visible pass with sessions off.
  Verify one shell and a visible first frame, then check that only the intended pane receives input.
  Cover clicks, sheets, split moves, the palette, notifications and window changes.
  Closed views must never reclaim focus.
  At both scales, check that the display link starts after idle, stops after a clean tick and restarts on tab return.
  Require the last synchronized frame after collapse and no blank frame after a tab switch, Mission Control or a window preview.
  Inspect Surface, Keyboard and Terminal IO and verify that password prompts leave no captured input.
- [ ] Trace creation, layout and attachment on screen before changing shell integration.
  Earlier traces placed most of the Bash and Zsh split gap before `login`.
  Preserve the first fitted grid and handle panes moved or closed before layout.
  Repeat the [ordered split traces](16-rebuild.md#acceptance-budgets) on the current scroll view implementation.
  Compare first and later prompts with sessions on and off.
- [ ] At 120 by 36 cells, measure unmapped graphics memory and IOAccelerator allocations across repeated prints and returns to idle.
  Compare one and ten panes, separating app and session footprints.
  Trace idle CPU and wakeups with one and five tabs, password detection active and equal polling intervals.
- [ ] Profile bulk output at 120 by 36 cells with sessions off, from the compact print in `83` through the cursor reply.
  Isolate reader wakeups in `142` with sessions off, then repeat `83` with sessions on.
  Report session CPU separately.
  Test batching only available bytes without waiting for the parser, a timer or a full buffer.
  Protect short replies, 3 KiB bursts and the complete tail at exit.
- [ ] Match or beat engine CPU per full-frame change for `update-words` and `update-mixed`.
  Profile row splitting, CoreText shaping, tile lookup and object release across renderer threads.
  Check retained memory before changing the cache.
  Verify every distinct frame, including the pixel and missed-update controls.

##### 3. Text and display scales

- [ ] Finish [stock rendering comparisons](16-rebuild.md#text-against-stock-ghostty) with `129`.
  Verify independent 1× and 2× displays on one host and test capture in a separate window first.
  At 1×, compare the whole page, partial selection and clearing, emoji block cursors, mixed direction and SGR 5 with the blink control.
  At both scales compare ink beyond styled, inverse and wide cells.
  Record a reason for every remaining difference and preserve YEN’s approved colors.
  At 2× the selection checks passed, but 26 unselected Display P3 cells still exceeded one channel step.
  Only emoji and U+0378 exceeded two.
- [ ] Repeat synchronized changes to font size, style and family with equal window dimensions.
  The earlier 2× windows differed by four points in each dimension.
  Verify the grid, shell size, restored text and selection colors, including reloads at 1×.

##### 4. Configuration and key bindings

- [ ] Change system appearance in a guest with mode 2031 enabled.
  Allow the guest’s Automation request for System Events before starting the control with the mode off.
  A targeted click left the prompt open, so confirm the change in AppKit before counting reports.
  Require one `CSI ? 997` report from a direct pane even when settings reapply.
  Check the engine separately for duplicate reports on reload.
  Preserve the changed-default control for the two readers.

##### 5. Input and accessibility

- [ ] Check VoiceOver with pane headers on and off during split, divider resize and collapse.
  On both backends macOS destroyed the old text and scroll elements on split and collapse, but kept them on resize.
  With headers, the first visible row stayed fixed and the tested viewport lost two rows until collapse.
  Verify speech continuity separately from native view reuse.
- [ ] Read selected scrollback in both panes with VoiceOver.
  Include repeated words, a flag, a combining accent, a rectangle and output changing during speech.
- [ ] Repeat long composition with a real input method in both backends.
  Verify candidate window placement at the cursor with combining marks and a wide character at the right edge, including after a display change.
  Stop if a library defect blocks a common layout or input method.
- [ ] Verify physical keys during a [blocked paste](16-rebuild.md#state-isolation-in-the-guest) in both backends in a disposable guest.
  The signed verification copy passed the scripted check with sessions off.

##### 6. Processes and sessions

- [ ] Confirm the [login checks](16-rebuild.md#terminal-backend) on a positively identified direct pane.
  All four desktop and shell launches passed the account, hushlogin, logical directory, argument and environment checks.
  Preferences selected direct panes, but the thread names did not identify the active backend.
  Verify the backend with a known engine control before repeating the literal and quoted commands.
  On loader changes repeat the `XDG_DATA_DIRS` checks with Bash, fish, Elvish and Nushell in readable and search-only folders.
- [ ] Check inherited variables from a real Xcode launch on the development Mac.

##### 7. Product features

- [ ] Run the native suites, guest automation and workspace rows on direct panes.
  Cover windows, tabs, splits, Quick Terminal, search, links, clipboard questions, notifications, AppleScript, Shortcuts, restore and quit.
  Stop if a clipboard question freezes the window or a `2.000` session disappears at quit or update.

##### 8. Images, effects and actions

- [ ] Check Kitty images, background images, opacity, blur and custom shaders in a visible engine-free developer build.
  Verify blur and shader changes during resize.
  On changed inputs repeat [the executable and CLI tests](16-rebuild.md#build-without-the-engine) together.
  Require all 409 executable answers, the three no-action cases and the nine terminal drawings.

#### Tests of the new backend

Keep the [27 test families](16-rebuild.md#test-families-of-a-direct-pane) and their negative controls.
Preserve all 55 reference checks, including AppleScript and rendering, and the matching `e8472f12` archive and `e96bf385` guest records outside the runners’ output paths.
Repeat affected checks when inputs change and track invalid configuration, restored tab selection and leak growth separately.

- [ ] Capture the child process tree, state and output before the timeout in `HostLaunchSettingsTests.aShellCommandExpandsWordsAndADirectOneDoesNot`.
  Leave the observer active during the full suite.
  The stall did not recur in 20 isolated pairs or 160 pairs across four parallel workers.
- [ ] With an authorized guest account, close a pane running its own `sudo` command.
  Verify that the process ends and the next pane retains its terminal without YEN signaling another user’s child.
- [ ] Run a separate direct Debug diagnostic for [group 6a](16-rebuild.md#person-checks).
  Verify the build inputs and active backend.
  `54 --vt-release` marks a scratch build that the official recorder refuses.
  Preserve that refusal and check more than 100 classes, zero leaked YEN classes and no leaked-byte growth from round 10 to 50.
- [ ] Investigate the unidentified macOS report from the interrupted guest run.
  A fresh comparison was clean, but the first inventory captured only a count.
  Repeat the interrupted steps with `scripts/manual/12-check-recent-crashes.sh` on both fresh report folders.
  Compare new macOS headers with archived YEN and zmx binary IDs before deleting the clone.
  Reject new private reports and keep ambiguous or missing results open.

#### Slice 9 decision

- [ ] Repeat the [quiet comparison](16-rebuild.md#quiet-session) on each design, including [key to screen](09-quality.md#key-to-screen).
  The earlier split measurements predate the scroll fix and key-to-screen warmup yielded no score.
  Adding a frame of delay must measure slower and redrawing all rows must cost more.
  Report values and ranges to the operator.
  Continue when text matches apart from documented differences and speed ranges overlap or beat stock Ghostty.
  After two different designs with a worse nonoverlapping result, stop for the operator to decide.

#### Switch the default

- [ ] Slice 10 turns on direct panes in every build.
  Pass the gates, native suites and guest runs on that default before removing the engine.
  Launch separately with `keybind = chain=new_tab` as the first setting in a config file and in a theme.
  With the default configuration, verify a visible window and working pane in a guest with [the engine tree absent](16-rebuild.md#build-without-the-engine).
  A menu-only launch does not count.
- [ ] For family 25 crash the app in a guest and match `+crash-report` to the same macOS report found by the recent crash checker.

#### Remove the engine

Slice 11 can prepare inventories and reference captures now.
Retire the engine only after slice 10 passes.
Keep user files and the MIT and component notices for everything that stays.

- [ ] Freeze the final engine answers and frames before removing live comparisons.
  Reuse the 80 recorded answers in `EngineAnswers.json` and verify them against the pinned engine before removal.
  Include `83`, selection, reloads and the last engine size, startup, memory and throughput measurements.
  Compare the new build on the same workload and stop for operator review on a nonoverlapping regression.
- [ ] Remove `YENKit`, its mirror, patches, branding, Zig overlays, backend, redundant interface, build switches and obsolete runners.
  Update the tracked project, `54`, `scripts/rebuild/lib/vt-debug.ts`, `scripts/rebuild/lib/vt-static.ts` and `linked-engines`.
  Build with the mirror absent, verify the header and linked versions agree and fail if a second engine returns.
- [ ] Replace the mirror in `04`, the vendor flow, [publish step P1](../.agents/skills/update-yen/references/zip-publish.md) and the prerequisites in [AGENTS.md](../AGENTS.md).
  Choose how to review upstream changes without a permanent mirror while preserving [both upstream audits](04-security.md).
  Remove the engine cross-check from [theme review](02-design-system.md#upstream-theme-review) and retain direct archive and package checks for each changed collection.
  Remove `msgfmt` from environment validation and host pins once its last build consumer is gone.
- [ ] Move both Elvish and Nushell data path patches with the engine capture before deleting `scripts/lib/engine-prep`.
  Update `yen-app/share.json`, release, vendor and native component path checks together.
  Preserve the name rules in `prepare-engine.sh` and `brand-urls.sed` for `inherited-merge.ts` before retiring their sources.
  Moving the shell patches early breaks test `567` and leaves subsequent edits outside the digest.
  Repeat `713`, `792` and both full shell loaders.
- [ ] Move `171` and the `08` notice checks to the signed VT sources and `yen-vt/shader-inputs.json`.
  Remove only engine-exclusive entries.
  Retain Highway, simdutf, uucode and Wuffs as referenced by `ToolLibraries.txt`, plus glslang and SPIRV-Cross.
  Verify the full uucode archive digest and Zig package hash before reading the two licenses absent from the dependency archive.
  Retain the three font licenses and include `minisign` when checking signed inputs.
  Rehearse `08` without the engine using the isolated [parked change](#parked-branches).
  Require a clean run on the candidate after renewal.

##### Removal inventory

Repeat the full Bun suite without the engine tree and search for remaining dependencies.
Keep each behavior and negative control until its requirement changes.

- Retire tests `152`, `200`, `475`, `692` and `739` with the engine preparation.
  Retire `10-update-ghostty.sh`, `136`, `138`, `139` and the app’s `KeyEventSynthesizeTests` after confirming equivalent pane coverage.
- Rewrite the patch and surface checks in `45`, `163`, `267`, `457`, `738` and `742`.
  Keep recorded answers for `755` and `761` and use signed archives for upstream text.
- Adapt the checks that depend on the prepared tree or the dual build.
  - Check vendor, gate and input tests `119`, `120`, `123`, `127`, `138`, `139`, `145`, `171`, `190`, `192`, `194`, `203`, `206`, `212`, `216`, `231`, `245`, `246-bundled-themes`, `250`, `255`.
  - Check app and runtime tests `430`, `434`, `441`, `442`, `466`, `467`, `500`, `517`, `520`, `545`, `567`, `586`, `595`, `610`, `640`, `649`, `727`, `736`, `772`, `790`, `795`, `798`, `799`.
  - Preserve positive detection of engine types in `798` and `799` with fixtures.
  - Remove obsolete paths in `153`, `282`, `384`, `386`, `443`, `469`, `476`, `478`, `479`, `641` and `794`.
- Update scripts `03`, `04`, `05`, `14-vendor.sh`, `42`, `gen-third-party-notices.ts`, `native/01` and the vendor skill.
  Review rebuild scripts `08`, `20`, `21`, `54`, `86` through `88`, `100`, `132`, `133`, `135` and `140`.
  Check remaining users of `zig-sdk-workaround.sh` before retiring the engine build.
  Preserve the zmx and metadata controls when replacing mirror checks.
- Replace engine types in `RemoteHostsPaletteContractTests`, `TerminalPresentationSettingsTests`, `WindowBorderRenderingPolicyTests`, `TerminalViewContainerTests`, `SurfaceView_SearchStateTests` and `TerminalChromeAppearanceTests`.
  Replace live comparisons in `AppKeysTests`, `TypedConfigTests`, `DirectSessionTests`, `DirectSurfaceTests`, `DirectWindowTests` and `DirectFrameTests` with verified references.

#### Final audits

- [ ] Slice 12 requires a line-by-line review of everything that ships, including the removal changes.
  Check defects, unnecessary cost and duplication, then run all gates and native lanes together.
- [ ] Reproduce and fix the three observed defects.
  Preserve non-UTF-8 argument and environment bytes in `+ssh`.
  Avoid quadratic loading of large key binding sets.
  Restore the password lock cursor with echo off in canonical mode and a noncanonical control.
- [ ] Reproduce or dismiss these code review leads before changing behavior.
  - Test extreme image sizes, widths over 16,384 pixels, tiny line styles and extreme key sequence numbers in executable actions.
  - Check whether bells, titles or directory reports can fill the main queue.
  - Add two SSH cache entries concurrently and check that both survive.
  - Compare link padding and inverse full block colors with the engine.
- [ ] Have independent reviewers read every change since the first audit, including the whole new backend.
  Close each verified defect and compare [agreed removals](00-foundation.md#decisions) with `tests/fixtures/removed-names.ts` and the final bundle.

#### Checks of the last changes

- [ ] Slice 13 uses a verification copy to review all app and website surfaces in light and dark mode.
  Fix alignment, spacing, wording, contrast, focus and motion until two consecutive walks find nothing.
  Check palette accent text against its actual light gray background at 4.5:1.
- [ ] Check full screen with an update visible.
  Exercise Settings reset, rollback, outside edits, linked files and a failed save.
- [ ] If an isolated guest has verified microphone input, try Dictation with only Accessibility and Microphone.
  Otherwise defer this experiment until after release.
  Cover on-device recognition, insertion, partial recovery, missing models, foreground and background first use, denial and revocation.
  Only the active app may request an undetermined permission.
  Keep [current permission checks](11-speech-to-text.md#permissions) until the shortcut, transcript and insertion work without Speech Recognition.

#### Renew the records

Seven tests currently fail across `240`, `245`, `252`, `253` and `256`.
The [batch checker](../scripts/rebuild/137-gate-batch.ts) rejects four changed diagnostics in `245` and `256` even on the unchanged base.
Keep the frozen digests until renewal.

- [ ] Prepare the candidate inputs before signing.
  Review [the parked dry run](#parked-branches) and the private guest and fixture fixes saved with `dbcfee647` for tests `208`, `253`, `605`, `643` and `724`.
  Set the shared parent modes explicitly in [test 605](../tests/605-private-state-folders.test.ts) and verify both `umask 022` and `umask 077` before recording its digest.
- [ ] Make the crash folder checks in `guest-sessions.ts`, `guest-auto.ts` and `reports()` in `guest-run.ts` fail on unreadable folders, inaccessible parents and symlinks.
  Renew the three affected `au-shell` records with the candidate.
- [ ] Refresh the candidate gates, bundle inventory and offline matrix, including the component notice, test `171`, `13-scan-artifact-fingerprints.sh`, `bundle-required-resources.sh` and `151-recent-crash-gate.test.ts`.
  Renew guest config, automation and signed receipts for the same inputs.
  Remove the batch failure list and its digests once the records are renewed.
  Require a clean full suite.

#### The build that ships

- [ ] Reconcile the changes on `main` with the release branch before freezing candidate inputs.
  Confirm that publication can fast-forward and that the reviewed commit still passes the native lanes and both design walks.
- [ ] Once authorized, follow the [signing order](16-rebuild.md#from-a-commit-to-a-candidate-ready-for-signing) from step 1, including for repeats.
  For the same 84 theme changes in `ghostty-themes-release-20261221-150527-81b7607.tgz` (81 additions and 3 changes), record the approved `--keep` under the new run ID.
  Ask only if the list differs.
- [ ] Build and notarize the final candidate and run the release gate with every negative control.
  Freeze `hostInputPaths` in `scripts/rebuild/lib/host-inputs.ts` until publication.
  Never launch the signing original or the app inside the image.
  Use the required matching copies for tests.

#### Acceptance matrix

Use [the row checks](16-rebuild.md#what-a-row-waits-for) as the single list of individual proofs.
Run `bun scripts/rebuild/124-row-waits.ts --check` for current totals and `--release` before publication.
Of 251 rows, 145 pass and 106 are pending.
Of those pending, 57 need only runs, 10 need only suites and 39 need a person, sometimes alongside other evidence.
104 rows need work before publication and two require the live release.
These are evidence requirements shared by the tasks below.

- [ ] Record the native lanes for the candidate and run every outstanding automated check against the required build.
  No row is waived.
  Require [all three runtime captures](16-rebuild.md#captures) to pass `102 --check` and `13-runtime-capture-rows.ts --check`.
- [ ] Renew `98-guest-config`, test `240` and all five `cp-candidate` path cases.
  Invalid UTF-8 in `font-family` must name the setting and exit 1 during validation.
  Display the configuration, open a pane and preserve the original bytes.
  For scripted quit, verify tab two stays selected before closing the split, after closing it and after relaunch.
  Require the split to remain closed and the no-save control to differ.
- [ ] Run [the app actions](16-rebuild.md#build-without-the-engine) on the signed build for `169` and family 22.
  Record `GFB-cli.boo`, `GFB-cli.crash-report` and `GFB-cli.show-config` again with `20 --yen-app`.
  For family 25 resolve the crashing function with `atos` and the archived dSYM.
- [ ] From Hosts on the signed build attach to another Mac, lose and regain the link and restore the pane after relaunch.
  Check a stall, detached output, a fresh reply from the same process, [terminal identity](04-security.md#terminal-identity) and terminfo before and after reattachment.
  Verify the optional SSH helper falls back to `xterm-256color` if terminfo installation fails.
  In group 5d stage four commands on the authorized virtual Mac, execute none and stage nothing with remote focus.

#### Runtime weight

- [ ] Measure the signed app against stock Ghostty and `1.313` in one quiet session with agents paused under `/benchmark`.
  Report size, launch, idle CPU and wakeups, memory with one and ten panes, key to screen, pane to prompt and scroll throughput.
  `83` measures key to shell only.
  If sessions or the rounded pane clip limits the result, test a `ReleaseFast` zmx and corner covers.

#### Release rehearsal

- [ ] Run [the automated rehearsals](16-rebuild.md#update-rehearsal) with the notarized archive and Sparkle signature.
  Require `ur-fresh`, `ur-update`, `ur-controls` and `ur-old`.
- [ ] Check each update state, Restart to Update with Settings in front, a minimized window and another Space, one capsule with native tabs, a quiet failed check and the palette row.
  Verify that quitting after Download installs the update.
  Close a pane, quit within 30 seconds and relaunch with restoration enabled.
  The closed pane must stay closed.

#### Public surfaces and documentation

- [ ] In slice 13 prepare the copy and list changed screens.
  In slice 14 recapture affected manual screenshots and check the homepage, manual, blog, release notes, `public/llms.txt`, privacy and terms against the signed app.
  Keep changes on `rebuild` until publication.
  Edit the copy without individual approvals and omit warnings about `1.313` settings or sessions.
- [ ] Confirm that the signed app no longer writes engine crash records before publishing the disclosure.
  Set `LEGAL_LAST_UPDATED` when the privacy change ships.

#### Operator session

Prepare one checklist for slice 15 and [record only what the operator observes](16-rebuild.md#what-a-person-saw).

- [ ] Complete the [guest sitting](16-rebuild.md#one-sitting-at-the-guests-screen), including privacy prompts, a second account, Keychain, Dictation, sleep and wake, terminal links and Hosts.
  Repeat group 5d in step 4.
  Check English menus, Settings, panel and alert with the app language set to Arabic.
  Run `ur-click` and `ur-next` in steps 12 and 13.
  Check English Updater text on a non-English system during the simulated `1.999` to `2.000` update.
- [ ] Complete both [hardware checks](16-rebuild.md#checks-by-hand-on-this-mac) by disconnecting a dictation headset and a display.
  Move a pane across displays on different graphics chips.
  Test blur, search, the inspector, a pane without vsync, two saved sessions side by side, real composition and VoiceOver.
- [ ] Check native full screen, the Quick Terminal slide at each edge and `quick-terminal-screen` with two displays.
  Check the system beep, notifications, Dock attention and badge, and a global shortcut in another app.
  At a password prompt verify the shield and confirm that other apps receive no keys.
  After the close question check that typing reaches the neighboring tab.
  Review the finished pages once.
- [ ] After the installed walkthrough repeat the recent crash check.
  Verify all six update rehearsals against the final appcast digest and every human and automated receipt against the image.
  Rehearse [P1 and P2](../.agents/skills/update-yen/references/zip-publish.md) in an isolated copy of the main checkout after the sitting.
  Stop before P3.

#### Publication

- [ ] The operator starts publication with `/update-yen publish` only after every required check above passes.
  Only the two live rows and the expressly deferrable Dictation experiment may remain open before publication.
  Stop on a skipped step, an empty receipt or an unexplained warning.
  Keep the previous signed artifact available to ship the last good code under a higher build number.
  Halt the rollout on data loss, permission drift or a regression against the `1.313` measurements that the operator has not accepted.

- [ ] `operator` Merge into `main` and deploy with the release.
  Verify the serving commit and the live pages.
  Run `YEN_VERIFY_PUBLISHED_ROWS=1 bun run test:prod` and require the receipt for `EPV-signing-notarization` and `EPV-download-route`.
  Require `tests/10-production.prod.ts` to run `scripts/06-verify-download-links.sh` successfully and verify all three live app redirects.
  Require a 308 from both `/docs/config` and `/docs/config/reference` to `https://yen.chat/#guide`.
  Require a 308 from `/docs/install/release-notes/<version>` to `https://blog.yen.chat/releases`.
  Check the final destinations after promotion.

#### After publication

- [ ] `operator` Delete `yen-rh-base` from the second Mac after the live checks pass.
  Retire the release worktrees and branches only after checking ownership and preserving unique work.
  Keep `main`, `rebuild` and concurrent work intact, then remove the completed plan.

#### Parked branches

Keep both local branches backed up outside the working tree until their prerequisites hold.
Remove each branch and its row when its change lands.

| Branch | Scope | Condition |
|---|---|---|
| `parked/dry-run` | Engine-free `notice-pins` and an `/update-yen` rehearsal that stops before signing | Integrate with candidate renewal because the gate tracks four more inputs. |
| `parked/web-1313` | Two missing blog weeks and layout fixes for `1.313` | Separate from `2.000`. Wait for a clean `main` suite and an explicit deployment request. |

### After 2.000

- [ ] Rehearse the inherited-file merge on the next real upstream pin in a disposable checkout.
- [ ] Compare Settings opening and pane switching with `scripts/manual/41-settings-latency.ts` in signed verify copies on a quiet Mac.
  Alternate the versions for at least 5 runs each, and report the median, range, load and limiting factor.
- [ ] `operator` Move the retired local `yen-tunes/` folder to the Desktop.
  It holds a real environment file, so no agent moves or deletes it.

### Ghostty feature baseline decisions

Track current-engine baseline decisions here.
The direct backend keeps custom shaders and the inspector.
A new line states its decision and names the [baseline rows](../rebuild/rows/ghostty-baseline.jsonl) it answers.

---
## WATCH

- Check each new `libghostty-vt` release for fixes to the [known gaps](16-rebuild.md#terminal-backend).
  If upstream releases a renderer library, pause renderer work and compare it first.
- Watch for [Ghostty’s move off GitHub](https://mitchellh.com/writing/ghostty-leaving-github).
  Update the forge adapter in `scripts/lib/upstream.sh` for `/update-yen` when it moves.
