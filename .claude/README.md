# YEN Slash Commands

| Command | Source | Purpose |
|---------|--------|---------|
| `/update-yen` | `.agents/skills/update-yen/` | Update every vendored dependency, then build, sign, notarize and ship the desktop app |
| `/docs` | `.claude/commands/docs.md` → global `docs` skill | Documentation audit; YEN scope lives in `_docs/00-docs-map.md` |

`/update-yen` is a global command (`~/.claude/commands/update-yen.md`) that points at the repo skill so it runs from any directory; Codex reaches the same skill through the `~/.codex/skills/update-yen` symlink.
The retired `/yen-vendor` is its vendor phase and has no command, link or backup left.
`/update-yen` deliberately has no `~/.claude/skills/` link, which would list them twice in this repo's picker.
Shared global commands (`/ship-it`, `/check`, `/fix`, `/vercel`, ...) and their backups are owned by the operator's global configuration in `8leeai/_global/`; `/vercel` audits and never deploys.

To reset YEN app data, run `yen-terminal/customizations/clear-app-cache.sh` (`--fresh` for a first-launch state); its header lists every category it clears and how `config.yen` is backed up.

## Hooks

`.claude/settings.json` wires the guards in `.claude/hooks/` as `PreToolUse` hooks.
The three below match the text of a Bash command, not what it does, so a harmless command can be denied.

- `block-rm.sh` denies a command that holds `rm -rf`, also inside a heredoc or a quoted string, unless the same line names a build cache: `DerivedData`, `zig-cache`, `zig-out`, `.yen-zig-global-cache`, `node_modules/.cache`, `.next`, `/tmp/` or `/var/folders/`.
  Use `trash` for any other folder, and write prose that quotes the command with a file tool.
- `guard-force-push.sh` denies a command where ` -f` or ` --force` follows `git push` on the same line, so a later `cut -f1` there is refused; run `git push` in a command of its own.
- `guard-cwd-drift.sh` denies a command with a line that starts with `bash scripts/`; call a repo script by its absolute path.
