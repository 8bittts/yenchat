# Throwaway pane on libghostty-vt

This Swift package is evidence for the rebuild plan (`_docs/16-rebuild.md` → Throwaway pane), not product code.
Nothing in the app imports it.

It links the released `libghostty-vt` XCFramework pinned in `rebuild/reference.json`, starts `/bin/zsh -f` on a pseudo-terminal it owns, and runs one fixed headless script.
The script types commands through the key encoder, answers every effect the library raises, prints 10,000 lines, scrolls, resizes, selects and searches.
It writes three PNG frames drawn with CoreGraphics and CoreText and a JSON report, and exits non-zero when an expectation fails.
It shows no window.

## Rebuild and run

```bash
bun scripts/rebuild/91-pane-run.ts --work <scratch dir>
bun scripts/rebuild/92-pane-capabilities.ts
bun scripts/rebuild/90-pane-record.ts
```

`91-pane-run.ts` downloads the pinned XCFramework and checks its digest, copies this package into the scratch folder, links the framework as `GhosttyVt.xcframework`, and builds a clean arm64 release.
It runs the script with an empty environment, a scratch `HOME` and `ZDOTDIR`, and no history file, then copies the report and frames into `evidence/` with its provisional measurements in `evidence/run.json`.
`92-pane-capabilities.ts` writes `rebuild/rows/pane-capabilities.jsonl`, and `90-pane-record.ts` writes `rebuild/pane.json` from the committed source and evidence.

## Sources

| File | What it owns |
|------|--------------|
| `Sources/PanePTY/` | `forkpty`, `execve` and `TIOCSWINSZ`, in C so the child only execs after the fork |
| `Sources/Pane/Pane.swift` | the terminal handle, the PTY read loop, resize and viewport scrolling |
| `Sources/Pane/Effects.swift` | the 19 effect callbacks |
| `Sources/Pane/Renderer.swift` | render-state iteration and per-cell CoreGraphics drawing |
| `Sources/Pane/Input.swift` | key, mouse and focus encoding |
| `Sources/Pane/Queries.swift` | selection, search, formatter read-out and build info |
| `Sources/Pane/Headless.swift`, `Script.swift`, `main.swift` | the fixed script and its report |
