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

1. The app links one terminal library, the signed public release, and builds with the engine tree absent.
2. The declared gates and the native lanes pass on the tip that ships.
3. The release gate passes on the signed build, and each of its controls fails.
4. The guest runs of the features that ship pass on the signed build.
5. In a guest, a fresh install works, and a populated `1.313` updates through Sparkle, launches and opens a pane.
6. Two design walks in a row find nothing, and the operator has done one sitting at the guest's screen.
7. The size and speed measurements are recorded, and the public pages describe the app that ships.
8. The [final audits](#final-audits) are closed: every line that ships has been read, and the design round is done.

The operator starts the release only when no item above [Publication](#publication) is open.
A signed-build, release-gate or guest record counts only when it names the app that ships.

#### Order

1. **Now.** The [faults on either backend](#faults-on-either-backend), phase 0, the key-to-screen tool and the session program.
2. **Phases 1 to 9.** Phases 0 to 3 run one after the other, because they hold the largest unknown. Phases 4, 5 and 6 can then run side by side.
3. **The release.** Every item marked `signed`, then the operator's sitting, then ship on the operator's word.

On hold until phase 9 closes, because the new backend makes each of them stale: the signed build, its guest runs, the sitting, the final design walks, the speed measurement and the screenshots.
An item marked `signed` needs the signed build, and one marked `operator` waits for a person.
For each item, trace the changed contracts to their source commits, tests and raw evidence, and repeat the affected runs after any input change.
A missing result, an empty suite or an unexplained skip keeps the item open.
Use the signed verify copy and the [native test rules](09-quality.md#native-test-suite) for anything on the screen, and only while the operator is away from the Mac.

#### Rules of the phases

This work makes YEN worse if a feature of Ghostty disappears without an answer from the operator, or if YEN owns code that the library already provides.

- Each phase ends with an app that starts, passes the declared gates and is committed with its proof.
- The current engine passes the native lanes at the end of each phase until phase 9, so the app on that engine stays a real fallback.
- Freeze the engine pin during the work, and move the library only on purpose.
- Each proof has a control that must fail.
- A stop ends the work on its phase and brings the measured facts to the operator, who changes the requirement, waits for upstream or takes the fallback.
- When upstream releases a renderer library, stop and compare it before writing more renderer code.
- A security fix that cannot wait ships as `1.313.x` from `main`.

#### Phases

- [ ] **0. Foundation.** The earlier prototype pane is back in the tree with its tests and passes on 1.1.0, and a Debug build of the app links both libraries and starts.
  Build the reference core again from the engine pin, and replay the 39 streams, the 672 key cases and one new stream each for upstream issues 15462 and 15464.
  Review the header differences, and pin the release, its signature and its digests in one file.
  Decide how both libraries link in one process, and whether the executable may hold `ghostty_*` names, which the `fingerprints` gate refuses today.
  Control: 1.0.2 crashes in the same replay.
  Stop: a new crash, a difference that no upstream commit explains, or no link form that lets both libraries run.
- [ ] **1. The seam.** Product code talks to one Swift interface, and the current engine is its only implementation.
  Close the 30 reads of the raw handle in 6 product files, the 13 methods of `YEN.App` that take one, and the direct engine calls.
  Proof: the full gates and lanes pass, and a scan finds `import YENKit` only in the engine's own folder, where 44 files import it today.
  Stop: product code needs an engine type that the interface cannot hide.
- [ ] **2. One fast pane.** A developer switch opens a pane on the new backend beside engine panes, drawn with Metal, a glyph atlas, dirty rows and a render thread.
  First finish a key-to-screen tool and record stock Ghostty and the current engine with it, because no committed record of that number exists.
  Proof: key to screen, scroll throughput, idle CPU and memory against stock Ghostty and an engine pane in one session on a quiet Mac.
  Controls: one added frame of delay measures slower, and a pane that redraws every row costs more.
  Stop: after 2 different designs a number is still worse than stock Ghostty and the ranges do not overlap.
- [ ] `operator` **Read the numbers of phase 2** before phase 3 starts.
- [ ] **3. Correct text.** A direct pane draws the text of stock Ghostty: runs and ligatures, fallback, emoji and wide cells, box drawing, decorations, font features and variations, and display scale.
  Read the font keys from the user's file, because the engine's getter gives no list-type key.
  Proof: `scripts/rebuild/129-render-compare.ts` cell by cell, with a recorded reason for each difference that stays, and the measurement of phase 2 again.
  Stop: renderer and fonts pass about 9,700 lines, the size of the largest reference, while a slice still fails.
- [ ] `operator` **Commit to phases 4 to 10 or take the fallback**, on the result of phase 3.
- [ ] **4. Configuration and key bindings.** YEN reads the user's file, resolves themes, reports errors, reloads, and decides which action a key starts.
  Give each of the 214 keys and 89 actions one answer: works, does not exist on macOS, or an opt-out the operator approved.
  Proof: both readers load the same files and agree on values and errors, for every bundled theme, include, repeat and generated bad file.
  Control: one changed default fails the comparison.
- [ ] **5. Input and accessibility.** Keyboard layouts, dead keys, input methods, mouse, selection, paste and VoiceOver work in a direct pane as in an engine pane.
  Proof: the same bytes reach the PTY for one key matrix, the accessibility text and ranges are equal, and a person checks VoiceOver and the candidate window.
  Control: `macos-option-as-alt` turned over changes the bytes.
- [ ] **6. Processes and sessions.** YEN's PTY code starts shells, sets up shell integration and wraps panes in `zmx`, which builds from the same signed release as the app.
  Proof: the session rows on direct panes, the same child environment and first prompt as an engine pane in zsh, bash and fish, and one session attached from both kinds of pane.
  Control: without the session's tty record the password check fails.
  Stop: a session is lost at quit or update, or a session of the previous `zmx` cannot be attached.
- [ ] **7. Product features.** Windows, tabs, splits, Quick Terminal, search, links, clipboard questions, notifications, AppleScript, Shortcuts, restore and quit work with direct panes.
  Each of the 63 engine events becomes one typed event that both backends send.
  Proof: native suites, guest automation and workspace rows on direct panes, with no skip that lacks a reason.
  Stop: a clipboard question freezes the window.
- [ ] **8. Images, effects and actions.** Kitty images, background image, opacity and blur, the kept `+actions` of the executable and crash records work without the engine.
  Proof: captures of image pages against stock Ghostty, and memory that returns after images are cleared.
- [ ] `operator` **Answer for custom shaders and the terminal inspector** in phase 8: build each one or record an opt-out in [the feature baseline](04-security.md#ghostty-feature-baseline).
- [ ] **9. Switch and remove.** Direct panes become the default with the engine behind a developer switch, and then the engine goes: `YENKit`, the mirror, the patches, the branding step, the Zig overlays, the engine backend and the interface with one implementation.
  Entry: the linked release holds the fix of upstream issue 15464, or the operator accepts the risk in writing.
  Proof: the app builds with the mirror absent, the linked library reports its header's version, and size, launch, memory and speed stand against the last build with the engine.
  Control: `YENKit` back in the link step fails the check.
- [ ] `operator` **Give the word to delete the engine**, after daily use of the direct default with no open defect.

#### Tests of the new backend

This work makes YEN worse if a test is rewritten to pass on the new backend, because then it no longer compares anything.

Of the 886 checks in the tree, 618 stay as they are, 215 need an edit, 49 must be written new and 4 go with the engine.
No passed row keeps its evidence, because each record names an earlier build.

| Set | Stay | Edit | Write new | Go |
|-----|------|------|-----------|----|
| Bun test files | 196 | 48 | 5 | 4 |
| Native Swift suites | 106 | 27 | 3 | 0 |
| Acceptance and baseline rows | 196 | 75 | 41 | 0 |
| Gates and scripts | 46 | 31 | 0 | 0 |
| Guest runs, person checks, walks and measurements | 74 | 34 | 0 | 0 |

- [ ] **Make the reference before the first direct pane.** Pin the last commit with the engine in its own worktree, make one candidate and one verify copy of it, and run the 53 checks that judge both backends from outside.
  23 of them have no record today.
  Keep the app and its records in a folder of their own, because the runners write to fixed paths.
- [ ] Write an outside check for the 6 rows that only a native test covers: `ESS-remote-close-no-confirmation`, `EWS-chrome-appearance`, `EWS-closed-pane-released`, `EWS-cmd-v-paste`, `EWS-shift-optional-symbols` and `EWS-theme-catalog`.
- [ ] Before phase 2 ends: the 9 families for the library pin, conformance streams, PTY life, resize and reflow, keys on other layouts, query replies, threads and teardown, a plain-page frame comparison, and speed and memory.
- [ ] Before daily use of a direct pane: the 16 families for fonts, colors, input methods, mouse and paste, selection, search, links, accessibility, scrollback, images, clipboard, synchronized output, configuration, key bindings, shell start and password prompts, and the 41 checks to write new that these phases need.
- [ ] Before the signed build: the 2 families for the executable's actions and crash records, and the 8 checks that are left.
- [ ] Turn the gates round: `linked-engines` accepts only the public release, `08`, `53`, `54`, `68`, `86`, `87` and `88` read the pinned release instead of the engine build, and `04` keeps no check that reads the mirror.

Write each new check first, run it on the current app, break the behavior once to see it fail, and only then write YEN's code.
For 23 of the 27 families the current app or its printed list is the reference.

#### Faults on either backend

- [ ] Keep a session whose program starts slowly.
  A client that is refused twice between the session's bind and listen deletes the socket of a live session, which a test showed in 5 of 5 runs.
  Fix it in the `zmx` patch, together with the build from the signed release, and keep the stale-socket cleanup of `tests/165-cli-sessions.test.ts`.
  Name `src/socket.zig` in the list of source edits at the top of `scripts/48-vendor-zmx.sh` in the same change, because the script's text is part of the build number.
- [ ] Restore the selected tab when an AppleScript inside a pane quits YEN.
  A quit from the menu and one from outside YEN bring the selected tab back, and no session is lost.
  Reproduce it in a signed verify copy, compare the selection before the split closes, right after and after the restart, and fix the first divergence.

#### 2.000 trim

The operator decided each removal by name ([Decisions](00-foundation.md#decisions)), and a removed name leaves nothing behind; `tests/fixtures/removed-names.ts` lists the ones that could come back by accident.
Every removal, the IDE features included, is on the rebuild branch, and `yazi` and `zmx` are the only vendored tools.

#### Final audits

The operator asked for these audits before `2.000` ships ([Decisions](00-foundation.md#decisions)).
This work makes YEN worse if a refactor changes what a user sees or loses without a test that would notice, or if a cleanup of an inherited file makes the next engine bump harder to merge.

- [ ] After phase 9, read every line of the new backend for defects, optimizations and duplicated code, and run the full gates and native lanes on the combined change.
- [ ] After phase 9, **finish the second, independent audit of `2.000`**: an independent reviewer reads every change made since the first audit, and each finding closes before the build.
- [ ] After phase 9, **design round** on the running app and the website: every surface in light and dark, with the existing design system only; fix alignment, spacing, wording, contrast, focus and motion faults, then repeat until 2 walks in a row find nothing.

#### Acceptance matrix

This work makes YEN worse if a retired row hides a defect in a feature that ships, or if a kept row forces code for a promise the reset dropped.

Each pending row names what ends it in its `waits_for`: a run, a native suite, a step of the [sitting](16-rebuild.md#one-sitting-at-the-guests-screen) or a [check by hand on this Mac](16-rebuild.md#checks-by-hand-on-this-mac).
No row is waived.
Only the live download and signing checks can wait until publication.
Run `bun scripts/rebuild/124-row-waits.ts --release` before publication.

- [ ] `operator` Do the 2 checks by hand on this Mac: a headset that goes away while you dictate, and a second display that you unplug.
- [ ] `signed` Do each run that a row waits for, and record it; [what a person saw](16-rebuild.md#what-a-person-saw) has its own record.
  Renew the config guest record with `scripts/rebuild/98-guest-config.ts` and rerun `tests/240-guest-config.test.ts`.
  The old malformed font fixture opened no pane.
  Require a validation error, an open pane and unchanged user bytes.
- [ ] `signed` **Attach to another Mac with the app that ships.** The guest runs prove the `ssh` path to the same computer only; nothing has opened a pane from Hosts, lost and regained the link, or restored a remote pane with `2.000` between 2 Macs.

#### The build that ships

This work makes YEN worse if the signed build comes from another path than the tested one, or if a gate keeps passing on files that no longer ship.

- [ ] `signed` Build and notarize the final candidate after the native lanes and both design walks pass.
  Run the release gate and verify that every negative control fails as expected.
  Replace the earlier candidate records and renew the guest evidence for this image.

From the new build until it is published, change no host input; `hostInputPaths` in `scripts/rebuild/lib/host-inputs.ts` lists them.
Never open the signed app or the image's app; macOS then marks it, and the finalizer refuses it.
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
- [ ] `operator` Run `ur-click` and `ur-next`, because a person presses the update's buttons.
- [ ] `signed` Confirm in the running app each update state, the question of Restart to Update (also with Settings in front, a minimized window and another Space), one capsule in a window with native tabs, a quiet failed check, the palette's update row, and that a quit after Download installs the update.
  Close a pane, quit within 30 s and relaunch with window restoration on: the closed pane must not return.
- [ ] `operator` **One sitting at the guest's screen**, from [the checklist](16-rebuild.md#one-sitting-at-the-guests-screen): Setup Assistant, the privacy prompts, a second account, the Keychain decoy, a terminal link click, sleep and wake, Dictation with a real voice, and opening Hosts once.
- [ ] `signed` Verify all 6 rehearsals against the final appcast digest.
  Rehearse Steps P1 and P2 of [publish mode](../.agents/skills/update-yen/references/zip-publish.md) in a copy of the main checkout.
  Recheck every human judgment and command receipt against the final image using [the recording procedure](16-rebuild.md#what-a-person-saw).

#### Public surfaces and documentation

This work makes YEN worse if a public page or a document describes an app that no longer exists.
Public changes stay on the rebuild branch until the release.

- [ ] `signed` Recapture the manual's screenshots that show changed UI, and set `LEGAL_LAST_UPDATED` when the privacy change ships.
- [ ] `operator` **Review the website's copy once more at the very end**: read the homepage, the manual, the blog, the release notes, `public/llms.txt`, privacy and terms against the signed app, and change a line only after the operator's pick.
  Ask in the same review whether the pages must warn a `1.313` user about settings and running sessions.
- [ ] `operator` Correct the statements in the manual and in `public/llms.txt` that YEN cannot read compressed Codex records, and name `yen-zstd` among the bundled tools.

#### Publication

- [ ] `operator` **Decide the release.** The operator starts it by typing `/update-yen publish`; stop on a skipped step, an empty receipt or an unexplained warning.
  Keep the previous signed artifact available, because a bad release is replaced by shipping the last good code with a higher build number.
  Halt the rollout on data loss, permission drift or a regression against the `1.313` measurements that the operator has not accepted.

- [ ] `operator` Merge into `main` and deploy with the release.
  Verify the serving commit and the live pages.
  Run `YEN_VERIFY_PUBLISHED_ROWS=1 bun run test:prod` and require the receipt for `EPV-signing-notarization` and `EPV-download-route`.

#### After publication

- [ ] `operator` Delete `yen-rh-base` from the second Mac after the live checks pass.
  Retire the release worktrees and branches only after checking ownership and preserving unique work.
  Keep `main`, `rebuild` and concurrent work intact, then remove the completed plan.

### Checks of the last changes

These changes are in `2.000`, and a verify copy is enough to check each.

- [ ] Compressed Codex records count in the packaged app, and the decoder is signed and in the [binary inventory](04-security.md#bundled-binary-inventory-resourcesbin).
- [ ] The palette marks each visible match in bold and in the accent, in both appearances and on the selected row, with ranking and keyboard use unchanged.
- [ ] Full screen with an update shown, and in Settings: reset, rollback, an outside change, a linked file and a failed save.

### After 2.000

- [ ] Rehearse the inherited-file merge on the next real upstream pin in a disposable checkout.
- [ ] Test Dictation with only Accessibility and Microphone on a clean Mac, because Apple's documents say that on-device recognition needs only the microphone.
  Keep the [current permission checks](11-speech-to-text.md#permissions) until the shortcut, the transcript and the insertion work without the Speech Recognition grant.
- [ ] Compare Settings opening and pane switching with `scripts/manual/41-settings-latency.ts` in signed verify copies on a quiet Mac.
  Alternate the versions for at least 5 runs each, and report the median, range, load and limiting factor.
- [ ] `operator` Move the retired local `yen-tunes/` folder to the Desktop.
  It holds a real environment file, so no agent moves or deletes it.

### Ghostty feature baseline decisions

No decision is open and no adopted port is missing.
A new line states its decision and names the [baseline rows](../rebuild/rows/ghostty-baseline.jsonl) it answers.

---
## WATCH

- Read each new `libghostty-vt` release while the [phases](#phases) run: a fix for one of the [known gaps](16-rebuild.md#terminal-backend) or a renderer library changes a phase.
- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
