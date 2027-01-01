# Design System

Themes and the generated catalog, the public web design system, and Phosphor typography for YEN.

## Sources of truth

| Path | Role |
|------|------|
| `yen-terminal/customizations/themes/` | YEN-owned themes; win over upstream on a name collision |
| `yen-terminal/customizations/theme-curated-manifest.txt` | The picker catalog and the public theme count, 16–24 themes: the three YEN themes plus widely used community palettes |
| `yen-app/share/yen/themes/` | Upstream themes, made from the archive that `yen-app/share.json` pins |
| `YEN.app/Contents/Resources/yen/themes/` | The shipped runtime directory: every upstream theme and the YEN themes |
| `~/.config/yen/themes/` | User themes, loaded first |
| `SettingsThemeCatalog.swift` | Precedence, de-duplication, manifest filter and pinned order |
| `ThemeInfo.swift` | Theme identity (the file path), the config reference, preview and ANSI accent colors, and the file-metadata preview cache; equality includes the colors, so a theme recolored in place republishes |
| `ThemeConfigRepair.swift` | The `theme` key repair that runs before the engine loads config |
| `TerminalChromeAppearance.swift` | The engine's resolved background, republished for chrome beside the terminal |
| `SettingsStudioPanes.swift` | The Settings Appearance pane (`SettingsAppearancePane`): font, opacity and window-border controls |
| `SettingsStudioPreview.swift` | The live Settings preview, including the window-border stroke |
| `Helpers/Color+HexParsing.swift` | Shared six-digit hexadecimal color parsing |

Theme files hold literal colors because they are portable content; app chrome uses semantic tokens.
Tab sidebar rows use a neutral selection fill and the terminal-facing corner radius.
In the sidebar, an uncolored tab shows a terminal glyph and a colored tab shows its swatch.
Pane gutters use a 4-point inset on each side of a divider.
AppKit supplies the tab accessory’s trailing margin.
Headers and panel contents use a 12-point inset.
Split headers use the system caption for the pane title and directory, with semibold weight for the title.
Split headers show the activity icon; native tabs show only the title and a pane count.
Never turn palette values into design tokens, and never edit generated upstream theme sources.

## Native Accent

Every selected, focused, active or drop-target state that YEN tints with a color uses the Mac's system accent, through one definition in `Helpers/YENBrandColor.swift`: `Color.selectionAccent` in SwiftUI and `NSColor.selectionAccent` in AppKit.
Both resolve when they draw, so a new accent in System Settings applies without a relaunch.
With the Multicolor choice the accent is the app's `AccentColor` asset, the brand orange.
Text in the accent and the selected row's outline use `selectionAccentText`, which moves the accent toward black or white until text keeps 4.5:1 (`YENAccentContrast`).
A standard control (a segmented control, a switch, a slider) keeps the color macOS gives it, so every one in a pane matches (`SettingsPaneTests.everySegmentedControlHasTheSelectionColorOfASegmentedPicker`).
A selected row tints with the accent at 20% under its own label text, and adds an outline in `selectionAccentText` under Increase Contrast or Differentiate Without Color (`OverlayAccentSelection`).
Brand orange (`Color.yenBrand`) marks the brand only: Aura's default color, the Dictation pill, the YEN mark and the token chart, and the YEN theme's cursor default.
Status colors (success, warning, error, recording) and the tab colors a user picks keep their own colors.
`tests/414-native-design-tokens.test.ts` fails when the brand color appears anywhere else.

## File Format

Plain `key = value` lines; the display name is the file name without an optional `.yen` suffix.
The engine opens `<themes directory>/<theme value>` verbatim, so Settings writes the file name (`ThemeInfo.configReference`), never the display name: a user theme saved as `Name.yen` resolves only as `theme = Name.yen`.
Previews need `background`, `foreground` and `cursor-color`; common extras are `cursor-text`, `selection-background`, `selection-foreground`, and `palette = <index>=<hex>` for ANSI 0–15.

## Bundling

`yen-terminal/customizations/bundle-yen-resources.sh`:

1. Copies the whole upstream collection byte for byte into `Resources/yen/themes/`, so `theme = <name>` works for every theme Ghostty bundles.
2. Resolves each manifest entry from `customizations/themes/` first, then upstream, and replaces its file with a copy that `scripts/theme-contrast.js` brings to YEN's contrast floor for foreground, cursor and selection.
3. Copies both manifest files into `Resources/yen/` and checks that the tags file covers the manifest exactly with allowed tags only.
4. Ships `Ghostty Default Style Dark` as `YEN Default Style Dark`, because a bundle path must not carry the upstream name.
5. Writes an accented name decomposed (NFD), as the HFS+ release image and macOS `tar` store it; the signature seals the name's bytes, so a composed name makes the installed app invalid, and APFS opens a theme by either spelling.
6. Fails when the upstream collection is missing, the curated count leaves 16–24, an entry is duplicated or missing, or `YEN`, `Retro Terminal` or `CutePretzel` is absent.

`scripts/05-detect-failures.sh` runs `scripts/lib/verify-bundled-themes.py` on the built app: each theme of both sources must be there, nothing else may be, and only a curated copy may differ from its upstream file.
It also fails on a retired `Resources/yen/themes-full/` directory.
The collection's license notice is in `ThirdPartyComponents.txt` ([04-security.md](04-security.md) → Third-Party License Notices).

## Runtime

User themes load before bundled ones, and the first name wins, so a user theme overrides a bundled one.
The picker shows the user themes and the bundled themes of the shipped manifest.
A bundled theme outside the manifest still resolves when the config names it, so the Settings preview and a Match Theme border use its colors, and no tile shows as selected.
Pinned themes (`pinnedThemeOrder`) come first, then manifest order.
A click applies the theme after a 150ms debounce, strips explicit color keys from `config.yen` so the theme's colors take effect, and reloads silently.
`ThemePreviewCoordinator` turns a burst of theme clicks into one saved selection through the `ThemePreviewHost` protocol; the pure config transforms stay as `SettingsController` statics for tests (`SettingsThemeConfigText.swift`).
An unresolvable theme name is rewritten to `YEN`.

**Engine resolution.** The engine, not Settings, decides what the terminal draws.

- It loads the theme first and then replays every loaded config file over it, so an explicit color key outside the theme wins.
- Settings strips color keys only from the managed `~/Library/Application Support/com.yenchat.yen/config.yen`; the engine also loads `$XDG_CONFIG_HOME/yen/config` and `config.yen`, a legacy Application Support `config`, and every `config-file` include.
- Names resolve by file name.
  The catalog matches case, spaces, dashes and underscores loosely, and the engine does not, so a name the picker shows as selected can still fail to load.
- A config with no `theme` line draws the engine's built-in colors, not the `YEN` theme, and no tile shows as selected.
  `ThemeConfigRepair` runs in `AppDelegate.init` before the engine reads config and writes `theme = YEN` when the key is missing or names a theme file that no longer exists; a user theme named without its `.yen` suffix is pointed at the file instead.
  It points a config that names `Ghostty Default Style Dark`, alone or in a `light:,dark:` pair, at the shipped `YEN Default Style Dark`, unless a user theme has that name; it repairs the managed config only, so the Ghostty name in another config file does not resolve.
  It skips the default for explicit color keys, other default config files, theme paths and `light:,dark:` pairs.
  If neither location contains a `YEN` file, it skips the default.
  Before writing `theme = YEN`, it checks the user directory first.
  Only a missing file permits the bundled theme to supply the default.
  A directory, unreadable file or other lookup failure blocks that default.
  Reset All Settings checks the exact file named by the catalog before saving the default.
  If the file cannot load, the reset removes the theme override.
  Repairs for a user's missing `.yen` suffix or a renamed bundled theme still work when the default is blocked or missing.
  It also leaves a theme name alone while the theme file or a folder above it is a link with no target, because that theme is away and not gone (`tests/516-settings-config-safety.test.ts`).
- Reset All Settings selects `YEN` rather than removing the key.
- Removing a theme from the manifest is safe for configs that name it only because of that repair; keep both in the same release.
- Chrome beside the terminal reads `TerminalChromeAppearance`, which republishes the app-level config background.
  Never re-derive a chrome color from the catalog by theme name.
  Chrome that draws that background takes its light or dark text from it with `ColorScheme(on:)`, because the window can have the other appearance, and paints no system window color on it.

The `YEN` theme keeps `cursor-color` and `selection-background` at `#ff5100` with `cursor-text` and `selection-foreground` at `#1e2029`, which keeps the brand accent readable at WCAG AA in full-screen TUIs.
The clean-checkout contrast test covers every tracked custom theme, and the bundler validates the curated catalog; the other upstream themes keep their own colors.

## Upstream theme review

Every full `/update-yen` run compares the theme files in `yen-app/share.json` with the collection named by the newest verified Ghostty commit on `main`.
The [V1 workflow](../.agents/skills/update-yen/references/vendor-check.md#theme-review) checks the archive against the Zig package hash and compares SHA-256 for each theme by normalized name.
The review distinguishes picker entries from upstream names that YEN overrides.
A decision covers only the listed comparison in the current run.
The review never updates a theme or a pin.
For an approved upstream collection change, update the archive, SHA-256 and Zig package hash in `yen-app/share.json` and review every resulting theme digest.
When the engine tree is present, its dependency URL and Zig package hash must match the direct pins.
A missing manifest in an existing tree stops the review.
Follow the [engine recording procedure](../.agents/skills/update-yen/references/vendor-commit.md#record-the-engine) and check the upstream license and archive in the generated notices.
Run the [direct resource check](16-rebuild.md#direct-pane-resources), verify the bundle and refresh the catalog before repeating V1.
The rebuild keeps the engine pin frozen, so a changed collection waits until the engine goes.

## Maintaining

1. Edit `customizations/themes/`, then the manifest (stay within 16–24, keep the pinned three) and the tags file.
2. Update `pinnedThemeOrder` if the theme should be pinned.
3. Run `./scripts/manual/26-sync-theme-catalog.sh` and commit the regenerated section below; run it again after a vendor refresh changes upstream themes.
   Seventeen catalog entries are upstream files, so a vendor refresh that renames or removes one fails the bundling step and lists the missing names; replace the entry in the manifest and the tags file, then run the sync script.
4. Run the targeted Settings theme suites (`_docs/09-quality.md` → Native Test Suite).

## Master Theme Catalog

<!-- THEME_CATALOG_START -->
### Master Theme Catalog (Generated)

Generated by `./scripts/manual/26-sync-theme-catalog.sh`.

- Effective bundled themes (after custom overrides): 20
- Effective themes sourced from `customizations/themes`: 3
- Effective themes sourced from upstream bundled source: 17
- Source files in `customizations/themes`: 3
- Source files in bundled directory: 1243
- Curated manifest entries: 20
- Picker pinned order: YEN, Retro Terminal, CutePretzel
- Bundled source directory: `./yen-app/share/yen/themes`
- Custom source directory: `./yen-terminal/customizations/themes`
- Curated manifest: `./yen-terminal/customizations/theme-curated-manifest.txt`

| # | Theme | Source |
|---|-------|--------|
| 1 | `YEN` | custom |
| 2 | `Retro Terminal` | custom |
| 3 | `CutePretzel` | custom |
| 4 | `Atom One Dark` | bundled |
| 5 | `Catppuccin Latte` | bundled |
| 6 | `Catppuccin Mocha` | bundled |
| 7 | `Dracula` | bundled |
| 8 | `Everforest Dark Med` | bundled |
| 9 | `GitHub Dark` | bundled |
| 10 | `GitHub Light Default` | bundled |
| 11 | `Gruvbox Dark` | bundled |
| 12 | `Gruvbox Light` | bundled |
| 13 | `iTerm2 Solarized Dark` | bundled |
| 14 | `iTerm2 Solarized Light` | bundled |
| 15 | `Kanagawa Wave` | bundled |
| 16 | `Monokai Pro` | bundled |
| 17 | `Nord` | bundled |
| 18 | `Rose Pine` | bundled |
| 19 | `Rose Pine Dawn` | bundled |
| 20 | `TokyoNight` | bundled |
<!-- THEME_CATALOG_END -->

## Design System

**Brand.** The website uses phosphor green, dark chrome and theme-aware paper and ink.

**CSS structure.** Shared tokens and utilities live in `app/globals.css`.
It imports the journal and policy layouts from `app/editorial.css`.
The stylesheet uses `:root` and `.dark` for HSL channel values, `@theme` mapping them to Tailwind tokens, `@theme inline` for `next/font` variables (defined on `<body>`), `@layer base`, and `@layer components` for variant-free classes.
Only a class declared with `@utility` accepts variants (`lg:`, `hover:`) in Tailwind v4, and the stylesheet declares none.
Dark mode is `next-themes` switching the `.dark` overrides; text tokens meet WCAG AA in both modes.
The header and footer are dark in both modes, so `html`, `body` and the `theme-color` meta use the dark chrome color `--ph-night` (`COLORS.chrome`) in both modes; `PageShell` paints the theme background on its own box.
Phones paint the root color in the safe areas, behind a collapsed toolbar and in overscroll, so a light root shows as a band below the footer; `tests/166-site-css.test.ts` guards it, and only the iOS Simulator or a phone shows it, never headless Chrome.

**Utilities to reuse, never re-create:**

- Layout: `container-page`, `ph-wrap`.
- Type: `text-heading-md|sm`, `text-body`, `text-body-sm`, `text-body-xs`, `heading-spacing`.
- Text colors: `text-text-primary`, `text-body`, `text-text-muted`; brand via `text-brand`, `text-brand-dark`, `bg-brand`.
- Components: `link-brand`, `nav-link`, `ph-primary`, `callout-card`, `media-border`, `media-caption`, `status-indicator`, `skip-link`, `focus-ring`.
- Terminal and code: `terminal-window`, `terminal-header`, `terminal-dots`, and the always-dark `code-*` tokens.

**Components.** Every public page uses `PageShell`, never a hand-rolled header without mobile-nav state.
Header and footer navigation links share `nav-link` (see `components/shared/{header,footer}.tsx`); do not size footer links down with `text-body-xs`.
The homepage field guide uses native disclosures within the Phosphor grid.
Direct section links open the relevant chapter.
Terms opens with a desktop privacy receipt and direct policy links.
The blog opens with the original onigiri illustration and a chronological index.
Article text and weekly release entries share the field guide’s theme-aware reading colors.
Public pages do not include AI-summary buttons or links that send page URLs to external assistants.
Page titles use the shared sans family.
Terminal output, commands, and instrument labels use the shared monospace family.
Code examples use `TerminalCodeBlock` (`wrap` for prose-style blocks); framed tables use `TerminalPanel` (`components/docs/terminal-panel.tsx`).
The product manual uses `text-body` for paragraphs, lists, tables, and disclosure summaries; subsection headings use semantic `h3` elements with `text-heading-sm`.
Do not shrink ordinary instructions or use muted text as a second body style.
`inline-code-brand` inherits its surrounding font size; code blocks retain their shared monospace treatment.
It keeps its label on one line, so a flag never splits after its dashes; a label longer than a phone's line also takes `whitespace-normal`.
`TerminalCodeBlock` with `showPrompt` puts a prompt on every line, so one line holds one command.
Blocks in a manual chapter sit 24 px apart (`space-y-6`), and a subheading sits 12 px above its text (`mb-3`); a block sets no other margin of its own.
Every picture in the manual takes `media-border`.

Phosphor uses the responsive `ph-wrap` width for the hero, demos, field guide, and release log.
Policy and journal indexes use native disclosures and fragment links that work before hydration.

**Rules.**

- Tailwind v4 utilities only, no shadcn, no inline styles, no `!important`-style overrides.
- Use type tokens (`text-heading-md`), never raw `text-2xl font-bold`.
- No developer language on public pages ("scaffold", "MVP", "v1").
- Keyboard focus shows on every control: `main` gives each one a shared outline, a filled button's ring takes `--ph-focus`, and a scroll region draws its ring inside its edge.
- A link or control outside running text is at least 24 px high and wide, by padding with an equal negative margin or by an `::after` hit area, so the layout does not move.
- An SVG background cannot read the link's color, so the hover squiggle has one file per ground, named by `--squiggle`.
- Breakpoints are Tailwind defaults (`sm` 640, `md` 768, `lg` 1024), mobile first; the component classes also use their own media queries at 639, 700, 850 and 900 pixels.

The homepage uses a fixed dark surround for the phosphor monitor and terminal previews.
The split preview (`SplitDemo` in `components/home/workspace-demos.tsx`) draws the app's Spark and Aura on its focused pane: stacked SVG strokes that share one head, and a pulsing glow.
The outline, the spark and the spark's glow take their size from `--ph-outline-width`, which the Weight setting changes; each stroke's dash pattern is 100 long, the length of the outline, so the tail turns the corner where the outline closes.
The glow's outer half sits on the pane slot and its inner half under the outline, so an aura color never tints the outline, as in the app.
Both animations sit inside the `prefers-reduced-motion: no-preference` block, so reduced motion hides the spark and holds the glow, as the app does.
The spark follows the app's color rule: white has too little contrast on the pale green outline, so it uses the outline color deepened toward black.
Compact keeps the grid's padding and gap and grows each pane into the gutter by the same amount it pads its content, so switching styles never moves the page or the pane text.
Its field guide follows the site theme, and the heading renders in full without animation.
