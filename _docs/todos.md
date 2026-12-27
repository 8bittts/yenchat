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

1. The app links one terminal library, a signed public release with the fix of upstream issue 15464, and builds with the engine tree absent.
2. The declared gates and the native lanes pass on the tip that ships.
3. The release gate passes on the signed build, and each of its controls fails.
4. The guest runs of the features that ship pass on the signed build.
5. In a guest, a fresh install works, and a populated `1.313` updates through Sparkle, launches and opens a pane.
6. Two design walks in a row find nothing, and the operator has done the one [hands-on session](#order).
7. The size and speed measurements are recorded, and the public pages describe the app that ships.
8. The [final audits](#final-audits) are closed: every line that ships has been read, and the design round is done.

The operator starts the release only when no item above [Publication](#publication) is open.
A signed-build, release-gate or guest record counts only when it names the app that ships.

#### Order

1. **Phase 2.** Check the last write during redraw.
   Verify the direct developer split and measure it beside an engine pane.
   Keep the engine as the default.
2. **Parallel work.** Phases 3, 4 and 6 can start before the phase 2 measurements. Phase 5 needs the key bindings from phase 4 and a passed phase 3 decision.
3. **The release.** Run the automated checks on the signed build before the hands-on session.
   After the session, verify all six update rehearsals and every other signed and hands-on result before asking the operator to publish.

Prepare one checklist for the operator to use in one session with the final signed build.
Include moving a pane between two displays, the two checks by hand, the guest session and a review of the finished pages.
Steps 12 and 13 of the guest session cover `ur-click` and `ur-next`.
No phase waits for that session.

On hold until phase 9 closes, because the new backend makes each of them stale: the signed build, its guest runs, the sitting, the final design walks, the final speed measurement and the screenshots.
The phase 2 and 3 comparisons still run before the phase 3 decision.
An item marked `signed` needs the signed build, and one marked `operator` waits for a person.
For each item, trace the changed contracts to their source commits, tests and raw evidence, and repeat the affected runs after any input change.
A missing result, an empty suite or an unexplained skip keeps the item open.
Use the signed verify copy and the [native test rules](09-quality.md#native-test-suite) for anything on the screen.
Run automated screen checks only while the operator is away and the screen is free.
Retry the isolated split automatically after at least five idle minutes on an unlocked, active console.
Require a clear screen and no competing screen or build job.
Leave system prompts to the operator and check again before retrying.
Assess the second Mac with its attached display first.
Require two independent displays and verify both backing scales before comparing scale changes.
Check screen recording and input access without prompting or changing preferences.
Verify the capture command on a separate test window before using that Mac for a visual comparison.
Two screens at the same scale cover the move between displays only.
If capture or scale coverage is missing on the second Mac, assess the first Mac for that check.
Keep scale changes open until one host can demonstrate both scales.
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
- The current engine passes the native lanes at the end of each phase until phase 9, so the app on that engine stays a real fallback.
- Freeze the engine pin during the work, and move the library only on purpose.
- Repeat [the comparison](16-rebuild.md#run-the-comparison), [both pane runs](16-rebuild.md#check-the-vt-pane) and [the Debug startup checks](16-rebuild.md#check-vt-at-debug-startup) after a change of the library, the pane or their runners.
  Verify linkage and the isolated probe separately from startup in the signed verification copy.
  Keep startup and the mixed split open until the live checks pass on that build.
  Stop at a new crash or a difference that no upstream commit explains.
- Each proof has a control that must fail.
- A stop ends the work on its phase and brings the measured facts to the operator, who changes the requirement, waits for upstream or takes the fallback.
- When upstream releases a renderer library, stop and compare it before writing more renderer code.
- A security fix that cannot wait ships as `1.313.x` from `main`.

#### Audit findings

The backend written up to `f0c3e6a2` was read line by line, one area per reviewer, and most findings have a failing test.
This work makes YEN worse if a fix repairs code that the plan deletes, or if a finding is closed without its test.
Fix one area in one branch, let a reviewer who did not write it read the change, and remove a line here when its fix is on `rebuild`.

**Input: keys, mouse, selection, search**

- [ ] KE-1, KE-2 (critical), KE-3, KE-8, KE-9, KE-12, KE-15, KE-21: the pane's own key and mouse code loses composed text, drops held keys during composition, and misses Option as Alt, key equivalents, modifier keys, Shift clicks and split characters.
  Delete that code. The app's existing pane view handles these cases for both engines, and each one needs a test through that view with a direct pane.
- [ ] KE-4, KE-5, KE-19: typing, a paste and a composition must clear the selection or return to the bottom, as their settings say.
- [ ] KE-6: Option text must stay plain text in the Kitty keyboard protocol, with one rule for consumed modifiers.
- [ ] KE-7: focus loss must release the held key and its modifiers.
- [ ] KE-10, KE-11, KE-13, KE-14: report a drag once for each cell, clear the selection on a reported click, report a click in the padding, and support mouse mode 9.
  The library cannot tell which tracking mode was set last; record that gap.
- [ ] KE-16, KE-17, KE-18: scroll during a drag past the edge, select a rectangle with Option, and select command output with Command and three clicks.
- [ ] KE-20, KE-22: show a search match across a soft wrap, search away from the caller's thread, and accept an empty paste.
- [ ] Run all pane actions from a key or a menu: the parser accepts all 88 public actions and nothing performs them yet.

**Host app**

- [ ] HO-1 to HO-5: put the direct pane behind the app's own view and `YEN.Surface`, and delete the developer route.
  This closes split moves, focus from the palette and from notifications, and dead menu commands.
- [ ] HO-6, HO-7: accept new direct panes after a failed update install, and keep each state once.

**Renderer**

- [ ] RE-1, RE-9 (high): keep the last frame on screen during a resize and on return from a hidden tab, and keep the presenter and its glyphs.
- [ ] RE-2 (high): a visible Kitty image must not freeze the pane.
- [ ] RE-3, RE-8: the main thread must not wait for the parser after a frame, and drawing must not need the main thread.
- [ ] RE-4, RE-10, RE-11: draw a faint full block solid on a set background, redraw when a hold expires, and place the layer on whole pixels.
- [ ] RE-7: cache shaped runs and reuse the frame buffer before the speed comparison.
- [ ] RE-12: move the point drawing that only tests use out of the shipping module.
- [ ] Draw what the engine draws and this renderer lacks: composed text, cursor blink and colors, configured selection and search colors, `bold-color`, `minimum-contrast`, `faint-opacity`, padding color and balance, opacity, blur, background image, Display P3 and linear blending.

**Text**

- [ ] TX-0: keep the offscreen comparison with the engine's own shaper, and its sprite sheets, as tests.
  It needs no screen: 1,078 of 1,484 renderings are equal, 322 differ only in a faint edge row that the engine crops, and 21 texts really differ.
- [ ] TX-1, TX-2 (high): accept a font without the monospace trait or with a zero line thickness.
- [ ] TX-3 (high): draw synthetic bold and italic when a family has no such face.
- [ ] TX-13 (high): decide color for each glyph, because a font with a color table draws all its text white.
- [ ] TX-10 (high): draw block elements, Braille, Powerline, branch and legacy symbols as cell-filling sprites.
- [ ] TX-4, TX-5, TX-14, TX-15: shape runs as the engine does, across background changes, with many-to-one ligatures and text outside ASCII, and split `fi`, `fl` and `st`.
- [ ] TX-6, TX-7, TX-8, TX-9: fit one-cell emoji, draw U+FFFD for a missing character, hide the Kitty placeholder, and never stop a frame for one large cell.
- [ ] TX-11: use the engine's fallback order and size adjustment.
- [ ] TX-12: a configured font that is not installed must not open a macOS download question or block a thread.

**Configuration**

- [ ] CF-2, CF-3, CF-4: report the wrong lines of a theme file and any setting with bad bytes, and keep files that cannot be opened out of the settings errors.
- [ ] CF-5: repair a theme name in single quotes, which the engine does not accept.
- [ ] CF-6, CF-7: support a relative `YEN_CONFIG_PATH`, command-line settings, `config-default-files` and the first-run template, and give the theme folders from one place.
- [ ] CF-8: keep one token list and remove the paths that only tests use.
- [ ] CF-1: the current engine can hang or stop at launch when a file or a theme starts with `keybind = chain=...`.
  The new reader loads these files, and `ConfigurationBoundsTests` locks that.
  This line closes when the app itself loads the new reader.

**Processes**

- [ ] PR-1 (high): decode the folder a shell reports, and ignore one that belongs to another computer.
- [ ] PR-2 (high): pass the temporary image folder at launch, because file, temporary-file and shared-memory images are off without it.
- [ ] PR-3 (TE-1): repeat the hangup until a young child exits; one hangup can be lost, and the close then waits 2 seconds and kills the child.
- [ ] PR-4 (TE-2): keep the last output when a live child closes its terminal while the parser is busy, with bounded memory.
  The engine loses it too when it starts the program directly, so a documented limit is acceptable if no small design works.
- [ ] PR-5, PR-6: erase a whole UTF-8 character in a plain line, and use the engine's image storage limit.
- [ ] PR-7, PR-8, PR-9, PR-11: start when the folder cannot be entered, do not copy the rest of a paste after each write, tell programs about the clipboard when writes ask, and keep the data of three events.
- [ ] PR-10: draw translucent images with the correct brightness.

**Tests and gates**

- [ ] TE-3: record a stack when the sanitizer's descriptor child hangs; it hung once in about 60 runs.
- [ ] TE-4, TE-5: tests 120 and 695 must not read the variables of the terminal they run in.
- [ ] TE-6: run the Bun suite without other heavy work; ten more tests failed only under load.
- [ ] TE-7, TE-8: do not test prose with regular expressions, and share one font fixture.
- [ ] Run both native modes at once with a receipt check that fails on a missing or changed record, and run the comparison only when its inputs change.

#### Phases

- [ ] **1. The seam.** The current engine implements the product surface interface.
  One check is left, in the signed verify copy: a pane moved between 2 displays.
  Moving a pane between connected displays and unplugging a display are separate checks.
  It belongs to the [hands-on session](#order) and holds no phase.
- [ ] **2. One fast pane.** A developer switch opens a pane on the new backend beside engine panes, drawn with Metal, a glyph atlas, dirty rows and a render thread.
  - [ ] Verify the [last write](16-rebuild.md#terminal-backend) during redraw with 48 placements of one 512 × 512 RGB image in a running pane.
    Print 65,536 bytes followed by `DONE` and exit with the parser queue full.
    Require all 65,540 bytes, the final text and prompt teardown with no extra open descriptors.
    Check a live child that closes its last terminal descriptor before exiting.
    Check a reader that cannot run until after the child exits.
    Preserve all 66,304 bytes when the child closes its terminal while still alive.
    With a stalled parser, require all 131,076 bytes after it resumes.
    Repeat with 131,073 bytes and return one byte of credit first.
    Keep live read-ahead off while it can move the loss to the second boundary.
    Keep the 64 KiB parser cap and use only the existing read buffer.
    Compare ordering, writer stalls, CPU, memory and cleanup on a quiet host.
    Check cancellation with partial and full buffers.
  - [ ] Measure the cost of copying and dispatching small PTY reads under load.
    If `ENXIO` recurs, record the launch stage and check the open PTYs before retrying.
  - [ ] Verify the [developer split](16-rebuild.md#check-vt-at-debug-startup) in a signed verification copy with sessions off.
    Check that startup uses the engine and opens no extra shell.
    Open a direct pane beside a live local engine pane and confirm each receives only its own input.
    Check that a pending launch waits for attachment and a whole cell before opening one shell.
    Close or quit during that wait, then confirm Undo cannot start the canceled shell.
    Check that resize and remount keep the existing child after the sessions setting changes.
    Confirm that a closed view cannot reclaim focus.
    Check that a held Command key releases once after changing display scale.
    Verify the shell sees the fitted grid on its first read without an intermediate default size.
    Check that focus follows the selected pane across clicks, sheets and window changes.
    Verify that held keys, releases and input method text reach only the intended pane.
    Move the insertion point inside marked text after a display change.
    Check the candidate window with combining marks and a wide character at the right edge.
    Check quit and restart while Undo still holds a running direct pane.
    Confirm the direct view presents its first frame and redraws at both display scales in the signed verify copy.
  - [ ] On the signed verify copy, check the first draw after idle, burst pacing, a clean tick back to idle and texture release on hide and redraw on return.
    Test a delayed drawable, an expired render hold, a failed GPU command and a frame too large for the atlas.
    Collapse and restore a split during synchronized output, then check both explicit release and timeout.
    Check recovery after a failed display scale change, a failed layer replacement and a failed capture on release.
    Verify the first cursor after a surface retry while another pane waits for a shell reply.
    Hide a pane after natural exit, then restore it at both scales and verify the final text and cursor.
    Compare narrowing and widening with a live pane on the primary and alternate screens.
    Check that stale layers ignore clicks and that input method rectangles return on recovery.
    Compare the bar cursor in columns zero and one with and without left padding at both display scales.
    Check the grid edge and adjacent padding over a faint underline and a wide character.
    Check the [row redraw rules](16-rebuild.md#terminal-backend) after skipped frames, scrolling, cursor movement, selection, resize and display changes.
  - [ ] Validate [the key-to-screen tool](09-quality.md#key-to-screen) with a one-frame delay.
    Use a fresh trial ID for each paired target and observer.
    Confirm the observer rejects an old, shifted or duplicate marker in the running pane.
    Verify invalid frame status, reversed timestamps and late calibration each stop the measurement.
    Keep the original untagged records separate from the new comparison.
  - [ ] Compare key to screen, scroll throughput, idle CPU and memory for stock Ghostty, an engine pane and the direct pane in one session on a quiet Mac.

  Controls for the comparison: one added frame of delay measures slower, and a pane that redraws every row costs more.
  Stop: after 2 different designs a number is still worse than stock Ghostty and the ranges do not overlap.
- [ ] **3. Correct text.** A direct pane draws the text of stock Ghostty: runs and ligatures, fallback, emoji and wide cells, box drawing, decorations, font features and variations, and display scale.
  Compare the underline cursor with stock Ghostty on small grids where the line falls below the cell.
  Check partial redraws when a selection crosses the stroke and when the cursor disappears.
  Compare dots at 20 and 20.5 points with the bundled font at 1×, where both cell widths are 12 pixels.
  Complete font fallback.
  Verify double, curly, dotted and dashed underlines in the running pane, including wide cells, the cursor and ink outside the cell.
  Repaint the row below a wave, then erase it and check for stray pixels at both scales.
  Compare overlines with a block cursor on a wide character and check steady text under SGR 5.
  Check faint text, underlines that extend into the next row and emoji under a block cursor.
  Wire the matched regular, bold, italic and bold italic faces into the direct host at launch and reload.
  Toggle `font-style-bold=false` and the italic and bold italic equivalents on existing text.
  Check that a rejected face leaves the visible grid and shell size unchanged.
  Compare weight, slant and optical size with stock Ghostty.
  Compare all 128 box characters with stock Ghostty in the running pane at both display scales.
  Check diagonal endpoints, clipped corner joins, thick strokes in narrow cells and font fallback for large corners.
  Check fallback beyond the initial CoreText runs when no run font covers the whole emoji.
  Compare presentation selectors and zero-width joiners in the running pane.
  Check layered emoji next to text with cursor and selection overlap.
  Change the background between a character and its presentation selector and compare both cells at both scales.
  Move the block cursor onto and off the second cell and compare the partial redraw with a full frame.
  Switch to inverse video before a presentation selector and check selection across both cells.
  Drag across styled, inverse and wide characters, then clear the selection and check the restored colors.
  In the signed pane, reload one selection color during synchronized output and check the highlight after release.
  Compare vertical offsets, mixed direction and fallback across multiple faces.
  Compare cluster widths, fallback glyphs and neighboring ink at 1× and 2× in the running pane.
  Resolve each configured family and style to an installed face and verify fallback order after reload.
  Check font size and synthetic styles in a running pane.
  Use the parsed lists from the user's file, because the engine's getter gives no list-type key.
  Proof: `scripts/rebuild/129-render-compare.ts` cell by cell, with a recorded reason for each difference that stays, and the measurement of phase 2 again.
  Stop: renderer and fonts pass about 9,700 lines, the size of the largest reference, while a slice still fails, or performance falls below the phase 2 bar.
- [ ] **Decide after phase 3 by the measurements.**
  Continue through phase 9 without a stop when the text matches stock Ghostty, apart from recorded differences, and each speed range overlaps the range of stock Ghostty or beats it.
  Report the numbers to the operator in both cases.
  Stop: after 2 different designs a number is still worse; the operator then chooses between more work and the current engine.
  Keeping the engine requires revising the release decision and ship criteria.
  In that case, fix the working directory leak in the engine's `newSurfaceOptions` and repeat the split, tab and window leak checks.
- [ ] **4. Configuration and key bindings.** YEN reads the user's file, resolves themes, reports errors, reloads, and decides which action a key starts.
  Connect the host to the [configuration reader and binding tables](16-rebuild.md#terminal-backend) at launch and on full reload.
  Verify root selection, includes, settings edits and source diagnostics through the app.
  Check startup and Reset All Settings when a user directory or unreadable file hides the bundled `YEN` theme.
  Change the permissions after opening Settings and check the saved config as well as the selected tile.
  Confirm that startup still repairs a user theme missing its `.yen` suffix.
  Use the packaged YEN themes in both appearances and report theme, include and reader errors through the host.
  Send the resolved palette to the live pane after launch and reload.
  Remove palette entries during synchronized output and check the visible colors and OSC replies after release and reset.
  Read and apply `faint-opacity` and font metric adjustments, including their limits and resets.
  Compare legacy inversion flags and later overrides with the engine across both appearances.
  Verify cell-relative cursor and selection colors, font features and all four variation lists in the running pane.
  Reload a fixed cursor as a cell-relative cursor with OSC 12 active, then reset it with OSC 112 and compare the replies with the engine pane.
  Verify that the host sends the original event to each lookup and applies modifier remaps once per key.
  Exercise pending sequences and one-shot tables through the live pane, including misses, cancellation and reload.
  Verify displayed shortcuts and action availability in the live pane.
  Connect the live action handler to synchronous dispatch and check table changes, reloads and nested keys.
  Compare byte order when a nested key flushes a prefix and when an earlier action ends the sequence.
  Close other tabs with a key sequence, then check queued bytes in the surviving pane after a second binding and after cancellation.
  Try an invalid nested key with and without an ignore binding and verify a single queue decision.
  Compare key releases, failed actions and prefix delivery with the engine.
  Give each of the 214 keys and 89 actions one answer: works, or does not exist on macOS.
  The operator approved no opt-out here, so each one that works in Ghostty on a Mac also works in YEN.
  Find Next, Find Previous and Hide Find Bar also work while the search field has the cursor: the current engine keeps their keys out of the menu, so there they do nothing.
  Proof: both readers load the same files and agree on values and errors, for every bundled theme, include, repeat and generated bad file.
  Control: one changed default fails the comparison.
  Stop if a setting written by Settings or a default binding has no working implementation.
- [ ] **5. Input and accessibility.** Keyboard layouts, dead keys, input methods, mouse, selection, paste and VoiceOver work in a direct pane as in an engine pane.
  Compare a blocked 256 KiB bracketed paste followed by typing in both running panes, and require every byte in order.
  Commit a composition longer than 128 UTF-8 bytes in a running pane, then type one more key.
  Compare the full byte stream in both panes, including the mode that reports associated text.
  Proof: the same bytes reach the PTY for one key matrix, the accessibility text and ranges are equal, and a person checks VoiceOver and the candidate window.
  Control: `macos-option-as-alt` reversed changes the bytes.
  Stop if a library defect blocks a common layout or input method.
- [ ] **6. Processes and sessions.** YEN's PTY code starts shells, sets up shell integration and wraps panes in `zmx`, which builds from the same signed release as the app.
  Pass the selected [bundle inventory](16-rebuild.md#terminal-backend) and account home to shell setup before wrapping the command.
  Verify that a missing optional loader leaves the other shells and the child environment usable through the host.
  In [signed acceptance](#acceptance-matrix), use two physical Macs and the existing trusted connection.
  Isolate one test session and stall only its link.
  Check the output produced while detached, a fresh reply from the same process and remote pane restoration.
  A command-line disconnect rehearsal leaves the signed Hosts checks open.
  For Fish and Nushell, compare startup with readable and search-only discovery directories.
  Check inherited variables for launches from Xcode, the desktop and a shell against the [host environment rules](16-rebuild.md#terminal-backend).
  Through login and session attachment, check that a nested launch drops the inherited launch source and preserves explicit child overrides.
  Open a new session with the previous pane's name and helper in the parent environment.
  Require the bundled helper for a new name alone and a plain child when the host requests no session.
  Through the host, check login behavior after Bash or Nushell injection and literal arguments when injection is bypassed.
  Compare shell text with the engine when the host must identify an executable before injection.
  Connect the session plan to local launch and verify marker removal through login, including an absent or invalid name.
  Check a saved helper after an update, the bundled fallback and a missing helper with a real daemon.
  To prove a reconnection, request a different command on the second attach and require a fresh reply from the original process.
  Verify a quoted shell command through a real attachment and a separate login, with and without an account.
  Compare actual loader startup in Bash, zsh, fish, Elvish and Nushell with the engine.
  Check automatic detection, forced modes and disabled integration through the host.
  Include Bash script arguments on both sides of `--` and check the final data path after module loading.
  Check the entire login path, including the username, hushlogin, logical directory and literal arguments in a guest account.
  Proof: the session rows on direct panes, the same child environment and first prompt as an engine pane in zsh, bash and fish, and one session attached from both kinds of pane.
  Control: without the session's tty record the password check fails.
  Stop: a session is lost at quit or update, or a session of the previous `zmx` cannot be attached.
- [ ] **7. Product features.** Windows, tabs, splits, Quick Terminal, search, links, clipboard questions, notifications, AppleScript, Shortcuts, restore and quit work with direct panes.
  Each of the 63 engine events becomes one typed event that both backends send.
  Proof: native suites, guest automation and workspace rows on direct panes, with no skip that lacks a reason.
  Stop: a clipboard question freezes the window.
- [ ] **8. Images, effects and actions.** Kitty images, background image, opacity and blur, custom shaders, the terminal inspector, the kept `+actions` of the executable and crash records work without the engine.
  Target the engine's 320 MB image limit per screen only if it passes the memory and cleanup checks.
  Compare it with the library's 10 MB limit in one pane and across several panes.
  Keep the lower limit during evaluation and bring any regression to the operator before switching.
  Check a 3072 × 3072 RGB image at the larger limit, including the last output on exit.
  Verify memory after the last frame using the image is released.
  Custom shaders and the inspector stay in `2.000` by the operator's decision, so YEN builds both.
  Proof: captures of image pages and shader pages against stock Ghostty, the inspector opened and closed for the focused pane, and memory that returns after images are cleared.
  Stop if a retained feature still requires an engine import.
- [ ] **9. Switch and remove.** Direct panes become the default with the engine behind a developer switch, and then the engine goes: `YENKit`, the mirror, the patches, the branding step, the Zig overlays, the engine backend and the interface with one implementation.
  Delete the engine when every gate, native suite and guest run of the phases passes on direct panes; no period of daily use comes first.
  This phase and the work after it do not wait for the fix of upstream issue 15464, but the release does: `2.000` ships only when a signed release holds the fix and a stream of that issue passes in the comparison and in both pane runs.
  Proof: the app builds with the mirror absent, the linked library reports its header's version, and size, launch, memory and speed stand against the last build with the engine.
  Control: `YENKit` back in the link step fails the check.
  Stop for operator review if a regression falls outside overlapping measurement ranges.

#### Tests of the new backend

This work makes YEN worse if a test is rewritten to pass on the new backend, because then it no longer compares anything.

- [ ] Reconcile the test inventory with the current tree before switching backends.
  Include new Bun files, native suites, acceptance rows, scripts and manual checks.
  Classify each as unchanged, adapted, rewritten or retired with the engine.
  Preserve each behavior and its negative control until its requirement changes.
  Repeat all release evidence on the final build.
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
- [ ] Before phase 2 ends: verify coverage and failing controls across the 9 families for the library pin, conformance streams, PTY life, resize and reflow, keys on other layouts, query replies, threads and teardown, a plain-page frame comparison, and speed and memory.
- [ ] Before direct panes become the default: the 16 families for fonts, colors, input methods, mouse and paste, selection, search, links, accessibility, scrollback, images, clipboard, synchronized output, configuration, key bindings, shell start and password prompts, and the 40 planned rewrites due at this stage.
- [ ] Before the signed build: the 2 families for the executable's actions and crash records, and the 8 remaining planned rewrites.
- [ ] Before direct panes become the default, verify that person checks can find and read the accessible pane and that guest runs have `+show-config` and `+validate-config`.
  Adapt `08`, `53`, `54`, `68`, `86`, `87` and `88` to verify the pinned release while retaining checks for the engine until removal.
- [ ] At engine removal, require only the public release in `linked-engines` and eliminate mirror dependencies from `04`.
  Supply the verified JetBrains Mono test font independently of the engine cache before removing the mirror.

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
  In the same run, make a crash folder that exists but cannot be read fail instead of counting as 0 in `scripts/rebuild/lib/guest-sessions.ts` and `scripts/rebuild/lib/guest-auto.ts`; the change voids the 3 `au-shell` records, so renew them then.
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
- [ ] `signed` After the hands-on session, verify all 6 rehearsals against the final appcast digest.
  Rehearse Steps P1 and P2 of [publish mode](../.agents/skills/update-yen/references/zip-publish.md) in a copy of the main checkout.
  Recheck every human judgment and command receipt against the final image using [the recording procedure](16-rebuild.md#what-a-person-saw).

#### Public surfaces and documentation

This work makes YEN worse if a public page or a document describes an app that no longer exists.
Public changes stay on the rebuild branch until the release.

- [ ] `signed` Recapture the manual's screenshots that show changed UI, and set `LEGAL_LAST_UPDATED` when the privacy change ships.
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
