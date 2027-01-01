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

Build one macOS app around a signed public release of `libghostty-vt`.
YEN owns rendering, fonts, configuration, key bindings and process management.
See the [rebuild guide](16-rebuild.md#terminal-backend) for the design and known gaps.

`2.000` is a reset ([Decisions](00-foundation.md#decisions)): the product is judged as an app built from the ground up, and the only promise to a `1.313` user is that the update installs and the app runs.
No item below may add migration code, a compatibility path or a stub for an earlier version, and an item that only proves continuity of `1.313` state, parity with `1.313` or a return to `1.313` is retired, not worked.

#### Ship bar

`2.000` ships when each of these is true, and nothing else blocks it:

1. The app links one terminal library, a signed public release with the fix of upstream issue 15464, and builds with the engine tree absent and nothing left that only the engine needed.
2. The declared gates and the native lanes pass on the tip that ships.
3. The release gate passes on the signed build, and each of its controls fails.
4. The guest runs of the features that ship pass on the signed build.
5. In a guest, a fresh install works, and a populated `1.313` updates through Sparkle, launches and opens a pane.
6. Two design walks in a row find nothing, and the operator has done the one [hands-on session](#order).
7. The size and speed measurements are recorded, and the public pages describe the app that ships.
8. The [final audits](#final-audits) are closed: every line that ships has been read, and the design round is done.

The operator starts the release only when no item above [Publication](#publication) is open.
A signed-build, release-gate or guest record counts only when it names the app that ships.

#### Slices

Seven slices remain on `rebuild`.
Resume at slice 9 with the measured gaps in [phase 2](#phases), then repeat the affected comparisons.
Keep the engine as the default until slice 10.
Remove a slice when its last line below is done.
Landing numbers identify batches of commits, separate from these slice numbers.
Close a line only after review, verification and integration on `rebuild`.

| # | Slice | Checks | Can start |
|---|-------|-------|-----------|
| 9 | Resolve the measured gaps and verify direct panes on screen and in guests | [Phases 2–8](#phases), [backend tests](#tests-of-the-new-backend) | In progress |
| 10 | Make direct panes the default | [Phase 9](#phases), [backend tests](#tests-of-the-new-backend) | After 9 |
| 11 | Remove the engine and its dependencies | [Phase 9](#phases), [removal inventory](#tests-of-the-new-backend) | Prepare now. Remove after 10. |
| 12 | Read every line and complete the independent audit | [Final audits](#final-audits) | After 11 |
| 13 | Review the design and prepare the pages | [Final audits](#final-audits), [last changes](#checks-of-the-last-changes), [public surfaces](#public-surfaces-and-documentation) | After 11, alongside 12 |
| 14 | Verify the signed candidate, guest runs, measurements, pages and automatic updates | [Acceptance](#acceptance-matrix), [build](#the-build-that-ships), [runtime](#runtime-weight), [rehearsal](#release-rehearsal), [screenshots](#public-surfaces-and-documentation) | After 12 and 13 |
| 15 | Complete one hands-on session and await the release decision | [Checklist](#order), [publication](#publication), [cleanup](#after-publication) | After 14 |

Development can continue while the release waits for a signed public version of `libghostty-vt` newer than 1.1.0 that fixes upstream issue 15464.
Before shipping, replay the issue stream in the comparison and both pane runs on that release.

#### Parked branches

These branches exist only on the maintainer's Mac, because none may land yet.
Work in the one `rebuild` worktree, and delete a branch and its row when its change lands.

| Branch | Holds | Lands when |
|---|---|---|
| `parked/dry-run` | The `notice-pins` gate without the engine, and a dry run in `/update-yen` that stops before signing | The candidate records are renewed: the gate reads 4 more files, which adds 4 findings to the old record. The engine-free rehearsal passed with 39 of 39 controls. |
| `parked/web-1313` | 2 missing blog weeks and layout fixes for the website of `1.313`, based on `main` | The whole suite of `main` passes and the operator asks for the deployment. 18 desktop record tests fail on `main` without this change too. |

#### Order

Land reviewed commits in batches, and run the full gates once for each batch.
Run the automated checks on the signed build before the hands-on session.
After the session, verify all six update rehearsals against the final appcast digest, and every other signed and hands-on result, before asking the operator to publish.

Prepare one checklist for the operator to use in one session with the final signed build.
Include:

- a pane moved between two displays, one of them on another graphics chip;
- the two checks by hand, the guest session and a review of the finished pages;
- the inspector, blur, search, a pane without vsync, two saved sessions side by side, a real input method and VoiceOver;
- native full screen, the slide of the Quick Terminal at each edge, and `quick-terminal-screen` with two displays;
- the system beep, a notification, and the attention and badge of the Dock icon;
- secure input: the shield at a password prompt, and other apps that then get no keys;
- a `global:` key pressed in another app, and typing after the "Close Tab?" question, which must reach the neighbor tab.

Use the private verification copy of the build under test for slice 9 only.
Reserve final signed evidence for slice 14 and the operator session for slice 15.
An item marked `signed` needs the signed build, and one marked `operator` waits for a person.
For each item, trace the changed contracts to their source commits, tests and raw evidence, and repeat the affected runs after any input change.
A missing result, an empty suite or an unexplained skip keeps the item open.
Use the signed verify copy and the [native test rules](09-quality.md#native-test-suite) for anything on the screen.
See [testing on the second Mac](09-quality.md#testing-on-the-second-mac) for access, screen checks and parallel work.
For a check of display scale, use one host with two independent displays and verify both backing scales first; the second Mac comes first, then this Mac.
Verify the capture command on a separate test window before using a Mac for a visual comparison.
Run the three terminal comparisons on one quiet Mac with no guest or build running.

#### Rules of the phases

This work makes YEN worse if a feature of Ghostty disappears without an answer from the operator, or if YEN owns code that the library already provides.

- Each phase ends with an app that starts and a commit with its proof.
  Run every declared gate and keep every test active.
  Verify the full [pane inventory and concurrency checks](16-rebuild.md#check-the-vt-pane) in both modes.
  A development checkpoint may carry only candidate failures reproduced on the unchanged base with the same tests and findings.
  Record both revisions, the failing checks and the evidence for each comparison.
  New failures, missing results and unrelated failures block the checkpoint.
  All gates must pass before release.
- The current engine passes the native lanes until slice 10, so the app on that engine stays a real fallback until then.
- Freeze the engine pin during the work, and move the library only on purpose.
- Repeat [the comparison](16-rebuild.md#run-the-comparison), [both pane runs](16-rebuild.md#check-the-vt-pane) and [the Debug startup checks](16-rebuild.md#check-vt-at-debug-startup) after a change of the library, the pane or their runners.
  Verify linkage and the isolated probe separately from startup in the signed verification copy.
  Keep startup and the mixed split open until the live checks pass on that build.
  Stop at a new crash or a difference that no upstream commit explains.
- Each proof has a control that must fail.
- A stop ends the work on its phase and brings the measured facts to the operator, who changes the requirement, waits for upstream or takes the fallback.
- When upstream releases a renderer library, stop and compare it before writing more renderer code.
- A security fix that cannot wait ships as `1.313.x` from `main`.

#### Phases

For each suspected app issue, reproduce it first in the signed verification copy.
Fix one area in one branch, and let a reviewer who did not write it read the change.

- [ ] **2. One fast pane.** A pane on the new backend is drawn with Metal, a glyph atlas, dirty rows and a render thread.
  - [ ] Slice 9, on the screen, in one pass of the [signed verify copy](16-rebuild.md#check-vt-at-debug-startup) with sessions off:
    1. Startup opens no extra shell, and the first frame shows.
    2. Each pane receives only its own input across clicks, sheets, split moves, the palette, notifications and window changes, and a closed view does not take focus back.
    3. The real display link starts after idle, stops after a clean tick, and starts again on return from a hidden tab, at both display scales.
    4. The input method's own window sits at the cursor with combining marks and a wide character at the right edge, also after a display change.
    5. A collapsed split returns with its last frame during synchronized output, and a hidden tab returns without a black or blank frame, also after Mission Control or a window preview shows it.
    6. The inspector of a direct pane shows its Surface, Keyboard and Terminal IO panels, and keeps nothing at a password prompt.
  - [ ] Slice 9: reduce the cost of opening and keeping a direct pane.
    Start with the first split, then measure later splits with the [same workload](16-rebuild.md#acceptance-budgets).
    Most of the gap in Bash and Zsh with sessions off came before macOS created the `login` process.
    In offscreen Bash splits with sessions off, the direct pane got its first positive size before window attachment.
    It opened with the fitted grid at attachment, while the engine started before layout and resized later.
    Holding the size back delayed only the direct pane until release or the background startup deadline.
    Trace creation, layout and attachment on screen before changing shell integration.
    Preserve the first fitted grid and the checks for panes moved or closed before layout.
    Five measured rounds put the first Zsh prompt on direct panes behind stock even with sessions off.
    The direct ranges with sessions on and off overlapped for both the first split and later splits.
    Repeat the [ordered split traces](16-rebuild.md#acceptance-budgets) on each new design.
    Both a flat layout and anchored views sometimes lost focus when a neighbor closed.
    Keep the [scroll view of each live pane](16-rebuild.md#terminal-backend) across splits while testing the startup cost.
    Compare tear-off and Undo on screen, including whether the returning pane gets a window and responds after the window becomes key.
    In both hidden builds, Undo restored the source tree after a tear-off but the returning pane still had no window.
    Repeat `closingANeighborDuringASplitLeavesTheKeysInTheNewPane` with both delays.
    In six right splits per build, both backends kept the same shell, visible rows, focus and keyboard input before and after the change.
    On both backends, macOS reported destruction of the surviving pane’s old text and scroll accessibility elements on split and collapse.
    Resizing the divider preserved those references.
    The external references also changed on the neighbor and survivor panes in the new build.
    With pane headers enabled, both backends kept the group labels, first visible row, focus and typed input.
    The header reduced the viewport by two rows, so the check for an unchanged last row failed.
    Collapsing the split restored the original row range.
    Check VoiceOver continuity with headers on and off, separately from native scroll view reuse.
    On screen, drag the last pane into another window, then immediately reload and resize it.
    Use a physical drag for this check.
    The focus check stopped the automated drag when another window of the app appeared above the target.
    Check the PTY and renderer against the fitted width after each change.
    With a stale scroll view, a hidden window sometimes kept 117 columns where only 48 fit.
    Requiring the scroll view to own the pane kept the PTY and renderer at the fitted width in 12 repeats.
    A restored pane can reuse a UUID while the scroll view still holds the old instance.
    In a visible build, verify pane ownership, focus and input after replacement, moves, collapse, zoom and undo.
    Repeat the quiet comparison before claiming a speedup.
    At 120 by 36 cells, compare unmapped graphics memory and IOAccelerator allocations across repeated prints and returns to idle.
    The direct app used more memory than stock after one pane went idle and less at ten panes with sessions off.
    With sessions on at ten panes, the app alone used less memory than stock.
    Adding the separate session processes put the total above stock.
    Report both footprints again after each change.
    Trace idle CPU and wakeups with one tab and five tabs, keeping password detection active.
    In the isolated focused host, the repeating timer polled more often, used fewer instructions and recorded more interrupt wakeups.
    Match the polling interval after each check and isolate work that only the windowed app does.
  - [ ] Slice 9: profile bulk output in the direct pane with sessions off.
    Use the compact print in `83` through the cursor reply at the stock size of 120 by 36 cells.
    In the instrumented `142` probe, bulk output averaged about 1 KiB per read.
    Reading again immediately rarely combined deliveries and increased the instrumented instruction count for small writes.
    In a private probe, synchronous delivery reduced instructions and context switches but made the reader wait for parsing.
    The ranges for process interrupt wakeups overlapped.
    Isolate the cost of waking the reader.
    Waiting for 4 KiB or a timer raised the 95th percentile of reply time for 3 KiB bursts.
    Bulk throughput ranges overlapped.
    Try batching only bytes already available, keeping the reader independent of a slow parser.
    Require a prompt reply below the batch limit and the complete tail at exit.
    Repeat `83` with sessions on and keep the session process separate in CPU and memory comparisons.
  - [ ] Slice 9: lay out a full frame of changed rows with no more CPU than the engine.
    Compare CPU time per change for `update-words` and `update-mixed` against the engine on the same quiet Mac.
    Most ordinary runs are new, while mixed text often needs a run that the cache has evicted.
    Creating the CoreText typesetter accounts for most of the time on a direct cache miss.
    Both paths used similar run lengths and font features.
    For 200 distinct mixed-text updates, the two paths’ typesetter call counts overlapped.
    Profile row splitting, shaping, tile lookup and object release across all renderer threads.
    Verify the sequence of distinct images so a missed update cannot look like less work.
    Check retained memory before changing the cache.
    Keep the frame controls and the text and pixel expectations unchanged.

  Repeat the [key-to-screen measurement](09-quality.md#key-to-screen) on a quiet Mac.
  Warmup passed, but background activity prevented a scored run.
  Keep both controls.
  Adding one frame of delay must measure slower, and redrawing every row must cost more.
- [ ] **3. Correct text.** The offscreen tests compare 842 cases with the engine on Macs with and without Osaka Mono.
  Four outline triangles differ by one antialiasing sample.
  - [ ] Slice 9: run `scripts/rebuild/129-render-compare.ts` cell by cell against stock Ghostty at both display scales, with a recorded reason for each difference that stays.
    The operator keeps YEN's own colors for `2.000`, so [the known color differences](16-rebuild.md#text-against-stock-ghostty) are the expected result.
    At 1×, check the whole page against the same reference.
    At both scales, compare ink outside the cell across styled, inverse and wide cells with stock Ghostty.
    At 2×, Select All matched explicit colors inside those cells in both YEN backends.
    Compare partial selection and clearing on screen at 1× using the [same checks](16-rebuild.md#text-against-stock-ghostty).
    At 2×, 13 drags per renderer selected exactly the expected cells, including both directions across wide characters.
    Selected pixels matched stock within one channel step on direct panes and exactly on engine panes.
    No pixel outside the selection changed and all 39 clears restored the full comparison area.
    Across all 14 unselected Display P3 comparisons, the same 26 direct cells differed from stock by more than one step.
    Eleven differed by two steps and only emoji and U+0378 differed by more.
    At 1×, repeat the block cursor on emoji, mixed direction and SGR 5 checks, including the [blink control](16-rebuild.md#text-against-stock-ghostty).
  - [ ] Slice 9: repeat font size, style and family changes during synchronized output.
    Check the grid, shell size, restored text and restored selection colors in equally sized views.
    At 2×, Menlo at 11 points filled the last cell of the 144 by 40 grid in both panes after the shell reported that size.
    The initial windows differed by four points in each dimension.
    Check the [reload differences](16-rebuild.md#text-against-stock-ghostty) at 1×.
- [ ] **Slice 9 decision.** Repeat the [quiet comparison](16-rebuild.md#quiet-session) of speed and memory against stock Ghostty after each design.
  Report the values and ranges to the operator.
  Continue when text matches apart from documented differences and each speed range overlaps or beats stock Ghostty.
  If a result remains worse with no overlap after two different designs, stop for the operator to choose further work or the current engine.
- [ ] **4. Configuration and key bindings.** YEN reads the user's file, resolves themes, reports errors, reloads, and decides which action a key starts.
  Every one of the 214 settings and 89 actions has an answer in `rebuild/vt-config-usage.json` and `rebuild/vt-action-usage.json`.
  - [ ] Slice 9: repeat a real system appearance change in a direct window with mode 2031 enabled.
    Require one `CSI ? 997` report even when the app reapplies its settings.
    Check the engine separately for repeated reports on reload before using it as a reference.
  Control: one changed default fails the comparison of both readers.
- [ ] **5. Input and accessibility.** Keyboard layouts, dead keys, input methods, mouse, selection, paste and VoiceOver work in a direct pane as in an engine pane.
  - [ ] Slice 9: use VoiceOver to read selected text after scrollback in both running panes.
    Include repeated words, a flag, a combining accent, a rectangular selection and output that changes during the read.
  - [ ] Slice 9: repeat the long composition with a real input method in both panes of the signed verify copy.
    The [blocked paste check](16-rebuild.md#state-isolation-in-the-guest) covers scripted input only.
  Stop if a library defect blocks a common layout or input method.
- [ ] **6. Processes and sessions.** YEN's PTY code starts shells, sets up shell integration and wraps panes in `zmx`, which builds from the same signed release as the app.
  Sessions of `1.313` need not attach, but the app must start and open a pane while one still runs.
  Confirm that the original process still answers after the sweep of unused sessions.

  Run these checks in slice 9.
  - A guest with a current Bash, fish, Elvish and Nushell: the real loaders start as in an engine pane, with readable and search-only folders, and leave `XDG_DATA_DIRS` right.
  - A guest account: the whole login path with the username, hushlogin, logical directory, a quoted command and literal arguments, and the inherited variables of a launch from Xcode, the desktop and a shell against the [host environment rules](16-rebuild.md#terminal-backend).
  Stop: a session of `2.000` is lost at quit or at a later update.
- [ ] **7. Product features.** Windows, tabs, splits, Quick Terminal, search, links, clipboard questions, notifications, AppleScript, Shortcuts, restore and quit work with direct panes.
  Proof of slice 9: native suites, guest automation and workspace rows on direct panes, with no skip that lacks a reason.
  Stop: a clipboard question freezes the window.
- [ ] **8. Images, effects and actions.** Kitty images, background image, opacity and blur, custom shaders and the `+actions` work without the engine in developer builds.
- [ ] **9. Switch and remove.** Direct panes become the default, and then the engine goes.
  Delete it when every gate, native suite and guest run of the phases passes on direct panes; no period of daily use comes first.
  Nothing old stays: no fallback, no build switch between engines, and no script, test or document that only the engine or an earlier version needed.
  YEN deletes no file of a user, and the MIT notice and the notices of derived code stay.
  - [ ] Slice 10: turn direct panes on for every build, and pass every gate, native suite and guest run on them.
    Start that build on a configuration file and on a theme that begin with `keybind = chain=new_tab`: until the switch, the engine reads them in the default build, and the launch can hang or stop.
    Open a window of an app built with the [engine tree absent](16-rebuild.md#build-without-the-engine) in that guest run, with the default configuration: its first start had the window turned off and showed only the menus, so no pane of it has been seen.
  - [ ] Slice 11: remove the engine cross-check from the [theme review](02-design-system.md#upstream-theme-review) when the mirror goes.
    Keep the direct archive and package checks and the question about every changed collection.
  - [ ] Slice 11: decide what replaces the Ghostty route of the vendor phase in `/update-yen`: the library route alone, or that route plus a read of Ghostty's changes in an upstream clone without the mirror.
    [The security rules](04-security.md) say that the audit reads both projects.
  - [ ] Slice 11: delete `YENKit`, the mirror, the patches, the branding step, the Zig overlays, the engine backend, the interface with one implementation, the switches and the comparison runners whose records are final.
    Run the whole Bun suite with the engine folder absent, and search the tree for what only it needed.
    Remove only engine-exclusive libraries from the component notice and make the vendor phase of `/update-yen` work without the mirror.
    Move the pins used by `tests/171` and the `notice-pins` gate of `08` to the signed VT sources and `yen-vt/shader-inputs.json`.
    Keep the sections that `ToolLibraries.txt` references for Highway, simdutf, uucode and Wuffs, and the shader notices for glslang and SPIRV-Cross.
    Read the two additional uucode licenses from the full archive pinned by the signed source, because the VT dependency archive omits them.
    Verify the Zig package hash and the full archive digest before using those files.
    Move the Elvish and Nushell data path patches used by `app-share.ts` before deleting `scripts/lib/engine-prep`, and update their paths in `yen-app/share.json`.
    Move those files when retiring the engine capture.
    An earlier move invalidates the capture in test `567`, then leaves later edits outside the engine digest.
    Update the release, vendor and native component path checks together.
    Run tests `713` and `792` against the relocated sources and both complete shell loaders.
    Then `08` must pass on an app without the engine: `notice-pins` is the only gate that refuses it.
    Take `msgfmt` out of `validate-environment.sh` and out of the pinned host tools, because only the engine build runs it.
  Proof: the app builds with the mirror absent, the linked library reports its header's version, and size, launch, memory and speed stand against the last build with the engine.
  Control: `YENKit` back in the link step fails the check.
  Stop for operator review if a regression falls outside overlapping measurement ranges.

#### Tests of the new backend

This work makes YEN worse if a test is rewritten to pass on the new backend, because then it no longer compares anything.

- [ ] Find why two panes in a row neither closed nor showed text for 10 seconds, once, in `HostLaunchSettingsTests.aShellCommandExpandsWordsAndADirectOneDoesNot` on a loaded Mac.
  The programs ran: `login`, or the program that it started, was held until the close, which no test forced yet; a lost terminal, fork, exit event and reader are ruled out.
  The next failure names the child, its state and the bytes it wrote.
  Capture the pane’s own child process tree before the timeout and compare the two launches.
  A terminal that another pane takes away does not explain it: 53 forced losses during the start all closed within 4 seconds.
- [ ] Decide whether a closing pane should end the input of a program that ignores the hangup before it kills it.
  Such a program once finished in 0.46 seconds when it saved at the end of its input; now it sees no end and gets SIGKILL after 2 seconds.
  Ghostty gives it no end either, but waits without limit.
  `revoke` on the terminal is no way to do it: with a program that was still writing it hung, and no new terminal of the whole Mac worked for 9 minutes.
- [ ] Slice 9: run `sudo` with a program as a pane's own command, close the pane, and check that the program ends and the next pane keeps its terminal.
  YEN may not kill a child of another user, and no test can start one without a password.
- [ ] Preserve each behavior and its negative control until its requirement changes, and repeat all release evidence on the final build.
  Set the shared parent modes explicitly in the [crash folder test](../tests/605-private-state-folders.test.ts) when refreshing the signed offline matrix.
  Verify that test with both `umask 022` and `umask 077` before recording its new digest.
- [ ] Repeat affected [reference checks](16-rebuild.md#terminal-backend) when comparison inputs change.
  Keep all 55 checks mapped, including AppleScript and rendering.
  Preserve the `e8472f12` archive and the matching `e96bf385` guest records outside the runners’ fixed output paths.
  Separate unsigned results from signed, guest, operator and later checks.
  Track invalid configuration, restored tab selection and leak growth separately.
  Repeat crash comparisons in an isolated guest.
  Run `12` on both fresh report folders and compare new macOS headers with the archived YEN and zmx binary IDs.
  Reject new private reports and keep ambiguous or missing evidence open.
- [ ] `signed` Repeat `12` on the installed release after its walkthrough.
- [ ] Slice 9: repeat group 6a on the launched Debug build with direct panes; `DirectMemoryTests` does its four checks without the screen.
  Require no growth in leaked bytes between rounds 10 and 50 even if no named classes remain.
- [ ] Resolve the four assertion differences that [the batch](../scripts/rebuild/137-gate-batch.ts) rejects on the unchanged branch.
  Renew the seven added inputs in test `245` and the bundle and offline records in `256`.
  The latter now include the third-party component notice, and the offline records also include test `171`.
  Keep the expected digests fixed until the signed records are renewed.
- [ ] When the signed records are renewed, remove the batch failure list and its digests and require a clean suite.
  Start from the guest script and fixture fixes saved with the private test build of `dbcfee647`, which cover tests 208, 253, 605, 643 and 724.
  Renew the inputs for `13-scan-artifact-fingerprints.sh`, `bundle-required-resources.sh` and `151-recent-crash-gate.test.ts` along with the candidate.
- [ ] Slice 10, family 25: crash the app in a guest and check that `+crash-report` and `12` name the same macOS report.
- [ ] Slice 14: run [`146-app-actions`](16-rebuild.md#build-without-the-engine) on the signed app for `169`, `GFB-cli.boo`, `GFB-cli.crash-report`, `GFB-cli.show-config` and family 22.
  Record the 3 rows again with `20 --yen-app`.
  For family 25, find the function of a crash with `atos` and the archived dSYM.
- [ ] Slice 11: require only the public release in `linked-engines` and eliminate mirror dependencies from `04`.
  This list comes from the imports and paths of each file, and from a run of all Bun tests in a copy without the prepared engine and the files that only serve it.
  - Retire with the engine preparation: tests `152`, `200`, `475`, `692` and `739`, scripts `10-update-ghostty.sh`, `136`, `138` and `139`, and the app's `KeyEventSynthesizeTests`, because the pane package has its own.
  - Rewrite tests `45`, `163`, `267` and `457`, which read its patches, and `738` and `742`, which compile code from the engine's surface class.
  - Adapt these tests, which fail without it: `119`, `123`, `127`, `139`, `145`, `171`, `190`, `192`, `194`, `212`, `245`, `246-bundled-themes`, `250`, `255`, `430`, `434`, `441`, `442`, `466`, `467`, `500`, `517`, `520`, `545`, `567`, `586`, `640`, `649`, `727`, `755`, `761` and `790`.
    `755` and `761` compare with scripts `138` and `139`, so keep the recorded answers as their reference.
  - Remove its paths from these tests, which pass without it: `153`, `282`, `384`, `386`, `443`, `469`, `476`, `478`, `479`, `641` and `794`.
  - Adapt the scripts that name it: `03`, `04`, `05`, `42`, `gen-third-party-notices.ts` and `native/01`, and in `scripts/rebuild` `08`, `20`, `86`, `87`, `100`, `132`, `133` (its coexist check links the engine), `135` (its test tool links the engine) and `140`.
  - Give `RemoteHostsPaletteContractTests`, `TerminalPresentationSettingsTests`, `WindowBorderRenderingPolicyTests` and `TerminalViewContainerTests` types of YEN, because each uses a type of the engine's wrapper files.
  - Give `AppKeysTests`, `TypedConfigTests`, `DirectSessionTests`, `DirectSurfaceTests` and `DirectWindowTests` recorded answers of the engine in place of a live engine pane or reader, because each compares with one.
  - Remove the engine's types from `SurfaceView_SearchStateTests` and `TerminalChromeAppearanceTests`.

Write each new check first, run it on the current app, break the behavior once to see it fail, and only then write YEN's code.
For 23 of the 27 families the current app or its printed list is the reference.

#### Final audits

The operator asked for these audits before `2.000` ships ([Decisions](00-foundation.md#decisions)).
This work makes YEN worse if a refactor changes what a user sees or loses without a test that would notice, or if a cleanup of an inherited file makes the next engine bump harder to merge.

- [ ] Slice 12: read every line of the new backend for defects, optimizations and duplicated code, and run the full gates and native lanes on the combined change.
  A first read has begun, because this code stays when the engine goes; the lines of phase 9 are read again afterward.
  Each fault below was seen in a run and needs its fix on `rebuild`:
  - [ ] `+ssh` changes each byte of its arguments and environment that is not UTF-8.
  - [ ] The time to read key bindings grows with the square of their number, so a theme with thousands of them holds the launch.
  - [ ] Restore the lock cursor at a password prompt.
    Compare canonical input with echo off against a noncanonical control with echo off.

  Each of these comes from reading only; write a failing test first, or drop it:
  - [ ] An image placement of extreme size, a pane wider than 16384 pixels, a line style at a tiny font size, or an extreme number in a key sequence of a `+action` ends the app or stops its drawing.
  - [ ] A flood of bells, titles or folder reports fills the main queue without a limit.
  - [ ] Two hosts that are added to the SSH cache at once lose one of them.
  - [ ] A pointer over a link in a prompt colors the padding, and an inverse full block has another color than in the engine.
- [ ] Slice 12: **finish the second, independent audit of `2.000`**: fresh reviewers read every change made since the first audit, the whole new backend included, and each finding closes before the build.
  A reviewer reads only code that it did not write.
  Check [the agreed removals](00-foundation.md#decisions) against `tests/fixtures/removed-names.ts` and the final bundle.
- [ ] Slice 13: review every running app and website surface in light and dark mode with the existing design system.
  Fix alignment, spacing, wording, contrast, focus and motion faults until two consecutive walks find nothing.
  Known: accent text is tuned to the white window background, so on the palette's light gray it reaches about 4.2:1 of the 4.5:1 it needs.

#### Checks of the last changes

Include these checks in the [design round](#final-audits) with a verification copy.

- [ ] Full screen with an update shown, and in Settings: reset, rollback, an outside change, a linked file and a failed save.

- [ ] Before `2.000`, try Dictation with only Accessibility and Microphone if a clean, isolated guest is available.
  If no suitable guest is available, defer the trial until after release.
  Verify microphone input in the guest first.
  Test on-device recognition, insertion and recovery of partial text after an error.
  Check the unavailable state when the language model is missing.
  Keep the [current permission checks](11-speech-to-text.md#permissions) until the shortcut, the transcript and the insertion work without the Speech Recognition grant.
  Test first use with YEN active and in the background.
  Check that only the active app can ask for an undetermined permission.
  Verify recovery after denial and revocation in each state.

#### Acceptance matrix

This work makes YEN worse if a retired row hides a defect in a feature that ships, or if a kept row forces code for a promise the reset dropped.

Each pending row names what ends it in its `waits_for`: a run, a native suite, a step of the [sitting](16-rebuild.md#one-sitting-at-the-guests-screen) or a [check by hand on this Mac](16-rebuild.md#checks-by-hand-on-this-mac).
No row is waived.
Only the live checks in `scripts/06-verify-download-links.sh` and `tests/10-production.prod.ts` can wait until publication.
Run `bun scripts/rebuild/124-row-waits.ts --release` before publication.

- [ ] `operator` Do the 2 checks by hand on this Mac: a headset that goes away while you dictate, and a second display that you unplug.
- [ ] `signed` Do each run that a row waits for, and record it; [what a person saw](16-rebuild.md#what-a-person-saw) has its own record.
  Renew the config guest record with `scripts/rebuild/98-guest-config.ts` and rerun `tests/240-guest-config.test.ts`.
  In the same run, make a crash folder that cannot be read, that a closed parent hides or that is a link fail instead of counting as 0 in `guest-sessions.ts`, `guest-auto.ts` and `reports()` of `guest-run.ts` in `scripts/rebuild/lib/`; the change voids the 3 `au-shell` records, so renew them then.
  For malformed UTF-8 in `font-family`, require validation to name the setting and exit 1.
  Require successful configuration display, an open pane and unchanged user bytes.
  For scripted quit, verify the second tab stays selected before closing the split, after closing it and on return.
  Require the split to stay closed and the no-save control to change.
  Run the five `cp-candidate` path cases with the signed build.
  In group 5d on the authorized virtual Mac, stage four commands, execute none and stage nothing with remote focus.
  Repeat that check in step 4 of the sitting.
- [ ] `signed` **Attach to another Mac with the app that ships.**
  Two Macs passed an isolated client stall, replay of detached output and a fresh reply from the original process.
  A separate check simulated a transport failure after detach and verified that the same CLI retried.
  Two hidden app processes saved and restored one direct pane over SSH.
  Open the pane from Hosts on the signed build, lose and regain the link, then restore the pane after relaunch.
  Repeat the stall, detached output and same-process checks in that window.
  Check [terminal identity](04-security.md#terminal-identity) and the terminfo entry before and after reattaching to the same session.
  Separately verify that the optional SSH helper uses `xterm-256color` for the connection if terminfo installation fails.

#### The build that ships

This work makes YEN worse if the signed build comes from another path than the tested one, or if a gate keeps passing on files that no longer ship.

- [ ] `signed` Build and notarize the final candidate after the native lanes and both design walks pass.
  Run the release gate and verify that every negative control fails as expected.
  Replace the earlier candidate records and renew the guest evidence for this image.
  In its vendor run, the operator's answer to the theme review for `2.000` is "keep", for the 84 changes of `ghostty-themes-release-20261221-150527-81b7607.tgz` (3 changed, 81 added, none removed).
  When the review lists the same archive and changes, the run records that answer itself with `--keep`, because each record is tied to one run; ask the operator only when the list differs.
  Require [all three runtime captures](16-rebuild.md#captures) and their rows to pass `102 --check` and `13-runtime-capture-rows.ts --check` on the final candidate.

From the new build until it is published, change no host input; `hostInputPaths` in `scripts/rebuild/lib/host-inputs.ts` lists them.
Never open the signed app or the image's app; macOS then marks it, and the finalizer refuses it.
Release signing remains on hold.
A previous approval to repeat a build does not authorize another release signature, notarization, upload, feed change, push to `main` or deployment.
For a repeat, follow the [signing order](16-rebuild.md#from-a-commit-to-a-candidate-ready-for-signing) from step 1, using the reviewed commit.

#### Runtime weight

This work makes YEN worse if a removed poll hides a state change a user relies on, or if a reordered key path changes what a key does.
No speed claim is made before the measurement. [Decisions](00-foundation.md#decisions)

- [ ] `signed` **Measure** the signed build against stock Ghostty and `1.313` in one session on a quiet Mac, with every agent paused and the `/benchmark` rules: size, launch, idle CPU and wakeups, memory with 1 and 10 panes, key to screen (`83` times key to shell only), pane start to prompt, and scroll throughput.
  If sessions or the rounded pane clip is the limiter, test a `ReleaseFast` `zmx` and corner covers.

#### Release rehearsal

- [ ] `signed` Repeat [the automatic rehearsals](16-rebuild.md#update-rehearsal) with the final notarized archive and Sparkle signature.
  Run `ur-fresh`, `ur-update`, `ur-controls` and `ur-old`.
- [ ] `signed` Confirm in the running app each update state, the question of Restart to Update (also with Settings in front, a minimized window and another Space), one capsule in a window with native tabs, a quiet failed check, the palette's update row, and that a quit after Download installs the update.
  On a Mac in another language, look at the window of Sparkle's Updater during an update from 2.000 to a later build: every word in English.
  Close a pane, quit within 30 s and relaunch with window restoration on: the closed pane must not return.
- [ ] `operator` **One sitting at the guest's screen**, from [the checklist](16-rebuild.md#one-sitting-at-the-guests-screen): Setup Assistant, the privacy prompts, a second account, the Keychain decoy, a terminal link click, sleep and wake, Dictation with a real voice, opening Hosts once, and the menus, Settings, an open panel and an alert in English while the app language is Arabic.
  Run `ur-click` and `ur-next` in steps 12 and 13.
- [ ] `signed` Rehearse Steps P1 and P2 of [publish mode](../.agents/skills/update-yen/references/zip-publish.md) in a copy of the main checkout.
  Recheck every human judgment and command receipt against the final image using [the recording procedure](16-rebuild.md#what-a-person-saw).

#### Public surfaces and documentation

This work makes YEN worse if a public page or a document describes an app that no longer exists.
Prepare the copy and identify changed screens in slice 13.
Keep public changes on `rebuild` until release.

- [ ] `signed` Recapture the manual's screenshots that show changed UI, and set `LEGAL_LAST_UPDATED` when the privacy change ships.
  Confirm that the signed app no longer writes engine crash records before publishing the new disclosure.
- [ ] `signed` **Finish the website's copy**: read the homepage, the manual, the blog, the release notes, `public/llms.txt`, privacy and terms against the signed app, and correct and rewrite them.
  The operator approved this without a pick for each line, and decided that no page and no release note warns a `1.313` user about settings or running sessions.
- [ ] `operator` Look at the finished pages once before the release.

#### Publication

- [ ] `operator` **Decide the release.** The operator starts it by typing `/update-yen publish`; stop on a skipped step, an empty receipt or an unexplained warning.
  Keep the previous signed artifact available, because a bad release is replaced by shipping the last good code with a higher build number.
  Halt the rollout on data loss, permission drift or a regression against the `1.313` measurements that the operator has not accepted.

- [ ] `operator` Merge into `main` and deploy with the release.
  Verify the serving commit and the live pages.
  Run `YEN_VERIFY_PUBLISHED_ROWS=1 bun run test:prod` and require the receipt for `EPV-signing-notarization` and `EPV-download-route`.
  Verify the live app links in the same run of `tests/10-production.prod.ts`.
  Require a 308 from both `/docs/config` and `/docs/config/reference` to `https://yen.chat/#guide`.
  Require a 308 from `/docs/install/release-notes/<version>` to `https://blog.yen.chat/releases`.
  Check the final destinations after promotion.

#### After publication

- [ ] `operator` Delete `yen-rh-base` from the second Mac after the live checks pass.
  Retire the release worktrees and branches only after checking ownership and preserving unique work.
  Keep `main`, `rebuild` and concurrent work intact, then remove the completed plan.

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

- Read each new `libghostty-vt` release while the [phases](#phases) run: a fix for one of the [known gaps](16-rebuild.md#terminal-backend) or a renderer library changes a phase, and the fix of issue 15464 is a condition for the release.
- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
