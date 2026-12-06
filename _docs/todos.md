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

The target is one tracked YEN macOS app that consumes the released `libghostty-vt` C API and has one owner for each behavior.
That API provides terminal state and input encoding.
The current `YENKit` uses Ghostty’s internal macOS surface API for rendering, input composition and process integration.
Keep the shipping build available as the reference while proving each replacement. [Public API](https://lib.ghostty.org/vt/index.html) · [Stability promise](https://lib.ghostty.org/vt/stability.html) · [Current build](../yen-terminal/overlays/build.zig)

Start with Phase 1 and complete each phase in order.
A public release uses the existing release process and its own acceptance decision.
Full parity means every inventoried contract has passing evidence, including manual checks where required.
An unknown result, an empty suite or an untested exception keeps the corresponding phase open.

#### Phase 1 — Establish the reference and the acceptance matrix

- [ ] Pin the reference release, app and engine commits, zmx build ID, dependency hashes, compiler, SDK and test machine.
  Capture the old app running against disposable fixtures.
- [ ] Inventory the tracked overlays, whole-file replacements, patch plan, branding phases, generated Xcode targets and resources, CLI, helpers and zmx patches.
  Map each to its upstream origin, YEN caller, behavior, owner, proposed disposition and acceptance case.
  Reconcile the inventory with the actual build graph and the final signed bundle. [Replacement manifest](../yen-terminal/.overlay-upstream-pairs.txt) · [Patch plan](../scripts/lib/overlay-patch-plan.json) · [Security inventory](04-security.md)
- [ ] Enumerate every public and supported internal entry point from the manual, command catalog, owner docs, native suites and manual checks.
  Give each matrix row a stable ID, owner, fixture, expected result, reference evidence, candidate evidence and status.
  Mark automated, signed-app, hardware and human checks separately.
  Track new fixes that land on the shipping branch until cutover.
  Build synthetic fixtures from supported historical formats.
  Keep user data, private history, credentials, terminal transcripts and machine paths out of commits and evidence shared publicly.
- [ ] Set acceptance budgets and the rollback observation window before changing the engine.
  Record cold and warm builds, a one-file UI edit, an upstream bump, patch interventions, app and DMG sizes, launch, key latency, scrolling, memory and idle CPU.
  Define repeatable workloads, host load, run counts, ranges and tolerated regressions.
  Report bundled tools separately from the engine.
- [ ] **Phase exit.** Reconcile every source and feature with a matrix row.
  Mark baseline defects and manual prerequisites explicitly.
  Align [architecture](01-architecture.md) and [quality](09-quality.md) with verified findings, check public docs for contract changes, and run the declared gates.

#### Phase 2 — Isolate the build, dependencies and user state

- [ ] Build the reference and candidate from separate clean roots.
  Isolate dependency versions, Zig and Xcode caches, DerivedData, Swift packages, generated headers, module maps, resources and output directories.
  Reject absolute checkout references, symlinks into the other tree and unexpected search paths.
  For the direct build, pin the official release artifact, verify its signed checksum and record its license and architecture. [Official distribution](https://lib.ghostty.org/vt/installing.html)
- [ ] Use a disposable macOS user or VM for both app identities, with separate fixture state for each run.
  Use the documented signed verify copy for native interaction.
  Isolate preferences, saved windows, configuration, Keychain, clipboard, notifications, shell startup, token stores, session sockets, SSH configuration and updater feed.
  Target the intended bundle and PID for automation.
  Never attach both backends as writers to one PTY or read real provider logs during a comparison.
  Compare the untouched control fixture and inspect running processes and sockets after each run.
- [ ] Prove the isolation checks catch mistakes.
  Supply a stale framework, a header from the other build and an undeclared resource in separate fixtures.
  Require each build or audit to fail for the expected reason.
  Use fresh and incremental builds to catch stale files after a source is removed.
- [ ] **Phase exit.** Rebuild on a clean checkout from declared inputs, record dependency and link maps, and verify that only the intended app and fixtures changed.
  Align [infrastructure](05-infrastructure.md) and [security](04-security.md), check public contracts, and run the declared gates.

#### Phase 3 — Give the native app one source tree

- [ ] Create a tracked Xcode project and move YEN-owned sources, tests, assets, menus, settings, entitlements and target memberships into it.
  Compile each file from one authoritative path.
  Identify inherited Swift by upstream path, revision and license.
  Preserve useful upstream fixes and document who reviews subsequent changes.
  Share product code between candidate backends and keep the pinned reference artifact independent.
  Update the project’s source-editing rule when the tracked host becomes authoritative.
- [ ] Initially link the exact same arm64 engine as the reference.
  Confine its internal calls to a terminal adapter for surface creation, lifecycle, events, rendering, input, configuration, callbacks and process state.
  Keep product features outside the adapter.
  Preserve callback ordering, thread ownership, cancellation, resize, focus and teardown with multiple panes.
- [ ] Transfer build responsibilities explicitly.
  Account for the app and test hosts, Dock plug-in, App Intents, AppleScript dictionary, Sparkle, helper signing, shell integration, terminfo, locales, fonts, themes, shaders and CLI resources.
  Update path-dependent gates as their inputs move.
  Keep a negative test for each guard that changes.
- [ ] **Phase exit.** Make a visible menu edit and remove a Swift source in the tracked host.
  Demonstrate both changes in a running verify copy without applying app overlays or rebuilding the engine.
  Compare reference and candidate on the same engine.
  Align architecture, build instructions and affected public docs, then run the declared gates.

#### Phase 4 — Prove the direct VT backend

- [ ] Classify each adapter operation against the released C headers.
  Assign one implementation to each missing capability.
  Prefer existing maintained components or licensed upstream code with a documented update path.
  Evaluate renderer, font shaping and accessibility reuse against a real pane before committing to their long-term maintenance.
  Assign config parsing, defaults, aliases, keybindings, reload and error reporting explicitly.
  Record the tradeoff if direct VT requires more owned code than the extracted host.
- [ ] Build one real interactive pane using the pinned public library.
  Feed PTY output into VT, read render state and damage, draw to a native surface, and send encoded input and terminal replies back to the PTY.
  Cover local process launch, environment, resize, backpressure, signals, exit and teardown.
  Keep parser, cell state, scrollback and protocol encoding in libghostty.
- [ ] Compare the same workloads on both backends.
  Cover alternate screen, reflow, cursor and selection, search, links, colors, graphics, font fallback, ligatures, wide and combining characters, emoji, display scale and theme changes.
  Exercise real shell and full-screen TUI input, mouse capture, bracketed paste, keyboard layouts, dead keys, IME marked text and VoiceOver.
  Replay identical synthetic byte streams at varying chunk boundaries and compare screen, scrollback, outbound bytes and exit status.
  Verify the comparison fails on a deliberately changed cell or missing reply.
- [ ] Verify which library each final executable links.
  The direct app must build with the internal framework, generated Ghostty app and overlay tree unavailable.
  Reject duplicate terminal engines in the app or accidental private imports.
  Trace the zmx build from its branded Zig module and engine input digest to the bundled binary.
  Choose a supported dependency for that separate process, preserve its PTY and replay fixes, and reconcile its VT behavior with the app. [zmx build recipe](../scripts/48-vendor-zmx.sh)
  Build zmx without the generated app tree and test replay against the app’s pinned VT release.
  Exercise an upstream library update without editing product features.
- [ ] **Phase exit.** Compare correctness, maintenance work and the Phase 1 budgets.
  Proceed only when every needed capability has an owner and tested implementation.
  If coverage or cost fails, keep the extracted host on the pinned engine and record the unresolved decision here.
  Align architecture, security and public contracts, then run the declared gates.

#### Phase 5 — Prove product parity and compatibility with installed releases

- [ ] **Sessions and remote attach.** Exercise login shells, explicit ephemeral commands, inherited environment, cwd, pane UUIDs, undo-close, quit, crash, restart, orphan recovery and intentional end.
  Restore old split trees and a live old-version zmx session using its recorded client.
  Verify scrollback, wrapped rows, password detection on the inner PTY and rollback after the candidate writes state.
  Cover old and new zmx protocol versions, missing or unreadable client records, stale sockets, and interrupted recovery without killing a recoverable daemon.
  Exercise local and remote failures, mixed tabs and host discovery only on request.
  Use the loopback SSH fixture and a consenting second Mac for end-to-end acceptance. [Session contracts](01-architecture.md) · [Remote threat model](04-security.md) · [Native verification](09-quality.md)
- [ ] **Native workspace.** Reconcile the full desktop catalog with the matrix, including Quick Terminal, splits, tabs, fullscreen and multi-display restore, focus, layouts, palettes, sidebar, settings migrations, shortcuts, themes, wallpaper, borders, tokens, scratchpad, Git and review panels.
  Exercise keyboard and accessibility navigation, reduced motion, notifications, screenshots, browser isolation and file previews.
  Run dictation through permission grant, denial, Secure Input and fallback in the documented live matrix. [Desktop features](13-desktop-features.md) · [File browser](14-file-browser.md) · [Design system](02-design-system.md)
- [ ] **Shell, CLI and automation.** Test installed bundle paths, bash and zsh integration, external shell initialization, prompts, PATH, terminfo, clipboard, CLI exit codes and output, IDE commands, helper launches, AppleScript event codes and Shortcuts grants.
  Verify allowed, denied and disabled actions.
  Compare older user config, themes, keybindings, preferences and saved state, including malformed input and interrupted writes. [Command contracts](12-commands.md)
- [ ] **Privacy and reliability.** Exercise offline launch, SSH host-key refusal, clipboard authorization, private temporary files and session permissions.
  Verify the documented network activity for each opt-in feature, no terminal-content telemetry, and no new listeners or relays.
  Run repeated open, close, sleep, wake, resize, reconnect and app-restart cycles under load.
  Check for lost input, leaks, hangs, crashes and stranded processes.
- [ ] **Phase exit.** Reconcile new shipping changes, run automated parity on identical fixtures and complete manual acceptance in the signed verify copy.
  Require a passing candidate result for every product contract and retain evidence for both upgrade and downgrade.
  Align the owning docs, manual, `public/llms.txt` and legal copy wherever a contract changed, then run the declared gates.

#### Phase 6 — Rehearse release, rollback and retirement

- [ ] Produce a clean arm64 release candidate through the real build entry point.
  Verify macOS floor, bundle identifiers, entitlements, nested signatures, hardened runtime, notices, fingerprints, helper inventory and the bundled shell CLI.
  Prove the replacement vendor and license checks fail on missing inputs, bad hashes or undeclared binaries.
  Use upstream modules under their published names.
  Verify approved dependency identifiers against the existing artifact fingerprint policy while retaining checks for user-facing branding, paths and secret values.
  Keep engine attribution and the upstream MIT notices intact.
- [ ] Rehearse fresh install, in-place upgrade from supported releases, Sparkle full and delta updates, interrupted update and rollback on a disposable system.
  Use separate staging assets and the real release identity there to verify macOS grants and state continuity.
  Exercise the installed app on the minimum supported OS without checkout resources, developer tools or a development PATH.
  Keep the check-only verify copy installer-free.
  Prove the older app can reopen user state and reattach to the same live shell.
  Use a reversible schema or a tested recovery path before shipping a state change.
- [ ] Make the release decision from the complete matrix, comparable performance results, a successful dependency bump and a rehearsed recovery.
  Follow the existing desktop release process for signing, notarization, DMG, appcast and download checks.
  Keep the previous signed artifact and compatible session clients available.
  For Sparkle recovery, rehearse shipping the last known-good code with a higher build number through the staging feed.
  Halt rollout on data loss, failed reattach, permission drift or a missed acceptance budget.
  Name the recovery owner and verify the restored app and state.
  Use voluntary support reports and local diagnostics to assess the observation window without adding desktop telemetry.
- [ ] Retire the old app-generation pipeline after the agreed observation window and recovery sign-off.
  Inventory remaining consumers before removing each overlay, brand rewrite, private header, toolchain workaround or gate.
  Migrate the release workflow, native test discovery, vendor audit and fingerprint checks before deleting the inputs they inspect.
  Replace obsolete checks with checks on the new build.
  Verify clean and incremental rebuilds, run one more upstream update, and retain only dependencies with a demonstrated consumer.
- [ ] **Phase exit.** Publish verified build, vendor, test, support and recovery instructions in their owner docs.
  Update project rules, the docs map and public release surfaces to match what shipped.
  Run the declared gates and release checks, record the resulting measurements, and remove completed items from this backlog.

---
## WATCH

- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
