# Commands Reference

Every surface a user invokes: the `yen` CLI, shell integration, keyboard shortcuts, palette actions, automation (`+action`, Shortcuts, AppleScript), and the retired commands.

Feature behavior behind a command lives in its owner doc.

## Sources of truth

- `yen-cli/bin/yen` (`route_command()`, `show_usage()`, `suggest_command()`) and `yen-cli/commands/core/help`
- Default keybinds: `yen-terminal/ghostty/src/config/Config.zig`, exported by `yen +list-keybinds --default --plain`
- Settings catalog: `yen-terminal/overlays/macos/Sources/Features/Settings/KeybindRegistry.swift`
- Palette catalog: `TerminalCommandPaletteCatalog.swift`
- `+action` tiers: `src/cli/yen.zig` (patched by `yen-terminal/prepare-engine.sh`)

**Sync rule.** A command or default shortcut change updates this file, `KeybindRegistry`, `app/docs/docs-client.tsx` and `public/llms.txt` in the same change when the row is public.

## Terminal Commands

Run as `yen <command>`; in YEN shells `browse` also works bare.

| Command | Description | Public |
|---------|-------------|--------|
| `help` (`commands`) | Command listing and usage | Yes |
| `version` | Version (`yen version`, `yen --version`) | Yes |
| `init` | Print shell integration for `zsh` or `bash` | Yes |
| `web` | Native browser: `open [--window\|--split\|--target window\|--target split] [url]`, `back`, `forward`, `reload`, `close`, `status`; contract in `_docs/15-browser.md` | Yes |
| `pane` | `cwd <directory>`, `cwd --hook`, `cwd --clear`, `--dry-run`: report an agent's working directory for the pane (`_docs/13-desktop-features.md` → Agent worktrees) | Yes |
| `usage` | Today's agent tokens per tool, current plan limits and top folders from the token menu's report; `--json` prints the report and `--here` the current folder's tokens. Needs Show Token Usage (`_docs/13-desktop-features.md` → Optional menu and desktop features) | Yes |
| `sessions` | List persistent pane sessions and report a backend listing error alongside any available results; listing, `attach <id>` and `kill <id>` use the zmx build that created the session. `list --porcelain` prints the versioned machine format, and `list --host <host>` and `attach --host <host> <id>` reach another Mac over ssh with distinct exit codes (`_docs/01-architecture.md` → Persistent sessions, Remote attach) | Yes |
| `browse` (`files`, `fm`) | File browser without cd-on-quit; works without shell integration | Yes |
| `y` | File browser with cd-on-quit; only in YEN-launched shells | Yes |
| `btop` (`monitor`, `resources`) | System monitor | Yes |
| `fastfetch` (`fetch`, `fast`) | System info | Yes |
| `bios` | System info with the YEN BIOS-style logo | Yes |
| `yengit` (`lazygit`, `gitlazy`, `gityen`) | Git TUI | Yes |
| `config` (`settings`, `prefs`, `preferences`), `config reset` | Show the config location; reset the config file, not UserDefaults | Yes |
| `reload` | Reload terminal configuration | Yes |
| `update` | Check signed release metadata | Yes |

Write aliases as `primary (alias1, alias2)` in every help table and list.

YEN shells define two functions, `y` and `browse`, and no other name, so every other command is the user's own.
`yen ide` and `yen agents`, with any arguments, print `<name>: retired YEN command; use the dedicated app or current workflow instead` on standard error and exit 127; they print nothing on standard output and start no other process (`tests/340-retired-cli-commands.test.ts`).
YEN and its CLI never read, write, move or delete `~/.config/yen/ide` or `~/.config/yen/agents`.

`yengit` uses bundled `lazygit`; `yengit review` prints plain unified diffs through `less` on a terminal.
Dev mode uses `customizations/vendor/lazygit`; a system copy is used only with `YEN_ALLOW_SYSTEM_BIN_FALLBACK=1`.
`yengit` (through `lazygit`) and `yengit review` need the system `git`, which is not bundled; on a Mac without the Command Line Tools, macOS offers to install them on first use.

`yen update` verifies `version.json` against `version.sig` with an OpenSSL 3 binary that supports raw Ed25519 (Homebrew, MacPorts, or `YEN_UPDATE_OPENSSL_BIN`); Sparkle still installs.
`yen +edit-config` opens `~/Library/Application Support/com.yenchat.yen/config.yen`, and a Debug or verify copy opens the same file under its own bundle identifier; what lives there versus `UserDefaults` is in `_docs/13-desktop-features.md` → Settings.
`yen config reset` deletes the `config.yen` in its own bundle's identifier folder and never a file that an inherited `YEN_CONFIG_PATH` names.

## Shell Integration

YEN-launched shells get the engine's integration automatically (`shell-integration = detect`); zsh and bash also get YEN's `y` and `browse` functions.
macOS's own `/bin/bash` 3.2 gets no automatic integration; source `$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash` from `.bashrc` there.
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
- The prompt keeps the `cursor-style` value: YEN's default for the `cursor` feature is off, as Settings writes it.
  `shell-integration-features = cursor` turns on the engine's bar at the prompt.
- `YEN_VERSION` and `TERM_PROGRAM_VERSION` carry the release name (`2.000`), which the addendum derives from the engine's semantic version (`2.0.0`).
- The integration starts no program at shell start or on `cd` and prints nothing.
  The engine's bash script forks one subshell for each typed command to read the history; it runs no program.
- With `ssh-env` or `ssh-terminfo` in `shell-integration-features`, the engine's `ssh` function calls `yen +ssh`, and the CLI hands `+ssh` and `+ssh-cache` to the app executable with their arguments unchanged.
- A wrapper missing inside YEN is bundled-integration drift: fix the build, never dotfiles.

## Keyboard Shortcuts

Fixed shortcuts are locked in Settings: `Cmd + ,`, `Option + Space`, `Cmd + Shift + O`, `Cmd + Shift + S`, `Cmd + Shift + B`, `Cmd + Shift + J`, `Cmd + Option + 1-0`.
Every other default is rebindable; Settings mechanics are in `_docs/13-desktop-features.md` → Keyboard Shortcut Settings.
Before adding a default shortcut, check `KeybindRegistry.defaults`, the fixed handlers in `AppDelegate.swift`, `yen +list-keybinds --default --plain` and this list; reusing one requires migrating the old action, Settings, palette symbols and public docs in the same change.

| Shortcut | Action | Public |
|----------|--------|--------|
| `Cmd + Shift + P` | Command palette | Yes |
| `Cmd + ,` | Toggle Settings (fixed) | Yes |
| `Option + Space` (hold) | Dictation, exact modifier (fixed) | Yes |
| `Cmd + Shift + O` | File browser (fixed) | Yes |
| `Cmd + Shift + S` | Screenshot to file and clipboard (fixed) | Yes |
| `Cmd + Shift + B` | Tab sidebar (fixed) | Yes |
| `Cmd + Shift + J` | Scratchpad (fixed) | Yes |
| `Cmd + Option + 1` … `0` | Layouts: Single Pane, Three Columns, Right Stack, Bottom Stack, Quad, Eastward 1-3, Eastward 2-1, Eastward 2-3, Center Stage, Three Column Bottom (fixed) | Yes |
| `` Ctrl + ` `` | Quick Terminal | Yes |
| `Cmd + Shift + U`, `Cmd + Ctrl + Shift + U`, `Cmd + Option + Shift + U` | Write the visible screen to a temp file, then paste, copy or open its path | Yes |
| `Cmd + T`, `Cmd + N`, `Cmd + W` | New tab, new window, close | Yes |
| `Cmd + D`, `Cmd + Shift + D` | Split right, split down | Yes |
| `Cmd + F` | Find in terminal output | Yes |
| `Cmd + Option + Arrow`, `Cmd + Shift + Enter` | Focus a split; toggle split zoom | Yes |
| Hold an arrow, then `Cmd + D` | Split in that direction | Yes |
| `Cmd + C`, `Cmd + V` | Copy; paste (images arrive as temp-file paths) | Yes |
| `Cmd + +`, `Cmd + -` | Font size | Yes |
| `Cmd + Enter` | Fullscreen | Yes |

Inside panels:

- Tab sidebar: click switches; context menu Change Title, color swatch, pin (transient or docked), gear (Settings > General), `Esc` dismisses the transient panel unless a title field has focus.
  Rows show `Cmd + 1-9` labels when macOS ordering makes them addressable.
- Scratchpad: `Cmd + C`, `Cmd + V`, and highlight-to-copy.
- File browser keys are in `_docs/14-file-browser.md`.

## Command Palette Actions

| Action | Notes | Public |
|--------|-------|--------|
| Browser | Native browser window; also found by native web, web preview, localhost, loopback and dev-server queries | Yes |
| Browser Split | Browser beside the active terminal; found by split and terminal-browser queries | Yes |

A non-empty query lists the matching actions; the palette searches only its action catalog (`_docs/13-desktop-features.md` → Command Palette).

## Automation

**`+action` tiers.**
Public (shown in `yen +help`): `--version`, `+help`, `+list-fonts`, `+list-keybinds`, `+list-themes`, `+list-colors`, `+list-actions`, `+edit-config`, `+explain-config`, `+validate-config`, `+show-face`, `+ssh`, `+ssh-cache`, `+new-window`, `+toggle-quick-terminal`.
Support-only, hidden and runnable with `YEN_CLI_SUPPORT_ACTIONS=1`: `+show-config`, `+crash-report`.
Internal, blocked unless `YEN_CLI_INTERNAL_ACTIONS=1`: `+boo`.
`05-detect-failures.sh` verifies the tiers on the built binary.

**Shortcuts (`macos-shortcuts`).** `ask` prompts once per scope, `allow` skips prompts, `deny` refuses every intent.
Allow grants last 10 minutes for `control`, 5 for `input`, 3 for `read`.
`KeybindIntent` and `CommandPaletteIntent` accept only allowlisted `CommandEntity` values that persist canonical action identities (older family tokens still resolve); denials raise intent errors and are logged.
A request with no window foregrounds YEN and falls back to an app-modal prompt.
Source: `yen-terminal/overlays/macos/Sources/Features/App Intents/`.

**AppleScript (`macos-applescript`, default `true`).** File-configured only; there is no Settings toggle.
Supported surface, which is also the vendor compatibility boundary: `windows`, `tabs`, `terminals`, `new window`, `new tab`, `split`, `focus`, `close`, `input text`, `send key`, `send mouse *`, `surface configuration`.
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
2. Register it in `yen-cli/bin/yen`: `show_usage()`, `suggest_command()`, and `route_command()` only for a bin-only command with no `commands/core/` script (today only `browse`).
   Add it to `yen-cli/commands/core/help`.
3. Copy the new `suggest_command()` list into the `cli-builtins:` line of `scripts/lib/privileged-action-surface-baseline.txt`; `03-verify-components.sh` fails the release on drift, and `bun test` does not check it.
4. Add a palette descriptor in `TerminalCommandPaletteCatalog.swift` with an SF Symbol, shortcut symbols and search tags; appearance features get quick actions.
5. Add the row here with Public set to No.
6. To publish, add it to the relevant guide in `app/docs/docs-client.tsx` and to `public/llms.txt`, then set Public to Yes.

A binary that is not registered in the CLI is invisible: `yen help` is how users find commands.
Helpers that are not user-facing, such as `zmx`, need only the inventory and gate entries in `_docs/04-security.md`.
