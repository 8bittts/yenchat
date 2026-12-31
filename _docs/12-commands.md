# Commands Reference

Every surface a user invokes: the `yen` CLI, shell integration, keyboard shortcuts, palette actions, and automation (`+action`, Shortcuts, AppleScript).

Feature behavior behind a command lives in its owner doc.

## Sources of truth

- `yen-cli/bin/yen` (`main()`, `show_usage()`, `suggest_command()`)
- Default keybinds: `yen-terminal/ghostty/src/config/Config.zig`, exported by `yen +list-keybinds --default --plain`
- Settings catalog: `yen-terminal/overlays/macos/Sources/Features/Settings/KeybindRegistry.swift`
- Palette catalog: `TerminalCommandPaletteCatalog.swift`
- `yen-vt/Sources/YenVT/CLIAction.swift` for action tiers with direct panes and `src/cli/yen.zig` with the engine

**Sync rule.** A command or default shortcut change updates this file, `KeybindRegistry`, `app/docs/docs-client.tsx` and `public/llms.txt` in the same change when the row is public.

## Terminal Commands

Run as `yen <command>`; in YEN shells `browse` also works bare.

| Command | Description | Public |
|---------|-------------|--------|
| `help` (`commands`) | Command listing and usage | Yes |
| `version` | Version (`yen version`, `yen --version`) | Yes |
| `init` | Print shell integration for `zsh`, `bash` or `fish` | Yes |
| `pane` | `cwd <directory>`, `cwd --hook`, `cwd --clear`, `--dry-run`: report an agent's working directory for the pane (`_docs/13-desktop-features.md` → Agent worktrees) | Yes |
| `usage` | Today's agent tokens per tool, current plan limits and top folders from the token menu's report; `--json` prints the report and `--here` the token total for the current folder and its subfolders. Needs Show Token Usage (`_docs/13-desktop-features.md` → Optional menu and desktop features) | Yes |
| `sessions` | List persistent pane sessions and report a backend listing error alongside any available results; listing, `attach <id>` and `kill <id>` use the zmx build that created the session. `list --porcelain` prints the versioned machine format, and `list --host <host>` and `attach --host <host> <id>` reach another Mac over ssh with distinct exit codes (`_docs/01-architecture.md` → Persistent sessions, Remote attach) | Yes |
| `browse` | File browser without cd-on-quit; works without shell integration | Yes |
| `y` | File browser with cd-on-quit; only in YEN-launched shells | Yes |
| `config` (`settings`, `prefs`, `preferences`), `config reset` | Show the config location; reset the config file, not UserDefaults | Yes |
| `reload` | Reload terminal configuration | Yes |

Write aliases as `primary (alias1, alias2)` in every help table and list.

YEN shells define two functions, `y` and `browse`, and no other name, so every other command is the user's own.
Any other name is an unknown command: `yen <name>` prints `Unknown command: <name>`, points to `yen help` and exits 1 (`tests/536-cli-help-and-names.test.ts`).
The CLI runs from the bundle that holds it: it follows a link to itself and ignores another copy's `YEN_LIB`, and `yen init` and `yen config reset` name and reload that same bundle (`tests/535-cli-own-bundle.test.ts`, `tests/258-cli-command-contracts.test.ts`).
The CLI has no update command; updates live in Settings > General ([13-desktop-features.md](13-desktop-features.md#updates)).

`yen +edit-config` prefers `$VISUAL` and falls back to `$EDITOR`.
It opens `~/Library/Application Support/com.yenchat.yen/config.yen`.
A Debug or verify copy uses its own bundle identifier for the directory.
See [Settings](13-desktop-features.md#settings) for the distinction between the file and `UserDefaults`.
`yen config reset` deletes the `config.yen` in its own bundle's identifier folder and never a file that an inherited `YEN_CONFIG_PATH` names.

## Shell Integration

YEN detects supported shells by default (`shell-integration = detect`).
For Elvish, detection adds the module to the search path.
Run `use yen-integration` in an Elvish pane or add it to `$XDG_CONFIG_HOME/elvish/rc.elv` for YEN sessions.
Integrated zsh and Bash shells also get YEN's `y` and `browse` functions.
macOS's own `/bin/bash` 3.2 gets no automatic integration; source `$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash` from `~/.bash_profile` there, because YEN starts a login shell and a login bash does not read `.bashrc`.
`yen init zsh` and `yen init bash` print code for external shells; they do not install or evaluate it.
Review the output and add it to the matching startup file; neither init output defines `y`.

| Behavior | YEN shells | `yen init` |
|----------|-----------|------------|
| `browse` | Yes | Yes |
| `PATH` to bundled tools (`YEN_BIN_DIR` → `Resources/bin`) | Yes | Yes |
| `y` with cd-on-quit, `Cmd + Shift + O` | Yes | No; use `browse` |
| OSC 133 prompts, pwd, title; opt-in sudo, ssh and cursor hooks | Yes | No |

- The bundle ships the engine's zsh and bash scripts unchanged except for the brand, and one YEN addendum per shell (`yen-terminal/customizations/shell-integration/`).
  The engine's loader opens the addendum, which defines `y` and `browse`, sets `YEN_VERSION` and loads the engine's script; change YEN behavior only in the addendum ([01-architecture.md](01-architecture.md#shell-integration)).
- The addendum loads before the user's `.zshrc` or `.bashrc`, so a user's own `y`, `browse`, alias or option wins, and `y` never calls a user's `rm` or `mktemp` function.
- Programs resolve from `YEN_BIN_DIR`, then from the `bin` folder beside `YEN_RESOURCES_DIR`; with neither, `y` and `browse` return 127.
- The prompt keeps the `cursor-style` value, because YEN's default for the `cursor` feature is off.
  `shell-integration-features = cursor` turns on the engine's bar at the prompt.
- `YEN_VERSION` and `TERM_PROGRAM_VERSION` carry the release name (`2.000`), which the addendum derives from the engine's semantic version (`2.0.0`).
- YEN's part of the integration starts no program at shell start or on `cd` and prints nothing; the engine's own bash file runs `dirname` once at start under macOS's bash.
  The engine's bash script forks one or two subshells for each typed command to read the history; it runs no program.
- With `ssh-env` or `ssh-terminfo` in `shell-integration-features`, the engine's `ssh` function calls `yen +ssh`, and the CLI hands it to the app executable with its arguments unchanged, as it does every `+action`.
- A wrapper missing inside YEN is bundled-integration drift: fix the build, never dotfiles.

## Keyboard Shortcuts

Fixed shortcuts are locked in Settings: `Cmd + ,`, `Option + Space`, `Cmd + Shift + O`, `Cmd + Shift + B`, `Cmd + Shift + J`, `Cmd + Option + 1-0`.
`Option + Space` is fixed only while Dictation is on; with Dictation off it is free for another action.
Every other default is rebindable; Settings mechanics are in `_docs/13-desktop-features.md` → Keyboard Shortcut Settings.
Before adding a default shortcut, check `KeybindRegistry.defaults`, the fixed handlers in `AppDelegate.swift`, `yen +list-keybinds --default --plain` and this list; reusing one requires migrating the old action, Settings, palette symbols and public docs in the same change.

| Shortcut | Action | Public |
|----------|--------|--------|
| `Cmd + Shift + P` | Command palette | Yes |
| `Cmd + ,` | Toggle Settings (fixed) | Yes |
| `Option + Space` (hold) | Dictation, exact modifier (fixed while Dictation is on; off by default) | Yes |
| `Cmd + Shift + O` | File browser (fixed) | Yes |
| `Cmd + Shift + B` | Tab sidebar (fixed) | Yes |
| `Cmd + Shift + J` | Scratchpad (fixed) | Yes |
| `Cmd + Option + 1` … `0` | Layouts: Single Pane, Three Columns, Right Stack, Bottom Stack, Quad, Eastward 1-3, Eastward 2-1, Eastward 2-3, Center Stage, Three Column Bottom (fixed) | Yes |
| `` Ctrl + ` `` | Quick Terminal while YEN is active; Settings > Shortcuts can make it work from any app | Yes |
| `Cmd + Shift + U`, `Cmd + Ctrl + Shift + U`, `Cmd + Option + Shift + U` | Write the screen and its scrollback to a temp file, then paste, copy or open its path | Yes |
| `Cmd + T`, `Cmd + N`, `Cmd + W` | New tab, new window, close | Yes |
| `Cmd + D`, `Cmd + Shift + D` | Split right, split down | Yes |
| `Cmd + F` | Find in terminal output | Yes |
| `Cmd + Option + Arrow`, `Cmd + Shift + Enter` | Focus a pane; zoom the pane | Yes |
| Hold an arrow, then `Cmd + D` | Split in that direction | Yes |
| `Cmd + C`, `Cmd + V` | Copy; paste (images arrive as temp-file paths) | Yes |
| `Cmd + +`, `Cmd + -` | Font size | Yes |
| `Cmd + Enter` | Fullscreen | Yes |

Inside panels:

- Tab sidebar: click switches; context menu Rename Tab…, color swatch, pin (Floating or Docked), gear (Settings > General), `Esc` dismisses the transient panel unless a title field has focus.
  Rows show `Cmd + 1-9` labels when macOS ordering makes them addressable.
- Scratchpad: `Cmd + C`, `Cmd + V`, and highlight-to-copy.
- File browser keys are in `_docs/14-file-browser.md`.

## Command Palette Actions

`TerminalCommandPaletteCatalog.swift` is the list of YEN's own actions: Settings and each of its panes, Persistent Sessions, Token Usage, the file browser, title and rename actions, the tab sidebar, the Scratchpad, layouts, window border actions, `Focus:` rows for open panes, the update action that fits the current state, and the Hosts rows.
The update action comes first, and the engine's entries and YEN's are sorted together by title.
A non-empty query lists the matching actions; the palette searches only its action catalog (`_docs/13-desktop-features.md` → Command Palette).

## Automation

**`+action` tiers.**
The `yen` CLI hands every `+` name of lowercase letters and hyphens to the app executable, and the executable applies these tiers and refuses an unknown name (`tests/437-cli-ssh-action-forwarding.test.ts`).
Public (shown in `yen +help`): `--version`, `+help`, `+list-fonts`, `+list-keybinds`, `+list-themes`, `+list-colors`, `+list-actions`, `+edit-config`, `+explain-config`, `+validate-config`, `+show-face`, `+ssh`, `+ssh-cache`, `+new-window`, `+new-tab`, `+toggle-quick-terminal`.
On macOS the engine refuses the last 3 with "not supported on this platform"; use AppleScript or a shortcut there.
Support-only, hidden and runnable with `YEN_CLI_SUPPORT_ACTIONS=1`: `+show-config`, `+crash-report`.
Internal, blocked unless `YEN_CLI_INTERNAL_ACTIONS=1`: `+boo`.
`05-detect-failures.sh` verifies the tiers on the built binary.

**Shortcuts (`macos-shortcuts`).** `ask` prompts once per scope, `allow` skips prompts, `deny` refuses every intent.
Allow grants last 10 minutes for `control`, 5 for `input`, 3 for `read`.
The queries behind the Find action and the terminal picker never prompt; [04-security.md](04-security.md) → AppleScript Vendor Posture lists what each value gives them.
`KeybindIntent` and `CommandPaletteIntent` accept only allowlisted `CommandEntity` values that persist canonical action identities; denials raise intent errors and are logged.
An action asks for the permission that names what it does: `read` when it copies terminal text to the clipboard or a file, `input` when it pastes or types, `control` otherwise.
New Terminal asks for `input` when its Command or its environment is filled in, and for `control` when both are empty.
The question is a sheet on a visible window that can take the keyboard; with no such window, YEN comes to the front and asks in an app-modal prompt.
Source: `yen-terminal/overlays/macos/Sources/Features/App Intents/`.

**AppleScript (`macos-applescript`, default `true`).** File-configured only; there is no Settings toggle.
Supported surface, which is also the vendor compatibility boundary: `windows`, `tabs`, `terminals`, `new window`, `new tab`, `split`, `focus`, `close`, `activate window`, `select tab`, `close tab`, `close window`, `input text`, `send key`, `send mouse *`, `surface configuration`.
Any process allowed to send Apple Events to YEN can use all of it, including input injection; `macos-applescript = false` disables it.
`perform action` accepts only the App Intents allowlist and fails closed otherwise; layout presets, scratchpad and tab sidebar are not exposed, so recipes compose windows, tabs, splits and `surface configuration` instead of cloning `LayoutTemplate`.
YEN ships no first-party wrappers.
`send key` translates each key once through the current keyboard layout, and a dead key does not compose with the next key.
Target the app by absolute bundle path; `new window` and `new tab` need raw event forms because the parser rejects the natural ones:

```applescript
set appPath to "/absolute/path/to/YEN.app"
tell application appPath
	set windowRef to «event GhstNWin» given «class GNwS»:{initial working directory:"/path/to/project"}
	set tabRef to «event GhstNTab» given «class GNtW»:windowRef, «class GNtS»:{initial input:"bun test" & linefeed}
	split terminal 1 of tabRef direction right with configuration {initial input:"bun run dev" & linefeed}
end tell
```

## Adding New Commands

1. Implement the command.
2. Register it in `yen-cli/bin/yen`: `show_usage()`, `suggest_command()`, and a case in `main()` only for a bin-only command with no `commands/core/` script (today only `browse`).
   The script answers `--help` with its usage and does nothing else, because `yen help <name>` runs it.
3. Copy the new `suggest_command()` list into the `cli-builtins:` line of `scripts/lib/privileged-action-surface-baseline.txt`; `03-verify-components.sh` and `tests/437-cli-ssh-action-forwarding.test.ts` fail on drift.
4. Add a palette descriptor in `TerminalCommandPaletteCatalog.swift` with an SF Symbol, shortcut symbols and search tags; appearance features get quick actions.
5. Add the row here with Public set to No.
6. To publish, add it to the relevant guide in `app/docs/docs-client.tsx` and to `public/llms.txt`, then set Public to Yes.

A binary that is not registered in the CLI is invisible: `yen help` is how users find commands.
Helpers that are not user-facing, such as `zmx`, need only the inventory and gate entries in `_docs/04-security.md`.
