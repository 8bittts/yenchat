# YEN Slash Commands

| Command | Source | Purpose |
|---------|--------|---------|
| `/update-yen` | `.agents/skills/update-yen/` | Update every vendored dependency, then build, sign, notarize and ship the desktop app |
| `/docs` | `.claude/commands/docs.md` → global `docs` skill | Documentation audit; YEN scope lives in `_docs/00-docs-map.md` |

`/update-yen` is a global command (`~/.claude/commands/update-yen.md`) that points at the repo skill so it runs from any directory; Codex reaches the same skill through the `~/.codex/skills/update-yen` symlink.
The retired `/yen-vendor` is its vendor phase and has no command, link or backup left.
`/update-yen` deliberately has no `~/.claude/skills/` link, which would list it twice in this repo's picker.
Shared global commands (`/ship-it`, `/check`, `/fix`, `/vercel`, ...) and their backups are owned by the operator's global configuration in `8leeai/_global/`; `/vercel` audits and never deploys.

To reset YEN app data, run `yen-terminal/customizations/clear-app-cache.sh` (`--fresh` for a first-launch state); its header lists every category it clears and how `config.yen` is backed up.

## Hooks

`.claude/settings.json` wires the guards in `.claude/hooks/` as `PreToolUse` hooks, and `tests/702-agent-hooks.test.ts` proves what each one denies and allows.
The two below match the text of a Bash command, not what it does, so a command that only quotes the text can still be denied.
Write such text with a file tool.

- `block-rm.sh` denies an `rm` that is both recursive and forced, in any spelling, unless every path it names is a build cache (`DerivedData`, `zig-cache`, `zig-out`, `.yen-zig-global-cache`, `node_modules/.cache`, `.next`) or lies in `/tmp`, `/var/tmp` or `/var/folders`.
  Use `trash` for any other folder.
  A variable counts by the value the same command gave it, and one with no known value is denied.
  Quoted text and heredoc bodies pass unless a shell runs them, and it does not read the contents of a script file.
- `guard-codesign-deep.sh` denies signing with the deep flag; a verification may use it.

GitHub refuses a forced push to `main` through the `protect-main` ruleset, so no hook repeats that.

`guard-upstream-names.sh` guards the release text only (`public/stable/`, `lib/release-notes/release-notes-copy.ts`), because the homepage, the terms and `llms.txt` credit Ghostty by name.
`notify-complete.sh` runs after a Bash command that finished (`PostToolUse`) or failed (`PostToolUseFailure`).
