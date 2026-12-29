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

The target for `2.000` is one macOS app that links the signed public `libghostty-vt` release.
YEN writes its own renderer, font handling, configuration reader, key bindings and process code around it.
The operator put this into `2.000`, and `2.000` waits for it ([Decisions](00-foundation.md#decisions)).
The [rebuild guide](16-rebuild.md#terminal-backend) holds the design: what the library gives, the renderer, the seam, the sessions and the known gaps.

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

The work left is these 14 slices, and this table is the only count of it.
Remove a slice when its last line below is done.
Landing numbers identify batches of commits, separate from these slice numbers.
Check the local branches for partial work on slices 1 through 8 before starting another fix.
Close a line only after review, verification and integration on `rebuild`.

| # | Slice | Lines | Can start |
|---|-------|-------|-----------|
| 1 | Pane safety: no crash or stall when a pane opens, closes or searches | [Phase 2](#phases) | now |
| 2 | Cost of a frame, a picture and a shader | [Phase 2](#phases), [Phase 8](#phases) | now |
| 4 | The app without the engine's app object: panes, global keys, shortcuts in menus | [Phase 9](#phases) | now |
| 5 | Swift values in place of the engine's C types, and settings read by YEN alone | [Phase 4](#phases), [Phase 9](#phases) | now |
| 6 | Themes, shell scripts, `terminfo` and completions from pinned sources | [Phase 9](#phases) | now |
| 7 | A release build, its gates and `/update-yen` without the engine tree | [Phase 9](#phases) | now |
| 8 | Test inventory, rewrites and missing tests | [Tests](#tests-of-the-new-backend) | now |
| 9 | Direct panes on the screen, in guests and measured on a quiet Mac | Phases [2 to 7](#phases) | after 1 to 5 |
| 10 | Direct panes become the default | [Phase 9](#phases) | after 1 to 9 |
| 11 | The engine and everything that only it needed go | [Phase 9](#phases) | after 10 |
| 12 | Line-by-line read and the second, independent audit | [Final audits](#final-audits) | after 11 |
| 13 | Design round, finished pages and new screenshots | [Final audits](#final-audits), [Public surfaces](#public-surfaces-and-documentation) | after 11 |
| 14 | Signed build, release gate, guest runs, measurements and update rehearsals | [The build that ships](#the-build-that-ships) | after 12 and 13 |
| 15 | The hands-on session, then the release | [Order](#order), [Publication](#publication) | after 14 |

Outside these slices, the release waits for a signed `libghostty-vt` release with the fix of upstream issue 15464.
Slices 7 and 14 repeat the comparison and both pane runs on that release.

#### Order

Slices 1 to 8 run at the same time.
Land reviewed commits in batches, and run the full gates once for each batch.
Keep the engine as the default until slice 10.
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

Steps 12 and 13 of the guest session cover `ur-click` and `ur-next`.
No slice before 15 waits for that session.

On hold until slice 11 closes, because the new backend makes each of them stale: the signed build, its guest runs, the sitting, the final design walks, the final speed measurement and the screenshots.
An item marked `signed` needs the signed build, and one marked `operator` waits for a person.
For each item, trace the changed contracts to their source commits, tests and raw evidence, and repeat the affected runs after any input change.
A missing result, an empty suite or an unexplained skip keeps the item open.
Use the signed verify copy and the [native test rules](09-quality.md#native-test-suite) for anything on the screen.
Run automated screen checks only on an unlocked, active console after at least five idle minutes, with no competing screen or build job.
Leave system prompts to the operator, and check screen recording and input access without prompting or changing preferences.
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

The checks below include the open findings from landings 1 through 7.
For each suspected app issue, reproduce it first in the signed verification copy.
Fix one area in one branch, and let a reviewer who did not write it read the change.

- [ ] **2. One fast pane.** A pane on the new backend is drawn with Metal, a glyph atlas, dirty rows and a render thread.
  - [ ] Slice 1: open the terminal and start the child off the main thread, because a stalled `openpty` stops every window.
    A tested change waits on a branch for a failing test of each error path, a repeated attack by a second reader and both pane runs.
    Include file reads for `input = path:` before the child starts.
    Keep the nonblocking rejection of named pipes and cancel a pending regular file read on close.
  - [ ] Slice 1: a search with millions of matches must not hold the main thread, and marks must show on matches found after a scroll.
    One feed of a finished scan can hold the terminal for seconds with 200 MB of scrollback: measure it, compare it with the engine and write the limit down.
  - [ ] Slice 2: lay out a full frame of changed rows with no more CPU than the engine, and change no expected value.
    A screen of ordinary words, each row new, costs 30.6 million instructions for an update against 30.0 in the engine (`update-words` in `142-pane-compare.ts`).
    25.4 of them are CoreText on runs that no cache knows, which the engine pays too; the rest is spread over many small steps, and the display link and the pane's Metal layer are part of it.
    Mixed text costs 57.7 against 56.0, and rows of one repeated character 4.0 against 5.6.
  - [ ] Slice 2: check Debug startup with the [test-only bitmap reference](16-rebuild.md#check-the-vt-pane), which both pane modes pass on `rebuild`.
  - [ ] Slice 9, on the screen, in one pass of the [signed verify copy](16-rebuild.md#check-vt-at-debug-startup) with sessions off:
    1. Startup opens no extra shell, and the first frame shows.
    2. Each pane receives only its own input across clicks, sheets, split moves, the palette, notifications and window changes, and a closed view does not take focus back.
    3. The real display link starts after idle, stops after a clean tick, and starts again on return from a hidden tab, at both display scales.
    4. The input method's own window sits at the cursor with combining marks and a wide character at the right edge, also after a display change.
    5. A collapsed split returns with its last frame during synchronized output.
    6. The inspector of a direct pane shows its Surface, Keyboard and Terminal IO panels, and keeps nothing at a password prompt.
  - [ ] Slice 9: validate [the key-to-screen tool](09-quality.md#key-to-screen) with a one-frame delay.
    Use a fresh trial ID for each paired target and observer.
    Confirm the observer rejects an old, shifted or duplicate marker in the running pane.
    Keep the original untagged records separate from the new comparison.
  - [ ] Slice 9: on a quiet Mac, find out if a person gains from a pane that asks for a display refresh only when it wants another frame within one refresh.
    Until then the pacing rule of [16-rebuild.md](16-rebuild.md) and the three tests that state it stay.
    One changed row 120 times a second costs 1.49 million instructions for each update against 1.33 in the engine; at 25 updates a second both cost 2.8.
    The rest is the display link, which the engine does not start here, and the pane's Metal layer; a trial of the change took about 0.1 million off.
  - [ ] Slice 9: compare key to screen, scroll throughput, idle CPU and memory for stock Ghostty, an engine pane and the direct pane in one session on a quiet Mac.
    In the same session measure the last write, and the cost of copying and dispatching small PTY reads under load.
    Measure the time of a frame, a picture and a shader, which slice 2 compared only by instructions:
    `caffeinate -di bun scripts/rebuild/142-pane-compare.ts --release <libghostty-vt release> --work <folder> --engine .security-audit/takeover-1227/render-kept/engine-1.313`

  Controls for the comparison: one added frame of delay measures slower, and a pane that redraws every row costs more.
  Stop: after 2 different designs a number is still worse than stock Ghostty and the ranges do not overlap.
- [ ] **3. Correct text.** The offscreen reference compares 803 texts with the engine's own font code; all match except 4 outline triangles, which differ by one antialiasing sample.
  - [ ] Slice 9: run `scripts/rebuild/129-render-compare.ts` cell by cell against stock Ghostty at both display scales, with a recorded reason for each difference that stays.
    Include ink outside the cell, selection across styled, inverse and wide cells, a block cursor on emoji, mixed direction, and text under SGR 5.
  - [ ] Slice 9: change font size, styles, families and a selection color in a running pane, also during synchronized output, and check the grid, the shell size and the restored colors.
- [ ] **Decide after slice 9 by the measurements.**
  Continue without a stop when the text matches stock Ghostty, apart from recorded differences, and each speed range overlaps the range of stock Ghostty or beats it.
  Report the numbers to the operator in both cases.
  Stop: after 2 different designs a number is still worse; the operator then chooses between more work and the current engine.
- [ ] **4. Configuration and key bindings.** YEN reads the user's file, resolves themes, reports errors, reloads, and decides which action a key starts.
  Every one of the 214 settings and 89 actions has an answer in `rebuild/vt-config-usage.json` and `rebuild/vt-action-usage.json`.
  - [ ] Slice 5: the app itself loads the new reader, with the settings of the command line, the first configuration file and the path that Open Config opens.
    Compare the path that Open Config opens with the engine's.
    This also closes the hang at launch when a file starts with `keybind = chain=...`; the operator decided on no `1.313.x` fix and no upstream report.
  - [ ] Slice 5: a duration above the largest whole number must not end the app in Settings (`ManagedConfigSetting.swift`).
  - [ ] Slice 8: Find Next, Find Previous and Hide Find Bar also work while the search field has the cursor.
  - [ ] Slice 9: repeat a real system appearance change in a direct window with mode 2031 enabled.
    Require one `CSI ? 997` report even when the app reapplies its settings.
  - [ ] Slice 9: in a running pane, check palette removal, a cell-relative cursor with OSC 12 and 112, pending key sequences across a reload, and startup when a user directory hides the bundled `YEN` theme.
  Control: one changed default fails the comparison of both readers.
- [ ] **5. Input and accessibility.** Keyboard layouts, dead keys, input methods, mouse, selection, paste and VoiceOver work in a direct pane as in an engine pane.
  - [ ] Slice 9: hold Command+Up in a running pane, change focus and release the keys in both orders.
    Require exactly one Up release in the original pane and none in the other.
  - [ ] Slice 9: use VoiceOver to read selected text after scrollback in both running panes.
    Include repeated words, a flag, a combining accent, a rectangular selection and output that changes during the read.
  - [ ] Slice 9: repeat the blocked 256 KiB paste and the long composition in both running panes.
  Stop if a library defect blocks a common layout or input method.
- [ ] **6. Processes and sessions.** YEN's PTY code starts shells, sets up shell integration and wraps panes in `zmx`, which builds from the same signed release as the app.
  With a real session daemon, check a helper saved before a later `2.x` update, a missing helper, and a quoted shell command with and without an account.
  Sessions of `1.313` need not attach, but the app must start and open a pane while one still runs.
  In that check, see whether the sweep of unused sessions ends a session of `1.313`, because YEN must end no program itself.
  - [ ] Slice 9: verify actual shell loaders keep disabled features off when the parent sets `YEN_SHELL_FEATURES=path,title`.

  These checks of slice 9 need more than this Mac without its screen:
  - A guest with a current Bash, fish, Elvish and Nushell: the real loaders start as in an engine pane, with readable and search-only folders, and leave `XDG_DATA_DIRS` right.
  - A guest account: the whole login path with the username, hushlogin, logical directory and literal arguments, and the inherited variables of a launch from Xcode, the desktop and a shell against the [host environment rules](16-rebuild.md#terminal-backend).
  - The second Mac, in [signed acceptance](#acceptance-matrix) over the existing trusted connection: stall only one test session's link, then check the output made while detached, a fresh reply from the same process and the restored remote pane.
  - A person: the signed Hosts checks, which a disconnect from the command line leaves open.
  Stop: a session of `2.000` is lost at quit or at a later update.
- [ ] **7. Product features.** Windows, tabs, splits, Quick Terminal, search, links, clipboard questions, notifications, AppleScript, Shortcuts, restore and quit work with direct panes.
  Proof of slice 9: native suites, guest automation and workspace rows on direct panes, with no skip that lacks a reason.
  Stop: a clipboard question freezes the window.
- [ ] **8. Images, effects and actions.** Kitty images, background image, opacity and blur, custom shaders and the `+actions` work without the engine in developer builds.
  - [ ] Slice 9: keep `PageAllocator` for the terminal only if a quiet Mac shows a gain over the library's own allocator.
    It costs up to 9% more instructions for each picture and gives the memory of deleted pictures back; picture bytes in Swift need its pages in both cases.
    `caffeinate -di .security-audit/fleet-1229/reports/slice-2-allocator/run.sh <checkout> 5`
  - [ ] Find what keeps 155 to 200 MB in the process after a shader of 40,000 terms, or accept it as a limit.
    A normal shader leaves about 24 MB, and more shaders add nothing (`manyShadersInARowDoNotKeepMemory`).
  - [ ] Slice 9: compare image and shader pages with stock Ghostty.
- [ ] **9. Switch and remove.** Direct panes become the default, and then the engine goes.
  Delete it when every gate, native suite and guest run of the phases passes on direct panes; no period of daily use comes first.
  Nothing old stays: no fallback, no build switch between engines, and no script, test or document that only the engine or an earlier version needed.
  YEN deletes no file of a user, and the MIT notice and the notices of derived code stay.
  - [ ] Slice 4: `YEN.App`, the pane view and the pane factory work without the engine's app handle and callbacks.
  - [ ] Slice 4: one key table of the app answers `global:` keys and keys that no pane takes, and a reverse lookup gives menus, palette and tabs their shortcuts.
    A menu item loses its key when the user's file takes that key from its action.
  - [ ] Slice 5: direct panes, events, keys, buttons, cursor shapes and build information use Swift values, and the C conversions go.
  - [ ] Slice 5: `+crash-report` lists only the system's reports, and the reader of the older crash format goes.
  - [ ] Slice 6: verify that the app starts in English on a Mac set to another language.
  - [ ] Slice 7: direct panes compile in a Release build, behind a build setting that is off until slice 10.
  - [ ] Slice 7: remove each `import YENKit` from the app with slices 4 and 5, then build, bundle and start the app with `54 --without-engine` while the engine tree is absent.
    The project, the libraries, the release phases and the link check are ready ([Build without the engine](16-rebuild.md#build-without-the-engine)); the compiler stops at the first import.
    `git grep -lE "^(@testable )?import YENKit" '*.swift'` lists what is left.
  - [ ] Slice 7: run `86 --without-engine`, `87` with its controls, `88` and `08` on an app of that build, and pass gates `05` and `13` on it.
    The receipt, the audit and the gates judge the released library in tests only, because no such app exists yet.
    The `notice-pins` gate of `08` stays red on it until slice 11; `03` and `04` pass with the engine tree absent.
  - [ ] Slice 7: rehearse a full vendor update with the [signed library audit](../.agents/skills/update-yen/references/vendor-audit.md#the-library-vt-layers-3-6).
    Verify the zmx input ID, the replay and both pane runs on the same pin.
  - [ ] Slice 7: verify the [theme review](02-design-system.md#upstream-theme-review) on both vendor routes in the same rehearsal.
    The operator's answer for `2.000` is under [The build that ships](#the-build-that-ships).
    Keep the question about every changed collection and the check of the direct pin when the engine inventory goes.
  - [ ] Slice 10: turn direct panes on for every build, and pass every gate, native suite and guest run on them.
  - [ ] Slice 11: delete `YENKit`, the mirror, the patches, the branding step, the Zig overlays, the engine backend, the interface with one implementation, the switches and the comparison runners whose records are final.
    Run the whole Bun suite with the engine folder absent, and search the tree for what only it needed.
    Take the engine's libraries out of the notice lists and the component notice, whose pins `tests/171` and the `notice-pins` gate of `08` read from the engine's `build.zig.zon`, and make the vendor phase of `/update-yen` work without the mirror.
    Take `msgfmt` out of `validate-environment.sh` and out of the pinned host tools, because only the engine build runs it.
  This phase and the work after it do not wait for the fix of upstream issue 15464, but the release does: `2.000` ships only when a signed release holds the fix and a stream of that issue passes in the comparison and in both pane runs.
  Proof: the app builds with the mirror absent, the linked library reports its header's version, and size, launch, memory and speed stand against the last build with the engine.
  Control: `YENKit` back in the link step fails the check.
  Stop for operator review if a regression falls outside overlapping measurement ranges.

#### Tests of the new backend

This work makes YEN worse if a test is rewritten to pass on the new backend, because then it no longer compares anything.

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
- [ ] Repeat all four leak checks in group 6a on the matching Debug build.
  Require no growth in leaked bytes between rounds 10 and 50 even if no named classes remain.
- [ ] When the signed records are renewed, remove the batch failure list and its digests and require a clean suite.
  Start from the guest script and fixture fixes saved with the private test build of `dbcfee647`, which cover tests 208, 253, 605, 643 and 724.
  Renew the inputs for `13-scan-artifact-fingerprints.sh`, `bundle-required-resources.sh` and `151-recent-crash-gate.test.ts` along with the candidate.
- [ ] Find why a session test's program once ended with 31: its terminal was gone before it read.
  The program now ends with 40 plus 1, 2 or 4 for a lost input, output or error stream, so the next failure names the stream.
  Excluded by test: a reused terminal number, a failed close, a child without a terminal, and another part of the app closing a pane's descriptor.
- [ ] Before direct panes become the default, 5 of the 25 test families due then still lack a part:
  - the library pin: one terminal library in a Release build, with its version;
  - frame comparison and images: the app's page beside stock Ghostty (`129`);
  - key bindings: the keys that no pane takes;
  - speed and memory: every number against stock Ghostty.
- [ ] Before direct panes become the default, finish the planned rewrites with a gap: `ConfigTests`, `KeyboardShortcutTranslationTests`, the inspector's window, the 15 shortcuts of the app's own menu commands and the 3 palette rows.
- [ ] Before direct panes become the default, run the native suites that open live panes on direct panes too; `135` runs only 4 suites on them.
- [ ] Before the signed build: the 2 families for the executable's actions and crash records, and the 8 remaining planned rewrites.
- [ ] Before direct panes become the default, verify that person checks can find and read the accessible pane and that guest runs have `+show-config` and `+validate-config`.
  Adapt `08`, `53`, `54`, `68`, `86`, `87` and `88` to verify the pinned release while retaining checks for the engine until removal.
- [ ] At engine removal, require only the public release in `linked-engines` and eliminate mirror dependencies from `04`.
  This list comes from the imports and paths of each file, and from a run of all Bun tests in a copy without the prepared engine and the files that only serve it.
  - Retire with the engine preparation: tests `152`, `200`, `475`, `692` and `739`, scripts `10-update-ghostty.sh`, `136`, `138` and `139`, and the app's `KeyEventSynthesizeTests`, because the pane package has its own.
  - Rewrite tests `45`, `163`, `267`, `457` and `713`, which read its patches, and `738` and `742`, which compile code from the engine's surface class.
  - Adapt these tests, which fail without it: `119`, `123`, `127`, `139`, `145`, `171`, `190`, `192`, `194`, `212`, `245`, `246-bundled-themes`, `250`, `255`, `430`, `434`, `441`, `442`, `466`, `467`, `500`, `517`, `520`, `545`, `567`, `586`, `640`, `649`, `727`, `749`, `755`, `761`, `790` and `792`.
    `755` and `761` compare with scripts `138` and `139`, so keep the recorded answers as their reference.
  - Remove its paths from these tests, which pass without it: `153`, `211`, `231`, `282`, `384`, `386`, `443`, `469`, `476`, `478`, `479`, `641`, `702`, `740` and `794`.
  - Adapt the scripts that name it: `03`, `04`, `05`, `42`, `gen-third-party-notices.ts`, `manual/26` and `native/01`, and in `scripts/rebuild` `08`, `20`, `86`, `87`, `100`, `132`, `133` (its coexist check links the engine), `135` (its test tool links the engine) and `140`.
  - Give `RemoteHostsPaletteContractTests`, `TerminalPresentationSettingsTests`, `WindowBorderRenderingPolicyTests` and `TerminalViewContainerTests` types of YEN, because each uses a type of the engine's wrapper files.
  - Give `TypedConfigTests`, `DirectSessionTests`, `DirectSurfaceTests` and `DirectWindowTests` recorded answers of the engine in place of a live engine pane or reader, because each compares with one.
  - Remove the engine's types from `CommandEntityIdentityTests`, `IntentPermissionTests`, `SurfaceView_SearchStateTests`, `TerminalChromeAppearanceTests` and the helper `TemporaryConfig`, on which `AppMenuShortcutControllerTests`, `ConfigTests`, `SettingsPaneTests` and `TerminalCommandPalettePresentationTests` also depend.

Write each new check first, run it on the current app, break the behavior once to see it fail, and only then write YEN's code.
For 23 of the 27 families the current app or its printed list is the reference.

#### 2.000 trim

The operator decided each removal by name ([Decisions](00-foundation.md#decisions)), and a removed name leaves nothing behind; `tests/fixtures/removed-names.ts` lists the ones that could come back by accident.
Every removal, the IDE features included, is on the rebuild branch, and `yazi` and `zmx` are the only vendored tools.

#### Final audits

The operator asked for these audits before `2.000` ships ([Decisions](00-foundation.md#decisions)).
This work makes YEN worse if a refactor changes what a user sees or loses without a test that would notice, or if a cleanup of an inherited file makes the next engine bump harder to merge.

- [ ] After phase 9, read every line of the new backend for defects, optimizations and duplicated code, and run the full gates and native lanes on the combined change.
- [ ] After phase 9, **finish the second, independent audit of `2.000`**: fresh reviewers read every change made since the first audit, the whole new backend included, and each finding closes before the build.
  A reviewer reads only code that it did not write.
  Check [the agreed removals](00-foundation.md#decisions) against `tests/fixtures/removed-names.ts` and the final bundle.
- [ ] After phase 9, **design round** on the running app and the website: every surface in light and dark, with the existing design system only; fix alignment, spacing, wording, contrast, focus and motion faults, then repeat until 2 walks in a row find nothing.
  Known: accent text is tuned to the white window background, so on the palette's light gray it reaches about 4.2:1 of the 4.5:1 it needs.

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
- [ ] `signed` **Attach to another Mac with the app that ships.** The guest runs prove the `ssh` path to the same computer only; nothing has opened a pane from Hosts, lost and regained the link, or restored a remote pane with `2.000` between 2 Macs.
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
The release hold takes precedence over any earlier approval to repeat signing.
The approval of 2026-12-21 covers a repeat with a new build when a test finds a defect, and no upload to GitHub, no change of the live update feed, no push to `main` and no deploy.
For a repeat, follow the [signing order](16-rebuild.md#from-a-commit-to-a-candidate-ready-for-signing) from step 1, using the reviewed commit.

#### Runtime weight

This work makes YEN worse if a removed poll hides a state change a user relies on, or if a reordered key path changes what a key does.
No speed claim is made before the measurement. [Decisions](00-foundation.md#decisions)

- [ ] `signed` **Measure** the signed build against stock Ghostty and `1.313` in one session on a quiet Mac, with every agent paused and the `/benchmark` rules: size, launch, idle CPU and wakeups, memory with 1 and 10 panes, key to screen (`83` times key to shell only), pane start to prompt, and scroll throughput.
  If sessions or the rounded pane clip is the limiter, test a `ReleaseFast` `zmx` and corner covers.

#### Release rehearsal

- [ ] `signed` Repeat [the automatic rehearsals](16-rebuild.md#update-rehearsal) with the final notarized archive and Sparkle signature.
  Run `ur-fresh`, `ur-update`, `ur-controls` and `ur-old`.
- [ ] `operator` Run `ur-click` and `ur-next` in steps 12 and 13 of the [guest session](16-rebuild.md#one-sitting-at-the-guests-screen).
- [ ] `signed` Confirm in the running app each update state, the question of Restart to Update (also with Settings in front, a minimized window and another Space), one capsule in a window with native tabs, a quiet failed check, the palette's update row, and that a quit after Download installs the update.
  Close a pane, quit within 30 s and relaunch with window restoration on: the closed pane must not return.
- [ ] `operator` **One sitting at the guest's screen**, from [the checklist](16-rebuild.md#one-sitting-at-the-guests-screen): Setup Assistant, the privacy prompts, a second account, the Keychain decoy, a terminal link click, sleep and wake, Dictation with a real voice, and opening Hosts once.
- [ ] `signed` Rehearse Steps P1 and P2 of [publish mode](../.agents/skills/update-yen/references/zip-publish.md) in a copy of the main checkout.
  Recheck every human judgment and command receipt against the final image using [the recording procedure](16-rebuild.md#what-a-person-saw).

#### Public surfaces and documentation

This work makes YEN worse if a public page or a document describes an app that no longer exists.
Public changes stay on the rebuild branch until the release.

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

### Checks of the last changes

Use a verification copy for these checks.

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

### After 2.000

- [ ] Rehearse the inherited-file merge on the next real upstream pin in a disposable checkout.
- [ ] Compare Settings opening and pane switching with `scripts/manual/41-settings-latency.ts` in signed verify copies on a quiet Mac.
  Alternate the versions for at least 5 runs each, and report the median, range, load and limiting factor.
- [ ] `operator` Move the retired local `yen-tunes/` folder to the Desktop.
  It holds a real environment file, so no agent moves or deletes it.

### Ghostty feature baseline decisions

Track current-engine baseline decisions here.
The direct backend keeps custom shaders and the inspector, and [phase 8](#phases) builds both.
A new line states its decision and names the [baseline rows](../rebuild/rows/ghostty-baseline.jsonl) it answers.

---
## WATCH

- Read each new `libghostty-vt` release while the [phases](#phases) run: a fix for one of the [known gaps](16-rebuild.md#terminal-backend) or a renderer library changes a phase, and the fix of issue 15464 is a condition for the release.
- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
