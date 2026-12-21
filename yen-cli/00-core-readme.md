# yen-cli

Source of the `yen` command bundled at `YEN.app/Contents/Resources/bin/yen`.
The user-facing command contract is `_docs/12-commands.md`; this file covers layout and development.

## Layout

```
bin/yen                 # Entry point: help, routing, suggestions
commands/core/          # One script per subcommand
  config help pane reload sessions update usage web
  bios btop fastfetch yengit
                        # Bundled-tool launchers; fetch, lazygit and the other aliases route to them
lib/common.sh           # Colors, prompts, formatting
lib/editor-handoff.sh   # Editor argument planner for the file browser's edit key
lib/                    # Other sourced modules: shell init, sessions, Git review tools
```

Starting in YEN 2.000, `yen ide` and `yen agents` print one line on stderr that says the command is retired, print nothing on stdout, and exit 127.

The build copies `commands/` and `lib/` into `YEN.app/Contents/Resources/`.
The CLI reads its version from the bundled `yen/version.json`, or `public/stable/version.json` in development; it needs no version sync.

## Examples

```bash
yen web open --split http://localhost:3000
yen pane cwd --hook
yen sessions list
yen usage --json
yen update
```

## Development

```bash
export PATH="$HOME/Documents/yenchat/yen-cli/bin:$PATH"
export YEN_LIB="$HOME/Documents/yenchat/yen-cli/lib"
yen help
```

## Adding Commands

Add an executable script under `commands/core/` that sources `${YEN_LIB}/common.sh`, then follow the registration checklist in `_docs/12-commands.md` → Adding New Commands.
