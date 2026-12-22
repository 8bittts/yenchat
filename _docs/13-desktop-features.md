# Desktop Features

Owns the contracts and invariants of YEN's native desktop surfaces: Settings, window rules, sounds and notifications, workspace panels, and terminal behavior changes.
Commands and shortcuts are listed in `_docs/12-commands.md`; dictation, themes and the file browser have their own owner docs.
Code lives under `yen-terminal/overlays/macos/Sources/Features/<Feature>/` with tests under `yen-terminal/overlays/macos/Tests/`.

## Window Rules

Overlay-owned utility windows (Settings, About) follow AppKit defaults:

- A standard titled `NSWindow` with `titlebarAppearsTransparent = false` and a visible title; never `.hidden` with the `.preference` toolbar style, which leaves an empty title row.
- Remove `.fullSizeContentView` explicitly; hosting views can add it silently.
- Create singleton utility windows programmatically, release them on close, and recreate them on reopen.
  A controller clears the window's `delegate` and `contentView` before dropping it.
- No `NSTitlebarAccessoryViewController` and no manual traffic-light placement.
- `NSPanel` is only for auxiliary non-activating surfaces.

Intentional deltas, not templates for new windows:

- Standard terminal windows default to native titlebar tabs.
  Horizontal tabs align to the right and expand to the left.
  They prefer 240 points each and compress at the window edge, where AppKit manages overflow.
  The title leads each tab when AppKit exposes its title stack, in the system 13 pt medium face; AppKit alone would draw 11 pt regular.
  The engine clears the tab's attributed title on every split focus change, so `WorkspaceTabAccessory` observes it and restores the face at once.
  A tab with splits shows its pane count at the trailing edge, as a bare number in the secondary color, and narrow tabs hide the count to keep the title readable.
  The close button follows the count and takes no room until the pointer is over the tab, so the title's ink and the last trailing mark sit the same distance from the pill's ends (`WorkspaceTabAccessory.edgeInset`, `closeTrailingInset`; `WorkspaceTabPillTests`).
  Holding Command alone swaps every count for the tab's `Cmd + 1-9` shortcut; the zoom control also sits at the trailing edge.
  The selected tab uses a muted pill tinted from the theme's label color, and other titles use the secondary label color.
  An explicit `macos-titlebar-style` overrides either default.
- Quick Terminal is a non-activating `NSPanel` with its own space and fullscreen policy.
- Tab Sidebar and the dictation overlay are borderless non-activating panels so the terminal keeps focus; Configuration Errors uses an elevated level.
- Native fullscreen is tracked as an in-flight transition, and overlay consumers read effective fullscreen (`styleMask.contains(.fullScreen)` or a transition in flight); the patch is in `_docs/04-security.md`.
- Settings is a full-size-content window with a transparent, hidden titlebar and a clear, non-opaque background, because its content is a live terminal preview with floating glass panels (see Settings below).
  The title is still set to the pane name for Mission Control, the Window menu and VoiceOver.

Shared rules:

- Auxiliary panels anchor through one policy: scan key, main, preferred parent, ordered, then app windows, skipping helper panels, Quick Terminal, fullscreen, miniaturized and hidden windows; with no standard terminal, present nothing.
- `BaseTerminalController.windowWillResize` caps a standard window's size to `screen.visibleFrame` through `YENGeometryClamp`, because repeated Fill then Center cycles accumulate rounding drift; the origin is never clamped.
- A disabled feature invoked by shortcut or palette plays the system alert, shows a VoiceOver-announced terminal toast with an Open Settings action, and grays its menu item (`DisabledFeatureToast` over `MessageToast`).
- A new tab that a window cannot take shows a toast there with the reason and one step (`NewTabRefusedToast`): Exit Full Screen in non-native full screen, and New Window in the Quick Terminal or with `window-decoration = none`.
- Overlay-owned warnings in smoke logs, such as an invalid SF Symbol name, are regressions even when the control renders.
- Native chrome uses shared tokens, never per-file literals: `YENDesignTokens.terminalFacingCornerRadius` (10pt), `Color.selectionAccent` for selection and `Color.yenBrand` (`#ff5100`, matching web `--brand`) for the brand ([02-design-system.md](02-design-system.md) → Native Accent), `SettingsCornerRadius`, `SettingsSpacing` and `SettingsTypography`.
- Every text uses a `YENTypography` role (system text styles from 10 to 26 pt), never a point size, so it follows Dynamic Type; a weight never depends on focus or selection, and `OverlayTokenLintTests` refuses a fixed size.
- Overlay transitions use `YENMotion`: `quick` for hover and selection, `standard` for overlays, toasts, borders and split layout changes, easing out on entry and in on exit; edge panels keep the `SlidingUtilityPanel` envelope.

Audit with `rg -n "NSTitlebarAccessory|titlebarAppearsTransparent\\s*=\\s*true|fullSizeContentView|\\.nonactivatingPanel|window\\.level\\s*=" yen-terminal/overlays/macos/Sources`.

## Help Menu and About

In the YEN menu (`MainMenu.xib`), Secure Keyboard Entry has the name macOS and Ghostty use, and sends `toggleSecureInput:`.
While it is checked, other apps cannot read the keys typed in YEN; the choice persists (`SecureInput`), and `macos-auto-secure-input` covers password prompts without it.
Below it, Make YEN the Default Terminal asks macOS to open Unix executables with this copy of YEN (`public.unix-executable`, the Shell role in `YEN-Info.plist`); a failure shows an alert with the system's reason.
The item is dimmed while this copy is the default, and only another app, or Finder's Get Info, undoes the choice.

**Help menu** (`MainMenu.xib`, `AppDelegate.setupMenuImages`): one item, YEN Help (`lightbulb`, `https://yen.chat/#guide`), opened with `NSWorkspace.shared.open`.

**About** (`AboutView`): one bordered small button beside the version label opens Docs (`https://yen.chat/#guide`) through SwiftUI `openURL`.
The rounded monitor icon pulses while About is active and shows a steady glow with Reduce Motion or when the window is inactive.

## Settings

**Shell.** `Cmd + ,` toggles the window and is reserved: config-synced shortcuts never claim it, and `AppDelegate` keeps it in the direct key-equivalent index because local event monitors do not see menu-tracking loops.
The window is a live terminal preview (`SettingsStudioPreview`) that draws the current theme, font, cursor, padding, opacity, background image and border.
Two Liquid Glass panels float above it: an inspector on the right with a five-segment pane switcher (Appearance, General, Notifications, Dictation, Shortcuts), and a theme dock bottom-left that shows every catalog theme as a swatch and appears only on Appearance.
Both panels sit in one `GlassEffectContainer`, as Apple asks when several views carry glass; its spacing (`SettingsSpacing.glassBlendDistance`) stays below `floatingGap`, or the two panels blend into one shape at rest.
The dock and the status notice appear and go without an animation.
Glass sits on the control layer only, as the HIG asks; the forms inside the inspector are standard grouped `Form`s with a hidden scroll background, and their top margin is trimmed to `SettingsSpacing.formTopMargin`.
Every spacing and text style in the Settings views comes from `SettingsSpacing` and `SettingsTypography`; the inspector header uses `contentInset`, the grouped form's own section inset, so the header lines up with the sections.
A switcher that spans a row uses `SettingsSegmentedControl` (an `NSSegmentedControl` with `.fillEqually` that takes the offered width), never a segmented SwiftUI `Picker`.
On macOS that `Picker` keeps its natural width: it never stretches and never shrinks, and a five-segment one measured 395 pt, which pushed its pane past the inspector's right edge.
Every segmented control inside a pane, `Picker` or `SettingsSegmentedControl`, uses the regular control size so neighboring rows stand the same height; only the pane switcher above the panes is large, and only the shortcut key buttons are small (`SettingsPaneTests.everyPaneSegmentedControlHasTheHeightOfASegmentedPicker`).
The inspector is 380 pt wide so a permission row fits its name, status and button on one line.
`settingsGlassPanel()` uses `glassEffect`.
The preview cursor blinks through a `TimelineView` that stops under Reduce Motion.
The preview outline (`SettingsStudioPreviewOutline`) draws the runtime `WindowBorderOverlay` with `WindowBorderRenderingPolicy.windowOutlinePlacement`, so weight, corner and frame match a terminal window in the current pane style.
It sits inside the safe area, below the titlebar band, as it does over terminal content; drawn over the full preview it crowded the window controls.
The preview's ANSI accents come from `palette = 1` through `6` in the theme file; `ThemeInfo` parses them with the other preview colors and caches all of them by path, modification date and size, so no view reads a theme file.
There is no search, no import or export, no per-pane reset and no footer: the whole settings set fits in five short panes, so nothing needs to be hunted for.
`SettingsWindow.toolbar` forces `nil`, because a toolbar would add a strip above the preview.
The window title is the visible pane (`SettingsWindowFactory.title(for:)`), and the minimize and zoom buttons are dimmed as the HIG asks: the style mask has no `.miniaturizable`, and `dimZoomButton` runs at creation and again when the window becomes key.
The window stays an AppKit-managed singleton rather than a SwiftUI `Settings {}` scene, for its lifecycle, deep links and benchmark hooks.
The window opens on the pane it last showed, in this launch or an earlier one (`SettingsPane.lastPaneDefaultsKey`, as the HIG asks), and on Appearance when none is stored; every pane has a command palette deep link.
`SettingsPane`'s raw value is that stored name and `title` is the displayed one.
The test host keeps the last pane nowhere (`SettingsController.lastPaneDefaults` is `nil` under XCTest), because it shares its preferences with every Debug copy.

**Controls that map onto stored settings.** The panes expose fewer controls than the stored model, and these mappings are the contract:

- Padding is one stepper (step 2) that writes both `window-padding-x` and `window-padding-y`.
- Border has its own group below Window, with no heading because its switch names it, and its rows open under the switch.
  It shows On, Color (Theme writes Match Theme, Accent writes manual), Outline (Window or Focused Pane, writes the scope) and Weight (Thin 1, Regular 2, Thick 4); a stored width snaps to the nearest weight.
- Below Weight, Spark and Aura are switches.
  Spark Speed (Slowww, Slow, Medium, Fast or Fffast) shows only while Spark is on, on its own line under its title because five labels do not fit beside it; the short end labels leave room inside each segment.
  Aura Color (a color well) and Aura Pulse (Slow, Medium or Fast) show only while Aura is on.
- The aura color is stored as `#RRGGBB`, and an invalid stored value falls back to the brand orange; an unknown pulse or spark speed value falls back to Medium.
- `SettingsAppearancePane.borderRows` lists the child rows, and `SettingsPaneTests` fails when one goes missing.
- Scope and palettes are also reachable from the command palette's Window Border actions; radius has no control and keeps its stored value.
- Tab Sidebar is one pop-up: Off clears the enabled flag, Floating is transient mode, Docked is persistent mode.
- Notifications has one Sound pop-up for every alert; choosing a sound previews it, and None is silence.
- Background image scope appears only while an image is set.

**Config.** Settings writes `~/Library/Application Support/com.yenchat.yen/config.yen`.
The runtime reads only `~/.config/yen/config(.yen)` and that Application Support path, never a Ghostty path.
When `YEN_CONFIG_PATH` names a file, every build, Release included, has the engine load that one file instead of the default files, and Settings reads and writes the same file (`AppDelegate`, `SettingsController.resolveConfigPath`).
A copy with another bundle identifier uses its own identifier's folder in place of `com.yenchat.yen`.
The engine and the bundled CLI take an identifier only when it is a plain one (`[A-Za-z0-9.-]+`, not `.` or `..`) and use `com.yenchat.yen` otherwise, so they always name the same folder.
`ManagedConfigDocument.merged(intoExistingLines:)` deduplicates non-repeatable keys; for keys in `repeatableKeys` a managed value replaces only the first one the engine keeps, so a `font-family` fallback chain survives.
The engine adds the `font-family` lines of every config file to one list, so when another file names a font, a font chosen in Settings is written after an empty `font-family` line that clears the list, followed by the other file's fallback fonts (`tests/498-font-choice-over-another-config-file.test.ts`).
Removing a background image that another file sets writes an empty `background-image` line for the same reason.
Settings neither reads nor writes `shell-integration-features`; the chosen cursor holds at the prompt because YEN's engine default for the `cursor` feature is off ([12-commands.md](12-commands.md#shell-integration)).
`SettingsController.managedConfigSettings` declares each managed key once, in write order: its default, reader, writer and reset (`ManagedConfigSetting`); `ManagedConfigCodec` holds the defaults, ranges and text forms as pure functions.
A new config-backed setting is one stored property and one row there.
`theme` is the one key outside the table, because a reset picks a default theme by appearance.
A write changes only the settings the panel changed since the file was last read or written (`ManagedConfigDocument.unchangedKeys`).
Every other line stays as written, also when it names a managed key, repeats one, or sets a color over the theme, and a missing managed key is not added.
Choosing a theme removes the explicit color keys that would hide it; a reset writes the default of every managed key.
`window-save-state` is the one forced key: every write sets it to `always`.
`ManagedConfigFile` does every read and write of the file: an existing file that cannot be read fails the write with a status error and stays as it is, and a linked `config.yen` stays a link.
Settings also reads the other config files the engine loads, in the engine's order, so it shows a value set in `~/.config/yen/config`; it writes only `config.yen`, and it does not follow `config-file` includes.
The Shortcuts pane reads `config.yen` alone.
A setting with a fixed list of choices is a `TerminalSettingChoice` enum (cursor style, scroll bar, command-finish mode): the panel holds the choice and never the config text, and a config value it does not offer reads as the choice's `fallback`.
Keybind remaps are written as replacement pairs (default unbound, new bound); key tables, key sequences and standalone `keybind = <default>=unbind` lines survive a save, and Settings reclaims a `global:` line only at a non-default trigger (one it wrote for a remap), while a remap keeps a user's own `global:` prefix.
A save rewrites only the shortcuts changed in the panel, so every line of another action stays as written, also one added or edited by hand while Settings is open (`SettingsKeybindStore.merged(into:)`, `tests/517-settings-shortcut-writes.test.ts`).
Every unbind line precedes every bind line, so two swapped shortcuts both work.
Preferences outside `config.yen` live in `UserDefaults` under `com.yenchat.yen.*` and `YENNotification*` (see `SettingsPreferenceTypes.swift`).
`WindowBorderPreferences.table` and `WorkspacePreferences.table` (`StoredPreferenceTable`) declare each border and workspace key once: its field, reader, stored form and registered default.
The reader of the whole state, the reset writer and the one-field write in a property's `didSet` all come from the table, so a new key of either kind is one stored property and one row (`StoredPreferenceTableTests`).

`KeybindConfigMerger` owns keybind reconciliation and value parsing for config writes.

**Applying changes.** Config-backed edits write in real time (debounced) and call `yen.reloadConfig()` in process; theme, workspace and notification choices apply immediately.
A theme click is written after a short debounce, so a burst of clicks makes one write (`ThemePreviewCoordinator`).
State changed while the window is hidden persists immediately, and reopening or deep-linking flushes pending debounced edits before rehydration.
A config reload that arrives while an edit is still debounced writes that edit first and then re-reads the file, so the edit survives.
A reload while Settings is closed re-reads the config values too, because the Scratchpad and the whole-window background use them.
`SettingsController.init()` hydrates config-backed state at launch because `ScratchpadView` and `TerminalPresentationSettings` read it.
That launch read goes through `loadConfigWhileHidden()`, which sets `suppressRealTimeConfigSync`; with no window, each differing key would otherwise trigger a synchronous parse-merge-write of `config.yen` on the main thread.
Cursor style and blink apply live but show only when the terminal is focused; `background-opacity` needs an app restart; `Cmd + Option + 1-0` is ignored while Settings is key.

**Reset.** Reset All Settings (General) and Restore Default Shortcuts (Shortcuts) each confirm in a sheet that names what they remove and that they cannot be undone.
`SettingsConfigurationReset` runs both as one transaction: capture a rollback snapshot (config file, workspace and window border preferences, the Keep Sessions Running choice, dictation state with the microphone, notification choices), change, save, and restore the snapshot when the save fails.
Reset All Settings covers every control in the panel, including the three kept outside `config.yen`: it removes the stored Keep Sessions Running choice so the build default applies, returns the dictation microphone to System Default, and switches Open YEN at Login off.
The login item is system state, so it changes only after the save succeeds and is not part of the rollback; `LoginItemService` is the seam a test replaces so it never registers the test host.
Restore Default Shortcuts changes only keybinds.

**Status.** `showStatus` renders a notice at the bottom of the inspector only while there is a message; there is no permanent status bar.
It posts each message to VoiceOver as an announcement, and an error stays until it is dismissed or replaced while other severities clear on their timer.
Status text uses a label color and the symbol carries the severity color, because colored text on its own tint measured about 2:1 in a light appearance.
Anything reachable from the File menu, a hotkey or the palette reports through `showLayoutStatus`, which mirrors to the terminal toast stack.
`endVisibleSession` resets `statusMessage`, `statusSeverity` and `statusClearActiveGeneration` along with cancelling the clear timer, or a frozen notice survives into the next open.

**Lifetime and memory.** `SettingsController.shared` is the settings model and app-wide live state; closing never clears it.
`SettingsWindowController` owns the window, its frame memory and the delegate, and holds no settings; its `windowWillClose` calls the model's `endVisibleSession` before it releases the views.
Closing stores the frame, flushes writes, cancels panel-only work and releases the window graph; a window that lost its `contentView` is recreated, never reused.
`scripts/manual/27-run-settings-memory-benchmark.sh` compares release-on-close with `YEN_SETTINGS_MEMORY_BENCHMARK_MODE=retain`; `YEN_MEMORY_FIXES_BENCHMARK=1` runs the background-image cache scenario.
Correctness is proven by `SettingsWindowLifecycleTests` and `UtilityWindowLifecycleTests`, not by the benchmark.

**Performance guardrails.** Settings is already render-optimized; keep it that way:

- Show the window first, then hydrate through cancelable deferred tasks (`SettingsPresentationCoordinator`, `GenerationalMainActorTask` for theme, font and keybind reloads).
- `SettingsController` is `@Observable`, and each pane reads and binds it directly (`@Bindable`), so a view redraws only for the settings its body read.
  There are no per-pane stores and no settings notifications for views; the two that remain (`yenTerminalPresentationSettingsDidChange`, `yenSplitPaneLabelSettingsDidChange`) feed AppKit consumers.
  `SettingsKeybindStore` (shortcut list, recording state, conflict scan) and `SettingsThemeCatalogStore` (theme catalog, its loads, the resolved active theme) are `@Observable` parts of the model; each reaches it through a host protocol, and the model forwards to them (`keybindEntries`, `availableThemes`), so a view still binds the model only.
- A setting stored outside the model has no storage for Observation to watch, so its getter calls `access(keyPath:)` and every write goes through `withMutation(keyPath:)`: Keep Sessions Running (`UserDefaults`).
  A new setting of this kind needs a `SettingsObservationProbe` test that proves its reader is told.
- A getter a control binds to never calls the system: SwiftUI reads a toggle's value several times for one render.
  One `SMAppService` status read measures about 160 ms, and a toggle bound to a getter that makes it stalls the General pane for about one second.
  The model keeps `loginItemStatus` and `refreshLoginItemStatus` is the only system read: when General comes on screen, when the app becomes active with it showing, and after a write.
  `SettingsGeneralStateTests` counts the reads.
- A view outside Settings reads only the settings it uses through one `Equatable` value, as the command palette does with `SettingsInputs`.
- Permission state (accessibility, microphone, speech, notification authorization, speech readiness) is stored on the model; polling runs only while Settings is visible on Notifications or Dictation, every 4s with 0.6s `Timer.tolerance`, owned by `SettingsPermissionPollingController`, and an unchanged value redraws nothing.
- Conflict-scan results are cached per session and invalidated on app install changes and on close.
- With Settings hidden, a config reload rescans the theme catalog only for Match Theme.
  With Settings visible it always rescans and re-resolves the active theme, because the preview shows the theme on every pane.
- A visible retarget reuses an in-flight bootstrap; only first open and hidden reopen bootstrap a full session.
- Use stable ids for shortcut rows and theme swatches, and keep per-row UI state below the host layer.
- Cancel every timer and task in `endVisibleSession` and in test reset hooks.

Tried and reverted, do not retry without new evidence:

- Deferring the launch theme-catalog build needs a new single-theme resolution path that exactly reproduces name normalization and curated-versus-user precedence, or a Match Theme border flips color after the first frame.
  Measured cost was about 3.5 ms.

### Updates

Updates is the first section of General and the only update window; `UpdateController` feeds it, and [05-infrastructure.md](05-infrastructure.md#sparkle-updates) owns the feed and the Sparkle keys.

- Check for Updates Automatically is on by default: once a day YEN asks yen.chat for the newest version, and it asks no question at launch.
  `auto-update` in `config.yen` sets the switch and locks it; `download` acts as `check`.
- YEN downloads nothing before the user chooses Download, and installs only on Restart to Update or at the next quit after a download.
- One row shows the state and one action: Check Now, Download, Cancel, Restart to Update or Try Again.
  A failure shows its reason as a caution line above the action.
- While an update is known, the section shows its release notes and All Release Notes….
- A known update shows a capsule at the start of the titlebar (`UpdateTitlebarStatus`) and a badge on Check for Updates…; both open this section.
  A window without titlebar tabs, or in full screen, shows nothing over its content.
- Check for Updates… with nothing new shows a 2-second notice in the titlebar, or in the menu bar with no window open, and keeps focus; a found update or a failure opens the section.
- The command palette offers the action that fits the state: Download Update, Restart to Update or Cancel Update.

### Optional menu and desktop features

General → Experimental → Show Token Usage enables the experimental agent token counter.
The menu bar shows the count first and the YEN mark after it (`TokenUsageMenu`).
Click the status item to open the local day’s overview beneath it on the same display.
Click it again to close the overview.
The panel stays in place while the menu bar display cycles and when the token counts refresh.
Changing columns keeps the header controls at the same top-right corner when the layout fits on screen.
Right-click or Control-click it for a menu with YEN and its version, Refresh, Check for Updates and Quit YEN (`TokenUsageMenu.contextMenu`).
The panel takes the app appearance, which follows the terminal theme, so a light theme opens a light panel.
The overview shows a tool when it recorded tokens today or reports usage above zero in a displayed plan window that has not reset.
The daily token total includes cache reads and writes.
Each bar shows the last reported percentage for its named plan pool: Claude Weekly and Fable weekly, Codex Weekly, or the Grok subscription reading.
A connected Cursor key adds the Cursor billing-cycle pools and Grok Bot weekly to Grok’s row, after its own reading.
OpenCode appears after it records tokens today.
The analytics table includes tools with recorded tokens during its 90-day range.
Claude Plan Limits, below Show Token Usage, adds a marked block to the Claude Code statusline script so Claude's bars follow every turn ([01-architecture.md](01-architecture.md) → token menu); it is off by default and disabled when the script does not read its input into a variable.
Claude Code sends its limits to the statusline only after a reply, so Claude's bars appear after the first reply that ends with the switch on.
The statusline carries no per-model limit, so while the switch is on the menu also asks Claude Code for usage in the background, about every 15 minutes while Claude Code is in use, to keep a bar such as Fable weekly current (`TokenClaudeUsage`).
A plan reading stays until its reset time.
Only the provider name links to its dashboard and changes color on hover.
The tint is the system accent, moved toward black on a light panel or toward white on a dark one until small text keeps 4.5:1 (`Color.selectionAccentText`).
Plan labels start at the provider name’s left edge, and a provider’s plan bars start just after its longest plan label.
The chart button turns the card over to the analytics view, which keeps the overview’s size.
The card rests unrotated on either face and shrinks during the turn by the share that perspective enlarges it, so its window never clips it.
The chart takes all the height the totals leave, so the view has no empty band; a short overview gets a thinner chart without its caption.
That view shows token totals for the last 7, 30 and 90 days for each provider and for all providers, today included, above a daily chart of the 90 days.
It shows tokens, not money; YEN holds no price table.
The layout button switches between one and two columns.
Bars use darker tones on a light theme so each stays at 3:1 contrast against the panel (`TokenBarTone`).
The menu bar button in the header cycles the menu bar through total tokens, the leading provider, rotating limits and the YEN icon (`TokenMenuDisplay`).
Rotating limits shows today's total and one current plan reading, the next every 5 seconds, such as `514M · Claude 64%`; the rotating caption uses the same pools as the overview and shows the total alone when none is available.
A Cursor key’s pools take their owner’s name there, such as `Cursor 30%` and `Grok Bot 81%`.
Plan readings come from records the four tools write on the Mac and the file YEN's statusline block saves; the menu reads no other app’s data.
The link button in the header opens the Cursor connection: paste a personal Cursor API key, and YEN keeps it in the Keychain and sends it only to api2.cursor.sh to read the Cursor and Grok Bot pools; Disconnect there removes the key (`TokenPlanConnection`).
Without a key the menu makes no network request.
An asterisk marks partial coverage.
A readable source with no usage contributes zero, and an unavailable source is omitted from the total.
Below the providers, Top folders today lists the five working folders where agents used the most tokens today, all tools together; hovering a row shows its full path.
Below the daily chart, the analytics view shows tokens by weekday and hour over the same 90 days, one row per weekday from the calendar's first weekday, and names the busiest hour.
While the menu runs, each tab sidebar row shows today's tokens for its folder after the git branch: usage in that folder and the folders inside it, or, when no agent ran there, the nearest folder above it with usage (`TokenProjectUsage.tokens`).
Limit Alerts, below Claude Plan Limits, is on by default: a plan pool that reaches 80% and then 95% raises one notification each, once per window, with the one alert sound, and clicking one opens the token panel (`TokenLimitAlerts`).
The alerted windows are saved, so a relaunch inside a window stays quiet; the next window alerts again.
`yen usage` prints today's counts, current plan readings and top folders from the report the menu writes after each reading ([12-commands.md](12-commands.md)).
Turning the switch off cancels collection, removes the item, clears the sidebar counts and deletes the report.
The [architecture](01-architecture.md) owns the reader and cache boundaries.

Turning on General → Experimental → Moving Wallpaper shows its controls as buttons in Settings: Demo, Choose File…, From Photos…, Shuffle Photos, Remove, Pause and Sound, plus a Wallpaper per Desktop switch.
Demo plays a random sample other than the one showing; it downloads that sample from yen.chat/videos (`public/videos`) on first use and keeps it in the `Demo` cache (`DemoWallpapers`), and `tests/186-demo-wallpapers.test.ts` keeps the app's list equal to that folder.
Playback starts muted.
In Per Desktop mode each source button and Remove act on the current desktop of every display (`WallpaperManager.clearCurrentWallpaper`); in All Desktops mode Remove clears every wallpaper.
In Per Desktop mode, Showing names the first connected display’s current wallpaper, skipping displays whose current desktop has none.
Remove is available when Showing names a file.
It also cancels a pending Demo or Shuffle Photos request, so its result cannot restore the removed wallpaper.
macOS gives a display new Space ids when it is plugged in again, so a Per Desktop assignment also saves its Space's position in the system's order of that display's Spaces (`WallpaperState.followSpaces`).
When none of a display's assigned Spaces exists any more, each assignment moves to the Space now at its position, and the first one with no saved position moves to the display's current Space; this runs on a display change, a Space change and at launch.
An assignment never moves to another display or onto a Space that already has a wallpaper, and while any assigned Space of the display still exists, nothing moves.
All Desktops keeps one wallpaper per display whatever the Space ids are.
YEN owns only its background windows and saved selections.
Turning it off reveals the system wallpaper and keeps assignments for the next enable.
A wallpaper that plays with the switch off belongs to another app or to another YEN process.
Open YEN at Login remains the single startup control.
Both features default to off and a successful Reset All Settings switches both off.
Reset All Settings also removes the saved Cursor key (`TokenPlanConnection.reset`), YEN’s block in the Claude Code statusline script (`ClaudePlanLimitsPreference.reset`), and the token menu’s layout and display choices (`TokenMenuDisplay.reset`), and it turns Limit Alerts back on with no alerted windows (`TokenLimitAlerts.reset`).

### Settings hitch benchmark

Only the operator runs the recording, with no agent session active: a live agent session measured `100.6%` CPU, more than a busy browser, so numbers recorded from inside one are indicative only.
An agent may edit the harness, read `summary.csv` and do the re-pin arithmetic.

`scripts/manual/29-run-settings-hitch-benchmark.sh` first rebuilds the host app through `01-macos-smoke.sh --build-only` (skip with `--skip-build`), never touches the installed app, and launches that app (`YEN_HOST_APP`) once per scenario under `xcrun xctrace record --template "Animation Hitches" --launch -- "$YEN_TRACE_EXE"`, driving the scenario through `YEN_SETTINGS_HITCH_SCENARIO` and discarding rows before the `YEN_SETTINGS_HITCH_START_FILE` start-file release point.
That app is a `ReleaseFast` build, so `SettingsHitchBenchmark.maybeStart()` stays compiled into Release on purpose, unlike the two `#if DEBUG` memory benchmarks beside it; wrapping it in `#if DEBUG` silently breaks the benchmark.
It exports hitches with `xcrun xctrace export --xpath '//trace-toc[1]/run[1]/data[1]/table[62]'` and hangs with `--xpath '//trace-toc[1]/run[1]/data[1]/table[19]'`.
The comparator is `tests/fixtures/settings-hitches/2026-03-05-summary.csv`, the tracked copy of `tmp/perf/settings-hitches/2026-03-05/summary.csv`, with this schema:

```csv
scenario,hitches_rows,hitches_max_ms,hitches_p95_ms,hitches_over100ms,expensive_updates,expensive_renders,potential_hangs,potential_hang_max_ms
```

Scenarios: `first-open` (cold launch, open Settings once), `reopen` (close and reopen without quitting), `rapid-tabs` (20 pane switches), `sounds-refresh` (open on Notifications, refresh status, switch to Dictation).
The budgets were recorded against the previous sidebar panel; re-pin them from the first operator recording of the Studio panel.
A run fails when any scenario exceeds its budget:

| Scenario | `hitches_rows` | `hitches_max_ms` | `hitches_p95_ms` | `hitches_over100ms` | `expensive_updates` | `expensive_renders` | `potential_hangs` | `potential_hang_max_ms` |
|----------|----------------|------------------|------------------|---------------------|---------------------|---------------------|-------------------|-------------------------|
| `first-open` | hitches_rows<=32 | hitches_max_ms<=391.67 | hitches_p95_ms<=100 | hitches_over100ms<=3 | expensive_updates<=8 | expensive_renders<=3 | potential_hangs<=14 | potential_hang_max_ms<=233.65 |
| `reopen` | hitches_rows<=40 | hitches_max_ms<=383.33 | hitches_p95_ms<=66.67 | hitches_over100ms<=3 | expensive_updates<=8 | expensive_renders<=4 | potential_hangs<=11 | potential_hang_max_ms<=234.70 |
| `rapid-tabs` | hitches_rows<=72 | hitches_max_ms<=641.66 | hitches_p95_ms<=200 | hitches_over100ms<=8 | expensive_updates<=9 | expensive_renders<=2 | potential_hangs<=26 | potential_hang_max_ms<=543.57 |
| `sounds-refresh` | hitches_rows<=30 | hitches_max_ms<=583.33 | hitches_p95_ms<=508.33 | hitches_over100ms<=5 | expensive_updates<=3 | expensive_renders<=2 | potential_hangs<=19 | potential_hang_max_ms<=680.86 |

It also fails on a missing scenario, missing column, non-numeric metric, missing XML export, or zero-byte XML export.

Trace contamination rule:

- A valid trace records the exact bundle path, executable, PID, signing identity and scenario.
- Do not close, quit, or retarget any existing `/Applications/YEN.app` process; if the target cannot be isolated to one PID of the built app, stop.
- Machine load is part of the trace: the run aborts above `--max-load` (default `4.0`) and records `conditions.txt` before and after each scenario.
  Five back-to-back runs once drove load from `3.23` to `9.94` and `rapid-tabs` max from `8.33` to `1266.67` with no code change, so keep `--cooldown-sec` and use `--prune-traces` for repeated sessions.
- A video call (`avconferenced`, `cameracaptured`, `VTEncoderXPCService`) contends for the same GPU path and invalidates a run.

## Keyboard Shortcut Settings

Settings > Shortcuts lists every `KeybindRegistry` entry in one list with a section for each of five groups (`SettingsShortcutGroup`: Terminal holds terminal, navigation, font and search; Windows; Tabs; Panes; YEN holds the custom entries; `SettingsShortcutsCatalog.sections`), with conflict detection against macOS symbolic hotkeys and known apps (VS Code, iTerm2, Raycast, Alfred, 1Password).
Each shortcut is its own small bordered button, drawn as menu glyphs (`KeyTrigger.glyphString`, Control, Option, Shift, Command order); clicking it records a new one, and while recording the same button turns red and cancels on click.
A locked shortcut is the same button, disabled, beside a lock glyph.
Recorder capture and conflict scans use the current keyboard layout through `UCKeyTranslate`, so non-US layouts match their real logical keys.
Entries sharing an action and the fixed YEN shortcuts (`Cmd + ,`, `Option + Space`, `Cmd + Shift + O`, `Cmd + Shift + B`, `Cmd + Shift + J`, `Cmd + Option + 1-0`) are read-only with a lock glyph; each entry's identity is its `stableId` (default trigger plus action).
The `Option + Space` row and its reservation exist only while Dictation is on.
Above the groups, Open Quick Terminal from Any App makes the Quick Terminal shortcut global; an Accessibility row shows under it while a global shortcut lacks that permission.
The recorder requires Cmd, Ctrl or Option, treats shift-only shortcuts as read-only, cancels on Esc, times out after 10 seconds, and can capture `Cmd + Q` and `Cmd + W`; switching pane stops it.
The rows of a group are one row of the form: `SettingsShortcutRows` holds them in a `LazyVStack` and draws the separators the form draws, spaced by `SettingsSpacing.formRowPadding`.
A grouped `Form` is not lazy on macOS, so shortcut rows placed straight in it are all built at once, about 100 of them, and each pane switch into or out of Shortcuts measures slower in a running copy.
Check any change to those rows against a form's own rows in a running copy, pixel for pixel, and time the pane switch.
A duplicate trigger stays allowed, because swapping two shortcuts passes through one; it raises a status warning when it is recorded, and each affected row says so on a second line with a symbol.
The pane builds its catalog from the controller's entries in the view body, never in a view closure: a closure can hold the values from an earlier render, which once left the list empty on first visit and one edit behind after it.
`SettingsKeyboardStateTests` proves a recorded and a reset shortcut reach the rows at once.
When a config-backed YEN item claims a built-in menu shortcut, the built-in item's displayed key equivalent is cleared so one shortcut never shows two owners.

Shift-optional symbols stay dual-indexed.
The engine binds some shifted symbols without Shift (`increase_font_size` is `super++`), while a US keyboard types `+` as `Cmd + Shift + =`.
`AppMenuShortcutController.MenuShortcutKey` indexes every `shiftOptionalSymbols` entry with and without Shift; without it `Cmd + +` silently does nothing.
`AppMenuShortcutControllerTests` guards it.

## Sounds and Notifications

Every notification plays one alert sound:

- Sound: `None`, JP the Cat (a meow shipped as the `JPTheCat` data asset in the app's asset catalog), or a macOS system sound from `/System/Library/Sounds`.
- Default: `None`, and Reset All Settings restores it.
- While YEN is active: play sounds (on by default) and show banners (off by default) independently.
- `NotificationService` (General, Build, Usage) names the source of an alert and routes its click; it carries no sound, delivery mode or volume of its own.

`NotificationSoundManager` is the only owner of persistence, normalization, discovery and playback.
`Helpers/NotificationPolicies.swift` owns authorization, presentation, recovery, and response-routing decisions; `AppDelegate+NotificationSound.swift` owns delivery and AppKit integration.
`NotificationSoundStore` forwards edits to the manager; bulk hydration reads the stored choices without writing them back.
`NotificationSoundPreviewCoordinator` debounces one preview and stops it on close.
Stored ids are `none`, `system:<encodedName>` or `yen:jp-the-cat`; any other `yen:` id is `none`.
`NotificationSoundManager.canonicalSoundSelectionID` maps a system sound missing on this Mac, any retired `custom:` or `bundled:` id, and malformed ids to `none`; it is the single choke point behind lookup, display and playback.
Old `sounds/` and `sound-packs/` folders under Application Support stay inert: never scanned, deleted or surfaced.

Custom imports and sound packs are retired; JP the Cat is part of the app, not a pack.
The Notifications pane shows notification access, the alert sound, command-finish controls, and the behavior while YEN is active; speech permissions, the microphone and translation are on the Dictation pane.
No release artifact, `public/stable/yen-sound-packs-*` file, or GitHub Release `yen-sound-packs-*` asset may exist, and public docs never advertise custom notification sounds; the bell's `bell-audio-path` is a Ghostty config option, not one of them.
The retired archive is GitHub release `sound-packs-archive-2026-05-03`.

Routing:

- Every surface carries `YEN_SURFACE_ID`; service notifications decode `schema_version`, `service` and `surface_id`, keep `userInfo` property-list safe, route a click to the originating surface, and fall back safely when the route is stale.
- Command-finish notifications use the same managed delivery path as service notifications.
- Build, check and test notifications from `.claude/hooks/notify-complete.sh` carry task type, command summary and exit status.
- A bell bounces the Dock icon only while YEN is inactive, sets a badge only when badges are authorized, clears it on activation, and follows the managed delivery policy for sound.
  `bell-features = system` in `config.yen` also plays the macOS alert sound, and `bell-features = audio` plays the file `bell-audio-path` names at `bell-audio-volume` (0 to 1, default 0.5).
  Both play whether or not YEN is active, has notification access or plays a managed sound.
  `BellAudioPlayer` reads the file off the main thread, one read at a time, and only a regular file of at most 32 MiB, so a missing, unreadable, undecodable or larger file, a pipe or a stalled volume is silent and never blocks a window.
  At most eight bell sounds play at the same time; a bell that rings then plays no file.

## Build Notification Stream

Repository tools report build, check, test and release milestones to the running YEN on one distributed notification, `com.yenchat.yen.buildNotification` (`YENDistributedNotificationIdentifier.build`).
It works without a terminal, so it reaches the operator from a command an agent runs.

- Senders: `.claude/hooks/notify-complete.sh` (a Claude Code `PostToolUse` hook) and `scripts/lib/zip-notify.sh` (release milestones; `YEN_ZIP_NOTIFY=off` silences it).
  Both post with deliver-immediately and ignore a failure.
- `object`: a string whose first line is the title and whose remaining lines are the body; an empty title becomes `YEN Terminal`.
- `userInfo`: `schema_version` (`"1"`), `service` (`"build"`) and `surface_id` (the sender's `YEN_SURFACE_ID`); each is optional, and a `surface_id` that is not a UUID is dropped.
- Receiver: one observer, installed at launch by `AppDelegate+Build.swift` and never under XCTest.
  Each message becomes one managed notification (`NotificationService.build`) with the one alert sound and a banner under the Notifications settings, and a click focuses the pane that `surface_id` names.
- The same delivery feeds `TabSidebarBuildStatusStore`: a title with `completed` or `failed` shows `<Task> complete` or `<Task> failed` on that pane's sidebar row for 120 seconds.
  The store records nothing until the sidebar first reads a status, so a build costs the sidebar nothing while it has never been shown.
- `scripts/manual/08-check-notification-names.sh` checks that the name, the one observer and the hook agree.

## Workspace Panels

Quick Terminal and the transient Tab Sidebar share the motion contract in `_docs/01-architecture.md` → Native Patterns.

**Tab Sidebar** (`Cmd + Shift + B`).
Observation, docked presentation, Git context caching, build status, and shared row data each have a separate source file.
`TabSidebarController` coordinates the floating panel and shared metadata.
Both presentations retain the two-second fallback tick without clearing every cached path.
Canonical paths expire after 15 seconds; Git refreshes and build-status expiry remain independent of that cache.
Surface publishers coalesce on the main run loop, and observer callbacks render without repeating the metadata scan.
Sidebar Git reads use `GitDrawerShellClient` with optional locks disabled, a two-second timeout, and forced termination after a 200 ms grace period.
Sidebar status reads branch metadata through `GitStatusPorcelainV2`; detached names use the shared `GitBranchResolver` helper.
A read must not run a command that the repository's own configuration names, because it starts as soon as a pane is in the folder: every read turns off `core.fsmonitor` and lazy fetches, changed files inside a submodule do not count as changes, and a repository that configures its own filter, or a Git LFS setting other than the ones Git LFS writes by itself, shows its branch without the changed mark or the ahead and behind counts (`tests/507-sidebar-git-untrusted-repository.test.ts`).
Split-pane labels resolve a branch only when the worktree folder cannot supply an informative name.
By default a transient panel slides in over the terminal from the window's left edge; an opt-in persistent mode docks a fixed-width rail inside standard terminal windows and stays hidden in minimized windows and Quick Terminal.
Native fullscreen has leading controls to toggle the rail for the current tab group and leave fullscreen.
The fullscreen rail uses the available window width and does not write the windowed visibility preference.
- Both hosts come from `TabSidebarHostingViewFactory`, which sets `sizingOptions = []`; default content sizing shrinks or centers a short rail.
- Startup and restore show the docked rail only when the feature is enabled and the stored `persistentVisible` is true.
- Switching to persistent dismisses any live transient panel before persisting the mode.
- The transient panel orders out when a non-terminal window becomes key and resumes when a terminal regains key; on terminal close it rebuilds from the explicit replacement window.
- Window movement schedules compensation only while a docked sidebar host exists.
- `TerminalViewContainer` installs the docked host before publishing state, coalesces activation to the next run-loop turn, adjusts the window frame through `DockedSidebarGeometry`, and tears down the model and timer with the host.
- Rows switch on single click; rename uses the inline editor when docked and the native title editor when floating (the panel stays non-key).
  A no-op edit must not pin the current title as an override, and Escape yields to an active field first.
- Metadata shows cwd and git only for trusted paths (symlinks canonicalized) and live status only from real progress, recent build notifications (see Build Notification Stream) or bell attention.
- Below the tabs, a **Hosts** section lists the user's other Macs and their sessions with the palette's rows and actions (`TabSidebarHostsSection` builds on `RemoteHostsPaletteRows`, without the `Hosts: ` prefix): select a session to attach or focus it, a state row to check again, and the two sign-in rows to type their command into the sidebar tab's focused local pane.
  It starts collapsed in every new sidebar and shows one `Hosts` row while collapsed; an open sidebar is not Hosts intent, so discovery and its timer run only while the section is expanded and the sidebar is showing: the transient panel while it is open and YEN is active, or a docked or fullscreen rail while its window is on screen (a background tab, a minimized window or another Space does not count).
  Each tab's rail has its own section, so a new tab starts collapsed.

**Scratchpad** (`Cmd + Shift + J`).
One app-global buffer, persisted locally, seeded with helper text on first run.
The notes file is written only when the text changed since the last load or save, so a close or a quit never replaces a change made outside the app.
A notes file that cannot be read stays untouched until the first edit, which moves it to `scratchpad-unreadable.txt` beside the new one.
The panel opens centered in the terminal content area and sizes to fit the window.
Drag its title bar to move it or drag an edge to resize it.
The next open restores the chosen size within the available space.
Escape, the close button, and a click outside dismiss it.
Highlight-to-copy writes plain text, and selected-text dragging is disabled so a highlight never becomes a drag or rich payload.

**Split layouts** (`Cmd + Option + 1-0`, File menu, palette).
Ten presets, all through `SettingsController.applyLayout`, which delegates targeting, confirmation, tree replacement, and zoom remapping to `SettingsLayoutApplier`.
The focused pane must belong to the target tree before new terminal surfaces are created.
`Single Pane` is destructive and needs a second invocation.
Shortcuts need exact Cmd + Option and a foreground terminal window; new panes inherit the focused split's baseline, zoom identity is preserved where possible, and one undo restores the whole layout.

**Split pane style and labels.**
Settings → General → Panes offers two styles that update open splits immediately.
Comfortable is the default and gives each pane a rounded border and a gutter.
Compact places panes edge to edge with a draggable divider.
The top row shares one edge below the toolbar in single, split, and zoomed layouts.
Each outlined pane reserves space for its stroke and corner curve around the terminal grid and header.
A window outline around framed panes reserves the same space in every pane.
Changing focus keeps the terminal grid size stable.
Opening, closing, moving or zooming a pane crossfades the window content for `YENMotion.standard` (`SplitTreeTransition`); divider drags and Reduce Motion change without a fade.

Each split header shows an activity icon, title and working directory above the terminal.
It uses the pane background and balances the space above and below the icon and title.
Click the header to focus the pane, drag it to a highlighted edge to move it, or click the pencil to rename it.
The existing Pane Labels preference controls headers and defaults to on.
Small and zoomed panes preserve terminal space, and the engine drag-handle setting can disable dragging.
On supported macOS versions, horizontal tabs center vertically in the toolbar and grow left from its right edge.
After a tab moves to another window, switching between the remaining tabs keeps the strip width stable.
The icon uses the local foreground executable and falls back to a recognized terminal title or a terminal symbol.
"Rename Pane…" sets a label that survives layout rewrites, undo, restore and relaunch (a `UUID -> label` sidecar in terminal and Quick Terminal restore state).
Without a custom label, the header prefers the worktree name (if enabled), recognized agent name, surface title, working directory name, then "Terminal".
Worktree naming (default off) uses the worktree root's folder name, or the branch when the name is generic (`wt`, `tmp`, a dot-directory) or the repository is bare; a typed label always wins.
Resolution runs git off the main actor and is cached per directory.
Label reads and watcher setup share path normalization, capped at 128 entries with five-second expiry.
Missing paths also expire, so newly created directories and changed symlinks are checked again.
An informative folder name skips the branch query.
Each visible header registers with `SplitPaneWorktreeLabelStore.watch(workingDirectory:)`.
Each watched directory has one file watch on its `HEAD` (`SplitPaneWorktreeHeadWatch`), so git runs again only when the branch changes, and the watch ends when the last header hides.

**Agent worktrees.** A coding agent works in a worktree while its pane's shell stays in the checkout, and agents emit no OSC 7, so `pwd`, the agent's own cwd and its session file all keep the launch directory.
The agent reports its directory with `yen pane cwd`, which posts `com.yenchat.yen.agentWorkingDirectory` with the pane's `YEN_SURFACE_ID`.
`AgentWorkingDirectoryReceiver` binds the report to the pane's foreground process group; `effectiveWorkingDirectory` honors it only while that group stays in front, and the next shell OSC 7 clears it.
Split labels and the tab sidebar read `effectiveWorkingDirectory`; new splits, the palette and the engine keep the shell's `pwd`.
Claude Code reports through a user-level `CwdChanged` hook running `"$YEN_BIN_DIR/yen" pane cwd --hook` when `TERM_PROGRAM` is `yen` (`yen pane --help` has the guarded command); a hook's `terminalSequence` cannot carry OSC 7.
Codex hooks expose only the session `cwd`, so Codex agents do not report a worktree directory.

**Quick Terminal** (`Ctrl + Backtick` while YEN is active, shown in the View menu).
Upstream ships no default binding, and the YEN default carries no global flag, so a default config installs no global event tap and asks for no Accessibility access.
Settings > Shortcuts > Open Quick Terminal from Any App writes the `global:` keybind line that makes it work from any app, and a user can write that line by hand; YEN installs the tap only when Accessibility is already granted, checks again each time YEN becomes active, and never prompts at launch.
Restorable state is versioned and persists the focused surface, split tree, per-display native frames and pane labels; a one-time geometry version bump drops frames from the retired YEN anchor path.

## Terminal Behavior

**Keep Sessions Running.** Settings > General > Keep Sessions Running stores `com.yenchat.yen.persistentSessions`; it is on by default in the release app and off in every other identity (Debug, test host, verify copy) unless set.
New panes read it when they are created, and a pane whose session is still alive keeps attaching after it is turned off.
Reset All Settings removes the stored value, which returns each identity to its default.
Below the switch, `PersistentSessionsStatusRow` shows how many session sockets exist and End All Sessions, which confirms and then ends every one, open panes included; it is hidden while none run.
The General pane owns the 3-second refresh on the switch itself, because a `.task` on a row hidden at zero never starts and the count would never appear.
`yen sessions` lists, attaches and ends sessions (`_docs/12-commands.md`); the contract is `_docs/01-architecture.md` → Persistent sessions.

**Copy on Select.** Settings > General > Copy on Select (`both` or `false`) covers terminal surfaces and the scratchpad.
Upstream defaults to a private selection clipboard; YEN patches the default to `both`.
A config line `copy-on-select = true` resolves to `both` as well, so a hand-written or older config still reaches the system clipboard; upstream resolves it to the private selection pasteboard alone.
`NSTextView` surfaces copy through `CopyOnSelectClipboard` from `textViewDidChangeSelection`, writing plain text, and an empty selection never clobbers the clipboard.
Never drive this from a global `.leftMouseUp` monitor (text views and SwiftUI selection gestures hide the mouse-up) or from `NSTextView.copy(_:)` (rich payloads).
Hold Shift to select inside TUIs that capture the mouse.
`yen-yazi-edit` opens `micro` with `-ruler false -softwrap true -wordwrap true` so copied selections stay gutter-free.

**Cmd + V.** Paste goes through the native paste action.
File URLs paste as paths, and image-only clipboards become private temp files under a pruned YEN-owned root; remapped non-paste bindings are never taken.

**Restoration.** `window-save-state = always`, so every launch restores windows, tabs, splits and positions, not only after a crash.

**Cursor and config reload.** A config reload always reapplies the configured cursor style, and a successful reload shows a toast.
Terminal toasts share integral window-ID routing and trimmed message parsing (`TerminalToastPayload`): each source names its window and gives nonempty text.

**Background image scope** (Settings > Appearance > Image Fills, shown while an image is set).
`Each Pane` (default) keeps upstream per-surface wallpaper.
`TerminalView` composes separate background image loading, whole-window background, border, and window-reference helpers.
`Whole Window` is overlay-owned, not a config key: a transient runtime config zeroes `background-opacity` and `background-image-opacity` on surfaces while one `WholeWindowBackgroundView` renders behind the split tree.
One parsed runtime config is shared across windows, keyed by settings snapshot, source config generation, runtime path, and override mode.
Use the incoming `.yenConfigDidChange` config as the generation token; Ghostty posts it before replacing `yen.config`.
Failed loads remain retryable, and each window still applies the parsed config to its own surfaces.
- `WholeWindowBackgroundLayer` extends the view behind the titlebar, or the transparent titlebar exposes the desktop.
  Only the `hidden` titlebar style has a full-size content view, so the safe-area extension covers that style alone; in the `tabs`, `transparent` and `native` styles the layer grows past the top of the content view by `WholeWindowBackgroundLayout.titlebarGap`.
- The core reloads one surface from the app config when its color scheme changes, which happens to every restored window at launch and replaces the runtime config on that surface.
  `WholeWindowBackgroundConfigChange` applies the override to that surface again, and ignores a surface that already carries it because that change is the answer to its own update.
- Images load through `NSImage(data:)` to bypass the path cache, and reload only on `imagePath` change, never on `.yenConfigDidReload`, which caused reload storms.
- Failed loads retry existing files and ubiquitous items after 1s, 2s, 4s, and 8s; a missing local file fails at once.
- Leaving `Whole Window`, replacing the image or clearing it rewrites the runtime config to a visible state before removing it.
- New, restored and re-laid-out splits inherit the scope.

**Chromatic window border** (Settings > Appearance > Border; scope also through the palette's `Window Border: Toggle Focused Pane`, palettes through its other Window Border actions).
Settings offers Window or Focused Pane for the outline and Theme or Accent for the color.
Focused Pane falls back to the window when the focused pane and its frame are unavailable.
- In the Comfortable pane style both scopes share one frame: the window outline follows the outer edge of the pane frames with the pane corner radius and adds no padding, so the terminal grid does not move when the scope changes.
- In the Compact pane style, the window outline follows the native corner radius inside the clipping edge and pads the content clear of it; `WindowBorderRenderingPolicy.windowOutlinePlacement` owns the choice.
- In split layouts the focused outline surrounds the pane, including its header, and follows focus as panes move or resize.
- A single, split or zoomed pane draws its outline on the visible split-tree leaf.
  When the focused surface is outside the visible tree, its AppKit frame supplies the fallback.
  Only that fallback observes frame changes for the surface and its window.
- Settings apply across the tab group, including new tabs.
  The command palette, the in-window update status and toasts stay above the border.
- Hidden in fullscreen and Quick Terminal; focused styling requires `NSApp.isActive`.
- Match Theme normalizes quoted names, separators and extensions, and says so when it falls back to manual colors.
- Differentiate Without Color dashes the unfocused border, and the palette's Window Border actions link to the system setting.
- Spark and Aura are optional effects on the focused outline, and they can be on together; an unfocused window draws the plain outline.
  `WindowBorderRenderingPolicy.effectPlan` owns the choice.
- The spark and its fading tail follow the stroke at the chosen weight.
  At the base rate, it travels at 340 points per second until a lap reaches the 3-second minimum or 12-second maximum.
- Spark Speed scales the base speed and both lap limits by `WindowBorderSparkSpeed.multiplier`: Slowww is 0.1, Fffast is 2.5, and each step between them is the same factor (about 2.24), so Medium is 0.5.
  A 2040 point window takes 60 seconds a lap at Slowww and 12 at Medium.
  Each step changes the lap on a small pane and a large window alike, and the speed changes the timing only.
- The spark takes the outline's own color, lifted toward white on a dark backdrop and deepened toward black on a light one, where a pale spark reads as a gap in the outline.
  It switches to the other choice when its contrast with the stroke falls below `WindowBorderOverlay.minimumSparkContrastRatio`.
- The aura is a glow in the picked color around the stroke.
  It pulses between two opacities at the chosen speed, and the speed changes the timing only (`WindowBorderAuraPulse.halfPeriod`, `WindowBorderRenderingPolicy.auraModel`).
- Reduce Motion and Low Power Mode each hide the spark and hold the aura still, because the motion is decoration that would redraw the window all day; `WindowBorderRenderingPolicy.motionLimit` owns the choice and the Settings hints name the setting that is on.
- The effect layers never take a click: `WindowBorderEffectLayerView.hitTest` returns nil, and `WindowBorderRenderingPolicyTests` proves a click through an outline with both effects reaches the view below.
- Both effects are Core Animation layers in `WindowBorderEffectsView.swift`, so the render server animates them and the app does no per-frame work.
  Keep them out of SwiftUI timelines and animatable shapes, which would redraw on the main thread at display rate above a terminal.
- The aura stretches one small image between its corners during a resize.
  Spark measures the resized path once and keeps its place on the outline.
  A color change updates the spark and its glow while the current lap continues.

## Command Palette

`Cmd + Shift + P`: an empty query lists actions; a query searches the action catalog only, and every result is an action (`TerminalCommandPaletteResultSource`).
`TerminalCommandPaletteSearchEngine` ranks the action matches.
The field focuses on open; submit, Escape, an outside click or an app switch dismisses it, and in-window dismissal restores terminal focus.
Visible jump targets observe surface titles, working directories, and window titles, coalescing metadata bursts on the main run loop.
A five-second fallback catches missed topology changes; stopping removes observers and rejects queued work from earlier sessions.
Build executable catalog actions from the current view state.
The invalidation key tracks search descriptions, not execution callback or update-model identity, so it must not cache executable closures.
A key change re-syncs search from the current models, not from the `paletteActions` a closure captured, which can lag one update.

**Hosts.** The palette lists the user's other Macs on Tailscale and their sessions as `Hosts: ...` rows among the other actions, searchable by host name, `hosts`, `remote`, `ssh` and `tailscale`.
Without Hosts intent the palette shows one row, `Hosts: Show Sessions on Your Other Macs`, which reopens the palette on the query `hosts`; nothing is discovered until the query has Hosts intent ([01-architecture.md](01-architecture.md) → Hosts store), and the rows then fill in as answers arrive.
A query without Hosts intent, such as a Mac's name, still finds the rows of the last discovery in this run of the app, without contacting anything.
`RemoteHostsPaletteRows` owns the copy and `RemoteHostsPaletteRowsTests` pins it.
- A session row reads `Hosts: <directory> on <Mac>`, with `Detached`, `Attached elsewhere`, `Open in YEN` or `Unavailable` and the start time below.
  Selecting it attaches in a new tab, or focuses the pane already attached to it.
- A state row names the problem and the next step: Tailscale not installed, not running, turned off, signed out or starting; no other Macs, which includes a tailnet whose other nodes are all Tailscale nodes that other apps embed ([01-architecture.md](01-architecture.md) → Remote attach lists which peers count); a Mac offline or unreachable; a host key not trusted yet; a Mac that asks for a password; a Mac whose Tailscale SSH asks for a browser approval (`Approve <Mac> in Tailscale`); a changed host key; YEN missing or too old there; no sessions there; or a listing that failed.
  A Mac whose listing fails before it lists any session, such as one whose YEN has no zmx, shows the failed-listing row, not `No Sessions`.
- Selecting a state row checks again.
  `Trust the Host Key of <Mac>` types `ssh <target>`, `Set Up Key Sign-In for <Mac>` types `ssh-copy-id <target>`, `Approve <Mac> in Tailscale` types `ssh <target>`, whose output carries the approval link, and a failed listing types `yen sessions list --host <target>` at the prompt, without running either, and only into a local pane.
- A running tailnet adds `Hosts: Refresh Remote Sessions`; a host key change offers no one-click fix.
- One order, shared with the tab sidebar's Hosts section: every Mac's sessions (newest first, a session with no start time last, the session id breaking ties), then Macs with something to do (trust the host key, set up key sign-in, approve in Tailscale, update or install YEN, no sessions yet, a failed listing, a changed host key), then Macs that are offline or cannot be reached, then Refresh.
  Macs keep Tailscale's name order within each group.
- The palette keeps that order among Hosts rows with equal scores: a Hosts row breaks a score tie with its position (`RemoteHostsPaletteRows.orderKey`) in place of its title, and the key starts with the same `Hosts: ` prefix, so no other row's rank changes.
- Two sessions of one Mac that would read the same (same directory, state and start minute) end their subtitles with the first eight characters of their session ids, for example `Detached · started 35 minutes ago · 77F56127`; rows that already differ stay as they are.
  The sidebar truncates a Hosts subtitle in the middle, so the id stays visible in a narrow rail.

**Session state in tabs.** A tab's session state comes from its panes (`TabSessionState`): **remote** when any pane is attached to another Mac, **live** when every pane runs in a persistent session and so keeps running when YEN quits, and nothing otherwise, including a tab that mixes live and ordinary panes.
**Detached**, a session no pane shows, belongs to the Hosts session rows, never to a tab.
- The sidebar row shows the state as an icon before the shortcut; the horizontal tab shows only its title and pane count.
  The icons are `network` for remote (the SSH pane icon) and `rectangle.stack` for live (the Persistent Sessions icon), in the secondary color, so the shape alone carries the state under Differentiate Without Color.
- The tooltip and accessibility label read `Remote session on <Mac>` (`Remote sessions on <Mac> and <Mac>` for several) or `Live session: keeps running when YEN quits`; the sidebar row appends it to its accessibility label.
- While a remote pane's client waits to reconnect, the marker turns to `network.slash` and reads `Reconnecting to <Mac>` (`Reconnecting to <Mac> and <Mac>` when several panes of the tab wait), in the sidebar row, until the client reattaches or ends; a tab with any reconnecting pane shows only that state and names only the Macs it waits for.
  The sidebar does not also show the mark as a paused task.
  Nothing animates.
  The signal is the CLI's progress report ([01-architecture.md](01-architecture.md) → Reconnecting mark).

**Closing a remote pane.** Closing a remote pane, its tab, its window, or other tabs around it never asks, because only the local client ends and the session keeps running on the other Mac; it then shows as detached in Hosts.
A local pane keeps the engine's confirmation, so a tab that also holds a local pane with a running process still asks.
Patch `remote-pane-close-confirm` routes the surface's `needsConfirmQuit`, and `remote-pane-close-confirm-pane` the pane close, through `RemotePanes.closeNeedsConfirmation`.
Closing a local live pane still warns, because closing a pane ends its session.

**Remote pane labels.** A remote pane always shows its host.
The tab and window title lead with it (`<Mac> · <title>`, or the host alone while the remote shell sets no title) whenever the title comes from a remote pane, which is the last focused pane while no pane has focus.
A typed tab title is labeled by the focused pane, else the pane the title last came from.
Patch `remote-pane-tab-title` routes both through `RemotePanes.tabTitle`, so the tab bar and the tab sidebar carry it.
The label is added, never substituted, except for an empty title or the engine's `YEN` placeholder, which show the host alone.
The bell mark stays outermost (`🔔 <Mac> · <title>`), because the engine's unchanged `computeTitle` adds it to the labeled title, so a ringing remote tab reads like any ringing tab.
The split header shows the SSH activity icon and the host in place of the local working directory, and skips worktree naming; a `Focus:` row leads with the host like the tab and shows no local directory.
