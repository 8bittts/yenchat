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

The target for `2.000` is one tracked macOS app on the pinned engine, and the `rebuild` branch holds it.
The [rebuild guide](16-rebuild.md) holds the rules and the run commands for the items below.
A public release uses the existing release process and its own acceptance decision.

`2.000` is a reset ([Decisions](00-foundation.md#decisions)): the product is judged as an app built from the ground up, and the only promise to a `1.313` user is that the update installs and the app runs.
No item below may add migration code, a compatibility path or a stub for an earlier version, and an item that only proves continuity of `1.313` state, parity with `1.313` or a return to `1.313` is retired, not worked.

#### Ship bar

`2.000` ships when each of these is true, and nothing else blocks it:

1. The declared gates and the native lanes pass on the tip that ships.
2. The release gate passes on the signed build, and each of its controls fails.
3. The guest runs of the features that ship pass on the signed build.
4. In a guest, a fresh install works, and a populated `1.313` updates through Sparkle, launches and opens a pane.
5. Two design walks in a row find nothing, and the operator has done one sitting at the guest's screen.
6. The size and speed measurements are recorded, and the public pages describe the app that ships.
7. The [final audits](#final-audits) are closed: every line that ships has been read, and the design round is done.

The operator starts the release only when no item in this plan is open.
A signed-build, release-gate or guest record counts only when it names the app that ships.

#### Batch order

1. **Before the build.** Close the final audits and every item marked `build`, because each can change the app.
2. **The new signed build.** Then renew every guest record, rehearse the update, and measure size and speed.
3. **The release.** The operator's sitting, then ship on the operator's word.

An item marked `signed` needs the signed build, and one marked `operator` waits for a person.
For each item, trace the changed contracts to their source commits, tests and raw evidence, and repeat the affected runs after any input change.
A missing result, an empty suite or an unexplained skip keeps the item open.
Use the signed verify copy and the [native test rules](09-quality.md#native-test-suite) for anything on the screen, and only while the operator is away from the Mac.

#### 2.000 trim

The operator decided each removal by name ([Decisions](00-foundation.md#decisions)), and a removed name leaves nothing behind; `tests/fixtures/removed-names.ts` lists the ones that could come back by accident.
Every removal, the IDE features included, is on the rebuild branch, and `yazi` and `zmx` are the only vendored tools.

- [ ] `operator` Propose wording for each tagline a removal makes inaccurate, and change one only after the operator's pick. The README line is picked and changed.

#### Final audits

The operator asked for these audits before `2.000` ships ([Decisions](00-foundation.md#decisions)).
This work makes YEN worse if a refactor changes what a user sees or loses without a test that would notice, or if a cleanup of an inherited file makes the next engine bump harder to merge.

- [ ] `build` **Read every line that ships**, with one owner for each file and a list that proves no file was skipped: the app, the CLI and shell integration, the customizations, the release scripts and the website.
  Look for defects, needless work at launch, on a key press and while idle, duplicated code, dead code, and abstractions with one caller.
  Check callback order, thread ownership and lifetime against the linked engine under resize, focus changes and teardown.
  In `yen-app/inherited`, fix defects and delete unused YEN additions only, because every other edit is merged by hand at each engine bump.
  Read so far: the app, the CLI, the token menu, the website and the rebuild tools; the release scripts are in their last fixes, and the native tests and the other tests come after the consolidation.
- [ ] `build` **Consolidate across areas** after the first pass: one owner for each helper, constant and rule that 2 or more areas repeat.
- [ ] `build` Read the combined change of the audits again as an adversary, with fresh eyes, and run the full gates and native lanes on it.
- [ ] `build` **Design round** on the running app and the website: every surface in light and dark, with the existing design system only; fix alignment, spacing, wording, contrast, focus and motion faults, then repeat until 2 walks in a row find nothing.

#### Acceptance matrix

This work makes YEN worse if a retired row hides a defect in a feature that ships, or if a kept row forces code for a promise the reset dropped.

The [sitting](16-rebuild.md#one-sitting-at-the-guests-screen) covers only some of the rows whose `waits_for` in `rebuild/rows/` names `person`.

- [ ] `build` Give each of those rows one owner: a step of the sitting, a script that drives the verify copy on the screen, a session between 2 Macs, or a release step.
  The operator decided that none is waived: each row passes before `2.000` ships.
- [ ] `signed` Do the steps that this list gives to a script, and record each run.
- [ ] `signed` **Attach to another Mac with the app that ships.** The guest runs prove the `ssh` path to the same computer only; nothing has opened a pane from Hosts, lost and regained the link, or restored a remote pane with `2.000` between 2 Macs.

#### The build that ships

This work makes YEN worse if the signed build comes from another path than the tested one, or if a gate keeps passing on files that no longer ship.
The signed app of commit `e96bf385`, whose records are in `rebuild/build/candidate/`, is replaced: tests on real displays and microphones found defects, and their fixes and the final audits need a new build.
From the new build until it is published, change no host input: the app, the CLI, the overlays, the customizations or the resource scripts in `scripts/lib/`.
Never open the signed app or the image's app; macOS then marks it, and the finalizer refuses it.
The approval of 2026-12-21 covers a repeat with a new build when a test finds a defect, and no upload to GitHub, no change of the live update feed, no push to `main` and no deploy.
For a repeat, follow the [signing order](16-rebuild.md#from-a-commit-to-a-candidate-ready-for-signing) from step 1, after the native lanes and 2 clean design walks.

#### Runtime weight

This work makes YEN worse if a removed poll hides a state change a user relies on, or if a reordered key path changes what a key does.
No speed claim is made before the measurement. [Decisions](00-foundation.md#decisions)

- [ ] `signed` **Measure** the signed build against stock Ghostty and `1.313` in one session on a quiet Mac, with every agent paused and the `/benchmark` rules: size, launch, idle CPU and wakeups, memory with 1 and 10 panes, key to screen (`83` times key to shell only), pane start to prompt, and scroll throughput.
  If sessions or the rounded pane clip is the limiter, test a `ReleaseFast` `zmx` and corner covers.

#### Release rehearsal

- [ ] `signed` Run each [update rehearsal](16-rebuild.md#update-rehearsal) with the notarized archive and its real Sparkle signature: `ur-update`, `ur-controls` and `ur-old`; `ur-fresh` passed.
- [ ] `operator` Run `ur-click`, because a person presses the update's button.
- [ ] `signed` Delete `yen-rh-base` from the second Mac after the release.
- [ ] `signed` Confirm in the running app each update state, the question of Restart to Update (also with Settings in front, a minimized window and another Space), one capsule in a window with native tabs, a quiet failed check, the palette's update row, and that a quit after Download installs the update.
  Close a pane, quit within 30 s and relaunch with window restoration on: the closed pane must not return.
- [ ] `operator` **One sitting at the guest's screen**, from [the checklist](16-rebuild.md#one-sitting-at-the-guests-screen): Setup Assistant, the privacy prompts, a second account, the Keychain decoy, a terminal link click, sleep and wake, Dictation with a real voice, and opening Hosts once.
- [ ] `operator` **Decide the release.** The operator starts it by typing `/update-yen publish`; stop on a skipped step, an empty receipt or an unexplained warning.
  Keep the previous signed artifact available, because a bad release is replaced by shipping the last good code with a higher build number.
  Halt the rollout on data loss, permission drift or a regression against the `1.313` measurements that the operator has not accepted.

#### Public surfaces and documentation

This work makes YEN worse if a public page or a document describes an app that no longer exists.
Public changes stay on the rebuild branch until the release.

- [ ] `signed` Recapture the manual's screenshots that show changed UI, and set `LEGAL_LAST_UPDATED` when the privacy change ships.
- [ ] `operator` Merge into `main` and deploy with the release, verify the production commit and the live pages, then remove this plan.

### Ghostty feature baseline decisions

No decision is open and no adopted port is missing.
A new line states its decision and names the [baseline rows](../rebuild/rows/ghostty-baseline.jsonl) it answers.

---
## WATCH

- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
- Check each new `libghostty-vt` release for the conditions that reopen the direct backend: the reflow fix, or a renderer, font or configuration library with a stability promise. [Direct `libghostty-vt` backend](#direct-libghostty-vt-backend)

---
## POSSIBLE LATER

A change here is not active work, has no checkbox and holds no phase of the rebuild.
The operator moves it to ACTIVE or removes it.

### Inherited copies at an engine bump

Build this after `2.000` ships and before the first engine bump.

- **Merge each inherited copy three ways.** `53-tracked-host.ts --write --to <revision>` builds the new copy from the current copy, the branded old upstream file and the branded new upstream file, with the brand rules of `yen-terminal/prepare-engine.sh`.
  A conflict stops the run and names the file, and `35-inherited-bump.ts` still asks for a disposition of each change.

### The Speech Recognition permission

- **Ask for 2 permissions in place of 3.** Apple's documents and the SDK say on-device recognition needs only the microphone.
  Build this after `2.000` ships, and land it after one live check with a real microphone on a Mac where the app was never granted that permission.

### Compressed Codex records

- **Count Codex rollouts that Codex has compressed.** YEN cannot read `.jsonl.zst`, which on one Mac left out 41% of the Codex tokens of the last 29 days and 85% of the last 89; days that YEN saves as they end are complete, and the fix needs a bundled zstd decoder.

### The zmx gap between `bind` and `listen`

Build this after `2.000` ships, because it changes the zmx binary and its input id.

- **Do not take a starting session for a dead one.** zmx 1.0.2 binds a session's socket before it listens on it, and a client that connects between the two is refused and deletes the socket as stale.
  With the gap held open, 2 clients that create the same id leave 2 daemons, and nobody can attach to the first.
  Without the hold the gap was 2 microseconds at the median and 5 at most in 40 sessions on a loaded Mac, and the fault was never seen.
  Treat a refusal as stale only after a second try, or make the socket visible only once it listens; prove the fix with the gap held open.
  YEN sends upstream no report of its own, by the operator's decision.
  `yen-cli/lib/list-pane-sessions.sh` already keeps a refused socket for its first 10 seconds.
  An unmerged upstream change, [#322](https://github.com/neurosnap/zmx/pull/322), describes the same fault and shows a session socket only once it listens.

### The written line break in a refused action's error

- **End the error of a refused `+action` with a line break.** `cli-yen-run-policy.new` writes a backslash and an `n`, so the shell prompt follows on the same line; build this after `2.000` ships, with the next zmx build, because it changes the engine input id.

### Invalid UTF-8 in a font name

- **Open a pane when a font name holds invalid UTF-8.** `pkg/macos/foundation/string.zig` (`createWithBytes`) reports Core Foundation's refusal of the bytes as `error.OutOfMemory`, so each pane shows the engine's error page; the app lives and the file is kept.
  Fall back to the default font and name the line in the config errors; build this after `2.000` ships, because it changes the engine input id, then remove `invalid-utf8` from `NO_PANE` in `scripts/rebuild/lib/guest-config-check.ts`.

### The first tab after a reopen

- **Bring a window back with the tab that was selected.** When an AppleScript in a pane sends the quit, the window of that pane comes back with its first tab selected; no tab and no session is lost.
  `launch-window-first-tab` in `scripts/rebuild/lib/guest-auto-check.ts` records it; build this after `2.000` ships, find out first whether a quit from the menu does the same, then remove that cause.

### Small leftovers in the files the app is built from

Each one changes a build input, so build them after `2.000` ships.

- **Remove `updateOverlayIsVisible`** from `BaseTerminalController.swift`: 3 lines set it and none reads it.

### Direct `libghostty-vt` backend

This version ships on the extracted host: the tracked app on the pinned engine.
A direct backend links the released `libghostty-vt` C API instead.
That API provides terminal state, render state, input encoding, selection, search and snapshots.
It has no PTY, window, renderer, font shaping, configuration file or keybinding layer, so the host owns those. [Public API](https://lib.ghostty.org/vt/index.html) · [Stability promise](https://lib.ghostty.org/vt/stability.html) · [Upstream reference host](https://github.com/ghostty-org/ghostling)

What is proven:

- **A prototype.** A package and a direct app ran one real `zsh` pane through the verified pinned release, in a real window in a guest clone, and a rehearsal exercised the library update from 1.0.1 to 1.0.2 by editing two pin files.
  The prototype and its records were removed for `2.000`; commit `74c1e731` is the last one that holds them.
- **Byte replay.** 39 synthetic streams ran at ten chunkings through the 1.313 engine's library target and the 1.0.2 release.
  Every chunking agrees within each core, 36 streams are equal, and the three differences map to upstream commits: `VTC-b3210e27a30e`, `VTC-7e87c995ddfc` and `VTC-9f5ca91112c9`, where 1.0.2 panics.
  The key encoders agree on all 672 cells, and the option-as-alt flip changes the legacy bytes.
  The replay and its test were removed for `2.000`; commit `8ba80871` holds them.
- **Linked engines.** The app executable holds the internal framework and zmx holds its own copy of the engine, in 1.313 and in each candidate, so a direct backend must take the framework out of the app. [zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)
  The rows of 1.313 and the direct mode of `68` were removed for `2.000`; commit `8ba80871` holds them.
- **zmx.** A comparison of its engine options, which commit `8ba80871` holds, recommends the release Zig module: 50 call sites stay as they are, while the C ABI lacks an equivalent for 3 of 18 needs.
  An experiment built zmx from the signed 1.0.2 source with one module-name patch and no input from the checkout or the generated tree, and all seven replays were byte-equal to the shipped zmx; commit `fb0785b1` holds its scripts and records. [zmx and linked engines](16-rebuild.md#zmx-and-linked-engines)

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
- A count at commit `8ba80871` finds 94,553 upstream lines for macOS that direct VT replaces and the extracted host keeps as upstream code, against the 97,163 lines YEN owns for the extracted host: 66,943 in capabilities whose recommended option is YEN-owned code and 27,610 in capabilities that build on a maintained component.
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

- Assign one implementation to each capability that the classification at commit `8ba80871` marks as host-owned.
  Define the terminal adapter from what product code calls, and recreate no embedder function or action tag the product does not use.
  Confine the engine's internal calls to that adapter for surface creation, lifecycle, events, rendering, input, configuration, callbacks and process state.
  Keep product features outside the adapter, and share product code between candidate backends.
  Prefer existing maintained components or licensed upstream code with a documented update path.
  Upstream’s renderer, font and process code import engine internals, so record their reuse as the extracted host, not as direct VT.
  Evaluate renderer, font shaping and accessibility reuse against a real pane before committing to their long-term maintenance.
  Assign config parsing, defaults, aliases, keybindings, reload and error reporting explicitly.
  Record the tradeoff if direct VT requires more owned code than the extracted host.
  Open: 8 product files outside `macos/Sources/YEN/` call the engine directly, which costs work at each engine update and not only at a change of backend, because each update has to check every one of them.
  The adapter records at commit `8ba80871` place each of the 299 used engine items in exactly one of 51 adapter operations across the 8 areas and exclude the 47 unused items with a reason.
  Open: the 19 capability assignments at that commit are proposals, one for each of the 12 host-owned capabilities, the six configuration facets and accessibility, with an extracted-host fallback for each.
- Build one real interactive pane using the pinned public library.
  Feed PTY output into VT, read render state and damage, draw to a native surface, and send encoded input and terminal replies back to the PTY.
  Cover local process launch, environment, resize, backpressure, signals, exit and teardown.
  Keep parser, cell state, scrollback and protocol encoding in libghostty.
- Wire that pane as the released guides describe, and port no engine-internal pattern where the library documents one.
  **Threads and results.** Serialize every call on one terminal handle, because the library creates no threads and does not detect a concurrent call; check every `GhosttyResult`.
  **Replies and effects.** Register the pty write callback first, then one callback or a recorded off decision for every effect, because an unregistered query gets no answer.
  A callback runs inside the write call on the calling thread: never write to the same terminal from one, never block, copy borrowed data, and move UI work to the main actor.
  Set the XTVERSION, device-attribute and terminfo answers to those of the `entry-identity` rows, because the library defaults differ.
  **Rendering.** Draw from a render state in the order update, draw, clean.
  Hold the terminal lock only for `ghostty_render_state_begin_update()`, and call `ghostty_render_state_end_update()` outside it.
  Honor synchronized output through the render-hold callback with a host timeout, not by polling the mode.
  Key the shaped-text cache on row identity and dirty flags, and the texture cache on image generation.
  Read image placements from the render state only, and install the PNG decoder once at startup before another thread uses the library.
  **Input.** Sync the key and mouse encoders from the terminal before each encode, and set the option-as-alt option again after every sync.
  Give the mouse encoder the real surface geometry and button state, and send focus reports only while the program has enabled them.
  Paste through `ghostty_terminal_paste()` with its reject, confirm and retry flow, and use the selection gesture API for click counts and drags.
  **Memory and search.** Set the scrollback limits explicitly, because the default keeps about one page.
  Budget against the resident bytes in the library’s memory report, and adopt idle scrollback compression only when the 10-pane memory measurement needs it.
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
  Open: frames, the host key matrix, synchronized-output redraw, password prompts and the app's query replies; the candidate links the engine through `YENKit` and gives 1.313's 27 replies, so a comparison of the library's own replies needs an app that links it.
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
  Open: the start comparison in an app that replaces this version.
- **Exit.** Compare correctness, maintenance work and the size and runtime measurements.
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

### Settings panel speed

Nothing measures how fast the Settings panel opens and switches panes, because the old benchmark could not run on `2.000` and is deleted.
When this becomes active, measure both in a signed verify copy of the app that ships, against 1.313, before anyone sets a budget.

### Move the local `yen-tunes/` folder out of the checkout

The operator's checkout still holds a `yen-tunes/` folder from the retired music pipeline ([00-foundation.md](00-foundation.md#timeline)).
It is a large local media folder that git excludes, so it is in no clone.
The operator chose to leave it in place for now.
When this becomes active, move the folder to a location outside this repository's directory.
