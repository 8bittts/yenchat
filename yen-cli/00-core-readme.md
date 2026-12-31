# yen-cli

Source of the `yen` command bundled at `YEN.app/Contents/Resources/bin/yen`.
The user-facing command contract is `_docs/12-commands.md`; this file covers layout and development.

## Layout

```
bin/yen                 # Entry point: help, routing, suggestions
commands/core/          # One script per subcommand
  config pane reload sessions usage
lib/common.sh           # Colors, formatting, app lookups
lib/editor-handoff.sh   # Editor argument planner for the file browser's edit key
lib/macos-version.sh    # Minimum macOS for the build scripts; not bundled
lib/                    # Command bootstrap (init.sh) and the session helpers
```

`bin/yen` handles built-ins, aliases and the file browser launcher before looking up a core command.
The CLI hands every `yen +action` to the app executable (`run_app_action` in `bin/yen`), and the engine's shell scripts call `+ssh` and `+ssh-cache` that way.

The build copies `commands/` and `lib/`, without `lib/macos-version.sh`, into `YEN.app/Contents/Resources/`.
The CLI reads its version from the bundled `yen/version.json`, or `public/stable/version.json` in development; it needs no version sync.

## Examples

```bash
yen pane cwd --hook
yen sessions list
yen usage --json
```

## Development

```bash
export PATH="$HOME/Documents/yenchat/yen-cli/bin:$PATH"
yen help
```

## Adding Commands

Add an executable script under `commands/core/` that sources `${YEN_LIB}/init.sh`, answers `--help` without doing anything else, then follow the registration checklist in `_docs/12-commands.md` → Adding New Commands.
