# File Browser (Yazi)

Owns YEN View: the vendored Yazi browser, its launch paths, bundled config and plugins, and Yazi update checks.

## Sources of truth

- `yen-terminal/customizations/bin/browse`, `yen-quicklook`, `yen-yazi-edit`, `yen-yazi-extract`
- `yen-terminal/customizations/yazi-config/` (`yazi.toml`, `init.lua`, `theme.toml`, `keymap.toml`, `flavors/`, `plugins/`)
- `y()` in `yen-terminal/customizations/shell-integration/{zsh,bash}/`
- `yen-terminal/customizations/vendor/yazi/` (gitignored `yazi`)
- `AppDelegate+FileBrowser.swift` and `TerminalSurfaceCommandLauncher.swift`

## Launch

| Entry | Behavior |
|-------|----------|
| `Cmd + Shift + O`, palette action | The launcher resolves the focused terminal surface, sends `Ctrl + C` as a command boundary, then `y` and Enter as key events (never `sendText`); with no terminal surface it fails closed |
| `y` | Shell function in YEN-launched bash and zsh shells only; runs bundled `browse --cwd-file` and `cd`s to the last directory on quit |
| `browse`, `yen browse` | Works anywhere, no cd-on-quit; sets the static `YAZI_CONFIG_HOME` and puts the bundle's `bin` first on `PATH` |

`y()` delegates to `browse` so every path resolves the same bundled helpers.
[12-commands.md](12-commands.md#shell-integration) says which shells get `y`, and what a missing `y` means.

## Configuration

Yazi is customized only through the bundled config directory, never by patching the binary.
`yazi.toml` sets `show_hidden`, `sort_by = "natural"` and `sort_dir_first`; the `YEN: <cwd>` title comes from an `ind-app-title` subscriber in `init.lua`, because Yazi removed the static `title_format` key.
Visuals are static: `theme.toml` with the bundled Catppuccin flavors; there is no runtime theme generator.
`bundle-yen-resources.sh` copies the config to `Resources/yazi-config/` and the wrappers to `Resources/bin/`, and fails if the binary, config or wrapper is missing; `05-detect-failures.sh` re-checks the bundle.

`Enter` opens a read-only view of text in the system `less` through the `view` opener in `yazi.toml`, and `O` is Yazi's open-with menu.
Keymap additions in `keymap.toml`: `e` edits through `yen-yazi-edit`, `Space` is Quick Look, `g r` reveals in Finder, `g o` opens in the default app, `Tab` selects.
Yazi defaults cover the rest: `h j k l` navigate, `/` finds in the current list, and `Y` or `X` clears the yank selection.
`s` searches names with `fd`, `S` searches contents with `rg`, `z` jumps with `fzf` and `Z` with `zoxide`.
Each works only when the user has that tool on `PATH`; YEN includes none of the 4 ([04-security.md](04-security.md) → Bundled Binary Inventory), and `s` and `S` say which tool to install.
File operations are copy, move, trash, permanent delete and rename; there is no file-operation undo contract.
`q` changes the shell directory only when launched through `y`.

`yen-yazi-edit` routes a single target through `yen-cli/lib/editor-handoff.sh`, which uses only Bash and tools in the base system, so the first `e` never opens the developer tools prompt.
It keeps quoted `$EDITOR` argv, resolves dash-prefixed names to absolute paths, falls back from `nvr` to `nvim` with no server, and fails when the target or launcher is missing.
For `micro` it adds `-ruler false -softwrap true -wordwrap true` so copy-on-select never captures gutter numbers; `tests/342-yazi-edit-handoff.test.ts`, `03-verify-components.sh` and `05-detect-failures.sh` fail if those flags drift.

## Plugins

| Plugin | Role | Bounds and failure behavior |
|--------|------|-----------------------------|
| `code-guard.yazi` | Wraps upstream `code` preview | Files over 1 MB or minified (judged on the first 64 KB) fall back to plain text cut to the pane width between characters, from the first 256 KB |
| `archive-native.yazi` | Archive listing through macOS `bsdtar` | Stops reading `bsdtar` at 5000 entries, sorts them so a folder stands right before its entries, omits `__MACOSX`, visible slice only; renders `(empty archive)` or an error widget |
| `search-guard.yazi` | The `s` and `S` search keys, through the user's own `fd` and `rg` | Asks for the query itself and emits `search_do`, because Yazi drops the query of a `search` that a plugin emits; without the tool it shows one notice and starts nothing |
| `video-native.yazi`, `pdf-native.yazi` | Thumbnails through `yen-vidthumb` and `yen-pdfthumb` | Preload-owned rendering, honors `image_delay` and preview bounds; past the last page the PDF helper names the page count; a helper failure never breaks the session |
| `svg-native.yazi` | SVG thumbnails through `yen-svgthumb`, which inflates `.svgz` itself (64 MB cap) | A failed render returns an `Err` from `preload`; any other value there leaves a failed task, and `q` then asks before it quits |

Extraction is not a plugin: Yazi runs an opener only as a shell command, so the `extract` opener runs the bundled `yen-yazi-extract`.
It extracts beside the archive with macOS `bsdtar` in a temporary folder, drops `__MACOSX`, never overwrites a name in use, and fails on an encrypted archive instead of waiting for a passphrase.
Each folder keeps the mode the archive gives it, a read-only one included, and a failure leaves no work folder behind (`tests/365-yazi-extract-helper.test.ts`).

Each preview plugin keeps the parts of upstream's `peek`/`preload`/`seek` shape that it needs and changes only the backend; `image_quality` is unapplied because the helpers emit PNG.
Each thumbnail helper gives up after 20 seconds or 2 GB of memory (`ThumbCommon.limitWork`), because a file of 2 KB can ask for 100 million shapes; `tests/261-thumbnail-helpers.test.ts` proves both limits.
Yazi starts a new Lua state for each `peek` and each `preload`, so a plugin keeps nothing in memory between them: a cache in a plugin table is never read.
The image that a helper writes to `ya.file_cache` is the one that lasts.
The SVG rules sit above the archive rules in `prepend_previewers`, because a `.svgz` file has the mime type `application/gzip` and the first matching rule wins.
`fs.cha` takes a `Url`: a plugin that passes a string or a `Path` raises a Lua error in the preview pane, so wrap the path as `Url(tostring(path))`.
The archive plugin intentionally omits upstream's compressed-tar re-entry and size column, which `bsdtar` cannot list cheaply.

## Known Limitations

- An encrypted archive is refused, because `bsdtar` takes a passphrase only as an argument, visible in `ps`.
- The Trash view offers no Restore or Empty; use Finder.
- HEIC, AVIF, JPEG XL and font files show the `file` description, because Yazi previews them with ImageMagick, which macOS lacks.
- `qlmanage` can abort on audio and video, so `yen-quicklook` sends `public.movie`, `public.video` and `public.audio` to `open`.
- macOS types `.ts` and `.mts` as an MPEG transport stream, so `yen-quicklook` reads the content and previews source text through a temporary `.txt` copy.
- When `qlmanage` fails, `yen-quicklook` shows the file in Finder and never opens it, because opening could run it.

## Verification

```bash
bun test tests/35-yazi-config.test.ts
for f in yen-terminal/customizations/yazi-config/plugins/*/*.lua; do luac -p "$f"; done
yen-terminal/customizations/vendor/yazi/yazi --version
./scripts/manual/28-run-file-browser-preview-benchmark.sh
```

To check the browser without launching the app, run the built bundle's `Contents/Resources/bin/browse <dir>` in another terminal; it uses the bundle's own Yazi, config and helpers.
To try a config edit without a rebuild, copy `yen-terminal/customizations/yazi-config/` over the bundle's `Contents/Resources/yazi-config/`.

## Vendor Watch

The `/update-yen` vendor phase carries the Yazi checks in `.agents/skills/update-yen/references/vendor-audit.md`; when Yazi updates, confirm:

- `theme.toml` still matches the schema (`[tabs]`, `[indicator]`, `[cmp]`, `[icon].{prepend,append}_globs`, `filetype.rules` with `url`); `tests/35-yazi-config.test.ts` guards it.
- Flavor fields still validate.
- A new or renamed theme key or mime prefix is taken over: Yazi ignores a key it does not know and cuts `x-` and `vnd.` from each mime type.
- `init.lua` still receives `ind-app-title`.
- Enter on an archive still extracts it in a running copy: one file, one folder, several entries, and a name that already exists.
- Every preview type still renders in a running copy: text, JSON, SVG, `.svgz`, PDF, video, `.zip` and `.tar.gz`.
  A Lua stub cannot show a changed Yazi API; `tests/35-yazi-config.test.ts` rejects only the argument types already known to fail.
- Each YEN plugin still has the shape of the upstream plugin embedded in the binary; list those with `strings -a yen-terminal/customizations/vendor/yazi/yazi | grep -n 'function M'`.
- Yazi's `<S-Enter>` (open interactively) stays unreachable, because YEN sends `\r` for Shift + Enter; `O` opens the same menu.
