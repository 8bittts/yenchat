# Security

Upstream overlap, fail-closed vendor gate contracts and the bundled binary inventory that make up the supply-chain posture of YEN, and the remote attach threat model; the product privacy boundary is in AGENTS.md.

The `/update-yen` vendor phase owns the procedure; this file owns what each bump is checked against.
Yazi runtime and plugin behavior live in `_docs/14-file-browser.md`.

## Sources of truth

- `scripts/lib/vendor-manifest.sh` — the single vendor roster.
- `yen-terminal/.*-baseline` — pinned versions and integrity fields; written by the vendor scripts, never by hand.
- `yen-vt/vt-inputs.json` — the digests of the signed `libghostty-vt` release and the key that signs it; `scripts/49-vendor-vt.ts` writes the digests and never the key.
- `scripts/lib/upstream.sh` — every Ghostty upstream URL.
- `yen-terminal/prepare-engine.sh`, `scripts/lib/engine-prep/` — the engine's branding and patches.
- `yen-terminal/.overlay-upstream-pairs.txt` — upstream SHA-256 of every file a whole-file overlay replaces.
- `scripts/lib/fingerprint-allowlist.txt` — accepted artifact residues.
- `scripts/release/text-allowances.json` — where the upstream name may stand in an app file that is not Mach-O.
- `scripts/release/sparkle-pins.json` — code digests of Sparkle's executables; written by `scripts/gen-sparkle-pins.ts`, never by hand.
- `scripts/lib/gate-roster.txt` and `scripts/lib/units/` — the gate receipt roster.

`scripts/11-sync-vendor-audit.sh` rewrites the snapshot block and the overlap commit sentence.
`scripts/12-verify-vendor-audit.sh` fails the build when either drifts from the baselines.
Hand-edit only the tables and watch items.

## Snapshot Metadata (Script-Validated)

```
snapshot_date=2026-12-23
ghostty_commit=9564c9eda70cfff47542c78a53f4cfaeff635c49
ghostty_version=9564c9eda70cfff47542c78a53f4cfaeff635c49
ghostty_upstream_repo=https://github.com/ghostty-org/ghostty.git
vt_version=1.1.0
yazi_version=v26.9.1
zmx_version=v1.0.2
```

`ghostty_upstream_repo` is gated so a forge change cannot silently move the upstream source of truth.

## Upstream Coordinates

Every Ghostty URL in `/update-yen` resolves through the `upstream_*` helpers in `scripts/lib/upstream.sh`.
`YEN_UPSTREAM_HOST`, `YEN_UPSTREAM_OWNER`, `YEN_UPSTREAM_REPO` and `YEN_UPSTREAM_FORGE` exist only for parity tests and a forge cutover.
`forge_github` is the only adapter; `_docs/todos.md` → Watch tracks Ghostty's move off GitHub.
Before any upstream-plumbing change, run `scripts/40-vendor-parity-snapshot.sh --baseline <path>`, then `--verify <path>` after it.
Contract test: `tests/124-upstream-lib-contract.test.ts`.

## Ghostty Rollback History

`14-vendor.sh` warns when the fetched `current...main` range overlaps a row here; `YEN_VENDOR_BLOCK_ON_ROLLBACK=1` turns the warning into a stop.
Record the oldest SHA prefix of the reverted range so the `commits ahead` matcher can detect overlap.
Delete a row once the range has re-landed cleanly.

| Rollback commit | Date | Vendor | Rolled-back range | Reason |
|-----------------|------|--------|--------------------|--------|

## Upstream Ghostty Overlap Assessment

Audit of YEN customizations against upstream Ghostty (commit `9564c9ed`).
Classification: [SAFE] no conflict, [WATCH] monitor upstream changes, [ACTION] needs work.

Per-bump assessments live in the vendor commit messages, not here.

### Config Default Overrides

| Key | YEN value | Upstream | Status |
|-----|-----------|----------|--------|
| `window-save-state` | `always` | `default` | [SAFE] Idempotent patch |
| `copy-on-select` (macOS) | `both`; Settings can write `false`; the legacy value `true` also resolves to `both` | `primary`, and `true` resolves to `primary` | [SAFE] `05-detect-failures.sh` asks the built binary what `true` resolves to |
| `scrollbar` (macOS) | `system`; Settings can write `never` | `system` | [SAFE] Visibility policy only, never a scroller-style control |
| `macos-titlebar-style` | `tabs` | `transparent` | [SAFE] Idempotent patch (`workspace-titlebar-default`); an explicit value overrides it |
| `notify-on-command-finish` | `never`; Settings can write `unfocused` or `always` | `never` | [WATCH] `.claude/hooks/notify-complete.sh` self-suppresses only on `always` above threshold, so `unfocused` needs physical smoke for build-like workflows |
| `shell-integration-features` | `cursor` off, so the prompt keeps `cursor-style` | `cursor` on | [WATCH] Idempotent patch (`shell-integration-cursor-default`); an explicit value overrides it |
| Quick Terminal keybind | `Ctrl + Backtick`, only while YEN is active | none | [WATCH] Conflicts if upstream adds a default `toggle_quick_terminal` bind |
| Shift + Enter | sends `\r` | raw escape sequence | [WATCH] Remove the injection if upstream adds first-class behavior |

### Engine Patches

`scripts/lib/engine-prep/patch-plan.json` holds each patch once: its target, its reason and the number of places each edit changes.
The text before and after an edit is `scripts/lib/engine-prep/patches/<edit>.old` and `.new`.
Each `.new` file holds the end state, and no patch may change text that another patch wrote (`tests/475`).
Every anchor fails closed on drift.
Retire a patch with the checklist in `.agents/skills/update-yen/references/vendor-audit.md`.
This table and the next list only the changes with a condition to watch; the plan file and `yen-app/derivations/` hold all of them.

| Patch | Anchor | Risk | Retire or watch condition |
|-------|--------|------|---------------------------|
| `YEN_BIN_DIR` | `bin_dir` setup in `Exec.zig` | MEDIUM | Upstream refactors CLI path setup |
| Quoted field values | `parseAutoStruct` in `cli/args.zig` | HIGH | Retire when the upstream reader rejects an unclosed value after a colon in a quoted key and preserves the first closing quote. Check both behaviors with [the configuration tests](../tests/755-vt-config-values.test.ts). |
| Cursor style reload | `changeConfig()` in `stream_handler.zig` appends `terminal.setCursorStyle(.default)` | LOW | Keep permanently; upstream moved this guard three times |
| Runtime padding reload | `self.config = derived;` in `Surface.updateConfig()` | MEDIUM | Uses enum `WindowPaddingBalance` (`!= .false`) and 2-arg `balancePadding` |
| Selection repaint on release | copy-on-select release block in `Surface.mouseButtonCallback()` | MEDIUM | Retire if upstream adds an equivalent render wakeup |
| Right-click context-menu selection | `.@"context-menu"` right-click branch | MEDIUM | Keep: Copy on Select is on by default, so upstream's word selection would replace the clipboard before Paste |
| Tiered CLI action policy | `src/cli/yen.zig` policy block + `src/cli/help.zig` filter | MEDIUM | Fails closed on block-shape drift |
| Extra resource provenance URLs | `src/extra/vim.zig`, `src/extra/bash.zig` | LOW | [SAFE] |

### App Changes to Upstream Files

These changes are in the app's own copies of upstream files under `yen-app/inherited/macos/`, so no script applies them.
`scripts/rebuild/35-inherited-bump.ts` reports each copy whose upstream file changed, moved or went away, and fails until the change has a disposition.
On that report, read the upstream change and keep the YEN change below.

| Change | Place | Risk | Retire or watch condition |
|--------|-------|------|---------------------------|
| Split-focus hit testing | `SurfaceView_AppKit.localEventLeftMouseDown()` + `SplitFocusClickHitTesting` | MEDIUM | Upstream adopted the coordinate conversion; retire when it accepts descendant hits (`isDescendant(of:)`) |
| Clipboard image bridge + paste routing | `NSPasteboard+Extension.swift` + `performKeyEquivalent(with:)` | MEDIUM | Images go to a private pruned temp root; `Cmd + V` routes through the resolved menu action |
| Surface route env | `SurfaceConfiguration.setRouteEnvironmentID`, called in `SurfaceView.init` | MEDIUM | Stamps `YEN_SURFACE_ID` for notification routing |
| Command-finish managed delivery | `Ghostty.App.swift` notification helper | MEDIUM | Records the identifier in the pane, so focus and close remove the notification as upstream does, and routes through `AppDelegate.deliverManagedSurfaceNotification(...)` |
| Native config ownership | `Ghostty.Config.swift` deinitializer | LOW | Retire when upstream frees the final native config directly |
| Closed pane release | `surfaceTreeDidChange(from:to:)` and `heir(of:from:to:)` in `BaseTerminalController.swift` | MEDIUM | Hands focus to a pane that stays, ends the closed pane's focus and marks the window for saving; retire when upstream does; `ClosedPaneReleaseTests` |
| Tab title restore invalidation | `titleOverride` didSet in `BaseTerminalController.swift` | MEDIUM | Retire if upstream dirties restorable state on rename |
| Remote pane tab title | the title publisher's `.map` in `BaseTerminalController.focusedSurfaceDidChange(to:)` and the `titleOverride` argument in `applyTitleToWindow()` call `RemotePanes.tabTitle` | LOW | Two one-line redirects; all logic is in the overlay. A local pane's title passes through unchanged (`RemotePanesTests`) |
| Remote pane close confirmation | `needsConfirmQuit` in `SurfaceView_AppKit.swift` and the `withConfirmation:` argument in `BaseTerminalController.yenDidCloseSurface(_:)` call `RemotePanes.closeNeedsConfirmation` | LOW | Two one-line redirects. A remote pane's process is only the local client, so closing a remote pane, tab or window never asks; a local pane keeps the engine's answer, so a mixed tab still asks for its local process. Retire if the engine learns which panes are remote. |
| Horizontal titlebar tabs | Native tab accessory in `TerminalWindow.swift` and track geometry in `TitlebarTabsTahoeTerminalWindow.swift` | MEDIUM | On an AppKit update, verify selection, close and drag after resizing; the pane count and the Command reveal live in the tab accessory and find the engine's shortcut label as its only text field, so check both after an engine update. The accessory also relies on AppKit's private tab layout: the `_titleContainerView` and `_closeButton` identifiers, a tab stack that keeps a hidden view's slot (so the close button is detached by visibility priority), and a tab label drawn from `NSWindowTab.attributedTitle`; `WorkspaceTabPillTests` fails when any of these moves |
| Native fullscreen transition guard | `Fullscreen.swift`, `TerminalController`, `BaseTerminalController` delegates | MEDIUM | Also refuses `resizeWindow` while `window.yenIsEffectivelyFullscreen`; `NativeFullscreenTransitionTests` |
| `INFOPLIST_PREPROCESS` | pbxproj key | LOW | [SAFE] |
| Sparkle runtime floor | `XCRemoteSwiftPackageReference "Sparkle"`, parsed by `scripts/lib/sparkle-runtime-floor.sh` | LOW | Assertion only; fails closed below `SPARKLE_RUNTIME_FLOOR` |
| AppDelegate method parity | non-`AppDelegate` `appDelegate.method()` call sites | LOW | Fails if the method left `AppDelegate*.swift` |

### Upstream API Couplings (No Patch)

Overlays call these upstream interfaces directly; a signature change breaks the build or, worse, the behavior.

| Coupling | Caller | Breaks if |
|----------|--------|-----------|
| `appDelegate.yen.reloadConfig()` | `SettingsController.swift` | `Ghostty.App.reloadConfig(soft:)` changes |
| `surfaceModel?.sendKeyEvent()`, `YEN.Input.KeyEvent` | `TerminalSurfaceCommandLauncher.swift` | The `KeyEvent` struct or `SurfaceView` model API changes |
| `MainMenu.xib` outlets | `MainMenu.xib` overlay | Upstream adds `@IBOutlet` menu items |
| Window border hooks | `TerminalView.swift`, `TerminalViewBackgroundRuntime.swift` | Terminal view layering, window ownership, or key/fullscreen notification flow changes |

### Swift Overlay Features vs Upstream

Pure YEN additions with no upstream counterpart include Dictation, Tab Sidebar, Layout Shortcuts, message toasts, Chromatic Window Border.
Upstream's only border behavior is per-surface `bell-features = border`, so the border remains overlay-only.

| Feature | Upstream | Watch |
|---------|----------|-------|
| Settings | `ConfigurationErrors` only | The host project compiles each Settings source from the overlays; a new file needs no project edit |
| Command Palette | base palette | Whole-file `CommandPalette.swift` must keep symbols upstream tests reference (`CommandOptionMatch`, `filteredAndSorted`, `String.matchedIndices`) even though YEN never renders them; dropping them breaks only the test target |
| About window | upstream window | Overridden UI |

A new upstream palette action appears in the palette by itself; `YEN.Command.unsupportedActionKeys` hides an action that the Mac app does not support, and `unsupportedActions` hides one form of an action.

### Ghostty Feature Baseline

Ghostty is YEN's feature baseline: YEN keeps every user-facing Ghostty feature on macOS unless this section records an opt-out ([00-foundation.md](00-foundation.md) → Decisions).
An engine update delivers an upstream engine feature with no work unless a whole-file overlay, a source patch or a config default override hides it.
An upstream app feature reaches YEN only when its change is taken into the host's copies ([16-rebuild.md](16-rebuild.md#upstream-tracking-for-the-tracked-host)).
Each `/update-yen` vendor audit therefore gives every upstream addition one disposition: inherited, adopted, pending, opted out or not applicable (`.agents/skills/update-yen/references/vendor-audit.md` → Layer 4).
The audit reads both upstream projects: the Ghostty range it vendored and each new `libghostty-vt` release, whose signed source also holds Ghostty's settings, actions and commands.
`verify-audit-layers.sh` fails an audit whose Layer 4 finding does not count the additions, their dispositions and the features put to the operator; whether the list is complete is a manual review.
It fails an audit of the library without the receipt of `49-vendor-vt.ts --audit`, which needs a disposition for each addition since `additions_since` in `yen-terminal/.vt-baseline`, and rejects a different count in the Layer 4 finding.
The verifier repeats the signed source audit and checks the [replay and pane evidence](16-rebuild.md#check-the-vt-pane) against the same release.
It also fails a Ghostty audit without the two tracked-host receipts: `35-inherited-bump.ts` needs a disposition for each changed inherited upstream file, and `36-upstream-surface.ts` needs one for each added config key, keybind action, action tag, CLI action and exported function ([16-rebuild.md](16-rebuild.md#upstream-tracking-for-the-tracked-host)).
The audit asks the operator, during the run, to adopt or opt out of each addition YEN lacks, hides or changes.
A pending adoption or an open decision is an item in [todos.md](todos.md), and the next run asks an open decision again.
An opt-out is the operator's answer and a row below.

| Upstream feature | Disposition | Reason |
|------------------|-------------|--------|
| `+show-config`, `+crash-report` and `+boo` as plain CLI actions | Opted out | The `+action` tiers hide or block them ([12-commands.md](12-commands.md)) |
| Every keybind action through AppleScript `perform action` and App Intents | Opted out | YEN's action policy accepts only its allowlist ([12-commands.md](12-commands.md)) |
| `copy-on-select = primary` as the default | Opted out | YEN's `both` also fills the system clipboard; Ghostty's value stays one config line away |
| `macos-titlebar-style = transparent` as the default | Opted out | Titlebar tabs are a designed YEN surface; Ghostty's style stays available by config |
| `window-save-state = default` as the default | Opted out | Persistent sessions depend on restored windows |
| `term = xterm-ghostty` as the default | Opted out | Keep [the bundled terminal identity](#terminal-identity) for existing sessions and SSH compatibility. |
| `auto-update-channel` | Opted out | YEN publishes one signed stable feed and no tip channel |
| Option + Space unbound | Opted out | It is the push-to-talk shortcut while Dictation is on; Dictation is off by default |
| Control + Backtick unbound | Opted out | It toggles the Quick Terminal while YEN is active; Settings can make it work from any app |
| `cursor` in `shell-integration-features` as the default | Opted out | The prompt keeps the cursor style chosen in Settings; the engine's bar stays one config line away |
| Encoded Shift + Return | Opted out | Agent CLIs rely on the carriage return YEN sends |
| Command + Option + digit unbound | Opted out | The keys apply YEN layouts |
| Write Screen File on Command + Shift + J | Opted out | J opens the Scratchpad; the action keeps its three modes on U |
| Command + Comma opens the config file | Opted out | It opens Settings, as macOS apps do; the menu still opens the config file |
| Command + Shift + B and O unbound | Opted out | They open the tab sidebar and the file browser |
| Preferences… menu label | Opted out | Settings and Open Configuration File name the two paths |
| Custom app icon (`macos-icon` and its frame, colors and file keys) | Opted out | YEN ships one icon; the engine still accepts the keys, and no YEN code acts on them |
| Split in the menu labels | Opted out | YEN calls a split a pane; the items run the same actions |
| Change Tab Title, Quick Terminal and Cancel or Skip Update labels | Opted out | The labels differ and the actions are the same |
| Use as Default menu label | Opted out | Always Float on Top says what the action does |
| AppKit's handler for Bring All to Front | Opted out | YEN's handler has the same intent |

Config Default Overrides and Swift Overlay Features vs Upstream list where YEN changes a default or replaces an upstream surface with its own.
The table holds the operator's recorded answers.
The comparison of this version of YEN with a pristine Ghostty build finds each gap, and each is a row above or a line in the backlog ([16-rebuild.md](16-rebuild.md#ghostty-feature-baseline), [todos.md](todos.md#ghostty-feature-baseline-decisions)).

### Community terminal projects

[awesome-libghostty](https://github.com/Uzaaft/awesome-libghostty), which [Ghostty's README](https://github.com/ghostty-org/ghostty#libghostty) recommends, lists libraries, terminals and integrations built on libghostty.
Each full `/update-yen` run reads its changes for ideas ([vendor check](../.agents/skills/update-yen/references/vendor-check.md#community-project-review)).
An idea changes no baseline, count or gate, and enters [the backlog](todos.md) only on the operator's word.
Check a project's source and license before reusing anything from it.

### Terminal identity

Keep `TERM=xterm-yen` as the default (`GFB-config.term`).
The app bundles this terminfo entry and sets `TERMINFO` for its panes.
An existing session retains its terminal name when a client reattaches.
Changing the default would help hosts that already have `xterm-ghostty` but would still leave hosts without either entry.
A client that ships only the previous entry could then fail to describe a newer session.

For SSH, leave remote changes opt-in.
The `ssh-terminfo` shell integration feature can install YEN's definition on the host.
When that installation fails, the helper sets `xterm-256color` for the connection.
Users who cannot install entries can set `term = xterm-256color` for compatibility.

Reconsider the name if users report SSH errors that these options do not solve, a required application needs the other name, or macOS and ncurses ship an `xterm-ghostty` entry.
The name is an input of the engine, so a switch builds it again and needs an allowance in the fingerprint scan.
Before switching, ship both entries for one release and verify old and new session daemons with both clients.
Verify that the SSH helper checks the entry actually requested.
`+ssh` installs the definition in one call of the system `ssh` of its own, with `ControlMaster=yes`, `ControlPersist=no`, `ClearAllForwardings=yes` and a random `ControlPath` in the temporary folder, so the call joins no other connection and its socket ends with it.
It passes no host-key option, and the user's session is a second, separate `ssh` call.

### AppleScript Vendor Posture

YEN keeps upstream's AppleScript surface branded (`YEN.sdef`, `YENScript*`) and enabled (`macos-applescript = true`), with no Settings toggle.
The supported command set is the compatibility boundary for bumps, and [12-commands.md](12-commands.md#automation) lists it with the `perform action` allowlist.
`yen-terminal/overlays/macos/YEN.sdef` is the one dictionary the app bundles; port an upstream change to `macos/Ghostty.sdef` into it at each bump.

Shortcuts terminal queries are stricter than upstream's.
The terminal picker, the Find action and the terminal lookup of every intent in Shortcuts run entity queries (`TerminalQuery`).
macOS runs a query before an intent can ask for permission, so a query never prompts, and `macos-shortcuts` alone decides its answer (`currentTerminalQueryAccess`):

| `macos-shortcuts` | What a query gives for each open terminal |
|------|-------------|
| `allow` | Title, working directory, foreground process id, TTY, kind (normal or quick) and a picture of its screen |
| `ask` (default) with a current `read` grant | The same as `allow`, until the grant ends |
| `ask` without a `read` grant | Title and kind only |
| `deny`, or no readable configuration | Nothing: no terminal is listed |
| Any value: text that a macOS Service returns | Not a query, and no setting covers it: it is typed into the terminal without the paste question, as upstream does, because the user picks the service each time |

Titles under `ask` are a decision, not a leak: without them the picker shows rows that cannot be told apart.
A title can hold a folder or a command name, and any shortcut the user runs can read it without a question; `deny` is the setting that hides it.
Upstream returns everything under all three values.
Get Details of Terminal still asks for `read` before it returns the title or the folder, and reads both from the terminal at that moment.
Open the Quick Terminal answers by the same table after the `control` permission, because its panes can be older than the shortcut.
New Terminal returns the full details of the terminal it opens after the `control` permission alone.
`IntentPermissionTests` holds these rules.

### Persistent Memory-Leak Hardening (Vendor-Adjacent)

Re-check each of these when the owning file is re-synced:

- No preview plugin keeps a cache in memory ([14-file-browser.md](14-file-browser.md#plugins)).
- `code-guard.yazi` downgrades very large or minified files to plain wrapped preview.

### Upstream Branding Residues (Accepted)

| Residue | Location | Why accepted |
|---------|----------|--------------|
| `Ghostty*.swift` filenames | `yen-app/inherited/macos/Sources/YEN/` | Content is branded; each name matches the upstream file it is copied from |
| `macos-icon-ghost-color` key, "The color of the ghost" doc | `Config.zig` | Renaming breaks config compatibility; not in normal UI |

### Public Documentation Branding

`scripts/04-verify-branding.sh` check 8d requires the in-app manual (`app/docs`) to remain lineage-neutral.
YEN is open source under MIT, so `README.md`, `public/README.md` and `public/llms.txt` credit Ghostty by name and are outside that check.
Internal engineering documentation and required artifact provenance are outside that copy boundary.

### Artifact Fingerprint Allowlist (Release Gate)

`scripts/13-scan-artifact-fingerprints.sh` runs in `enforce` mode from the signing phase, before anything is uploaded, and again from `scripts/05-detect-failures.sh`.
Any non-allowlisted `ghostty`, `com.mitchellh.ghostty`, upstream URL or provenance residue fails the release.
In YEN's own executables, `yen`, the history decoder and the three thumbnail helpers (`scripts/lib/build-paths.sh`), the scan also reads the symbol table, and fails on such a name there, on a home folder or build root path anywhere in the file, and on an absolute path in the table.
Those findings name the file and a count, never the path ([Signing and Notarization](05-infrastructure.md#signing-and-notarization)).
Allowlist entries are category- and path-scoped, and use `[0-9]+` for offsets so vendor bumps do not need edits.

| Path | Category | Why allowed |
|------|----------|-------------|
| `Resources/bin/yazi` | `binary:ghostty` | Terminal-brand detection table |
| `MacOS/yen` | `binary:ghostty` | The exact default theme name, 21 imported type names, the library’s default version reply, the start of the library’s description of its own types, which the reader of packed cells asks for, and `YEN/Ghostty.App.swift`, which Swift names in a check of the main actor |
| `Resources/bin/zmx` | `binary:ghostty` | The exact string `libghostty`, the released engine’s default version reply, and nothing else with the name (`tests/46-artifact-fingerprint-gate.test.ts`) |

Review each new string in the stripped executable against the pinned library and its Swift bindings.
The library includes its own version reply even when YEN supplies the response.
`zmx` never sends that reply: it gives its engine no way to write to a session, so an attached terminal answers a version query itself and a detached session leaves it unanswered (`tests/781-zmx-terminal-name.test.ts`).
Check both responses in `yen-vt/Tests/YenVTTests/ReplyTests.swift`.
Keep operation names and result codes in YEN diagnostics without the C library prefix.
The release permits no matching symbols in the main executable.

A new Go binary built on `tcell` or Bubble Tea will need its own entry.
The scan runs its `strings` passes in parallel (`YEN_FINGERPRINT_SCAN_JOBS`, default the core count) and stays fail-closed: an unreadable file or a missing worker output becomes a `scan_error` or `scan_incomplete` finding, and `tests/46-artifact-fingerprint-gate.test.ts` requires the same findings with 1 job and with 6.

### Upstream Name in Text Files

The fingerprint scan reads every regular file of the app once.
Mach-O files, the bundled shell CLI and the app's code-signature list have the scans above, and `scripts/release/scan-text.py` reads every other file, whatever its type, also as UTF-16 text.
It does not unpack a compressed file.
`scripts/release/text-allowances.json` names each file that may hold the name, with a reason, and no entry covers a folder or a whole file that can change:
- `holds` lists the exact texts and how often each is in the file; another copy, a missing copy and the name outside these texts each fail.
- `same_as` names a tracked file that the app's file must equal byte for byte.

| Files | Why the name is there |
|-------|-----------------------|
| `Notices/TerminalEngine.txt`, `Notices/ThirdPartyComponents.txt` | The copyright notice and the archive URLs of the licenses; `same_as` the tracked notices |
| `bash-preexec.sh` | A comment in third-party code marks the engine project's change |

An unreadable file, a missing, empty or malformed list, and an app with no such file fail the scan.
`tests/251-release-app-contents.test.ts` scans the tracked sources of these files, so a new use of the name, or an entry that no source needs, fails before a build.
Remove the name from a new file instead of adding an entry, unless a license, a file format or compatibility needs it.

### Third-Party License Notices

MIT and Apache-2.0 require their notice in every copy, so `YEN.app` carries one text file per bundled third-party component in `Contents/Resources/Notices/`.
The sources are `yen-terminal/customizations/notices/*.txt`: a vendored tool's file is its upstream license at the vendored version under a name and URL header.
The vendor baselines are the list of components: `yen-terminal/.<name>-baseline` requires `<name>.txt`, and a new vendored tool fails the build until its notice exists.
The engine's notice is `TerminalEngine.txt`, because the fingerprint gate rejects the upstream name in a bundle path and in the code signature's resource list.
Its text names the upstream project and copyright holder, as MIT requires, and the gate allows that only while the bundled notice equals the tracked one ([Upstream Name in Text Files](#upstream-name-in-text-files)).
`scripts/lib/third-party-notices.sh` owns both checks: `03-verify-components.sh` requires a notice for every baseline in its terminal structure unit, and `05-detect-failures.sh` requires each tracked notice in the built app, byte for byte.
`tests/171-third-party-notices.test.ts` proves both checks fail closed and that a notice file named after the upstream engine still fails the scan.
`ToolLibraries.txt` covers what is compiled into the `yazi` and `zmx` binaries: each library, its version and license, and its license text.
`bun scripts/gen-tool-library-notices.ts` writes it from the pinned sources: the crates `cargo` resolves from yazi's `Cargo.lock` for the release's features and target, the Rust and Zig standard libraries, and the engine libraries that zmx links, whose texts are in `ThirdPartyComponents.txt`.
`yen-terminal/customizations/tool-libraries.json` holds only what those sources do not state, such as the license file of a crate that ships without one.
The yazi list also names the syntax definitions its binary embeds, one per submodule of the `yazi-prebuilt` crate.
Nine of them state no license; `ToolLibraries.txt` says so for each one, and YEN ships them with that notice by the operator's decision.
A part with no permissive license, or with no text that matches its license, gets no text in the list, and the gate then fails with its name until the operator accepts that exact version in `accepted`.
`option-ext` is MPL-2.0 and accepted: yazi uses the published crate unchanged, and its entry points to the source archive of that version.
`third_party_tool_library_issues` fails when a listed library has no text, a baseline pin moved without the list, or a list is empty or shorter than its count; `03-verify-components.sh` and `05-detect-failures.sh` run it.
`third_party_tool_binary_issues` reads the crate names and the compiler commit inside the app's `yazi` and fails on a crate outside the list; a Zig binary names no libraries, so `scripts/48-vendor-zmx.sh` compares the zmx list with the build files of the released engine and stops when they differ (`tests/610-tool-library-notices.test.ts`).
The engine compiles libraries and fonts into the `yen` binary, the app's resources hold third-party files such as `bash-preexec.sh`, and the app ships `Sparkle.framework`, so `ThirdPartyComponents.txt` carries their license texts.
`yen-terminal/customizations/third-party-components.json` lists each engine dependency as shipped, covered by another entry, or excluded with a reason, and `bun scripts/gen-third-party-notices.ts` writes the notice from the archives that the engine and `yen-app/share.json` pin.
`tests/171-third-party-notices.test.ts` fails when an engine dependency is in no list or a pin no longer matches the notice; regenerate the notice after a vendor update that trips it.
A third-party resource file is one in `yen-app/share` whose header names another project or author and states no license; its entry pins the file's SHA-256, and the check and the generator fail when the file changes, so a vendor update that changes it needs its license and version checked again.
The scan reads only file headers, and it skips the themes, whose archive has its own entry: it cannot see third-party code pasted into an engine-authored file or a resource outside that folder.
A header that carries its own license statement, such as the GPLv3 header of a Kitty-derived script, is reported by the scan and gets no entry from this check.
Three shell files derived from Kitty are GPLv3, and the rest of YEN is MIT.
`LICENSE` carries that sentence.
The app also ships the engine's embedded fonts as files in `Contents/Resources/fonts/`, from the tracked `yen-terminal/customizations/fonts/`; `tests/772-bundled-fonts.test.ts` fails when a file differs from the SHA-256 in `manifest.json` there or its archive has no section in `ThirdPartyComponents.txt`.
The font in its `tests` folder is only for tests and the Debug pane library, and the app does not ship it.
libintl is LGPL-2.1 and linked statically; its section points to the public YEN source, the pinned upstream engine commit (`yen-terminal/.ghostty-baseline`) and the libintl archive so a user can rebuild with a modified libintl, and that pointer must stay while YEN links libintl.

### High-Priority Watch Items

- **Targets.** YEN is macOS-only.
  YEN ships no plug-in or embedded target; a new one needs signing in `finalize-build.sh`.
- **Anchor discipline.** Keep each payload in `scripts/lib/engine-prep/patches/` on the canonical upstream shape; never add compatibility branches for older shapes.
- **Whole-file overlays.** They are the most fragile overlays.
  The pairs tripwire catches upstream edits; port drift from the forge compare range, never from a local diff.
- **Build path.** `build-release.sh` owns `YENKit.xcframework` recreation and the Zig/Xcode workarounds.
  `yen-terminal/overlays/build.zig`, `yen-terminal/overlays/src/build/main.zig` and `yen-terminal/overlays/src/build/LibtoolStep.zig` are whole-file build-system overlays; `LibtoolStep.zig` must flatten `.a` inputs before `libtool -static`.
  A missing xcframework is not a Settings regression.
- **Provenance.** Binary assets must match GitHub release-asset SHA-256 metadata, source tags resolve to immutable archives, and Ghostty commits need verified forge status; the vendor gate targets the newest signed commit on `main`, since a rebase merge leaves the head unsigned.
  A local first-download digest is not provenance.
- **Disposable guest.** The rebuild's reference and candidate runs launch the app under test in a Lima macOS guest with no host folder mounted, because a shared Mac does not isolate the keychain item, system privacy grants, the clipboard or ssh configuration ([16-rebuild.md](16-rebuild.md#state-isolation)).
  The guest's generated password stays inside the guest: only the guest-side commands of `18-guest-setup.ts` read it, and no command prints it, copies it to the host or logs it ([16-rebuild.md](16-rebuild.md#log-in-without-a-person)).
  A committed guest record holds no host name, user name, home path, address or password, and its generator refuses one that does ([16-rebuild.md](16-rebuild.md#reference-runs-in-the-guest)).
- **Shell integration resources.** Bundled scripts read `YEN_RESOURCES_DIR` only and fail closed without it.
  Judge branding from the built `Contents/Resources/yen/shell-integration/`, not the gitignored source.
- **Ghostty updates.** The vendor check compares the pinned commit with upstream `main`.
  The [YEN deployment target](05-infrastructure.md#requirements-and-toolchain) applies independently of Ghostty’s minimum.
- **Exposure gaps.** Settings exposes generic title editing, not upstream's separate window/tab title actions.
- **Theme discovery.** Runtime themes come from `$XDG_CONFIG_HOME/yen/themes` (`~/.config/yen/themes` when unset) and bundled `Resources/yen/themes`, which holds the whole upstream collection ([02-design-system.md](02-design-system.md) → Bundling).
- **Stale verifier.** When a check fails after a bump, confirm the checked symbol did not just move in a YEN refactor before blaming upstream.
- **The library's pin moves by its signature.** `scripts/49-vendor-vt.ts` accepts a release only when the pinned key signed its checksum list and its framework, the list names each file with its digest, and the zmx intake accepts the source.
  It refuses an older version than the pinned one, and leaves the pin as it was after any failure.
  A new upstream key fails the signature check; the operator decides about it, and no script writes it (`tests/793-vt-release-update.test.ts`).
- **zmx builds against the signed library release.** `scripts/48-vendor-zmx.sh` compiles zmx against the `libghostty-vt` source release that `yen-vt/vt-inputs.json` pins for the app too, and changes nothing in that source.
  `scripts/lib/vt-release.py` unpacks it only after the pinned digests, the signature of the pinned key and the signed checksum list agree (`tests/780-vt-release-intake.test.ts`).
  That check needs Homebrew's `minisign`, and the build stops without it.
  Zig fetches no package: the release's dependency archive holds each one the build needs.
  `VT_RELEASE=<folder>` names a folder with the release files; without it the script keeps them and the zmx archive in `~/.cache/yen-vendor` and downloads only what is missing, so a later build needs no network.
  The build input id is the release version plus a digest of the pin, that script and the recipe, and the build is stripped and made in one fixed path, so the output pin reproduces.
  The build stops when the binary holds YEN's prepared engine, which names itself `libyen` in its version reply where the release says `libghostty`.
  The script also patches zmx to record each session's pty path in `<UUID>.tty` (password detection) and to send soft-wrapped rows unwrapped in its attach snapshot, so a new pane can reflow early output; `tests/164-zmx-snapshot-unwrap.test.ts` runs the vendored binary and fails if a zmx bump undoes the second.
  A third patch gives a session's socket its name only once the session listens, because a socket refuses between its bind and its listen, and each client deletes the socket of a session that refuses it.
  Until then the socket has a hidden name that `zmx ls` leaves out, and a session never takes the name of one that was faster; `tests/708-session-starting-socket.test.ts` holds a session at that point.
  `tests/181-zmx-daemon-shutdown.test.ts` ends real sessions of the vendored binary and fails unless every daemon exits 0.
  The rebuilt binary is untracked, so copy it into each other checkout whose gates must pass.
  `14-vendor.sh` compares the recorded id with `48-vendor-zmx.sh --print-input-id`, because the zmx tag alone stays current when the library release moves; `tests/119-vendor-process-guardrails.test.ts` fails when the committed id drifts from the tree.
  An edit to one of those inputs outside a vendor run lands with its own rebuild: `VENDOR_LATEST_TAG=<pinned tag> ./scripts/48-vendor-zmx.sh` keeps the zmx version and rewrites only `build_input_id` and `output_sha256` in `.zmx-baseline`.
  After a pull that changes the zmx pin, the integrity gate refuses the old local binary until `./scripts/48-vendor-zmx.sh --force` rebuilds it; the build reproduces the pinned digest.
- **arm64-only vendors.** YEN requires macOS 27, which runs only on Apple silicon, so every vendored binary and thumbnail helper holds the arm64 slice and nothing else.
  A baseline records `architecture=arm64`, and an output pin binds only a baseline with that value.
  `14-vendor.sh` still fails closed on a digest mismatch at the same version, so after a pull that changes a pin, reinstall with the vendor script and `--force`; the reinstall must reproduce the pinned digest.

### Fail-Closed Gate Contracts (Do Not Regress)

Every `/update-yen` vendor and release gate is on `scripts/lib/gate-roster.txt`.
A gate declares its units in `scripts/lib/units/<gate>.units` and cannot print a passing `RECEIPT` unless each unit records `RAN|` with a measurement or `SKIP|` with a reason.
A skip route nobody anticipated fails because its unit goes unaccounted for.
`tests/145-gate-receipt-contract.test.ts` fails any roster entry not on the contract and fails on an empty roster.

Contracts the receipts do not cover by themselves:

| Gate | Contract | Guard |
|------|----------|-------|
| `10-update-ghostty.sh` | Runs `04-verify-branding.sh` before the baseline write, aborts if the verifier is missing, and restores `ghostty.backup` on failure. The `[3a/5]` structural diff runs only on a freshly downloaded tree | `tests/692` |
| `03-verify-components.sh` | Check 10 runs the process and gate guardrail suites (`tests/46`, `119`, `120`, `123`, `124`, `127`, `145`), so they execute on a release path | Check 10 itself |
| `40-vendor-parity-snapshot.sh` | Captures the real exit status and requires the Summary banner plus one header per manifest vendor | `tests/123` |
| `build.zig` drift | Hard fail after `scripts/lib/normalize-overlay-buildzig.py` reverses only the documented YEN customizations (`// YEN:` comments, branded `libyen-vt` / `include/yen` / `<yen/vt.h>` literals); bypass `YEN_VENDOR_SKIP_BUILDZIG_DRIFT=1` | `tests/152` |
| Overlay pairs tripwire | `.overlay-upstream-pairs.txt` is generated from a pristine upstream tarball, never from `yen-terminal/ghostty/`. A renamed overlay names its upstream path in a third field. `overlay_pairs_check` (`scripts/lib/overlay-upstream-pairs.sh`) walks it. After review, `YEN_VENDOR_ACCEPT_OVERLAY_PAIR_LOSS=1` waives a missing path and `YEN_VENDOR_ACCEPT_OVERLAY_CONTENT_DRIFT=1` a changed hash. Every overlay recorded as replacing an upstream file needs a row | `tests/200`, `tests/692` |
| `scripts/lib/engine-prep/patch-plan.py` | Each edit must match exactly the number of places its plan entry gives, or already hold its end state in all of them. A missing target, a moved anchor and a half-patched file are reported together in one run, and then no file is written | `tests/475` |
| `scripts/lib/ghostty-paths.sh` | Declares every upstream path the branding gate guards, literal or indirect; an empty manifest returns non-zero | `tests/123` |
| arm64-only binaries | `assert_arm64_only_binary` requires `lipo -archs` to print exactly `arm64`, before any baseline write and for every required bundled binary in `05` and `12`; `file \| grep arm64` passes a fat binary. `05` also runs `verify_bundle_arm64_only` over every Mach-O file in the bundle, with Sparkle's universal files exempt ([Bundled Binary Inventory](#bundled-binary-inventory-resourcesbin)) | `tests/123`, `tests/162` |
| `14-vendor.sh` | UNKNOWN upstream status is its own non-zero outcome; override `YEN_VENDOR_ALLOW_UNKNOWN_STATUS=1` | `tests/119`, `tests/691` |
| `05-detect-failures.sh` | Refuses non-`enforce` security modes unless `YEN_ALLOW_GATE_DOWNGRADE=1` | `tests/120` |
| `05` release image | Mounts the DMG and requires the app in it to have the code hash of the app that was checked; a mount that fails or an image without the app fails | `tests/547` |
| `05` bundle identifiers and credentials | Requires the identifiers of the app and its four nested Sparkle bundles, and fails on a credential-shaped value in any app file, by path only, or on a file it cannot read | `tests/245` |
| `12-verify-vendor-audit.sh --app` | Each vendored tool must be its baseline's pinned file, or hold the same code under a new signature, and every Mach-O file of the app must be on a list; comparing no tool fails. Each Sparkle executable must hold the pinned code of its Swift package ([Sparkle Executable Pins](#sparkle-executable-pins)) | `tests/245`, `tests/251` |
| `13-scan-artifact-fingerprints.sh` | Fails on an empty scan set or a missing `file` binary, and on an own executable that is missing or whose symbol table cannot be read. Fails on the upstream name in any other file without an exact allowance, and when it cannot read a file or the allowances | `tests/46`, `tests/218`, `tests/248`, `tests/251` |
| `finalize-build-phases/03-sign.sh` | Signs nothing until the dSYMs are archived and the build paths are gone; fails on a missing or foreign dSYM, an empty list, a certificate signature on a file to strip, a changed UUID, or a name or a path that is left | `tests/248` |
| `scripts/lib/verify-decomposed-paths.py` | The signing phase stops before the first signature on a composed path name, an unreadable folder or an empty scan | `tests/248`, `tests/249` |
| `scripts/lib/release-files.sh` | The finalizer uploads nothing when GitHub holds this version on another commit or with another file, when a file is not the one that was judged, when a judge left no receipt, when gate 05 skipped another unit than `git-state`, when the pack record is absent, or when the version of the pack record has another app than the pack or no guest rehearsal of its image and deltas. It fails when GitHub does not hold the tag, the image and the checksum after the last upload | `tests/552` |
| `verify_bundle_modes` (`scripts/lib/bundle-entries.sh`) | The first phase of `finalize-build.sh`, and `05`, fail on an entry that is not a file, a folder or a link, a set-user-id or set-group-id file, a path that group or others can write or cannot read, an access list, an extended attribute other than `com.apple.provenance`, and an empty or unreadable app | `tests/448`, `tests/546` |
| `scripts/lib/bundle-english.sh` | The first phase of `finalize-build.sh`, and `05`, fail on a language folder other than `Base` and `en`, on an `Info.plist` with another region or another list than `en` alone or with mixed languages, in the app and in each bundle inside it, and on fewer than four nested bundles | `tests/443`, `tests/546`, `tests/801` |
| `scripts/lib/bundle-required-resources.sh` | The first phase of `finalize-build.sh`, and `05`, fail when a path in `bundle-required-resources.txt` is missing or a listed folder holds fewer files than its minimum, and on an empty or malformed list | `tests/218`, `tests/546` |
| `scripts/lib/third-party-notices.sh` | Fails when it finds no vendor baseline or no tracked notice, and when a notice is missing, empty or altered in the bundle. Fails on a library inside a vendored tool that has no license text, a library list that is empty or not for the vendored pin, and a crate in the shipped binary that is not listed | `tests/171`, `tests/610` |
| Appcast | `scripts/release/check-feed.ts` fails on another item count, version, minimum system, address or length, and on a signature of the image or a delta that is not by the key of the app, and on another checksum or a `version.sig` that does not sign `version.json`. It also fails on a file outside the release, a link or a folder, an element or attribute that YEN does not write, a part outside its place or the Sparkle namespace, and a `version.json` with another minimum system or address or a date that is not from the app's commit day to today; a missing `Sparkle.framework` fails | `tests/551`, `tests/123` |
| `prepare-engine.sh` | Ends with `Engine patches: N applied, M already in place` and `Engine prepared`; `build-release.sh` fails if either line is absent | `tests/475`, `tests/123` |
| Source-built no-op | `vendor-binary.sh` prints `Output digest revalidated against baseline pin` before `Already current` | `tests/162` |
| `verify-audit-layers.sh` | Requires the audit log and one finding per required layer, and for the library matching evidence for additions, replay and both pane runs | `tests/119`, `tests/209` |
| `eval-phase.sh` | `begin` opens a run; `summary` counts only that run; JSONL uses `json_escape` | `tests/119` |

## Bundled Binary Inventory (Resources/bin/)

`scripts/lib/required-app-bins.sh` is the enforced list; keep this table aligned with it.
Before adding a binary, prefer a native macOS framework.
Record a material size change here with its decision.

One row per binary, name unquoted: `12-verify-vendor-audit.sh` matches `| <name> |` for every required binary.

| Binary | Purpose | Why not native |
|--------|---------|----------------|
| yazi | File browser | Interactive UX |
| zmx | Session persistence | No macOS framework keeps a PTY and its screen state alive after the app exits; built against the signed `libghostty-vt` release |
| yen-zstd | Local Codex history decompression | The system Compression framework lacks zstd. The decoder uses the pinned Zig standard library. |
| yen-svgthumb | SVG thumbnails, including gzip-compressed `.svgz` | Native (AppKit, Compression) |
| yen-vidthumb | Video thumbnails | Native (AVFoundation) |
| yen-pdfthumb | PDF thumbnails | Native (PDFKit) |

The decoder must use the release thumbnail helper’s team and hardened runtime, its own `yen-zstd` identifier and no entitlements.
The signing comparison derives this requirement from `yen-svgthumb` because 1.313 has no decoder.

Wrapper scripts `browse`, `yen`, `yen-quicklook`, `yen-yazi-edit` and `yen-yazi-extract` also ship here.
The artifact fingerprint gate force-scans the bundled shell CLI at `Contents/Resources/bin/yen` even though it is not Mach-O.

`Resources/bin` holds 2 vendored binaries, `yazi` and `zmx`, and four helpers built from source, all arm64-only.
The decoder reads a regular file through standard input and returns bytes through a pipe.
It reads archives that Codex wrote on this Mac, holds one 8 MiB window in memory, and hands each line to the reader as it comes.
Only a successful exit lets the reader keep the rows of an archive.
The Zig standard library and runtime license in `ToolLibraries.txt` also covers the decoder.

Deliberately not bundled: `bat`, `delta`, `fd`, `fzf`, `jq`, `resvg`, `rg` and `zoxide`, because nothing in YEN fails without them.
Text files open in the system `less`, and `yen-svgthumb` inflates `.svgz` itself.
Yazi runs `fd`, `rg`, `fzf` and `zoxide` for `s`, `S`, `z` and `Z` only when the user has them on `PATH`; YEN does not feed the `zoxide` database, so a bundled copy finds no history on a clean Mac.
Bundle one of them only with a caller inside YEN that fails without it.

The direct pane links two compilers for custom shaders, glslang and SPIRV-Cross, into its own code, so they add no binary.
Both read a file that the user names in the configuration; [16-rebuild.md](16-rebuild.md#custom-shaders) owns their pins and their build.

Every Mach-O file in `YEN.app`, not only those in `Resources/bin`, is arm64-only, with one exemption.
`scripts/lib/bundle-arch-policy.sh` holds the policy and the exemption list; `verify_bundle_arm64_only` applies it in `scripts/05-detect-failures.sh`.
The gate requires `Contents/MacOS/yen` to exist and to be a Mach-O file, and it fails on any Mach-O file in the bundle that is not arm64-only.
A passing run reports its counts as `macho_arm64_only` and `macho_exempt` in the `build-artifacts` receipt.

The exemption is Sparkle's five universal files (x86_64 and arm64).
Upstream ships its framework universal, and YEN does not rebuild or thin it.
Each exempt file must exist and hold an arm64 slice, so a stale entry fails the gate.

- `Contents/Frameworks/Sparkle.framework/Versions/B/Autoupdate`
- `Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle`
- `Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app/Contents/MacOS/Updater`
- `Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices/Downloader.xpc/Contents/MacOS/Downloader`
- `Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices/Installer.xpc/Contents/MacOS/Installer`

### Sparkle Executable Pins

`12-verify-vendor-audit.sh --app` compares both slices of these five files with `scripts/release/sparkle-pins.json`.
It runs on the built app in `build-release.sh`, before anything is signed or uploaded, and on the signed app in `05-detect-failures.sh`.

`bun scripts/gen-sparkle-pins.ts` derives the pins from the dependency and never from an app.
The project's `Package.resolved` names the package revision, `Package.swift` at that revision names the binary artifact and its SHA-256, and the artifact must have that digest.

A signature changes a Mach-O file, so a pin is the digest of what `codesign` leaves alone (`scripts/release/macho-code.py`): the slice without its signature and without the load-command fields that hold the sizes of the signature and of `__LINKEDIT`.
The package's files, an ad hoc copy and a Developer ID signed app have the same digests.
The check fails on a changed byte, a missing slice, data between or after the slices, a missing file, an executable in the framework that no pin names, and missing or empty pins.
The framework's other files, such as its nibs, have no pin.
The app build removes its translations and changes the Updater's `Info.plist` ([Bundle](16-rebuild.md#bundle)), so these files differ from the package's.

When the project resolves another Sparkle, `tests/251-release-app-contents.test.ts` fails until `bun scripts/gen-sparkle-pins.ts` renews the pins in the same change; the audit's error names the same command.
The tools in `tools/sparkle/` are a separate download with their own pins in `tools/sparkle/VERSION`, because they read the signing key: `scripts/lib/sparkle-tools.sh` stops the build and the finalizer before either runs a tool with another SHA-256 (`tests/695-sparkle-tool-pins.test.ts`).

## Remote Attach Threat Model

Who can reach a persistent session from another Mac, what each input is trusted for, and what is left over.
The mechanics live in [01-architecture.md](01-architecture.md) → Persistent sessions (Remote attach, Hosts store, Remote panes); this section cites them and does not restate them.
[Quality](09-quality.md#loopback-ssh-peer) describes the transport checks and [Foundation](00-foundation.md#remote-session-validation) records the two-Mac evidence.

### Who can attach

- SSH on the peer authenticates every connection, and YEN adds no authentication of its own.
  The peer's ssh server is macOS Remote Login, or Tailscale SSH where the peer runs the open-source `tailscaled`; the Mac App Store and standalone Tailscale apps cannot be a Tailscale SSH server ([Tailscale macOS variants](https://tailscale.com/kb/1065/macos-variants)).
- YEN opens no listener and runs no relay.
  The only network client is `/usr/bin/ssh` (`REMOTE_SSH_BIN` in `yen-cli/lib/sessions-remote.sh`), started by the bundled CLI on the Mac that attaches.
- On the peer, the ssh user's login shell runs fixed text (`remote_command`), which runs that user's own `Contents/Resources/bin/yen sessions list|attach`.
  A person who can already sign in to the peer as that user gains nothing: the same command, and the sessions' sockets, were already theirs.
- An attached client is a full zmx client: it sees the screen and scrollback and types into the shell.
  Attach access is shell access as the peer user.
- Nothing ends a peer's session remotely: `yen sessions kill` refuses `--host` (`tests/172`, "kill takes no --host"), so a session ends from a shell inside it.

### What the session directory exposes

- Sessions live in `~/.local/state/yen/zmx` (`PersistentSessions.socketDirectory`).
  Each has a Unix socket named by its pane UUID and three records: `<UUID>.tty` (the inner pty path), `<UUID>.zmx` (the zmx build that started it) and `<UUID>.owner` (bundle identifier, bundle path and process id of the copy that shows it).
- `<ZMX_DIR>/logs` holds zmx's diagnostic logs.
  They keep working directories and environment payloads after the session ends, and YEN never deletes them.
- A local process running as the same user can connect to any socket and attach, list, or end sessions, and can rewrite the records.
  The `.zmx` record names a binary that `yen sessions attach` and `kill` run (`session_zmx`), while the listing helper runs only a digest-named copy whose SHA-256 matches its name (`yen-cli/lib/list-pane-sessions.sh`).
  This is not a boundary: that process can already run anything as the user.
- Another local account cannot attach: the sockets have no group or other write bit, and macOS `connect(2)` needs write access to the socket.
- The directory, `logs/` and `bin/` are private to the user.
  Every path that runs zmx passes `ZMX_DIR_MODE=0700`: the engine's pane (`PersistentSessions.prepare`), the app's own zmx calls (`PersistentSessions.zmxEnvironment`), and the CLI and its listing helper (`export ZMX_DIR_MODE=0700` in `yen-cli/commands/core/sessions` and `yen-cli/lib/list-pane-sessions.sh`). zmx's own default would be 0750.
- An existing directory is repaired: `PersistentSessions.secureSocketDirectory` (run from `PersistentSessions.claim` and the reaper's sweep) and the CLI's `secure_sessions_dir` take group and other access off the directory, `logs/` and `bin/`.
  Both skip a symlink and anything the user does not own, never add a permission, and never stop a session when the repair fails.
- Log files are 0640 and the `.zmx` and `.owner` records 0644, so the modes of this directory and of `~/.local/state/yen` keep other accounts out of them.

### How Tailscale gates it

- The tailnet's access policy decides whether this Mac can reach the peer's port 22 at all.
  ACLs are deny-by-default rules about which devices reach which ports ([Tailscale ACLs](https://tailscale.com/kb/1018/acls)), and the default policy allows everything.
  A blocked connection fails ssh's `ConnectTimeout=10` and shows as unreachable (exit 10).
- With Tailscale SSH on the peer, the policy's `ssh` rules (`accept`, or `check` with periodic reauthentication) decide who signs in as which user ([Tailscale SSH](https://tailscale.com/kb/1193/tailscale-ssh)).
  Tailscale SSH on a macOS peer runs each command under macOS `login`, which exits 0 whatever the command's status was (Tailscale issue 18256), so the peer reports its status in-band ([01-architecture.md](01-architecture.md) → Remote attach).
- Under a `check` rule whose approval is due, Tailscale SSH holds sign-in for up to 30 minutes and sends an approval link in an auth banner; `yen sessions list --host` stops at that banner with exit 17 (`REMOTE_EXIT_CHECK_REQUIRED`, `yen-cli/lib/sessions-remote-watch.sh`) and never prints the link, and an attach shows it only in the user's own pane.
  YEN never opens the link and never answers the server: the user approves in a browser after running `ssh <target>`, and a denied or expired check fails sign-in like any refusal.
- The Tailscale app can open its own approval page in the connecting Mac's default browser.
- SSH checks the host key before authentication, but the authenticated server still controls the banner text and link destination.
  YEN displays that text in the attach pane and leaves the decision to open a link to the user.
- While a check holds sign-in during a reconnect, the CLI's watcher renews the pane's reconnecting mark every 10 seconds until sign-in; like the CLI's own mark, it writes only to that pane.
- A peer can print its own `yen-remote-status` lines, but the CLI reads only the last one, which the fixed snippet prints after the peer's CLI exits, and only after it has classified ssh's own failures (`take_remote_status` in `remote_list`); so a peer can misreport only the outcome of its own listing (0, 1, 12 or 13), as it already could with its exit status, and cannot fake an unreachable host or a host key state.
  An attach under `login` holds its failure message on the peer; a peer can show any text in its own pane, as before.
- YEN lists only peers that `TailscaleDiscovery.parseStatus` keeps: `OS` is `macOS`, `UserID` equals `Self.UserID`, the node is neither `ShareeNode` nor `Expired`, and it runs Tailscale's peer API (a non-empty `PeerAPIURL`), which a node another app embeds (tsnet) does not.
  A real client whose peer API failed to start is hidden the same way.
  A device shared in from another tailnet has another owner and is not listed ([Tailscale sharing](https://tailscale.com/kb/1084/sharing)); an expired node cannot connect until it reauthenticates ([Tailscale key expiry](https://tailscale.com/kb/1028/key-expiry)).
  Offline peers are never contacted (`RemoteHostsStore.performRefresh`).
- The filter shapes the list, not the transport.
  `yen sessions list|attach --host` accepts any target that passes `valid_remote_target`, on or off the tailnet, and then relies on ssh and the peer as above.

### Untrusted input

| Input | Where it goes | Handling |
|-------|---------------|----------|
| `tailscale status --json` | Peer list, labels, ssh target | Decoded into fixed fields only; an unknown `BackendState` is `.unavailable`; a target must pass `RemoteSessions.isValidTarget` or the peer is dropped; a MagicDNS name is the ssh target only when it resolves on this Mac to one of that peer's own `TailscaleIPs`, compared as addresses (`TailscaleDiscovery.usableNames`); a name that does not resolve here, resolves to any other address, or misses its 1-second deadline is not used, and the peer's first valid Tailscale IP is the target instead; the label goes through `TailscaleDiscovery.displayLabel` (`TailscalePeers.swift`) |
| Host target | The ssh argv | `valid_remote_target` (CLI, byte-wise under `LC_ALL=C`) and `RemoteSessions.isValidTarget` (app): `[user@]host`, no leading `-`, no spaces or metacharacters; ssh gets `--` before it (`remote_list`, `remote_attach`) |
| Session id | The remote command | UUID only (`valid_session_id`), checked before ssh runs; the remote command is otherwise fixed text (`remote_command`) |
| Remote listing | The CLI table and the palette | Only rows after the `yen-sessions<TAB>1` header that pass `read_porcelain` survive, re-sanitized by `porcelain_row`; the app parses them again (`RemoteSessions.parsePorcelain`) and replaces control and format characters (`RemoteSessions.sanitized`) |
| ssh and peer stderr | The terminal | `print_remote_errors` replaces C0 and C1 control characters; an attached pane shows the remote terminal's output as ssh would |
| Saved window state | A restored remote pane's command | `RemotePaneIdentity` re-validates the target and label when decoding; a bad entry is dropped on its own (`RemotePanes.SavedIdentities`) |
| `YEN_REMOTE_PANE` | A new pane's command | Carries only a random one-time token that `RemotePanes.open` registered in this process; `RemotePanes.prepare` always removes the variable and ignores a token it did not issue or already used, so AppleScript or the New Terminal App Intent cannot create a labeled remote pane with it |
| Terminal progress report (OSC 9;4) | A remote tab's Reconnecting marker | A remote pane's CLI reports that it is reconnecting by writing a terminal progress report (`OSC 9;4;4;0`) to its own pane, and clears it with `OSC 9;4;0` (`remote_mark`, `remote_wait`, the `LocalCommand`). The app reads the report only for remote panes (`RemotePanes.isReconnectReport`). A peer, or any program in a remote session, can write the same sequence while connected; that can show or hide the Reconnecting marker on its own tab only, cannot affect another pane or another tab, and carries no data |
| `YEN_SSH_BIN`, `YEN_REMOTE_APP`, `YEN_SSH_RETRY_MAX_DELAY`, `YEN_SSH_CHECK_WAIT`, `YEN_TAILSCALE_BIN` | Which ssh and Tailscale CLI run, which YEN.app the peer runs, the backoff cap and the approval deadline | Test hooks the app never sets; `YEN_REMOTE_APP` must be an absolute path of safe characters and both delays must be whole seconds |

Whoever can set the app's environment, write its preferences or saved state, or drive it through Automation already runs code as the user, so these inputs are checked for robustness, not as a privilege boundary.

### What YEN never does

- It never relaxes host key checking: no `StrictHostKeyChecking` and no known-hosts file are passed (`remote_ssh_options`), and a changed key stops the listing and the reconnect loop (exit 15).
- It never forwards the agent, X11 or ports (`ForwardAgent=no`, `ForwardX11=no`, `ClearAllForwardings=yes`), and never shares a connection (`ControlMaster=no`, `ControlPath=none`).
  Command-line `-o` options win over the user's `~/.ssh/config`.
- It never stores, reads or prompts for a password.
  A listing runs with `BatchMode=yes` and stdin from `/dev/null`; an attach lets ssh prompt in the pane, and the user answers ssh directly.
- It never relays traffic or sends terminal content, host names or session data to YEN; the bytes travel only between the two Macs over ssh.

### When YEN starts a process

- Discovery runs `tailscale status --json` and, for each online peer, one `yen sessions list --host` only while a Hosts surface is visible: in the command palette, that means while the query has Hosts intent (`RemoteHostsIntent`), refreshed when it appears and every 30 seconds while it stays (`RemoteHostsStore.surfaceDidAppear`).
  Opening the palette for anything else starts nothing.
- The tab sidebar's Hosts section is the second Hosts surface.
  It starts collapsed in every new sidebar, and counts as visible only while it is expanded and its sidebar is on screen (`TabSidebarHostsSection.wantsDiscovery`, `TabSidebarController.transientPanelShowsHosts`, `DockedTabSidebarModel.followScreen`): the transient panel while it is on screen and YEN is active, or a docked or fullscreen rail while its window is on screen.
  An open sidebar alone starts nothing.
- An explicit refresh (`Hosts: Refresh Remote Sessions`, or `Refresh Remote Sessions` in the sidebar) runs once at once.
- Selecting a session row in either surface opens a pane that runs `yen sessions attach --host` (`RemotePanes.open`).
- At launch, a remote pane restored from saved window state runs its attach with `--retry-unreachable` (`RemotePanes.prepare`).
  This is the only ssh YEN starts at launch, and only for panes the user opened.
- `Hosts: Trust the Host Key of <Mac>` types `ssh <target>` and `Hosts: Set Up Key Sign-In for <Mac>` types `ssh-copy-id <target>` at a local prompt; neither runs anything, and neither types into a remote pane.

### Residual risks and non-goals

- Approval detection depends on the control server's banner wording and ssh's log level.
  If the CLI cannot see the banner, Hosts can report the Mac as unreachable.
- Through Tailscale SSH on a Mac, a failed remote attach exits 0 after the user presses Return on the peer's message, so the app shows no local exit code for it and the pane closes.
- With Tailscale DNS off on this Mac ("Use Tailscale DNS settings" off in the Tailscale app, or `--accept-dns=false`), discovery's lookup of each online peer's MagicDNS name goes to the system resolver, so that resolver sees the tailnet's device names (`<mac>.<tailnet>.ts.net`) on every refresh while a Hosts surface is open, as it already did whenever ssh was given the name; with Tailscale DNS on, the lookup stays with Tailscale's resolver.
- A Mac re-joined to the tailnet appears as a second device with the same host name, one online and one offline, and Hosts lists both under that one name.
  YEN does not yet tell them apart by device name.
- A listing runs under `BatchMode=yes`, so a peer that accepts only passwords never lists: the CLI reports it as needing key sign-in (exit 16, `REMOTE_EXIT_KEY_REQUIRED`), and remote sessions need an SSH key that signs in without a prompt, or Tailscale SSH.
- First connection is trust on first use: the user confirms the peer's host key in `ssh <target>`.
  If name resolution is redirected at that moment, the user can trust the wrong key; YEN never sees or pins the key.
- Remote Login turns on the macOS ssh server for every network the Mac uses, not only the tailnet, because macOS's `sshd_config` sets no `ListenAddress`.
  Its Allow access for setting (All users or Only these users) decides which accounts may sign in ([Apple: allow a remote computer to access your Mac](https://support.apple.com/guide/mac-help/allow-a-remote-computer-to-access-your-mac-mchlp1066/mac)).
  YEN does not narrow either.
- The user's `~/.ssh/config` still applies (`ProxyJump`, `ProxyCommand`, `Match exec`, identity files), and so do the peer user's shell startup files.
- A host label is display text, not identity: the ssh target and its host key are what authenticate.
  A caller with Automation permission for YEN can still open a pane that runs any command, including `ssh`, though not a labeled remote pane.
  Saved window state is validated but not authenticated, so whoever can write it as the user chooses what a restored remote pane connects to.
- Discovery runs the first executable of `/Applications/Tailscale.app/Contents/MacOS/Tailscale`, `/usr/local/bin/tailscale` and `/opt/homebrew/bin/tailscale` (`TailscaleDiscovery.candidatePaths`), and may point it at `/var/run/tailscaled.socket`, a root-owned socket.
  Whoever can write those paths chooses what YEN runs or reads on Hosts intent.
- `tailscale status --json` is a format Tailscale marks as subject to change ([Tailscale CLI](https://tailscale.com/kb/1080/cli)); a change shows as `.unavailable` or an empty list, never as a crash.

## Links in terminal output

`UntrustedURL` decides what a clicked link may open, because any program's output can carry one.
It refuses a local file that can run code, and a file that macOS follows to another target: a Finder alias or a location file such as `.fileloc` (`tests/607-untrusted-link-indirection.test.ts`).

## Crash records

YEN has no crash handler of its own.
macOS writes a report for each crash of an app without one, as `~/Library/Logs/DiagnosticReports/yen-*.ips`; it holds the app's version, system details and the state of each thread, and no copy of the memory.
macOS sends a report to Apple only when the user shares analytics in System Settings; YEN never sends one.

A YEN that links the engine has the engine's handler instead.
Its record (`~/.local/state/yen/crash/*.yencrash`) holds part of the app's memory, so it can hold terminal text.
YEN leaves the records of earlier versions in place, and only the user deletes them.
The engine writes a record as 0644 in a 0755 folder and keeps its pending copy in `~/.cache/yen/sentry`, and a macOS home folder can be open to other accounts.
At each launch `PersistentSessions.secureUserFolders` therefore takes group and other access off `~/.local/state/yen` and `~/.cache/yen`, and creates them private when they are missing (`tests/605-private-state-folders.test.ts`).
It follows `XDG_STATE_HOME`, as the engine does, and leaves a symlink or a folder another account owns unchanged.

## Optional local usage and wallpaper sources

The usage reader takes counts from local provider records without provider credentials or requests.
Plan readings have two opt-in sources that go further.
With Claude Plan Limits on, YEN runs the first executable of `~/.local/bin/claude`, `~/.claude/local/claude`, `/opt/homebrew/bin/claude` and `/usr/local/bin/claude` (`TokenClaudeUsage.candidatePaths`) and sends it one usage request on standard input; whoever can write those paths chooses what YEN runs.
The run uses Claude Code’s own sign-in, and YEN reads no Claude credential; [01-architecture.md](01-architecture.md) → Optional desktop integrations owns why it can never become a model request.
A connected Cursor API key is one generic password of YEN’s own (service `<bundle id>.token-usage`, account `cursor-plan`, `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
YEN sends it only to `https://api2.cursor.sh`, on an ephemeral session with no cache, no cookies and no redirects, and deletes it on Disconnect and on Reset All Settings.
Cursor’s answer is untrusted input: a percentage is clamped to 0 through 100 and anything else is dropped.
The usage reader's cache holds record identifiers, source paths, read positions, counts, local hours, working folder paths and session ids.
While the menu runs it writes `~/.local/state/yen/token-usage.json` (folder 0700, file 0600) with counts, plan readings and working folder paths for `yen usage`, and deletes it when Show Token Usage is turned off; after a quit the file keeps the last reading with its time.
Record text never enters it.
The Photos picker shares the selected video with YEN.
Shuffle Photos requests library access, and Photos can fetch the selected media from iCloud.
Demo fetches an uncached sample from `https://yen.chat/videos/` and reuses the local file on later selections.
The app bundles the MovingPaper engine's MIT notice, beside the notices that Third-Party License Notices describes; the token readers and the JP the Cat sound are the operator's own work and need none.
