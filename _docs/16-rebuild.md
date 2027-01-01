# Tracked Host and Acceptance Data

Owns the tracked app project in `yen-app/`, the engine it links, the candidate build, the guest runs, and the records under `rebuild/` that judge them.
The release path is in [05-infrastructure.md](05-infrastructure.md), the open work is in [todos.md](todos.md), and [scripts/00-scripts-readme.md](../scripts/00-scripts-readme.md) lists every script with its flags.
`<n>` below, such as `53`, names the script `scripts/rebuild/<n>-*.ts`.

## Tracked host

The tracked host is the app's Xcode project as tracked files, and every release and candidate is built from it.
`scripts/lib/host-app.sh` names the project and the built app, and holds the engine and host build steps that the release and the candidate root share.
The host takes only the engine library and its header from the mirror that `yen-terminal/prepare-engine.sh` prepares.

### Terminal backend

`2.000` moves from Ghostty's internal engine to the public [`libghostty-vt`](https://lib.ghostty.org/vt/index.html); [todos.md](todos.md#phases) holds the phases and their proofs.
Until phase 9 the app links the internal engine as this guide describes, and that app is the fallback.

**What each side owns.**
The library gives the terminal state, the render state with its damage, key and mouse encoding, selection, search, snapshots and the answers to queries.
macOS gives CoreText, Metal, `NSTextInputClient`, the pasteboard and the PTY calls.
YEN writes the renderer, the font fallback, the configuration reader, the key bindings, the process code and the executable's `+actions`.

**The library works on YEN's streams.**
Release 1.1.0 replays 39 streams at 10 chunkings with no crash, and 38 of them leave the state of the 1.313 engine.
The printer status query `ESC[?15n` now receives `ESC[?13n`.
All 672 key cases are equal, and 1.0.2, the control, crashes at all 10 chunkings of one stream.
The replay says nothing about fonts, drawing, input methods, accessibility, the PTY, speed or memory.
The [paired replay](#run-the-comparison) uses the original fixtures and C driver at commit `8ba80871`.

**The renderer is YEN's own: Metal with a glyph atlas, and CoreText to shape and rasterize.**
No maintained library draws the public render state, and Ghostty's own renderer imports the internals that this change leaves.
A renderer on CoreGraphics layers redraws the whole pane on the main actor, so it stays a test aid.
The largest open projects that draw this API need about 9,700 lines for ligatures and images; a design that passes that size stops for a review.
To be as fast as Ghostty the renderer does these things:

- For a normal frame it calls `ghostty_render_state_begin_update()` on the terminal queue and finishes on the render worker.
  Entering synchronized output takes a full snapshot in the terminal callback.
- It redraws only dirty rows, and keys the shaped-text cache on row identity.
  Compare each row with the backing texture, since a skipped frame can consume a dirty flag.
  A selection can change without a new row revision.
  Redraw both the previous and current cursor rows when the cursor moves.
  Include the rows touched by both the old and new glyph bounds, since marks can extend beyond their cells.
  Discard the previous frame when the texture, font or display scale changes.
- It draws on its own thread, and never waits for a drawable.
- It stops the display link when nothing changes, and honors a render hold with a timeout.

The [render worker](../yen-vt/Sources/YenVT/RenderWorker.swift) captures the first frame after idle without waiting for a display tick.
Shell output, selection, resize, scrolling, search, focus, cursor blink and color scheme changes request a frame.
After a successful draw, the next display tick either draws pending work or returns the worker to idle.
The display link runs on until a refresh finds that nobody asked for it, because a start and a stop for each frame cost more than one idle refresh.
While a command is in flight, requests merge into one draw on the next display tick.
A held frame schedules a wake at the terminal's deadline and suppresses captures until release or expiration.
Only the first completion for each draw counts.
An encoding or command failure gets one automatic retry.
A missing drawable permits two retries on display ticks.
Further failures leave the pane idle until the next request.
The [presenter](../yen-vt/Sources/YenVT/GlyphPresenter.swift) discards the atlas and backing texture if encoding or submission fails.

The isolated [pane view](../yen-vt/Sources/YenVT/PaneView.swift) connects the worker to a display link and a Metal layer.
One [surface](../yen-vt/Sources/YenVT/PaneSurface.swift) serves a visible pane, and a resize only fits its layer again.
Hiding the pane or covering the window stops the worker and frees the glyphs, and the layer keeps its last frame.
The surfaces of a [hidden layer](../yen-vt/Sources/YenVT/PaneLayer.swift) are volatile, so they leave the footprint, and the system can take the last frame when it needs memory.
A pane whose surface was taken is clear until its next frame, as every hidden pane of the engine is.
A view too small for one cell removes the layer.
The layer keeps its last frame until the next one is complete, also after a new font or size.
All surfaces of one layer send their frames through one Metal command queue, because Metal keeps the order only within a queue.
With a queue for each surface, a late frame of the old font can cover the first frame of the new one.
A transient setup error gets one retry even on a quiet pane, including after an explicit resize.
The child reports the fitted cell and pixel dimensions before and after an explicit resize.
Hiding the pane cancels that retry.
After a collapse, an outstanding render hold delays the new fit until the child releases it or the deadline expires.
With no display link, the waiting worker must schedule its own retry after a capture error.
The [output adapter](../yen-vt/Sources/YenVT/MetalPaneOutput.swift) limits drawable acquisition to two waits off the render queue.
A replacement can proceed past one stalled wait.
Only the current surface can accept a new draw.
The [glyph pass](../yen-vt/Sources/YenVT/GlyphPass.swift) draws the changed rows into the RGBA backing texture and the whole picture into the layer's BGRA drawable.
With a custom shader, a [last pass](../yen-vt/Sources/YenVT/MetalDrawable.swift) copies the result of the shader to the drawable at native resolution.
The [bitmap drawer](../yen-vt/Tests/YenVTTests/CoreGraphicsDrawer.swift) and its caches belong to the test target.
They provide the offscreen reference for point cells.
The live Metal presenter reads the pane’s synchronized font settings directly.
Check physical cells against known font metrics, glyph masks and Metal readback.
Compare Metal readback at both scales and verify the visible pane separately in the signed verification copy.

In the isolated package the [physical font](../yen-vt/Sources/YenVT/PhysicalFont.swift) reads a monospaced face from bytes without registering it.
Measure the face at 1× or 2× and pass the initial cell dimensions to the PTY before the child starts.
The library’s [pane factory](../yen-vt/Sources/YenVT/PaneLifetime.swift) accepts an initial fit and uses its rows, columns and cell pixels for the first PTY size.
The host must wait for the split to lay out and fit the content inside its insets before calling that overload.
The [view geometry](../yen-vt/Sources/YenVT/PhysicalViewGeometry.swift) fits whole cells in physical pixels and leaves unused space on the right and bottom.
Map the pointer and the cursor rectangle of the input method through the same origin and scale.
The frame retains its original cell dimensions and grid revision across resize.
A physical frame already includes the backing scale.
Only the point-based path multiplies pixel dimensions at presentation.

The [glyph atlas](../yen-vt/Sources/YenVT/GlyphAtlas.swift) is part of the isolated pane package.
Each page uses one font and display scale.
The key includes the original UTF-8 bytes, font traits, any contextual glyph substitution and the physical wide-cell flag.
The [feature list](../yen-vt/Sources/YenVT/PaneFontFeatures.swift) keeps the last setting for each tag.
The caller applies the list to the pane.
Changing the list invalidates the previous atlas even if the grid size stays the same.
The [physical pane settings](../yen-vt/Sources/YenVT/PhysicalViewGeometry.swift) take a snapshot of the parsed features and variations.
The caller supplies the regular face and can supply matched bold, italic and bold italic faces.
The layout validates supplied faces before changing the grid.
A disabled style uses the regular face with its regular variations and ignores its own file.
For an enabled style without a matching file, the renderer requests symbolic traits on the original face.
Each enabled style uses its own coordinates, independent of the regular face.
Changing the style inputs invalidates the atlas.
A live feature override takes precedence over the snapshot.
Replacing the view applies new style settings.
The Debug host still supplies the pinned regular face alone.
The physical path draws single, double, curly, dotted and dashed underlines, overlines and strikethroughs.
Paint the overline at the top of each cell in its foreground color, using the underline thickness.
Draw the leading overline before the glyph and the trailing overline after it.
Text marked for blinking stays visible like the reference.
Cursor blinking remains independent.
The physical path uses the engine's default faint opacity of 128 out of 255 for text masks and decorations.
Backgrounds, intrinsic color glyphs and block cursor text retain their opacity.
Where the caps of two faint dashes overlap, blend both in order.
Each [curly underline](../yen-vt/Sources/YenVT/CurlyUnderline.swift) repeats once per cell, twice across a wide glyph.
Trim transparent margins before recording the affected rows.
Blend overlapping caps in column order and apply the trailing cell’s strike after its wave.
[Dots and dashes](../yen-vt/Sources/YenVT/UnderlinePatterns.swift) repeat at the cell width, including across wide characters.
The glyph pass shares their coverage texture across frames on the same page and keeps each color on the draw instance.
Merge adjacent strips only after clipping and cursor recoloring.
Keep separate draws when dots extend into the horizontal padding.
The [double stroke](../yen-vt/Sources/YenVT/GlyphLayout.swift) leaves room for the underline cursor between its lines when the cell is tall enough.
A single stroke, the lower double stroke and an underline cursor can extend into the next row.
Allow the underline to reach the bottom of the quarter-cell padding and keep the strikethrough inside the cell.
Include both old and new extents when a stroke moves or disappears.
Replay overlapping ink inside each changed band, even when only the neighboring background changed.
[Box strokes](../yen-vt/Sources/YenVT/BoxStrokes.swift) cover horizontal and vertical lines, half lines, dashes and junctions with light, heavy or double strokes.
The sprite can extend into the padded canvas when a stroke is wider than the cell.
[Sprites](../yen-vt/Sources/YenVT/Sprite.swift) cover every other character that Ghostty draws itself: rounded corners, diagonals, block elements, Braille, corner triangles, Powerline separators, branch symbols and the legacy computing symbols.
They use four samples per pixel on each axis and round the directed edges on a padded canvas before cropping the ink.
Mirroring an already rounded mask can change the coverage at the ends of a diagonal.
A sprite falls back to the font only when the stroke is thicker than the smaller cell dimension.
The [sheet tests](../yen-vt/Tests/YenVTTests/SpriteSheetTests.swift) compare each sprite with Ghostty’s own sheets, pixel by pixel, at four cell sizes.
All are equal except U+25F8 at two sizes, where three samples lie exactly on an edge and the engine’s rounding noise decides them.
`yen-vt/Tests/Sprites` holds copies of those sheets with their license; copy them again when Ghostty changes `src/font/sprite/testdata`.
A wide color emoji with one run, one glyph and usable `sbix` bounds fits within two cells.
For a wide emoji with mixed color runs, check whether any run font covers the whole cluster.
Draw a replacement when none does.
When a font covers the cluster, shape it again on that face without the presentation selectors.
Keep the zero-width joiners and the original bytes in the atlas key.
For a supported bitmap run on one face, fit each glyph within two cells and retain the shaped offsets.
Publish the atlas entries together and draw each layer in run order before the next cell.
Otherwise draw the original CoreText line.
Draw the first cell’s underline before the glyph and the second cell’s underline over it.
Keep selection and block cursor coverage across the pair.
Paint each cell’s own background before the glyph in both Metal and Core Graphics.
A presentation selector after a color change can widen a character without making both backgrounds equal.
A wide character and its trailing cell use the leading column to determine selection.
With no selection overrides, draw selected text in the terminal background color on the terminal foreground color.
Ignore the cell's own colors and inverse flag for this default.
Resolve each configured selection color separately.
A cell-relative value uses the unselected cell after inverse video.
Keep the selection colors with the captured frame during synchronized output.
Text colors share the same mask.
[CoreText runs](../yen-vt/Sources/YenVT/GlyphRun.swift) group printable ASCII cells of the same style and selection.
Spaces, the viewport cursor, wide cells and hidden text break a run.
The cursor still splits a run while its paint blinks off.
Only substitutions that preserve one glyph per column, the font, order and grid positions use this path.
Other text uses the individual cell drawer.
The mask uses one byte of coverage per pixel, and intrinsic color glyphs use a separate premultiplied RGBA texture.
Both textures can double independently up to 4096 pixels per side and preserve earlier tile coordinates.
When a page fills, retry once using only the glyphs in the visible frame.
Replace the page only if that layout fits, then upload the visible tiles and redraw every row.
If the visible frame itself cannot fit, report the capacity error.
The reference drawer and atlas disable font smoothing to match the engine’s default of no font thickening.
Antialiasing stays on.
The isolated [Metal glyph pass](../yen-vt/Sources/YenVT/GlyphPass.swift) reads the previous pixel for overlapping glyphs in cell order.
It blends text with the rasterized coverage and samples color glyphs from their own texture.
The [row layout](../yen-vt/Sources/YenVT/GlyphLayout.swift) stores glyphs and backgrounds relative to each row.
Look up a moved row by identity and check its selection before reuse.
When a scroll refreshes all revisions, compare exact UTF-8 bytes and cell styles before reusing the layout.
A full refresh still redraws every row.
Draw each damaged band in order, starting with backgrounds, then the block cursor, then text, then other cursor shapes.
Clip neighboring ink to the band.
The [cursor](../yen-vt/Sources/YenVT/CursorPaint.swift) spans both cells of a wide character even when it starts on the trailing cell.
The default stroke is one physical pixel.
The bar sits just before the cell boundary, clamped to the bitmap at the left edge.
Use the last successful presentation for the same texture and page, and discard both after a failed command.
The isolated pass rejects frames with images, marked text, unsupported decorations or a render hold.
A tile's signed offsets locate its ink relative to the cell's top left in physical pixels.
The render thread must encode uploads before sampling on the same queue.
Discard the page after a failed submission, since an encoded upload can still fail to reach the GPU.
The pane tests need a Metal device to read back new and previously uploaded tiles.

**The seam.**
One view, `YEN.SurfaceView`, serves both engines and keeps focus, keys, input methods, menus and accessibility.
It asks `YEN.PaneFactory` for its pane and talks to it only as `YEN.Surface`, through `surfaceModel`.
A window controller keeps one scroll view for each live surface in its split tree.
Use object identity because restoration can give a new surface the same UUID.
When the layout changes, the new leaf can take the scroll view before SwiftUI removes the old leaf.
After a move between windows, only the scroll view whose document contains the surface can resize or scroll it.
The old window can still receive a layout or configuration update while it closes.
`YEN.EngineSurface` implements that protocol on the current engine and owns the native surface handle.
[`YEN.DirectSurface`](../yen-terminal/overlays/macos/Sources/YEN/DirectSurface.swift) implements it on `YenVT`, and exists only in a [build with the direct library](#check-vt-at-debug-startup).
There the factory reads the `YENDirectPanes` setting for each new or restored pane; every other build has one engine and no setting.
`YEN.App` holds the settings and the readiness, and the view and the factory take it in place of the engine's app handle.
A build with `--direct-panes` starts, reloads and follows the system's appearance without that handle, and `YEN.App.startEngine` makes it for the first engine pane.
Only that pane makes the engine read the user's files, so a file that hangs the engine does not stop the launch.
Every other build makes it at the start.
The app uses [`HostPane`](../yen-vt/Sources/YenVT/HostPane.swift) to control a direct pane.
Its view only draws.
The input method uses cell offsets from the viewport.
Accessibility uses UTF-16 offsets into the full text including scrollback.
When a direct pane loses focus, it releases its held keys.
The new responder drops the physical key release unless it received the press.
Set `keybind = super+arrow_up=unbind` in the test configuration so the default shortcut does not consume the press.
Enable key release reporting with `CSI > 3 u` in each raw terminal.
Hold Command+Up across a focus change and release the keys in both orders.
Repeat in both directions on screen and test both monitor registration orders separately in the native suite.
Require one Up release in the original pane, none in its neighbor and a working next key in the neighbor.
The engine sends an extra Up release to the neighbor, so it cannot serve as the reference for this check.
A pane reports to the app through `HostPaneDelegate`: events that need no answer, actions the app says it did or did not do, and questions that wait for a person.
An action must answer no when the app did nothing, because a `performable:` key then reaches the program.
[`DirectEvents.swift`](../yen-terminal/overlays/macos/Sources/YEN/DirectEvents.swift) turns those into the properties and notifications that `Ghostty.App.swift` sets for the engine.
A broadcast reaches the direct panes in the current split trees, including neighbors hidden by zoom.
A split kept only for Undo receives broadcasts again when restored.
The engine adapter copies text and selection metadata before it releases each engine buffer.
A program's clipboard request reaches the app as an event: the pane refuses it inside the library's callback, keeps that refusal unsent, and answers the program when the app or the person decides.
Other replies can therefore reach the program before the clipboard's.
The direct pane prepares all formats on one pasteboard item before replacing the clipboard.
If preparing a format fails, the previous clipboard stays intact.
OSC 5522 returns `EIO` on failure and `DONE` only after the pasteboard accepts the item.
The engine answers clipboard requests late in the same way.
The library writes color replies with 16 bits only, so the pane rewrites them for `osc-color-report-format`.
A title request reaches the app side as an event, because the reply holds the title that the app shows.
The library never compresses history on its own: 250 ms after the last change the pane compresses it in small steps on the terminal queue, unless `scrollback-compression` is off.
A step holds the terminal until it returns, because the pane can close while the step runs.
The inspector reads a direct pane through [`HostPane+Inspector.swift`](../yen-vt/Sources/YenVT/HostPane+Inspector.swift), and the app shows it in [`DirectInspectorView.swift`](../yen-terminal/overlays/macos/Sources/YEN/DirectInspectorView.swift).
A covered window gets one reading, and the readings go on when the window can be seen.
Terminal IO keeps no output of that time.
The `inspector` key action shows it beside the pane, with the panels Terminal, Screen, Cell, Pages, Surface, Keyboard and Terminal IO.
Keyboard lists the last 50 keys and the bytes each one sent, and Terminal IO lists the last 100 things that the terminal read from the program.

- Both lists stay in memory, and the inspector writes no file.
  Another panel, a closed inspector and a closed pane clear them.
  A pane that is opened, closed or moved in the same tab builds the views again, so the inspector goes back to Terminal and both lists are lost.
- Neither list takes anything while a program reads a password with the echo off, while secure input is on, or while the terminal cannot say.
- After typing, pasting or a clipboard read in such a moment, Terminal IO stays off until the person presses Resume, because the program can print that text later.
- Terminal IO leaves printed text out until the person turns on Text, and it names a control string, such as a title or a clipboard write, without its content.
- Text that is typed before a program turns the echo off is kept, also when the program then takes it as the start of a password.
- YEN also cannot recognize a password when the program reads each key itself, as every pane of `tmux` does, when it runs on another computer, when another window types into the same session, or when the text was typed before the panel opened.
  The notes in the panels name typing before the prompt, a program that reads each key or prints the text, and another computer.

The library reports no plain sequence, so [`InspectorOutput.swift`](../yen-vt/Sources/YenVT/InspectorOutput.swift) gives each one its name, and a second terminal of the library finds where it ends.
That terminal gets no payload of an OSC, APC, SOS or PM string, because it would keep an image or a clipboard text again.
Only the main thread can ask whether secure input is on, so an event stays out of the list until that thread has answered.
Differences from the engine's inspector: no export to a file, no filter except text, no cursor position beside an event, no marks of the renderer, and no separate row for the end of a control string.
The numbers of its rows also differ: YEN does not count an event that it does not keep, because the gap would tell the length of a password shown as stars, and Clear does not start them at 1 again.
While a recording is paused or its window is covered, the output is not read a second time.
Reading starts again between two sequences, so the rest of an unseen one never shows as text.

Keep YENKit and `YenVT` imports, native calls and C types under `Sources/YEN/`, and out of `Surface View/`.
Put each conversion between an app value and an engine type in `EngineValues.swift`; a direct pane uses only the app's values (`tests/798`).
The SwiftSyntax check in `tests/740-engine-imports.test.ts` scans both product source folders, including inactive conditional branches.
`DirectSurface.binding(for:)` asks the host about a binding before dispatch.
[`HostPane+Input.swift`](../yen-vt/Sources/YenVT/HostPane+Input.swift) resolves pane key sequences and sends unconsumed input to the program.
The keys of the app come from the same bindings as the keys of a pane.
[`HostSettings+Keys.swift`](../yen-vt/Sources/YenVT/HostSettings+Keys.swift) gives a menu, the palette and a tab the key of their action, and gives the app the work of a key that no pane takes.
A build with `--direct-panes` uses both through [`AppKeys.swift`](../yen-terminal/overlays/macos/Sources/YEN/AppKeys.swift); every other build asks the engine.
The condition `YEN_WITHOUT_ENGINE` compiles the app without the engine, and it always comes with the three conditions of `--direct-panes`.
It leaves out whole files with the code that goes with the engine: [`EngineCallbacks.swift`](../yen-terminal/overlays/macos/Sources/YEN/EngineCallbacks.swift), `EngineSurface.swift`, `EngineTrigger.swift`, `EngineValues.swift`, `Ghostty.Inspector.swift` and `FullscreenMode+Extension.swift`.
`tests/798` reads each app source as that build does and refuses a name of the engine.
[`ProcessStart.swift`](../yen-vt/Sources/YenVT/ProcessStart.swift) then sets the file limit, the language and the ignored `SIGPIPE` of the process, as the engine does at its start.
Each program in a pane still gets the file limit that the app had before.
One test compares the raw engine and direct answers.
The recorder checks that the engine reaches the lower of the hard limit and `kern.maxfilesperproc` before storing `files=maximum`.
Only a Debug build can load both libraries.
Each release candidate links one.

**Find bar.**
The [scan](../yen-vt/Sources/YenVT/LiveSearch.swift) of the find bar runs on a queue of its own and reads the terminal page by page, newest first.
The library keeps every match, and each feed of a finished scan looks up each match in the page list while it holds the terminal (`pruneHistory` in `src/terminal/search/screen.zig`).
The cost is therefore the number of matches times the number of pages.
The engine runs the same check under its terminal lock every 24 ms for as long as a search is open (`REFRESH_INTERVAL` in `src/terminal/search/Thread.zig`), so it has the same hold and no limit.

The limits below are a difference from the engine, which counts every match and wraps to the oldest one.
The operator approved a total of at most 50,000 matches, and not a missing total in a usual search.
A finished scan holds the terminal for the number of matches times the number of pages, so a large scrollback has a second limit on that product, which stays below 50,000 matches.
Its value is the work of 10,000 matches in the 489 pages of 200 MB: 4.89 million looks at a page.
The check alone, measured on the library's release build with grids of 80 columns, as medians of 5 runs and without the search of the newest page that each feed also makes:

| Pages | Matches | Matches × pages | Check, instructions | Check, cycles |
| ----- | ------- | --------------- | ------------------- | ------------- |
| 2     | 83,266  | 0.2 million     | 1.8 million         | 1.8 million   |
| 19    | 244,486 | 4.6 million     | 17 million          | 18 million    |
| 98    | 48,900  | 4.8 million     | 13 million          | 8 million     |
| 489   | 10,000  | 4.9 million     | 18 million          | 86 million    |

At 489 pages the walk mostly waits for memory, so it takes 5 cycles for each instruction.
The goal is a hold under 4 ms, half a frame at 120 Hz, which is less than 20 million cycles.
The check meets it in the runs up to 98 pages, 40 MB, and not at 200 MB, where 25,000 matches took 227 million cycles and 50,000 took 447 million for a whole feed.

- The scan stops after the page on which it passes 50,000 matches, unless that page is the oldest one.
  From 98 pages of scrollback, about 40 MB, it stops sooner: after the page on which matches times pages pass 4.89 million.
  The find bar then shows no total, and `?` in its place once a match is chosen.
- The scan keeps 421 bytes for each match, so 50,000 matches take 21 MB.
  It stops after a page and not inside it, and a page can hold 46,000 matches of one letter, so it can keep up to 40 MB.
- The search of the rows in view keeps its own matches for as long as the find bar is open: those of the newest page and those of each page in view.
  That is 4 MB for a letter that stands 8 times in each row, and 36 MB when every cell matches.
  A view across the border of 2 such pages adds another 19 MB.
  The library has no search of the view alone, and to free this one after each frame would read the newest page again in each frame.
- Measured on 10,000 rows of 79 matching cells, the scan held 88,000 matches in 38 MB, and 74 MB with the first frame.
  Closing the find bar gives all of it back to the heap of the app.
- With 10,000 rows on the screen and in the scrollback, an open search for one letter adds 7 MB to the app in a log, as in the engine.
  In a hex dump of zeros it adds 29 MB, and 162 MB in the engine; where every cell matches, 59 MB and 561 MB.
  So the second read of the newest page and its second list of matches stay.
- A finished scan starts again from the newest row, and then stops, when output takes it over 50,000 matches.
  A scan that already holds more starts again after 10,000 more matches, and every scan does once new matches and pages add another 4.89 million looks.
- The chosen match does not depend on the scan: the pane tracks its cells, and next and previous look for the nearest match page by page from there.
  A match that the scan does not hold has no number, so the find bar shows none.
- Next goes on to matches older than the scan holds.
  Previous on the newest match wraps to the oldest match of a stopped scan, not to the oldest in the scrollback.
- A resize forgets the chosen match, as in the engine (`resetIfDimensionsChanged` in `src/terminal/search/screen.zig`).
- Output and changed pages feed the scan after 100 ms at the earliest, and after 10 times the length of the last feed if that is longer.
- The pane finds visible matches independently of the scan, so a stopped scan cannot hide highlights.
  It keeps the last frame's marks until the search bytes, chosen match or terminal view change.
  Output, reset, resize, scrolling and scrollback limits invalidate them, even if the visible text looks unchanged.
  A match can cross a soft wrap outside the frame.

An exact count above the limit is possible without the library's list, by copying the text in parts with its formatter and counting outside the terminal's lock, but no test proves yet that such a count stays right while output arrives and old pages go.

**Key bindings.**
The [lookup](../yen-vt/Sources/YenVT/BindingTrigger.swift) selects one entry from a single table.
It checks the physical key, one translated scalar, the unshifted scalar, a catch-all with the held modifiers and a plain catch-all in order.
Event lookup ignores lock and side bits, but preserves the held Shift, Control, Option and Command modifiers.
A key release cannot start an action.
The caller must still decide whether to consume it.
Keep the original trigger spelling for display.

The [configuration bindings](../yen-vt/Sources/YenVT/ConfigurationBindings.swift) start with the [macOS shortcuts](../yen-vt/Sources/YenVT/BindingTable+MacDefaults.swift) in engine order.
A bare `keybind` has no value and records an error.
An empty assignment restores the defaults.
The value `clear` removes all shortcuts, including named tables.
Resolve the table prefix before interpreting a slash as a literal key.
Keep the original bytes for a table name, including when selecting it from an activation action.
Distinct names can decode to the same Swift string.
Build fresh tables for a full reload and append each configuration layer only once.
A chain can extend the last valid leaf across a file boundary.
The [modifier rules](../yen-vt/Sources/YenVT/ConfigurationBindings+Remaps.swift) are independent of the shortcut tables.
A bare or empty `key-remap` clears the rules.
A malformed rule reports its own line and leaves earlier rules in place.
Pass the original event to each lookup, including named tables and subsequent keys in a sequence.
Only the first matching rule applies.
Keep the key, text, consumed modifiers and composition state intact.
Parse one binding with [BindingDeclaration](../yen-vt/Sources/YenVT/BindingDeclaration.swift) before changing its [table](../yen-vt/Sources/YenVT/BindingTable.swift).
The [trigger reader](../yen-vt/Sources/YenVT/BindingTriggerParser.swift) preserves each spelling and distinguishes a physical key from a typed character.
A literal plus or equals sign can name a key.
Keep action bytes intact and [validate typed arguments](../yen-vt/Sources/YenVT/BindingActionParameter.swift) before insertion.
The engine reserves `cursor_key` for internal use.
A new binding replaces the prior flags, spelling and action chain for its sequence.
Unbinding a missing child preserves its immediate parent’s actions and ends chaining.
Materialize the table once after loading the file, so that consecutive actions share a single sequence lookup.
Each pane owns its [active tables and sequence](../yen-vt/Sources/YenVT/BindingSequence.swift).
Previewing a key leaves both unchanged.
Outside a sequence, search up to eight named tables from newest to oldest, then the root.
A hit in the top one-shot table removes it, even for a leader or a catch-all.
A hit lower in the stack leaves the top table in place.
A pending prefix restricts the next lookup to its continuations.
On a miss, preserve the prefix for releases and modifier keys.
Otherwise drop the prefix and key if the first plain catch-all outside the sequence includes ignore.
For other misses, flush the prefix and let the key continue through normal input handling.
An explicit table change preserves a prefix.
Replacing the configuration clears the stack and prefix.
[Local action results](../yen-vt/Sources/YenVT/BindingResolution.swift) decide whether the binding consumes the event and any pending prefix.
Record one result per action, in order, on the original selection.
Use the report interface only while that selection stays unchanged.
For actions that can change bindings, call `dispatch` once and use the cursor passed to its synchronous callback.
The cursor spends the matching one-shot table before calling the first action.
Reloading or changing tables affects later lookups and keeps the original chain and mapped trigger for this event.
Deliver the prefix result of a nested key before sending its own bytes to the shell.
An invalid continuation drains the queue once, even when it arrives inside another action.
Drain any queued bytes immediately on a successful `end_key_sequence`, and discard them when installing a configuration.
A request alone does not replace the configuration.
If the callback starts a new sequence, a nonclosing outer action finishes that sequence.
A closing action can leave the pane alive, as when it closes other tabs.
Keep any queued bytes after that action, even if there is no active sequence to look up.
A later binding can flush or drop the queue.
Discard the queue on cancellation or configuration replacement.
A consumed leaf remembers the physical key, unshifted code point and mapped modifiers across repeated releases.
A reload preserves that record but remaps each new event with the current settings.
The next leaf clears the old record before it runs.
Treat closed surfaces separately and leave global or all-pane actions to the host.
Parsing a valid action does not establish whether it is available in a particular pane.

The [generator](../scripts/rebuild/lib/vt-binding-fold.ts) reads Unicode case folding data from the signed VT release and the license from the project's notice.
It uses the [direct resource verifier](#direct-pane-resources) for both source archives and checks the uucode URL, package hash, Unicode data digest and notice.
Run `bun scripts/rebuild/lib/vt-binding-fold.ts` and compare its output with `yen-vt/Sources/YenVT/BindingFold.swift`.
The table groups individual scalars whose full case folding mappings match.
It does not turn a string of several input scalars into a single trigger.

**Rules for the library.**

- Serialize every call on one terminal, because the library creates no threads and does not detect a concurrent call, and check every `GhosttyResult`.
- Register the PTY write callback first, then one callback or a recorded off decision for every effect, because an unregistered query gets no answer.
- A callback runs inside the write call: never write to the same terminal from one, never block the thread that draws, copy borrowed data, and move UI work to the main actor.
- Set the version, device-attribute and terminfo answers to those of the `entry-identity` rows, because the library's defaults differ.
- Sync the key and mouse encoders from the terminal before each encode, and set the option-as-alt option again after every sync.
- Set the scrollback limits, because the default keeps about 1 page, and install the PNG decoder once before another thread uses the library.
- Pin one release for the app and `zmx` in one file, with its signature and digests, and compare the header version with the linked version at start.

**Sessions.**
[zmx](#zmx-and-linked-engines) compiles the Zig module of the same signed source release as the app, because 3 of its 18 needs have no C function.
The app and a running session never need equal versions: the app starts the `zmx` copy that created the session, and that copy sends VT text.
Never pass the library's snapshot bytes between `zmx` and the app, because the format has no compatibility promise.
Keep `zmx` in ReleaseSafe while its release lacks the fix of upstream issue 15464: a clean end of one session is better than undefined behavior.

**Known gaps of 1.1.0.**

| Gap | Effect on YEN |
|-----|---------------|
| A clipboard question must be answered before its callback returns ([PR 15540](https://github.com/ghostty-org/ghostty/pull/15540)) | The pane answers later in its own write, so nothing waits. The library records a remembered answer only in the callback, so `ClipboardPasswords` reads the password from the output and keeps the answers itself. The library's parser tells it where a sequence starts, and a request that the library could read differently has no password |
| Links are only OSC 8 links | YEN finds plain web addresses itself |
| Kitty drag and drop is ignored ([PR 15396](https://github.com/ghostty-org/ghostty/pull/15396)) | Lost until a release has it |
| A program's cursor blink cannot be ignored ([issue 15452](https://github.com/ghostty-org/ghostty/issues/15452)) | A small difference in `cursor-style-blink` |
| No value tells what a shell wants from a click at its prompt | YEN reads the option from the prompt mark in the output |
| Reflow with very many links hits `unreachable` ([issue 15464](https://github.com/ghostty-org/ghostty/issues/15464)) | A condition for the release |

**Every setting and action has one answer.**
[`vt-config-usage.json`](../rebuild/vt-config-usage.json) holds the 214 settings and [`vt-action-usage.json`](../rebuild/vt-action-usage.json) the 89 actions, for a pane without the engine.
An answer is `works` with the file and symbol that applies it and the tests that prove it, `not on macOS`, `opted out`, or `open` with an owner.
The inventory is complete when no answer is `open`.
The [live checks](todos.md#phases) still apply.
After a change in who applies one, edit `scripts/rebuild/lib/vt-open-answers.ts` and, for finished work, name its tests in `scripts/rebuild/lib/vt-proofs.ts`; then run `bun scripts/rebuild/lib/vt-config-usage.ts`.
`tests/755` fails when a `works` has no code or no test, or an `open` already has code.
The tests of a row lead to what a person or a program sees; a test that only shows the value or the request arriving in the app is not enough.

**Known differences of the configuration reader.**

| YEN | Engine | Reason |
|-----|--------|--------|
| `--font-family` always replaces the families of the files | It replaces them without a theme, and joins them with one | The documented meaning is to replace |
| `-e vim +10` runs `vim +10` | It drops each word that starts with `+` | The program must get its own arguments |
| `window-width` and `window-height` give exactly those columns and rows | At 2x the window is larger, because it adds the padding in pixels to a size in points | The settings name columns and rows |
| A bad `background-blur` keeps the value before it | The value becomes radius 0 | A line with an error changes nothing |
| A file or theme that starts with `keybind = chain=` loads, and extends the last default, Option+Right | It extends the same key, but the launch can hang or stop | The app must start with any file |
| The files together end at 4 MB, and a theme at 4 MB, with an error; a file counts as its size and 4 KB | No limit: 2 links to their own folder hang it | Includes through such links, and a file that grows, must not hang the launch |
| A key sequence of more than 512 keys is an error on its line | No limit | A sequence of 2000 keys overflowed the stack of a thread in the new reader, and nobody presses so many |
| `+show-config` shows `config-default-files = false` as a file has it | It shows `true` | The setting works only on the command line, so only the text differs |
| The first configuration file and the theme preview name `https://yen.chat/#guide` | They name `/docs/config` and `/docs/config/reference` | Those pages do not exist |
| The theme preview shows the errors of a theme with their line and key | It draws them from memory that it used again, so they are not readable | A person must read them |
| The theme preview fills the whole row of the selected theme, and removes control characters from names and paths | It counts bytes, so a name such as "Café" leaves a gap | A theme file can come from anywhere |
| The theme preview needs a terminal for its input too, and `w` says why it cannot write | It checks only the output, and says nothing | Its keys come from the input |
| A theme that does not open stays in the preview with its error | It ends the preview | 1 broken link must not hide the other themes |
| `w` in the theme preview writes nothing when `auto/theme.yen` is a link to the person's configuration, and says so (delegated decision) | It replaces the configuration with 1 theme line | A theme must not destroy the person's settings |
| The CLI explains built-in URL matching and `link-url = false` | Its help suggests configuring custom `link` rules | Both parsers reject nonempty custom rules |
| `+ssh` forwards every argument after `--` or from the first SSH argument | A remote flag can select a local action | The remote command owns its arguments |
| A menu loses a key that the file removes in another case, or gives to a `performable:` binding of another action; it then shows no key, also when its action has a second one | The menu keeps the key and still runs the old action | In these two cases the file takes the key from the action. A menu still runs its key when the file binds that key by its place, such as `super+key_n=text:hello`, as in the engine |
| Find Next, Find Previous and Hide Find Bar show their `performable:` keys and answer them while the search field has the cursor, unless the file gives such a key to another action | A menu shows no `performable:` key | No pane takes the key there |
| `+crash-report` removes control characters from names on a terminal, and fails when it cannot read a folder | It prints them, and says that no report exists | A name can come from anywhere, and an unread folder is no answer |

**What the outside checks need.**
55 runs judge either backend with no edit, because they look at the running app: the captures, the frame comparison, the guest runs, most person groups and the measurements.
The new backend must keep what they read: the AppleScript dictionary, `YEN_SURFACE_ID`, a pane's Accessibility role, help text, value and selection, the menu names, the bundle layout, `YEN_CONFIG_PATH`, `+show-config` and `+validate-config`.

**Other projects.**
The [community directory](04-security.md#community-terminal-projects) lists projects to read as the API evolves.
[Ghostling](https://github.com/ghostty-org/ghostling) is the smallest example.
[gtkghostty](https://github.com/mfat/gtkghostty) shows input methods and accessibility.
[TildaZ](https://github.com/ensky0/tildaz) measures its GPU drawing in detail, but its license is AGPL: read its findings and copy no code.
Code taken from an MIT project needs its notice in `yen-terminal/customizations/notices/`.

#### Run the comparison

Use a full Git checkout with the prepared engine mirror, the pinned Zig compiler, Xcode command line tools and Homebrew Minisign.
Keep 12 GiB free for the isolated build.
Set `VT_RELEASE` to a directory containing the [official release files](https://lib.ghostty.org/vt/installing.html).
It needs `SHA256SUMS`, `ghostty-vt-1.1.0.xcframework.zip` and the corresponding two `.minisig` files.

```sh
mkdir -p .security-audit/vt-replay
printf '*\n' > .security-audit/vt-replay/.gitignore
git check-ignore .security-audit/vt-replay/check
bun scripts/rebuild/132-vt-replay.ts "${VT_RELEASE:?set VT_RELEASE}" .security-audit/vt-replay
```

The [runner](../scripts/rebuild/132-vt-replay.ts) extracts the original harness from Git and verifies both signatures and the signed archive digest before extraction.
It applies [reference-only changes](../scripts/rebuild/lib/vt-reference.patch) to a private copy of the mirror and restores three overlays from the 1.313 commit.
The reference patch removes the quoted field check only from the historical comparison copy.
The original app inventory determines the required source hashes.
Never apply this patch to the generated mirror or the shipping app.
The runner checks the historical driver hash before applying the [cell reader patch](../scripts/rebuild/lib/vt-driver.patch) to both scratch builds.
The receipt records the original and patched source hashes separately.
Each driver must preserve one cell with 65 code points (257 UTF-8 bytes) and the adjacent marker before the comparison can pass.
This checks the reader independently of resizing.
The comparison requires a fresh library build, two independently linked drivers and byte-identical key inputs.
Keep Git discovery inside the scratch build so the enclosing checkout cannot change the library version.
The runner checks the encoded operations and key cases against separate input digests before issuing a receipt.
The original widening case must preserve the linked final cell and both sets of combining characters and family emoji at every chunking.
The receipt keeps the 390 original comparisons under `cases` and 20 additional comparisons under `reflow`.
Each group has a separate digest of the encoded operations.
Widening from 12 to 48 columns preserves 144 combining sequences and the final unlinked marker.
Narrowing from 48 to 16 columns preserves 96 two-digit links to 48 destinations and the final unlinked marker.
The historical driver can record 64 distinct destinations.
These checks cover ordinary reflow.
They cannot certify the upstream page capacity fixes.
Only a successful exit with a new `verified.json` in the printed directory counts.
A failed build can still leave partial files there.

Check page growth independently in the upstream source for [issue 15462](https://github.com/ghostty-org/ghostty/issues/15462).
Verify the signed checksum list and both source archive digests against `yen-vt/vt-inputs.json`.
Extract the source and dependencies as siblings in a fresh ignored audit directory.
From the extracted source, use the pinned Zig version and a new local cache.

```sh
set -eu
cache=$(mktemp -d ../vt-test-XXXXXX)
ZIG_GLOBAL_CACHE_DIR="$PWD/$cache/global" zig build test-lib-vt \
  --system ../libghostty-vt-1.1.0-deps --cache-dir "$cache/local" \
  -Demit-lib-vt=true -Dtest-shards=1 -Dtest-filter='graphemes pack worse in row order' \
  --summary all > "$cache/build.log" 2>&1
driver=$(find "$cache/local" -type f -name ghostty-vt-test)
test -x "$driver"
"$driver" > "$cache/names.log" 2>&1
for action in 'increaseCapacity' 'resize (no reflow) more cols'
do
  grep -F " terminal.PageList.test.PageList $action when graphemes pack worse in row order...OK" "$cache/names.log"
done
```

Zig can report success even when the filter matches neither named test.
Repeat with an unmatched filter in a fresh cache and require the name check to fail.
These source tests complement the paired streams and cannot certify the framework linked into the app.

Run the [issue 15462 pane stream](../yen-vt/Tests/YenVTTests/RenderTests.swift) against the pinned framework in both pane modes.
The test writes nine clusters in the order and lengths of the upstream no-reflow case.
It verifies that wraparound is off and compares each cell byte for byte before and after widening from 10 to 300 columns.
The pane exposes the text and geometry, while only the source tests force and inspect the internal page capacity.
Keep this stream separate from the historical engine comparison.

#### Check the VT pane

Use the same release directory and ignored workspace as the comparison.
Prepare the YENKit artifact from `yen-app/engine.json` first.
The pane runner verifies the vendored `zmx` against `yen-terminal/.zmx-baseline` and includes both in the input record.
[Session tests](../yen-vt/Tests/YenVTTests/HostSessionTests.swift) run that helper in private directories and count lines read by the child.
Keep the pinned JetBrains Mono package in the engine’s Zig cache for the contextual glyph test.
The runner checks the font digest, copies the file into test storage and checks it again after testing.
Core Text reads the file without registering the font on the Mac.
Both runners use [the same release pin](../yen-vt/vt-inputs.json).
The 1.1.0 headers add Win32 input mode 9001 and key event accessors.
Leave that mode disabled on macOS.
The [key encoder](../yen-vt/Sources/YenVT/InputEncoder.swift) borrows the text until encoding finishes.
If the buffer fills, retry once with the size the encoder reports before releasing the text.
[`KeyMatrixTests`](../yen-vt/Tests/YenVTTests/KeyMatrixTests.swift) compares its bytes for the keys of 14 keyboard layouts with the bytes of Ghostty's own encoder.
Run [the generator](../yen-vt/Tests/Keys/engine-keys.sh) again after a change of the engine pin or of the way the app reads a key.
A long composition can exceed the initial buffer.
When a program asks for associated text, the encoded key can also exceed the length of the original text.
The new mouse shift capture and modifyOtherKeys queries are optional.
Test their values before using them for input dispatch.
The pane runner copies trusted package sources into a fresh directory and generates the Swift version there.
It runs SwiftPM with its nested sandbox disabled and a temporary home.
Metal's API validation is on, so a draw with an unset shader buffer or sampler ends the run, and a log without Metal's own line about it fails.
That validation does not report an unset texture.
In the resize tests, yield the main actor while waiting for a shell reply.
The shell can need a queued resize or key event on that actor to finish its reply.
Use the same default for the child’s `TERM` and the `XTGETTCAP TN` reply.
An explicit child override changes the environment only.
The terminal still reports its own capabilities.
Pass the bundle's `Resources/yen` directory and host version to [withTerminalEnvironment](../yen-vt/Sources/YenVT/LaunchEnvironment.swift).
It sets `YEN_RESOURCES_DIR`, points `TERMINFO` to the sibling directory for [the bundled entry](04-security.md#terminal-identity) and removes inherited `VTE_VERSION`.
A nil resource directory sets the default to `xterm-256color` and leaves explicit paths alone.
A supplied path preserves the configured name (default `xterm-yen`) without checking whether the terminfo entry is usable.
The [configuration reader](../yen-vt/Sources/YenVT/ConfigurationFile.swift) accepts bytes or a UTF-8 string and a source label.
It opens no files and preserves every valid entry, including unknown keys, repeated assignments and their source lines.
The [scanner](../yen-vt/Sources/YenVT/ConfigurationScanner.swift) preserves malformed tokens as bytes until the reader decides how to handle them.
The text entry list omits undecodable tokens and never substitutes replacement characters.
It reports the line for invalid UTF-8 in font families, styles, size, features, codepoint maps and the Option setting.
Surrounding valid assignments still apply.
The [file loader](../yen-vt/Sources/YenVT/ConfigurationFileLoader.swift) starts from explicit absolute path bytes.
It reads regular files in chunks and closes them even when the scanner stops early.
The [include queue](../yen-vt/Sources/YenVT/ConfigurationTraversal.swift) expands relative entries from the declaring directory.
Resolve the open descriptor before comparing path bytes so symlinks take effect before parent segments.
Only a missing relative target permits lexical resolution.
If the declaring directory cannot be opened, reject the relative path without consulting the process working directory.
The explicit root still permits independent absolute includes.
A failed directory open during recursive loading stops the remaining queue.
An unreadable target in an accessible directory affects only that entry.
Record every resolved include attempt before opening it, even an optional missing file.
A reset replaces the list without rewinding the index of the next include.
An empty explicit file adds no settings error.
The library reads no files until the caller requests a load.
The [root selector](../yen-vt/Sources/YenVT/ConfigurationRoots.swift) captures the host directories and bundle identifier at startup.
A nonempty `YEN_CONFIG_PATH` selects a single explicit file after trimming whitespace.
The release bundle otherwise reads `config` and `config.yen` under the XDG directory, then under Application Support.
The `+actions` do the same in every bundle, with the folder of that bundle in Application Support, so a Debug or verify copy never writes the installed app's file.
For `+edit-config`, the shell interprets the configured editor and its options.
YEN passes the configuration path as one literal argument, including whitespace and apostrophes.
In Application Support, a nonempty regular `config` takes precedence over an unavailable or empty `config.yen`.
Other bundles read their own Settings file.
Each full reload rechecks the files and starts from fresh defaults.
Read all selected roots before processing includes, since a later root can clear the pending list.
Resolve the [theme](../yen-vt/Sources/YenVT/ConfigurationTheme.swift) from the resulting traversal and the selected appearance.
Use the user theme directory before the packaged YEN directory.
Keep startup [theme repair](02-design-system.md) and reset consistent with that lookup order.
Only a missing file permits the next location.
In a light and dark pair, check escape syntax in both names and decode only quoted names.
Absolute and home-relative paths select a file directly.
Ignore nested theme and include directives inside a theme.
Replay the original settings once over the theme, including values with bytes outside UTF-8.
Build shortcuts, font settings and modifier rules from the resolved file.
Keep the cause and source line of a read failure separate from syntax diagnostics.
An appearance change can reuse the traversal and reopen the theme.
A full reload starts again from the roots.
[Color settings](../yen-vt/Sources/YenVT/ConfigurationColors.swift) retain the last valid value and its source line for each role and palette slot.
Use the library parsers for RGB values, X11 names and palette entries.
The palette parser reports an out-of-range index as an invalid value.
Keep its original bytes and line number.
For a color or palette key, an empty assignment restores the default or clears the full palette.
A missing value is an error.
The legacy flags `cursor-invert-fg-bg` and `selection-invert-fg-bg` follow the engine's boolean rules.
A bare or enabled flag sets both roles to cell colors and records the line for each.
A disabled flag leaves previous colors in place.
An empty or invalid flag reports an invalid value with its source line and raw bytes.
The engine can label the same legacy key as unknown.
Send foreground, background, the fixed cursor color and palette overrides to the terminal.
Build each palette from the library defaults and the current overrides, so a removed entry returns to its default.
An active OSC 4 color stays in effect until OSC 104 reveals the latest default for the slot.
Keep cell-relative cursor and selection colors for drawing.
Resolve cursor fill and block text from the unselected cell at the actual cursor column, after inverse video.
A program's OSC 12 color takes precedence until OSC 112 restores the current default.
Keep cursor colors with the captured frame during synchronized output.
The engine reserves two bytes of its 4,096-byte line buffer for an option prefix.
A carriage return counts toward the remaining 4,094 bytes, but the line feed does not.
An overlong line stops that file and retains its origin as a warning.
Count setting errors separately, as the engine excludes this warning from its diagnostics list.
The [font settings](../yen-vt/Sources/YenVT/ConfigurationFonts.swift) keep ordered family names and a separate style for each of the four faces.
An empty family resets only that face.
After replay, a face with no families inherits the final regular list and its source lines.
A style can be the default, disabled or a named style.
Reporting a missing value leaves earlier assignments intact.
The [font feature list](../yen-vt/Sources/YenVT/FontFeatureSetting.swift) keeps repeated tags in order and clears configured features on an empty assignment.
The shaper’s defaults stay separate from that list.
The [font variation reader](../yen-vt/Sources/YenVT/FontVariationSetting.swift) accepts four raw bytes for the axis tag, including bytes outside UTF-8.
It parses the number separately and preserves repeated coordinates in order for each face.
An empty assignment resets that face alone.
A missing or invalid value reports its origin and leaves earlier coordinates intact.
The reader preserves nonfinite values that the engine accepts.
Variations and numeric actions use the [same floating-point syntax](../yen-vt/Sources/YenVT/ConfigurationFloat.swift).
It accepts ordinary NaNs and infinity, and rejects signaling NaNs and payloads.
Compare hexadecimal coordinates with more than 16 significant digits against the pinned engine when updating Zig.
Its rounding can differ from Swift’s by one representable value.
The physical renderer applies variations in file order before font features.
It clamps each value to the bounds of its axis and maps NaN to the lower bound.
An unsupported intermediate tag has no effect.
An unsupported final tag restores the original face, matching the pinned CoreText path.
The [Option key setting](../yen-vt/Sources/YenVT/OptionAsAltSetting.swift) accepts one decoded value at a time.
An empty value resets the override and an invalid assignment preserves the previous value.
The default maps both Option keys to Alt for US and US International layouts only.
For [programmatic keys](../yen-vt/Sources/YenVT/KeyInputSynthesis.swift), supply both the physical modifiers and the modifiers that remain after Option translation.
Keep Control and Command available to the encoder.
A release retains the unshifted code point and carries no text.
Navigation keys, F1 through F20 and unknown keys bypass layout translation.
Programmatic volume keys retain their layout codes without registering hardware media keys.
Keep private-use characters from the layout outside AppKit's function key range.
AppKit marks arrows as numeric pad events even when Num Lock is off.
Only the physical Num Lock key selects that key code.
Compare each encoded sequence and the complete PTY transcript, including keys silent in one protocol.
An identity check must read both the child environment and the capability reply when the configured name differs from the default.

[Shell setup](../yen-vt/Sources/YenVT/ShellPreparation.swift) takes a resolved local executable with literal arguments, or a configured command through `hosted`.
A `direct:` command keeps its words literal and runs without a shell, until shell setup adds arguments to it.
`hosted` works in the engine's order: bundle paths, shell setup, the app's overrides, the [session](../yen-vt/Sources/YenVT/SessionPreparation.swift), then login.
It keeps the words it does not change as they were typed, because the engine joins them again without their quotes.
Pass a vetted environment, a nonzero surface ID, the program version and only verified bundle components.
The host rejects distinct configured environment names if Swift would merge them into one dictionary key.
The host reads at most 10 MiB per `input = path:` file and rejects pipes and other nonregular files.
Disabling every shell feature clears the inherited `YEN_SHELL_FEATURES` before app overrides.
Before child overrides, the host must match the embedded engine's launch cleanup.
With `__XCODE_BUILT_PRODUCTS_DIR_PATHS` present, remove that marker, `__XPC_DYLD_LIBRARY_PATH`, `DYLD_FRAMEWORK_PATH`, `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `LD_LIBRARY_PATH`, `SECURITYSESSIONID` and `XPC_SERVICE_NAME`.
Drop the app's `LANGUAGE` setting only for a desktop launch.
Use the same account home for Bash history and the child, unlike the engine, which reads the app's `HOME`.
For a shell launch test, start the executable from a shell and leave `YEN_MAC_LAUNCH_SOURCE` unset or set it to `cli`.
An unknown value such as `shell` selects `.app` for window activation, so the shell launch may never open a pane.
Drop an inherited `YEN_MAC_LAUNCH_SOURCE` before applying explicit child overrides so nested launches can determine their own origin.
Discard the inherited session name and helper together, because they name the session of the pane that started the app.
Pass the selected pane's name and optional saved helper only through host overrides.
A new name alone must use the bundled helper, and a saved helper counts only at an absolute path that exists.
Before login, the wrapper must consume `ZMX_SESSION`, `YEN_PERSISTENT_SESSION_ZMX` and `YEN_PERSISTENT_SESSION`, even for a plain shell.
For a pane in a session, ask the terminal that `<ZMX_DIR>/<name>.tty` names whether a program reads a password, because `zmx` keeps the pane's own terminal raw.
Use that terminal only while the session's own program is on it: a record can outlive a killed helper, and the system gives the terminal to another program.
Prepare the inner command once, before adding a login or session wrapper.
Start local launch without login, prepare the child, then call [preparingLocalSession](../yen-vt/Sources/YenVT/SessionPreparation.swift) once, even without persistence or a local account.
It removes the session settings, attaches the session and applies login.
Pass the resolved account and its hushlogin setting when available.
With an account, `login -flp` keeps the selected directory.
Shell text and injected Bash or Nushell arguments run as a login shell through Bash, or through `/bin/sh -c` without an account.
A direct command stays literal, even when it names `/bin/sh` or the environment contains integration flags.
To start zsh, fish or Elvish as a login shell, pass it as shell text and select its integration by name, because detection sees `/bin/sh`.
Injection quotes each argument separately.
The retained engine joins arguments and loses empty ones.
The outer interpreter sees one quoted helper path and one quoted Bash command.
Inside the session, Bash uses `exec -l` to start the requested program as a login shell.
Without a usable session, the shell keeps its ordinary login behavior.
Supply only session settings vetted by the host and the same bundle inventory used for the child.
A valid name has 1 to 64 ASCII letters, digits or hyphens.
Prefer the recorded executable to the current bundled one, and pass each argument literally.
Unlike the retained existence check, a helper must resolve to an executable regular file.
Use the plain command if neither helper is usable.
Report a tty record path only for an absolute socket directory.
The daemon creates that record.
Neither a launch plan nor a record path proves the session attached.
For startup input, wait for raw mode and match both ends of the Unix socket between the foreground client and the daemon.
Only the client that parented the daemon sends the input, ahead of any queued keystrokes.
A join can replace labels and replay the creation message, so neither identifies the creator.
If the connection cannot be verified within 20 seconds, discard queued input, stop the stalled attachment and report the failure.
Limit forced cleanup to the outer process group while the pane still owns its session leader.
The persistent daemon and its programs run separately.
A missing input file blocks a new command but permits a join to a live session.
In that case, pass `/usr/bin/false` as the creation command in case the session ends before attachment.
Select detection, a specific shell or no integration.
Only inject a loader after the host verifies the selected component.
Call `ShellResources.inventory(in:)` on the trusted bundle, or pass its resolved Resources directory.
The inventory requires a searchable `yen` directory and a populated `terminfo/78/xterm-yen`.
The shell scripts and their dependencies must be readable regular files in the selected bundle.
Fish and Nushell must also be able to list their vendor directories to discover those scripts.
The Bash loader also needs `bash-preexec.sh`, and the executable `bin/yen` needs `lib/common.sh`.
A missing dependency disables that component even when the shell mode is explicit.
The inventory checks local availability only.
Keep the signed payload checks separate.
Detection leaves Apple's `/bin/bash` alone.
Forcing Bash prepares the environment even there, but that shell can ignore the POSIX startup file.
Bash scans options through script names until a standalone `-` or `--`.
The loader receives the startup flags and the file selected by the last `--rcfile` or `--init-file`.
An explicit POSIX mode or a command option cancels the rewrite.
For zsh, save any prior `ZDOTDIR`.
For fish, Elvish and Nushell, prepend the shared integration directory to `XDG_DATA_DIRS`.
The loader removes that entry and keeps the others in order.
In Elvish this happens when the user [imports the module](12-commands.md#shell-integration).
Nushell also imports the module at startup, except in command and language server modes.
Pass each argument literally, including empty strings.
Apply explicit settings after those defaults and set `PWD` from the selected working directory.

Pass trusted shell syntax as a shell command and literal arguments as a direct command to [local launch](../yen-vt/Sources/YenVT/ShellLaunch.swift).
The [process](../yen-vt/Sources/YenVT/PTYProcess.swift) rejects null bytes, invalid environment names and incomplete argument or environment allocations before spawning.
The direct pane [opens its terminal itself](../yen-vt/Sources/YenVTPTY/yen_vt_pty.c), because `forkpty` can hang for ever: the kernel can give a new terminal the number of one whose `/dev` node is not removed yet, and `grantpt` never returns for a terminal without a node.
A start uses only a terminal with a new node and tries the next one otherwise.
Two starts at the same moment can want the same number, and the kernel then answers the loser with its internal errno -6 (`EREDRIVEOPEN`), so that start opens again.
The app's pane starts its child on a queue of its own, as the engine does, so a slow start holds neither the app nor another pane.
That queue also checks the working folder, because a dead network volume may never answer, and a folder that is gone does not stop the pane.
It reads the files of the `input` setting, which must be regular files, so a named pipe is refused without waiting for a writer.
Input and size changes before the child exists reach it when it arrives.
A close cancels a start that has no child yet: it stops a file read at its next part and waits for nothing.
Once the start opens the terminal, the kernel can already hold a child, so a close waits up to 2 seconds for it on a worker queue and then reports a close without a status.
A child that arrives after its pane is gone ends at once.
The child waits for the master reader to register, and it asks whether its pane is still there, before starting the requested executable.
It replaces itself with `POSIX_SPAWN_SETEXEC` and passes only standard input, output and error through `POSIX_SPAWN_CLOEXEC_DEFAULT`.
An open descriptor can exceed the current file limit, so a loop up to that limit cannot guarantee isolation.
Registration and cancellation share one pipe writer.
Only the first callback sends a decision and closes the pipe.
Both sides open with close-on-exec, so starts need no lock between them.
If setup fails after the fork, the parent closes the master and reaps the child before returning the error.
Launch errors identify preparation, the terminal and fork (`forkpty`) or master setup and preserve the original error number.
The descriptor test holds one child at this point while it cancels another pane and starts six more processes.
It checks the waiting child's output and exit status, then compares open PTYs and pipes with the original set.
While a shell stays open and the parser keeps up, the master must be the only extra PTY or pipe descriptor.
The parser queue holds up to 64 KiB including its active chunk, and an exiting child may add one more chunk.
Output that arrives while the parser works waits and goes over as one batch.
Darwin discards unread PTY output 0.6 seconds after the last child-side descriptor closes.
Once the queue is half full the pane opens one child-side descriptor of its own, so the kernel keeps the tail until it is read.
It closes that descriptor when nothing is left to read, because the output cannot end before then.
Darwin also keeps an exiting child from being reaped until its terminal drains.
A full queue therefore checks every 50 ms for an exiting child and reads its tail, so the exit is reported while the parser still stalls.

A pane that closes keeps its own end of the terminal until its child is reaped, in the same order as Ghostty.
An ending session leader takes away every terminal with its number, so a pane that got the number too early lost its terminal.
`terminate` hangs up the child's group and throws unread output away, so a child's end never waits for the parser.
After the grace period it sends SIGKILL to the recorded child if it still runs.
Closing a pane does not send end of input before hanging up.
Never inject the terminal’s EOF key on close.
In canonical mode it can deliver an unfinished line, and in raw mode the program receives the byte as data.
For a reader that saves at EOF, finish input explicitly and wait for the program to exit before closing.
For example, press Control-D at an empty line in canonical mode if that is the configured EOF key.
Never call `revoke` on a terminal: a trial that did so to end a program's input blocked every new terminal of the Mac for almost 10 minutes.
A revoke waits in the kernel until no program is inside a call on that terminal, and it does not wake a program that waits to write.
`ttyname` looks at the entries of `/dev` in turn, so each new shell then waits at the blocked one.
The kernel makes the same call when a session leader exits, so a pane goes on reading in small steps while its shell exits, and it flushes until the child is gone when it closes.
If the child belongs to another user and refuses the signal, the pane closes its end first, which hangs it up.
As in the engine, a reader that itself does not run in those 0.6 seconds can lose at most the last 1 KiB.
The [exit tests](../yen-vt/Tests/YenVTTests/ExitTailTests.swift), [live close tests](../yen-vt/Tests/YenVTTests/LiveCloseTests.swift) and [held terminal tests](../yen-vt/Tests/YenVTTests/HeldTerminalTests.swift) cover this.
Parsing starts only after the pane wires the reply path.
The final output callback precedes the end-of-output notification.
A separate queue watches child exit because a busy parser can delay output delivery.
The terminal queue serializes grid changes with PTY resizes.
Resize the PTY first because reversing terminal reflow cannot restore discarded text.
If the terminal rejects a size, restore the previous PTY size and report the failure.
The process observer queues only exit and end-of-output events, so terminal traffic cannot delay cleanup with unrelated callbacks.
Other subscribers still receive the full event stream.
The host receives one exit event, including during teardown.
A successful `waitForExit` means the event has entered the queue, though its handler may still be waiting.
Wait for both exit and end of output before reading the final screen.
The offscreen exit test samples a pixel in each of 48 image placements before and after the child writes 65,540 bytes.
It repeats the write with a pause after 32,768 bytes.
The renderer resumes the child and checks that the PTY reads more bytes before it finishes preparing the same frame.
The test reads back that frame and checks each placement.
It checks the byte count, the text left in the scroll region and the release of file descriptors after Metal initializes its pipeline cache.
The [resize tests](../yen-vt/Tests/YenVTTests/ResizeConsistencyTests.swift) compare a live pane with the library on both screens.
The [redraw tests](../yen-vt/Tests/YenVTTests/PaddedMetricTests.swift) check the bar cursor and compare the whole texture, including padding, after a partial redraw.
The [key tests](../yen-vt/Tests/YenVTTests/HostKeyTests.swift) change the surface scale while Command is down.
They verify the explicit release before focus loss and check that losing focus sends no duplicate.
These checks leave the move between physical displays to the live walkthrough.
Run `bun test tests/735-vt-pane.test.ts` to verify both sides of the limit and the child’s foreground terminal.

Use a Mac that permits PTYs and POSIX shared memory.

```sh
bun scripts/rebuild/133-vt-pane.ts "${VT_RELEASE:?set VT_RELEASE}" .security-audit/vt-replay both
```

The two static archives define the same sanitizer handlers.
Keep VT in a separate dynamic library with an explicit export list.
The Debug library exports only the symbols of the `YenVT` module, so no library symbol can meet one of YENKit.
The [link check](../scripts/rebuild/lib/vt-coexist.ts) also inspects internal definitions for the test renderer, its caches and its bitmap.
Hiding a reference type from the export list still fails that check.
The app imports the module that the same build emits.
The [test host](../yen-vt/Debug/Host.swift) links both engines, reads the YENKit version and drives `HostPane` as the app does.
At startup it checks carriage return, overwrite and readback on an 80 by 24 VT terminal without opening a PTY or starting a child.
Use `link` for the startup check alone.
Before either native suite, the host opens isolated test panes and checks input, resize, focus, titles, final output, a forced close and teardown.
A direct pane starts when it has a window and space for one whole cell.
A restored background tab may get no layout, so a pending launch falls back to the last size or the engine's starting size after 1 second.
Closing a split or window before its program runs cancels the command even if Undo retains the view.
Undo and Redo omit canceled panes.
The engine can restore a split closed before launch.
Direct panes deliberately leave it closed so that Undo cannot start a canceled command.
Moving a split or hiding it behind a zoomed neighbor keeps the launch and any running child.
The native host checks the first PTY size in cells and pixels, the cell-size reply, the child PID and the frame after resize.
It uses the pinned 16-point face at both scales.
Closing a pane detaches its drawing view immediately.
After a natural exit, the pane can refit the final screen once both the exit status and output end arrive.
That fit resizes only the terminal and follows the library’s usual reflow and clipping rules.
It never reopens the PTY or starts another shell.
The [close callback](../yen-vt/Sources/YenVT/PaneLifetime.swift) waits for child exit, output end and the worker's matching close result.
A late observer gets the same answer.
Check the open descriptors separately because a callback can precede descriptor reclamation.
Use `strict` or `tsan` to diagnose one mode.
Keep the release fingerprint checks intact.

Each full pane run needs a successful exit and every regular test in `swift.log`.
The log names no suite, so the runner refuses two tests with one name before it builds, and names both files.
Each mode builds once, then runs 5 groups of suites at the same time from that build (`paneGroups`).
Each group is a process with its own home, temporary, scratch and evidence folder in the pane folder.
The last group takes every suite that no other group names, so a new suite always runs.
When one group becomes much slower than the others, move its longest suite.
Within a group, schedule one test at a time so synchronous CoreText lookups cannot occupy all Swift workers across suites.
Keep parallel calls inside the tests, including 32 independent font pages, overlapping resizes and PTY teardown.
`ProcessTests` is a group of its own.
This separates rapid shell launches from the event threads that earlier AppKit tests can leave running.
Under the sanitizer a plain `fork` can wait for ever: it stops the sanitizer, then waits for a lock of the system, such as the one of Objective-C or the locale, whose owner waits for the sanitizer.
So a sanitizer build of the [direct pane](../yen-vt/Sources/YenVTPTY/yen_vt_pty.c) stops only the sanitizer before the kernel's fork, and its child makes only system calls before it starts the program.
The strict build and the app use the plain `fork`. Only the strict half and `135` can therefore show a fault in the system's own fork handlers.
The sanitizer build calls private functions of macOS (`__fork`, `_mach_fork_child` and the handlers of `pthread_atfork`): a missing one stops its build or start, but check this child after an update of macOS or Xcode, because a changed one can fail without a clear sign.
`tests/735` reads the calls of that child from the compiler's syntax tree and fails on one that its list does not name.
The runner still takes a sample of each group each minute, and when the sample shows this deadlock it stops that group and runs it again, at most twice.
The stacks of a group that it stops stay beside the log of the group, as `<log>.stall.txt`.
Require each process to exit successfully and match its total, and require each test exactly once over all groups.
`swift.log` holds the raw output of the groups in their order, and `build.log` the build.
The regular suite skips exactly two tests that deliberately misuse a descriptor or race on the effect counters.
Each mode then runs its own skipped test alone against the same build and saves the result in `control.log`.
Strict mode must trap on the monitored descriptor with signal 5.
ThreadSanitizer must report the race in `EffectContext.saw`.
Require the isolated Swift test and its suite to finish before accepting that report.
A relaxed flag separates the writes in time without ordering them for the sanitizer.
A signal other than the sanitizer’s abort invalidates its control even after a matching report.
A control failure with the expected cause cannot clear a failed regular suite.
A denied shared memory operation leaves image handling unverified.
Keep `pane-inputs.json`, `swift.log`, `control.log` and `pane-verified.json` together from each successful run.
The input record identifies the archive, extracted framework, package files, engine manifest and runner by digest.
The verified record binds the input record, compiled package sources and both logs to the mode.
Accept the pair only when `both` or `pair` prints `VT pane pair verified` after matching input records and compiled files.
Two processes can run the modes at the same time, because each run has its own folder.
`133-vt-pane.ts pair <strict-dir> <tsan-dir>` then hashes both folders again and compares them with each other and the current tree.
For a library update, retain both folders and the replay receipt through [the vendor audit](../.agents/skills/update-yen/references/vendor-audit.md#the-library-vt-layers-3-6).
`scripts/lib/vt-proof.ts` checks the comparison and the pair against the same pinned archive.
The audit log must match both test counts and the digests of the replay and pane inputs.
An input record alone identifies an attempt.

A new pane test follows these rules, because each one has failed a run or changed something outside it:

- Write it as `@Test func`, `@Test(arguments:)` or `@Test(.enabled(if:))`, without `private` or a title; the runner refuses a form that it cannot read.
- While it waits for a frame, tick the display again and again, with a time limit.
  One tick can go to the frame before it, and then no other tick follows.
- Wait for what the program read, never for the terminal's echo, which can come first.
- Load a font from its bytes or its file.
  A request by the name of a font that is not installed can make macOS offer a download on the screen.
- Compare fonts of the two engines by name, family and size.
  Each engine makes its own font object, and two such objects are not equal.
- Give each test shell its own history, startup and configuration files; a private `HOME` alone is not enough.

#### Run the gates of a landing

[The batch](../scripts/rebuild/137-gate-batch.ts) collects the web, Bun, comparison and pane checks in one new folder.
Run the app tests and signed verification separately.
Omit the optional receipt to run a fresh comparison.
Receipt reuse checks the inputs, each comparison against the historical reference, reflow, key results and the cell probe.
A changed runner or missing evidence requires a fresh comparison.

```sh
bun --no-env-file scripts/rebuild/137-gate-batch.ts "${VT_RELEASE:?set VT_RELEASE}" .security-audit/vt-replay
```

The Bun suite runs alone, because some of its tests have short limits.
The two pane modes, React Doctor, the policy tests, the live checks and the comparison run together after it.
Commit first: the batch refuses a checkout with other files, because it proves a commit.
The tracked copies and the tests of the committed lists (`LISTS`) run first, so a list that is out of date stops the batch early.
The skip check then loads every test file without running its tests, and names each test that this Mac would skip, for example because a shell is not installed.
Change no file until the batch ends, and keep 40 GiB free.
The gates share one new temporary folder, which goes when the batch ends or fails.
The batch requires the exact candidate failures by file, test name and assertion digest.
It refuses an unexpected pass, a missing diagnostic or a timeout under a known name.
Compare the actual diagnostics with the unchanged base under the [checkpoint rules](todos.md#rules-of-the-phases).
Keep the baseline fixed until the signed evidence is renewed.
When the only other failures are tests that hit their time limit, it runs those files once more, alone and one after another.
The timed-out tests must pass alone.
The same candidate failures must recur with identical diagnostics, and every other test in the file must pass.
The summary lists both times.
The judge requires status 1 for a suite with failures and status 0 for a clean suite.
Use the declared release gates to verify a clean candidate.
Run the whole Bun suite on the final commit of a landing: some tests read every Swift test and document, so a selection of test files misses them.
Use `refs/heads/rebuild` in a range, because `rebuild` also names a folder.

#### Test families of a direct pane

These families must be covered before direct panes become the default, and 22 (actions of the executable) and 25 (crash records) before the signed build.
Each control is a test that fails when its comparison is wrong, or a break of the code that made the named test fail.
A family is open while one part of its tests is missing.
[`796`](../tests/796-test-families.test.ts) keeps the names true.

| Family | Tests | Control |
| --- | --- | --- |
| 1 Terminal streams | `733`, `PaneStreamTests.randomOutputLeavesTheStateOfTheLibrary`, `PaneStreamTests.aProgramLeavesTheStateOfTheLibrary` | Library 1.0.2 crashes in `733`; `734` refuses a changed input; a reader that loses the last byte of a large read fails `PaneStreamTests.aProgramLeavesTheStateOfTheLibrary` |
| 2 Frames against Ghostty | `DirectFrameTests.thePageOfTheFrameComparisonIsTheSameOnBothEngines`, `TextReferenceTests.plainTextMatchesTheEngine`, `RenderReferenceTests.ligatureCrossesABackgroundChange`, `CustomShaderPassTests.timeAndCursorShadersMatchTheEngine` | `TextReferenceTests.comparisonFindsOneChangedPixel` |
| 3 Fonts | `TextReferenceTests.fallbackTextMatchesTheEngine`, `TextReferenceTests.emojiMatchTheEngine`, `TextReferenceTests.wideLigaturesMatchTheEngine`, `TextReferenceTests.spritesMatchTheEngine`, `770` | `TextReferenceTests.comparisonFindsOneChangedPixel` |
| 4 Colors, padding and background | `ColorBlendingTests.contrastMeasuresTheConfiguredColorSpace`, `BackgroundImageTests.fitPositionRepeatAndOpacityMatchTheEngine`, `BackgroundOpacityTests.onlyTheDefaultBackgroundIsTranslucent`, `PanePaddingTests.extendedPaddingHasTheColorOfTheNearestCell`, `PaintSettingsTests.textBelowTheMinimumContrastBecomesBlackOrWhite` | Without the minimum contrast, `PaintSettingsTests.textBelowTheMinimumContrastBecomesBlackOrWhite` fails |
| 5 Keys on other layouts | `KeyMatrixTests.eachLayoutSendsTheBytesOfTheEngine`, `DirectSurfaceTests.optionAsAltReachesTheInputMethodAsAPlainKey` | `KeyMatrixTests.theReversedOptionSettingChangesTheBytes`, `KeyTests.negativeControlSkippedReapplyLosesOptionAsAlt` |
| 6 Input methods | `DirectSurfaceTests.aCompositionTypesOnlyItsResult` (dead keys, Japanese, Korean, Chinese), `DirectSurfaceTests.textWithoutAKeyReplacesTheMarkedText`, `DirectSurfaceTests.aHeldBackspaceEditsTheMarkedTextOnly`, `DirectSurfaceTests.theCandidateWindowHasTheSamePlaceOnBothEngines` | When a key that commits and marks text loses its commit, `DirectSurfaceTests.aCompositionTypesOnlyItsResult` fails |
| 7 Mouse, focus and paste | `HostPointerTests.theWheelFollowsItsMultipliers`, `PanePointerTests.aDragHeldAboveTheTopScrollsAndExtendsUntilTheRelease`, `HostPaneTests.aProgramHearsBothFocusChanges`, `HostPasteTests.unsafeTextAsksAsTheSettingsSay` | Without the force press, `HostPointerTests.aForcePressSelectsTheWordAndEndsTheDrag` fails |
| 8 Selection and copy | `HostWordTests.aWordCrossesASoftWrap`, `PanePointerTests.optionDragSelectsARectangle`, `HostPointerTests.aFinishedSelectionIsCopied`, `HostPointerTests.theRightButtonLeavesTheMenuToTheAppUnlessSetOtherwise` | When a release copies nothing, `HostPointerTests.aFinishedSelectionIsCopied` fails |
| 9 Search | `LiveSearchTests.aMillionMatchesAreCountedAndMarkedWhileOutputGoesOn`, `HostSearchTests.eachSearchActionAnswersAsTheEngine`, `DirectSurfaceTests.theSearchFieldFindsTextInAPane` | `ExecutorTests.negativeControlSearchTickOnTheQueueIsCaught` |
| 10 Links | `LinkPatternTests.aLinkIsFoundInItsText`, `HostLinkTests.aLinkIsShownWhileCommandIsDownOverIt`, `HostLinkTests.aClickOpensTheLinkUnlessThePointerMoved` | `LinkPatternTests.otherTextHasNoLink`; when a release does not ask about a drag, `HostLinkTests.aClickOpensTheLinkUnlessThePointerMoved` fails |
| 11 Accessibility text | `DirectSurfaceTests.voiceOverReadsTheSameInBothEngines`, `DirectSurfaceTests.accessibilityCountsUTF16Units` | With lines counted in characters, `DirectSurfaceTests.accessibilityCountsUTF16Units` fails |
| 12 Life of a program | `ManyPanesTests.panesKeepTheirTerminalsAndHistoriesApart` (40 and 100 panes), `SessionPreparationTests.injectedBashEntersLoginAfterEitherWrapperAndPreservesArguments`, `ExitTailTests.realPaneKeepsTheLastWriteWhileTheParserIsBlocked` | When terminals with a descriptor above 90 stay open, the case of 100 panes of `ManyPanesTests.panesKeepTheirTerminalsAndHistoriesApart` fails |
| 13 Resize and reflow | `733`, `ResizeConsistencyTests.aLivePaneReflowsAsTheLibrary`, `ResizeConsistencyTests.overlappingResizesAgreeWithChildAndSizeReport`, `HostSettingsTests.aReloadFitsTheGridToANewFontSizeAndPadding` | Library 1.0.2 crashes in `733`; when a pane stops at 8 columns, `ResizeConsistencyTests.aLivePaneReflowsAsTheLibrary` fails |
| 14 Scrollback | `DirectSurfaceTests.aLimitKeepsTheSameHistoryOnBothEngines`, `ManyPanesTests.panesKeepTheirTerminalsAndHistoriesApart` (40 panes of 5,000 rows), `HostProgramSettingsTests.anIdlePaneCompressesItsHistoryWhenAllowed` | `ScrollbackTests.negativeControlDefaultLimitKeepsLittle` |
| 15 Images | `DirectFrameTests.thePageOfTheFrameComparisonIsTheSameOnBothEngines`, `ImageStorageTests.aNewPaneStoresImagesUpToItsLimit`, `PaneImageTests.imageThatScrolledPartlyAwayKeepsItsPlace` | An image one pixel further changes its row in `DirectFrameTests.thePageOfTheFrameComparisonIsTheSameOnBothEngines` |
| 16 Clipboard | `HostClipboardTests.anAllowedReadServesTypesAndTheirList`, `HostClipboardTests.aWriteWaitsForThePerson`, `HostClipboardTests.aDeniedWriteChangesNothing`, `HostPolicySettingsTests.aReloadChangesWhatAProgramMayDoWithTheClipboard` | `ClipboardTests.negativeControlClipboardWaitingForTheHostIsCaught` |
| 17 Query replies | `HostProgramSettingsTests.aFreshPaneAnswersEachQueryAsTheReferenceRelease`, `HostSessionReplyTests.aProgramGetsEachReplyOnce` (with and without a session) | `IdentityTests.negativeControlLibraryDefaultsDiffer`; when only a pane in a session names another version, the session case of `HostSessionReplyTests.aProgramGetsEachReplyOnce` fails |
| 18 Synchronized output | `RenderHoldTests.holdKeepsThePreviousFrame`, `RenderHoldTests.holdTimesOut`, `RenderWorkerTests.heldFrameWakesAtDeadline` | `RenderHoldTests.negativeControlNoCallbackShowsHalfFrame` |
| 19 Threads and teardown | `ThreadingTests.concurrentUseFromManyThreads`, `TeardownTests.forceClosingAFloodingPaneThenDroppingIt`, `DirectSurfaceTests.releasingTheViewEndsItsChild` | `ThreadingTests.negativeControlBypassingTheQueueRaces`, `TeardownTests.negativeControlClosingAMonitoredDescriptorTraps` |
| 20 Configuration | `ConfigurationValuesTests.vtConfigurationValuesAgreeWithTheEngine`, `TypedConfigTests.changedSettingsAreTheEngineValues`, `755` | `ConfigurationValuesTests.vtConfigurationComparisonFindsOneChangedDefault` |
| 21 Key bindings | `HostKeyTests.theDefaultBindingsWork`, `HostKeyTests.aBrokenSequenceSendsItsLeadersThenTheKey`, `HostKeyTests.aKeyTableAppliesUntilItIsLeft`, `AppKeysTests.theAppDoesTheWorkOfEachKeyAsTheEngineDoes`, `755` | `AppKeysTests.theComparisonFindsOneKeyThatDiffers` |
| 22 Actions of the executable | `CLIAnswersTests.vtCLIActionAnswersAsTheEngine`, `CLIAnswersTests.vtCLIActionDrawsAsTheEngine`, `805`, `169`, and [script 146](#build-without-the-engine) on the built app | `805` refuses a changed answer, a missing theme and an app that knows no action; script 146 refused an app without its font, one without a theme and one that opens the hidden actions |
| 23 Shell start | `HostShellTests.zshLoadsTheBundledIntegration`, `HostShellTests.theConfiguredFeaturesReachTheShell`, `DirectSessionTests.theShellGetsTheSameArgumentsAndEnvironment` | Without YEN's zsh start folder, `HostShellTests.zshLoadsTheBundledIntegration` fails |
| 24 Password prompts | `HostEventTests.aPasswordPromptReportsItsStartAndEnd`, `HostSessionPasswordTests.theSessionsTerminalAnswersForThePane`, `DirectSurfaceTests.aPasswordPromptHoldsSecureInputWhileItsPaneHasTheFocus` | `HostSessionPasswordTests.withoutTheRecordNoPromptIsSeen` |
| 25 Crash records | `CrashActionTests.theNamedThreadEndsTheApp`, `CLIAnswersTests.vtCLICrashReportListsTheReportsOfTheSystem`, `CLIAnswersTests.crashReportsShowNoControlBytesAndNameAFolderThatDoesNotOpen`, `151`, `805`; a real crash waits for a guest | `805` refuses a list that names the report of another app |
| 26 Library pin | `LibraryTests.linkedLibraryIsThePinnedRelease`, `734`, `780`, `795` (a build without the engine holds one terminal library, and the built app names the pin as its library) | `734` changes the library and a header; `795` refuses an app with a second engine, with another version or with none |
| 27 Speed and memory | Open: every number against stock Ghostty. `CacheTests.unchangedRowsAreNotShapedAgain`, `737`, `748` | `CacheTests.negativeControlUncachedDrawerShapesEveryRow`, `748` |

The patch checks in `45` have these counterparts on direct panes.

- `ShellPreparationTests.pathDeduplicationUsesExactBytes` and `HostShellTests.zshLoadsTheBundledIntegration` check the command folder and PATH.
- `CLIAnswersTests.anActionOfACopyUsesTheFolderOfThatCopy` shares `BundleIDs.json` with the CLI and engine checks.
- `SessionPreparationTests.shellSessionKeepsTheLoginCommandInOneArgument` and `HostSessionPasswordTests.theSessionsTerminalAnswersForThePane` check the wrapped command and its terminal.
- `CLIAnswersTests.vtCLIActionAnswersAsTheEngine` compares default shortcuts and the public help, including the bindings for writing the screen and Shift+Enter.
- `ConfigurationValuesTests.vtConfigurationValuesAgreeWithTheEngine` checks the defaults for Undo, selection and AppleScript.
  `HostPointerTests.theRightButtonLeavesTheMenuToTheAppUnlessSetOtherwise` checks right clicks.

#### Check the pane's text

`TextReferenceTests` compares the pane's text with the engine's, pixel by pixel, without a screen, an app or the engine.
`yen-vt/Tests/Reference/text-cases.json` holds the texts, fonts, sizes and settings.
`text-reference.deflate` beside it holds the engine's place and mask for each glyph.
On a Mac without Osaka Mono, the tests read `text-reference-arial.deflate` for the engine's Arial Unicode MS fallback.
Both files contain the full set of cases.
The fixtures need no mirror, so they stay when the mirror goes.
After changing the cases or the engine pin, run the command on both font configurations.
Use `--check` to compare a new run with the saved one.

```sh
bun scripts/rebuild/136-text-reference.ts .security-audit/<ignored folder> --write
```

The script builds the engine's font code in a clone of the mirror and gives each font a name that no Mac has.
Fallback text uses the fonts of macOS, so a failed fallback test names the macOS build that drew the fixture.
The comparison covers the shape and place of each glyph, and not its color or the Metal output.

The size and place of each icon come from the engine's Nerd Font table.
After an engine update, run `bun scripts/rebuild/140-nerd-font-table.ts`; it fails when `IconRules.swift` is stale, and `--write` writes it again.

A glyph's ink ends at the engine's box: the whole pixels around the outline, with one more on each side for `font-thicken`.
CoreText can draw antialiased pixels outside that box at 1x, and the engine cuts them off.
The pane does the same, although they are part of the glyph, because the engine is the reference and an accepted difference could hide a later defect (decided under the delegated rebuild rulings).
The outline triangles have their own test, which allows one antialiasing sample of 16 for each pixel.

#### Check VT at Debug startup

Use the same ignored workspace and release directory as the pane check.
Choose a new work folder outside the repository under an existing parent.
The build records a scratch stamp and links the verified library by its absolute path.
Keep the printed pane directory in place for the lifetime of that build.
The hardened verify copy requires the external library to be signed by the same team.
An ad hoc signature on that library does not suffice.

```sh
bun scripts/rebuild/54-tracked-build.ts --config Debug --action build --work "${VT_WORK:?set VT_WORK}" --vt-release "${VT_RELEASE:?set VT_RELEASE}"
```

The executable must contain YENKit and bind every `YenVT` symbol strongly to the verified library.
Keep the pinned JetBrains Mono font beside that library; the build verifies its digest.
Panes still use YENKit until the setting is on, and a pane keeps the engine it started with:

```sh
defaults write <bundle identifier of the build> YENDirectPanes -bool true
```

`DirectSurfaceTests` checks a direct pane behind the app's own view, factory and delegate.
`DirectSessionTests` compares the shell and the session of a direct pane with those of an engine pane.
`DirectWindowTests` covers window and controller behavior.
`DirectFrameTests` draws the page of `129` with both engines and compares the pictures that they hand to macOS.
Its partial drags check selected text, changed cells, the selection background and exact restoration after clearing.
They cross styled and inverse text and approach the middle of wide characters from either direction.
`DirectMemoryTests` does the four steps of person group `6a` on a direct pane and reads `leaks` after rounds 10 and 50.
`TypedConfigTests` compares the Swift settings with the engine's values.
`AppKeysTests` compares the work of each key that no pane takes with the engine's, and runs the app's own shortcuts from a pane.
It leaves out key repeat, the modifiers of the right side, a second keyboard layout and input methods.
The other suites are native suites that open panes or read the settings, so both engines pass the same tests.
Run them without launching the app or using the screen:

```sh
bun scripts/rebuild/135-vt-app-tests.ts "${VT_RELEASE:?set VT_RELEASE}" .security-audit/vt-replay
```

The runner compares each passing test and suite with the selected source inventory and the final totals.
A skipped test, duplicate, missing result or incomplete summary fails the run.
So does a suite without a test, a suite listed twice, and a suite that leaves a pseudo terminal open, because all processes of a Mac share 511 of them.
The tool gives its process clipboards of its own, so a test names one through `YEN.DirectSurface.board` and never through `NSPasteboard.general`.
Each test tool has a unique bundle identifier under `com.yenchat.vt-app-tests` and its own preferences.
The engine scrolls on another thread after its action returns, so wait for the scroll before you compare the two engines.

`--direct-panes` makes direct panes and YEN's own configuration reader the default, and `YENDirectPanes` set to `false` then selects the engine.
When that setting changes while windows are open, both kinds of pane can be open together.
An `all:` key pressed in a pane on the engine then does not reach the direct panes; this ends when the engine goes.
With this option, `54` also builds `ReleaseLocal` for measurements that need an optimized app.
The `135` test tool uses `-Onone` and `DEBUG` with either backend.
The option stays off until every check passes on direct panes, and no other build has them.

Do not use this build for candidate evidence.
The private library contains upstream type names and ABI metadata.
The existing fingerprint gate rejects it in `Contents/Frameworks`.
Keep the library outside the shipping bundle and check the single-engine package with the unchanged gate.

#### Custom shaders

A custom shader is Shadertoy-style GLSL that arrives while the app runs, so the app needs a GLSL compiler.
The public library has none, so the pane links glslang and SPIRV-Cross at the versions Ghostty pins.
[The pins](../yen-vt/shader-inputs.json) hold each commit, the digest of its GitHub archive, the compiler and the digest of the built library.
The library is not in git, so each build of the pane builds it when it is missing or older than its pin, and that needs a network connection.
Another compiler version changes the bytes, and the build then stops.
After a reviewed change of a source, the translator or the compiler, run `scripts/rebuild/141-shader-library.ts --record`: it builds twice in two folders and writes the pins only when both results are equal.
The library shows one C function, because YENKit holds its own copy of both compilers under the same names.

The first shader reads the finished terminal with its padding, and each later shader reads the one before it.
No texture holds the previous frame, because Ghostty has none.
The passes exist only while the pane has a shader, and a hidden pane releases their textures.
With linear blending a shader reads and writes linear light, as in Ghostty.
[The expected pixels](../yen-vt/Tests/Effects/custom-shader.png) come from Ghostty's own translator and uniform code; run [the generator](../yen-vt/Tests/Effects/engine-shaders.sh) again when one of them changes.

A shader file can come from a stranger, so no file may end the app:

- A file has at most 4 MiB.
- glslang reads at most 262,144 tokens after macro expansion. It has no such limit itself, so [a patch](../yen-vt/Shader/glslang.patch) counts them, and that also bounds the nesting.
- The translator refuses a file that needs more than about 1 GiB of memory, and its thread has a 512 MiB stack, of which the deepest accepted expression needs less than a third.

A refused file gives an error with its name.
A file below these limits can still take minutes to translate or to compile.
Malloc then keeps part of the memory of the compilers in the process, as in the engine: a hidden pane with a shader of 36,000 lines holds 87 MB above the process without a pane, and 76 MB in the engine.
After a shader of 40 lines it is 22 MB and 25 MB, and more shaders add nothing (`manyShadersInARowDoNotKeepMemory`).
The pane shows the plain terminal until the shaders are ready and switches between two frames; a newer setting or a closed pane drops the late result.

The behavior differs from Ghostty in these cases:

- When Metal refuses the translated text, the pane shows the plain terminal; Ghostty shows an empty pane.
- A compiler message counts lines from the start of the user's file, without Ghostty's prefix.
- An animation pauses while a program holds synchronized output.
- `iCurrentCursor` of a bar cursor in the first column starts at x 0, not left of the grid.
- A shader sees a change of the cursor's visibility in the next frame, and while the cursor is above or below the screen also a change of its style. Ghostty shows both only after a row on the screen changes. `iPreviousCursorStyle` can therefore differ until the style next changes on the screen.
- Without `window-colorspace = display-p3`, the values of a shader and of a background image are sRGB; Ghostty shows them as Display P3, which is more saturated on such a screen.

A reload reads a shader or a picture again only when its name changed, as in Ghostty.
The app's log gets the error of a bad file; the pane then keeps its old picture and runs no shader.
Unlike Ghostty, the pane does not wait for these files, so its first frames can come without them.

#### Background image

ImageIO decodes PNG and JPEG, and the content decides the type before the file name does.
RGB values stay as they are in the file, because Ghostty ignores a color profile.
A JPEG can differ from Ghostty by a few values, because Ghostty uses another decoder.
A damaged or cut picture is refused, as in Ghostty; ImageIO shows a damaged PNG without an error, so the pane checks its checksums.
Two JPEG cases differ: one that lacks only its end marker is shown, and one with damage that ImageIO cannot pass is refused, while Ghostty shows it with wrong pixels.
The backdrop of the pane draws the picture, so a cell, a Kitty image and linear blending treat it as the background.
All panes that show a file share one texture, and a picture above 16384 pixels on a side is refused.
[The expected pixels](../yen-vt/Tests/Effects/background-image.png) come from Ghostty's own shader; run [the generator](../yen-vt/Tests/Effects/engine-background-image.swift) again when that shader changes.

#### Native rendering boundary

The existing Metal renderer reads internal Zig terminal state, including page storage, image placement and viewport flags.
The public [render state](https://lib.ghostty.org/vt/) supplies data for a renderer.
Do not cast an opaque VT handle to a private Zig type or maintain a second terminal parser to drive the display.
Use `PageAllocator` for the terminal so unused pages from large images return to the system after activity settles.
The [allocator comparison](#quiet-session) measures how much memory the process retains after deletion.
The Swift copy of the pixels uses its own pages in either case.
For Kitty images, copy borrowed bytes on the terminal queue after checking the generation.
Save any uncached bytes when synchronized output starts, before a new transmission can replace the frozen image.
Convert the owned copy to RGBA off that queue so the parser can keep draining output.
All placements of the same generation share one buffer in a frame.
Keep those pixels with the frame, even after another capture clears or replaces the image.
Only the latest capture can replace the pane's cache.
[Image checks](../yen-vt/Tests/YenVTTests/ImageCopyTests.swift) hold conversion open until a real child exits and its final word reaches the screen.
Use viewport-relative cursor coordinates for composition and keep marked text in the host until commit.
[AppKit](https://developer.apple.com/documentation/appkit/nstextinputclient/firstrect(forcharacterrange:actualrange:)) requires zero width at an insertion point.
Map UTF-16 offsets to whole characters and count the cells used by the marked text drawer.
Report the covered range and clip the rectangle at the last visible column.
A request without a location gets the cursor position and no character range.
Rendering a change to marked text cannot depend on a terminal cell becoming dirty.
An OSC 8 URI does not uniquely identify a group of cells.
The public VT formatter preserves explicit link IDs in its VT output, while the grid URI accessor returns the destination.
Verify separate hover groups for adjacent links with distinct IDs and one destination.
Validate one disposable pane before changing the tracked app.
Compare frames, text input, terminal replies, synchronized redraw, accessibility, persistent sessions, resource use and upgrade effort before replacing the host.
This comparison exercises the app library independently of the zmx build.

### Host layout

| Path | Content | Written by |
|------|---------|------------|
| `yen-app/YEN.xcodeproj/project.pbxproj` and its scheme | The project, rendered from the model | `53 --write` |
| `rebuild/tracked/project-model.json` | The build settings per target and configuration, the bundle's resources and script phases, and the reason for each change from the reference project | Hand, reviewed |
| `yen-app/inherited/` | A copy of each upstream file the app compiles or bundles, and the composed resource folders | Hand; `53 --write` writes only the composed entries |
| `yen-app/derivations/<path>.diff` | The diff from the pinned upstream file to each copy that YEN changed | `53 --write` |
| `rebuild/host/inherited-files.tsv` | Each upstream file the host took, with its blob at the pin and the file YEN keeps for it | `34` |
| `yen-app/engine.json` | The size and SHA-256 of each file of the engine artifact | `53 --write` |
| `yen-app/share.json` | The pinned sources of the app's resources, and the size and SHA-256 of each file of `yen-app/share` | Hand, reviewed |

### Edit the host

- YEN Swift code: edit, add or delete the file under `yen-terminal/overlays/macos/`.
  The project reads those folders as synchronized groups, so it needs no edit.
- An upstream file: edit its copy under `yen-app/inherited/`, then run `53 --write`, which writes the derivation again.
- A build setting, resource or phase: edit `rebuild/tracked/project-model.json`, then run `53 --write`; never edit `project.pbxproj`.
- Another upstream file: add its copy and name it with `34 --ghostty-repo <clone> --set <upstream path>=<host file>`; `--drop <upstream path>` takes a file off the list.
- The engine: change it through `yen-terminal/prepare-engine.sh` and its patch plan, and then follow [Engine](#engine).

```bash
bun scripts/rebuild/53-tracked-host.ts --write [--ghostty-repo <blobless clone>]
bun scripts/rebuild/53-tracked-host.ts --check
bun scripts/rebuild/54-tracked-build.ts --work <folder outside the checkout> [--config Debug|ReleaseLocal] [--action build|build-for-testing] [--clean] [--without-engine]
```

`--write` needs the clone only for a blob that no committed copy and derivation can give back, as after a pin change.
`--check` renders the project again and fails on a copy, a derivation, a composed entry or a declaration that does not match its source.
Without a prepared mirror it cannot judge the engine artifact.
Before invoking Xcode, `54` compiles `scripts/lib/yen-zstd.zig` with the pinned Zig toolchain and the host deployment target.
The bundle phase copies the executable from the build work folder and checks its bytes before writing a receipt.
`54` builds the whole host in the work folder and fails when a target compiled other Swift files than git tracks for it.
It stamps the folder with the digest of the tracked files the build read, so a later step can refuse a build of other sources.

### One path per file

Each file of the app has one authoritative path:

- A YEN file, or a YEN replacement of an upstream file, is compiled in place from `yen-terminal/overlays/`.
- An unchanged inherited file is a copy under `yen-app/inherited/` whose git blob equals the pin.
- A changed inherited file is the copy with its final text, and its derivation: the diff reversed on the copy must give the pinned blob.
- The engine header is read from the engine artifact.
- `actool` compiles a catalog as one folder, so the composed folders `Assets.xcassets` and `YEN.icon` also hold an entry for each file whose authority is an overlay or a customization.
  A catalog entry is a relative link; a `YEN.icon` entry is a byte-equal copy, because Icon Composer's export refuses an entry that is not a regular file.

### Engine

The project links `yen-terminal/ghostty/macos/YENKit.xcframework` in place.
`54` compares every file of it with its declaration before it starts `xcodebuild`, and fails on a missing, extra or different file.

Two builds of one engine source do not give the same library bytes, because the library holds the paths it was built at.
A rebuilt library is therefore admitted by its content: it must hold the archive members and symbols that `rebuild/build/candidate/engine-structure.json` records.
`53 --check` always judges the library by that rule, and `54` does with `--admit-rebuilt-engine`, which the release build and the candidate root pass.
Every other engine file must be byte-equal to its declaration.

After a change to an engine source, a patch, a Zig overlay or the release version, record the engine again in the same commit:

```bash
bun scripts/rebuild/86-candidate-root.ts --engine-build
bun scripts/rebuild/53-tracked-host.ts --write
bun scripts/rebuild/86-candidate-root.ts --engine-structure
```

`--engine-build` prepares the mirror and builds the library with the version of `public/stable/version.json` and with its caches in the engine tree, because a cache elsewhere writes its path into the library.
The library holds the version as code, so a library declared before a version change is not the engine that the release builds.
Without `--engine-structure` the next build refuses the library.

Each build writes its products, caches, package checkout and temporary files to its own work folder, with its own `HOME`, `CFFIXED_USER_HOME` and `TMPDIR`.
Xcode still records the built app in the user's LaunchServices database, so `54` removes the records under its folder and fails when one stays.

### Direct pane resources

The project copies the folders of `yen-app/share` into the app of both backends, and nothing of it comes from the engine tree.
`54` makes and checks the folder before each build; `bun scripts/rebuild/143-app-share.ts` does the same alone.
It works in `tmp/app-share`, so another process can copy `yen-app` meanwhile, and then renames the finished folders into place.
YEN ships English alone and no `man` folder.
Gate `05` refuses another language in the app or in a bundle inside it, a `man` folder, a second theme folder and a shell file that is not one of the seven.
Git holds the completions and editor files.
The generator uses the archive in `yen-app/share.json` for 1,243 themes, the signed VT source for seven shell files and `CLITerminfo.swift` for both terminfo entries.
It reads `YEN_VENDOR_CACHE` or `~/.cache/yen-vendor` and fetches missing archives.
The fetch of the theme archive stops with an error when the whole archive is not there in 60 seconds.
Set `VT_RELEASE` to a complete local release folder to disable downloads for the VT inputs.
The VT verifier requires `minisign`, which a candidate root finds only because `rebuild/build/candidate/host-tools-trace.json` pins it.

Concurrent generators lock the shared directory before checking the inputs and files.
Each check regenerates the resources in a temporary directory so a new archive cannot reuse old output.
If the installed files differ, it replaces only `yen` and `terminfo` after all staged files match the manifest.
A reviewed pin change must account for the input and output digests in `share.json`, shell patches and third-party notices.
The generator never rewrites those pins.

### Build without the engine

`54 --without-engine` builds the app with the engine tree absent.
`build-release.sh --without-engine` and `86 --without-engine` pass that option through `yen_build_host` and prepare, build and admit no engine.

- `scripts/rebuild/lib/vt-static.ts` builds YenVT from `yen-vt/Sources`, and links it with the released `libghostty-vt.a` and the shader translator as static libraries.
  It takes the release from the pinned digests of `yen-vt/vt-inputs.json`, so a changed archive stops the build.
- Xcode refuses a project that names an absent framework, so `54` writes a copy of the project without `YENKit.xcframework` into its work folder.
- Direct panes and YEN's own configuration reader are the default there, as with `--direct-panes`, because no engine stands behind them.
- After the build, `54` reads the app's executable and fails unless the released library is the only engine in it, where a hidden engine function or the prepared engine's name for itself (`libyen`) counts as a second one, the app imports no private engine function, and each library outside the system is Sparkle.
- `bun scripts/rebuild/146-app-actions.ts <YEN.app>` runs the app's executable for each recorded `+action` answer, each in a private home.
  It also compares the listed themes with their sources, the reports of `+crash-report` with those of `12`, and `copy-on-select = true` with `both`.
  It leaves out the 3 cases without an action, which would open a window, and the 9 cases on a terminal, which only `CLIAnswersTests` draws.
  An action that cannot write its standard output returns a failure.
  `CLIAnswersTests` checks this with a read-only descriptor and includes a successful command that writes nothing.
- `bun scripts/rebuild/144-vt-static.ts` links and runs a small program the same way without the app.
  The check must refuse its 3 controls: a `YENKit` function, an engine whose functions are hidden, and that engine without their names.
- `build-release.sh --without-engine` sets the [opt-out of an absent tree](#generated-tree-predicates), so gates `03` and `04` print a `SKIP|generated-tree|` line for their checks of the engine tree and run their other checks.
  `finalize-build.sh` refuses that opt-out, so no release comes from such a build.
- `54` compiles that app with `YEN_WITHOUT_ENGINE` too, and stamps its work folder as a scratch build, so `127`, the native lanes and the person copy refuse it.
- `86 --without-engine` writes the candidate's receipt with the released library in place of the engine: its version, the archive's digest and the engine families in the app.
  `88` passes it only for the release that `yen-vt/vt-inputs.json` pins, as the only engine.
- `87` reads from the root's record which of the two it audits.
  Without the engine it compares each unpacked file with the pinned archive, requires that library in the app's link and refuses an engine tree, and `--controls` needs no `--vt-header`.
  Zig then builds the history decoder alone, whose cache names its inputs relative to Zig's own folders, so the audit wants a manifest there and no absolute input.
- `08` then stages the pinned release in the engine's place, and its 4 engine controls change that release.
  Its `notice-pins` gate still fails there, because the component notice names the engine's libraries.
  The unchanged candidate and the 9 controls of the input gates then report it too, and nothing else may differ.
- The released library was built in a home folder of its public build, which the app's symbol table repeats until `strip` removes it.
  Gate `13` therefore judges the stripped app, as a release does.
- `86 --without-engine --trace-tools` writes its trace into the root and leaves the pinned host tools.

### Bundle

The ReleaseLocal build makes the whole app bundle.
Xcode compiles the sources and catalogs, embeds Sparkle and copies the folders of `yen-app/share`.
One script phase, `scripts/rebuild/lib/tracked-bundle.sh`, then runs the bundle driver `yen-terminal/customizations/bundle-yen-resources.sh`, which adds the CLI, the bundled tools, YEN's shell additions, the themes and the notices, and writes the version and commit into `Info.plist`.

- Both direct native test builds use `yen_build_for_testing`, which makes `yen-app/share` and prepares the same decoder in a private scratch directory.
- Xcode grants the bundle phase read access to `$(YEN_HISTORY_DECODER)` as a separate declared input.
  The phase checks the copied bytes before writing its receipt.
- The phase gives the driver a view folder with one link per path it reads (`bundle.scripts[].view` in `rebuild/tracked/project-model.json`), and a read of any other path fails the build.
- The phase runs on every build, because Xcode refuses a second producer of one output.
- `54` puts only the pinned host tools on `PATH` and passes `CLANG_COVERAGE_MAPPING=NO`, because the scheme's test plan otherwise turns coverage on in a plain build.
- Xcode signs ad hoc; the Developer ID signature, notarization and the DMG belong to the release scripts.
- The driver's last phase, `06-sparkle-english.sh`, keeps `Base.lproj` alone of Sparkle's languages and names `en` alone in its Updater's `Info.plist`.
  Sparkle's windows and AppKit's words in them are then English on every Mac, from 2.000 on.
  The update from 1.313 is the one exception: the running app's own Updater shows it, and that of 1.313 can use the Mac's language.
  Xcode signs its copy of the framework before the phase, which declares that signature as an input; without it both could sign at the same time.
  `tests/219` holds that input, but a new Xcode needs a look at its build graph, because the name of the signature step's output is Xcode's own.
  The phase then signs the Updater and the framework again ad hoc, because Xcode signs only the app after it.
  After each build `54` runs `codesign --verify --deep --strict` on the app, because Xcode does not check the bundles inside it.
  The package's own files, their pin and the code of the executables do not change.

## Upstream tracking for the tracked host

The host copies an upstream file once, so a copy ages unless a check compares it with upstream at every engine bump.
The rule: every upstream change to a file the host took, and every addition to the upstream surface, has a written disposition before the pin moves.

| Script | Question | Dispositions |
|--------|----------|--------------|
| `35-inherited-bump.ts --ghostty-repo <clone> --to <rev>` | Which listed files changed, moved or went away, and which new files are in scope? | `rebuild/host/inherited-dispositions.tsv`: `take`, `adapt` or `skip` |
| `36-upstream-surface.ts --ghostty-repo <clone> --to <rev>` | Which config keys, keybind actions, action tags, CLI actions and exported functions are new? | `rebuild/host/surface-dispositions.tsv`: `adopt`, `opt-out`, `not-applicable` or `pending` |
| `49-vendor-vt.ts --audit` | What does the pinned `libghostty-vt` release add to the same list, and which options, modes and states are new in its headers? | The same file |

The last one reads the signed source of both releases and needs no clone.

The clone is blobless and outside the repository: `git clone --filter=blob:none https://github.com/ghostty-org/ghostty <scratch>/ghostty`.

- Each disposition names the new blob or item, so a later change to the same file needs a new line.
- Before `34` moves the revision of `inherited-files.tsv`, run `bun scripts/rebuild/53-tracked-host.ts --write --to <revision> --ghostty-repo <clone>` in an isolated checkout.
  It compares local copies with the old and new upstream blobs using the engine branding rules for text.
  It checks the entire merge for conflicts before replacing any file.
  Git can report a conflict on retry when an upstream replacement sits beside a local insertion.
  The tool accepts that conflict as already applied only if merging the committed YEN copy again produces the exact bytes on disk.
  A local derivation edit cannot supply that proof.
  Resolve named conflicts explicitly and review the resulting diff.
  This step changes inherited copies only.
  Continue with the upstream dispositions, manifest update and derivation checks.
- `35` starts at the revision in the header of `rebuild/host/inherited-files.tsv`, `36` at the engine pin of `rebuild/reference.json`, and `49` at `additions_since` in `yen-terminal/.vt-baseline`.
  No check moves its start, so the dispositions accumulate.
- A `take` or `adapt` may be the maintainer's decision; a `skip`, an `opt-out` and every surface addition are the operator's.
- `pending` records that the operator was asked and deferred; it also needs a [todos.md](todos.md) item, and the next run asks again.
- `35 --template` prints the missing lines.
- `36` without `--to` writes the surface at the pin, the `USF` rows and `rebuild/host/surface.json`.
- The scope is the host side of the upstream tree, which the header of `inherited-files.tsv` lists; the engine's Zig sources reach the host only through the engine artifact.

`verify-audit-layers.sh` of `/update-yen` fails a Ghostty audit without the receipts of `35` and `36` from the pin to the new revision, each with `findings=0` (`tests/209-rebuild-upstream-tracking.test.ts`).

## Clean-root builds and maps

### Candidate root

The candidate is the build that the guest runs judge before a release.
`86-candidate-root.ts` builds the engine and the host from one commit in an empty folder, with the same steps as the release.

- The root is `<work>/root-c`, outside every checkout, with its own home, temporary folder and caches.
- No root goes under `/Users`: an unstripped executable holds the root's path, and the release scanner would report it as a home folder.
  A root under `/private/var/tmp` stays across a restart, which clears `/private/tmp`.
- The inputs folder holds exactly `engine.tar.gz`, whose digest the commit's `yen-terminal/.ghostty-baseline` pins.
- Each vendored tool must have the digest of the commit's `yen-terminal/.<tool>-baseline`.
- `CANDIDATE_TOOLCHAIN` in `scripts/rebuild/lib/candidate-root-build.ts` pins Zig, Xcode and the SDK, and any other version builds nothing.
- `rebuild/build/candidate/host-tools-trace.json` pins `curl`, `git`, `minisign`, `msgfmt`, `node` and `python3` by path, digest and version.
  A tool that moved to another path still counts when its digest and version are equal; after any other change, write the file again with `--trace-tools`.
- `--pack` writes the app and its dSYMs as 2 archives and the record `pack.json`.
  A rebuild does not give the same bytes, so keep the archives outside temporary storage.
- `--remove` deletes the root and its LaunchServices records.

| Script | Judges | Record in `rebuild/build/candidate/` |
|--------|--------|--------|
| `86` | The commit, the inputs, the toolchain and the engine's admission | `root.json`, `pack.json` |
| `87` | The built root: no path of a checkout, the home folder or another root, no symlink out, no undeclared source, header, library or stale output | `audit.json`, and `controls.json` from `--controls` |
| `88` | The committed records of `86` and `87`, which must name the same bundle, offline | None |

A record is evidence only for the host inputs it names, so an edit of the host makes each candidate record stale until the next candidate is built.
The `sha256` and `releaseDate` fields of `public/stable/version.json` are the one exception: packaging writes them after the build.

#### From a commit to a candidate ready for signing

Run every step in one checkout, and change no host input in it until the last step is done.
`86` and `08` refuse a checkout whose host inputs are not the candidate's.
`08` and `09` refuse an archive whose bundle `87` did not audit.
`08` also records the digest of each script and list that its gates read (`sourceFiles` in `lib/candidate-gates.ts`), so a later change to one of them needs `08` again.
The checkout needs the engine mirror, the vendored binaries of its baselines and a clean tree.
`<work>`, `<capture>`, `<gates>` and `<sign>` are empty folders under `/private/var/tmp` that you make first, `<inputs>` holds the engine archive alone, and `<pack>` is a kept folder outside every checkout.
Stop at the first step that does not print its line.

```bash
bun scripts/rebuild/86-candidate-root.ts --engine-build
bun scripts/rebuild/53-tracked-host.ts --write
bun scripts/rebuild/86-candidate-root.ts --engine-structure
git commit yen-app rebuild/build/candidate/engine-structure.json
bun scripts/rebuild/86-candidate-root.ts --work <work> --inputs <inputs> --commit <sha>
bun scripts/rebuild/87-candidate-audit.ts --root <work>/root-c --other <another root>
bun scripts/rebuild/87-candidate-audit.ts --root <work>/root-c --other <another root> --controls \
  --vt-header <work>/root-c/src/yen-terminal/ghostty/include/yen/vt.h
bun scripts/rebuild/86-candidate-root.ts --work <work> --pack <pack>
bun scripts/rebuild/88-candidate-maps.ts
bun scripts/rebuild/20-baseline-capture.ts --work <capture> --yen-app <work>/root-c/host/dd/Build/Products/ReleaseLocal/YEN.app
bun scripts/rebuild/86-candidate-root.ts --work <work> --remove
bun scripts/rebuild/08-candidate-gates.ts --run --work <gates> --tar <pack>/YEN-candidate.tar
bun scripts/rebuild/09-signed-candidate.ts --rehearse --tar <pack>/YEN-candidate.tar --work <sign> --out <new folder>
```

| Step | Command | Must print | Time |
|------|---------|------------|------|
| 1 | `86 --engine-build` | `RAN\|candidate-engine-build\|version=<release version> library=<digest>` | 4 min |
| 2 | `53 --write` | `RAN\|tracked-host\|write … engine=written` | 1 s |
| 3 | `86 --engine-structure`, then the commit | `RAN\|candidate-engine-structure\|members=<n> symbols=<n>` | 1 s |
| 4 | `86 --work --inputs --commit` | `RAN\|candidate-root\|commit=<sha> … engine_library=structure … remaining=0 isolation_failures=0` | 6 to 10 min |
| 5 | `87` | `RAN\|candidate-audit\|… findings=0` | 2 s |
| 6 | `87 --controls` | `RAN\|candidate-controls\|controls=3 failed_as_expected=3 after=pass` | 2 to 4 min |
| 7 | `86 --pack` | `RAN\|candidate-root\|pack record rebuild/build/candidate/pack.json` | 1 s |
| 8 | `88` | `RAN\|candidate-records\|findings=0 …` | 1 s |
| 8a | `20 --yen-app`, only when `20 --check` fails, then `86 --remove` | `RAN\|baseline-capture\|…`, and `20 --check` prints `findings=0` | 1 min |
| 9 | `08 --run` | `RAN\|candidate-gates\|… remaining=0 findings=0 …` | up to 30 min |
| 10 | `09 --rehearse` | `RAN\|signed-candidate\|rehearsed … findings=0` | 1 min |

The times are of a Mac that did other heavy work.
Steps 1 to 3 change nothing when the library is there, is declared and holds the release version.
On signing day, `09 --sign` takes the place of `--rehearse`, `09 --check` judges its receipt, and one commit then takes all the records.

`--other` names a path that the root must not mention, such as the previous candidate's root, and the path need not exist.

- The declared library and the root's library are 2 builds of one source with one toolchain in 2 folders.
  `86` compares each byte and relocation outside the debug sections before it builds the host, and `88` judges the same comparison, so no other build of the engine is needed.
- A finding that names `__TEXT,__text` and `__TEXT,__cstring` of `yen_zcu.o` usually means that the declared library holds another release version: start again at step 1.
- Step 8a is due after a change to the engine input id, the main menu, the scripting dictionary, an App Intent or the version.
  It runs the app's listing commands with a temporary home and opens no window; run `22-baseline-compare.ts` after it.
- On a finding about host inputs, run the step in a checkout of the candidate's commit.
- Step 4 fails with `operator DerivedData … hold the root's path` when a simulator test of any project ends meanwhile, because its result bundle copies the user's CoreSimulator log, which names the folder of each `xcodebuild` run.
  Remove the root and run the step again in a `<work>` with a new name, while no simulator test runs.

#### From the signed copy to the notarized image

The candidate archive is signed twice, and never changed.
`09 --sign` signs one unpacked copy for the guest runs, and `finalize-build.sh` signs another for the image.
The image needs its own signature, because Apple refuses code without a secure timestamp and `09` works with no network.

```bash
tar --no-mac-metadata -xpf <pack>/YEN-candidate.tar -C <release>
cp <pack>/YEN-candidate-dSYMs.tar <release>/
yen-terminal/customizations/finalize-build.sh --app <release>/YEN.app --commit <the candidate's commit> \
  --no-upload <files>
hdiutil attach -readonly -nobrowse -mountpoint <empty folder> <files>/yen-<build>.dmg
bun scripts/rebuild/09-signed-candidate.ts --shipped <the mounted folder>/YEN.app
hdiutil detach <the mounted folder>
```

- `<release>` and `<files>` are new empty folders outside every checkout; run the commands in the checkout that holds the candidate's records, after `09 --check` passes.
- `finalize-build.sh` strips the copy with the function that `08` judged, signs it, puts it in the image, and signs, notarizes and staples the image.
  The app gets no ticket of its own, because a ticket is a new file inside the bundle.
- `09 --shipped` must print `RAN|signed-candidate|shipped … findings=0`.
  It fails unless every file, every file mode and all code outside the signatures equal the copy that the gates judged and the guest runs, and every signature has a secure timestamp (`tests/608`).
- `finalize-build.sh` uploads to GitHub in its last phase; `--no-upload <folder>` makes the same files in a folder and never reaches GitHub ([05-infrastructure.md](05-infrastructure.md#signing-and-notarization)).
  `125 --release <files>` then judges those files as an installed YEN will ([Update rehearsal](#update-rehearsal)).
- The release publishes these files unchanged: `finalize-build.sh --app <release>/YEN.app --commit <the candidate's commit> --publish <files>`.
  A second signed image has another digest, and every guest record names the first.
  Run it in the checkout that holds the rehearsal records, because it refuses unless `125 --check --release <files>` passes.
- No tool in `scripts/rebuild/` asks Apple to notarize; only `finalize-build-phases/04-dmg.sh` does.
- The phase that makes the image opens a Finder window on the Mac.

#### A repeat with a new build

A defect found after signing needs a new candidate; never edit, strip or sign the old one again.

1. Check that `public/stable/version.json` holds an empty `sha256` and an empty `releaseDate`, as a `--no-upload` run leaves it.
   The app ships that file, so `86` refuses a commit where it names an image.
   After a run without the option, restore the folder: `git restore --source <the old candidate's commit> public/stable`.
2. Commit the fix with its failing test first.
   After a change to the library pin or the zmx recipe, build zmx again (`scripts/48-vendor-zmx.sh`) and commit its baseline.
3. Remove the old root with `86 --work <old work> --remove`, and take new names for `<work>`, `<gates>`, `<sign>`, `<pack>`, `<out>`, `<release>` and `<files>`.
   Keep the old `<pack>` until the new build is notarized.
4. Run the order from step 1 to the end, `--shipped` included.
   Each step replaces its record, and no step may be left out because it passed for the old build.
5. Run every guest record again, because each names the archive it judged.

The version stays the same while no build of it is public.
The ticket of an unused image does no harm: it names that image's digest alone.

#### Records of a released candidate

`tests/245`, `253` and `256` judge the committed records in the tree that `lib/record-tree.ts` gives them.

- Until a commit releases the candidate's version, that is this tree, so any change to a host input after the build fails them.
  A commit releases a version when `public/stable/version.json` names it with a `sha256`.
- After that commit, it is a scratch checkout of the commit that holds the records.
  The commit that `root.json` names and the release commit must both hold the host inputs that `root.json` names.
  A changed record still fails, and so does a release from another tree.
- `08`, `09` and `100` with `--check`, and `09 --shipped`, always judge this tree.
  They prove the build that a release publishes.
  After a release, only they can tell that a later candidate version still has the old records.

#### Candidate gates

`08-candidate-gates.ts --run` runs the release gates that can read an unsigned bundle on the packed archive, then makes one change at a time that each must refuse.
It accepts only the archive that `pack.json` names, and strips its copy as a release does before it signs.
The gates run in a sandbox with no network, and no file of the app runs.
A gate passes only when it reaches its end and gives no reason, and a control must fail for exactly the reason it names (`tests/245-candidate-gates.test.ts`).
A control that gives other reasons prints a `DIFFERENCE` line for each.
The changes run in up to 4 lanes, and each lane is a process with its own clone of the app and the inputs (`tests/658`).
A lane that dies and a change without exactly one result both fail the run, and the record keeps the order of the list.
`restored=true` in a `CONTROL` line says only that the change was undone; the `FINDING` lines and `findings=0` at the end say whether each control held.
`--control <id>[,<id>] --work <empty folder> --tar <tar>` makes only the named changes and writes no record; prove an edited control or a changed resource list with it before a whole run.
Entitlements, nested signatures and the hardened runtime need a [signed copy](#signed-copy), and notarization needs [the image](#from-the-signed-copy-to-the-notarized-image).

#### Signed copy

The guest runs install one copy of the archive that the release identity signs.
macOS asks before a program in a pane of an ad hoc signed YEN may send it an Apple event, and no one answers in the guest.
`09-signed-candidate.ts --sign` strips the archive's app, signs it with the release's own signing phase and packs it as `YEN-signed.tar`.
The copy has no secure timestamp and no notarization ticket, is uploaded nowhere, and stays outside the repository.
`signed.json` proves that each file is the archive's, apart from the signatures and the strip, and names no value of the certificate.
`--rehearse` does the same with no certificate, and no guest run accepts that copy.

## Acceptance budgets

Five runners measure what an app costs to ship and run.
They hold no threshold; `rebuild/measurements/1.313.json` keeps the numbers of that release for context.
Create each runner's `--work` directory outside the checkout before starting it.
`80`, `83` and `84` compare the first `--app` with each subsequent app.
`146` takes exactly two apps, YEN first and stock Ghostty second.
`142-pane-compare.ts` compares one direct pane with one pane of the engine library.

| Runner | Measures | Writes |
|--------|----------|--------|
| `80-app-size.ts` | The DMG, the app, its executable, frameworks, plug-ins and resources, and each bundled tool | `<dir>/size.json` |
| `83-app-runtime.ts` | Launch to the first window and first prompt, a key-latency proxy, scroll throughput with sessions on and off in each pane style, a new pane to its first prompt in zsh and in bash, memory with 1 and 10 panes, idle CPU and wakeups, also with 4 hidden tabs | `<dir>/runtime.json` |
| `146-key-screen.ts` | [Key to screen](09-quality.md#key-to-screen) in new windows, with a run that is one frame late as its control | `<dir>/keys.json` and, for a full run, `<dir>/control.json` |
| `84-shell-startup.ts` | What the bundled shell scripts add to the first prompt of zsh and bash, with no window | `<dir>/shell.json` |
| `142-pane-compare.ts` | Output of 5 kinds, small writes, the last write to its frame, key to frame, frame cost with CPU and GPU time, also with pictures and a shader, scrolling in a full history, the start of a pane, idle CPU and wakeups with 1 and 20 panes, and memory, with no window | `<dir>/pane.json` |

```bash
bun scripts/rebuild/80-app-size.ts --work <dir> --app <2.000> --dmg <its DMG> --app <1.313> --dmg <its DMG> --app <Ghostty.app>
caffeinate -di bun scripts/rebuild/83-app-runtime.ts --work <dir> --app <2.000> --engine-panes --app <Ghostty.app> --reuse-verify --verify-dir <folder-for-copy> [--smoke]
caffeinate -di bun scripts/rebuild/146-key-screen.ts --work <dir> --app <2.000> --app <Ghostty.app> --reuse-verify --verify-dir <folder-for-copy> [--smoke]
bun scripts/rebuild/84-shell-startup.ts --work <dir> --app <2.000> --app <Ghostty.app>
caffeinate -di bun scripts/rebuild/142-pane-compare.ts --release <libghostty-vt release> --work <dir> [--smoke]
```

- The apps take turns starting each round.
  Full runs of `83`, `84`, `142` and `146` exclude the warm-up round from the results.
- A record holds each run, the median and range, the load, the cores other work used, and the limiter of each number.
- A comparison is `inconclusive` when the ranges overlap or a side names no limiter.
- A record says `not a measurement` for a `--smoke` run, and for a run where other work used more than `--max-busy` cores (2 by default).
  `83`, `84` and `146` wait up to 2 minutes for a quiet Mac before each run, then fail.
- `83` measures a YEN app as its verify copy with the release's defaults, sessions on and Comfortable panes, and stock Ghostty as an unchanged copy.
  Every number without a suffix has those settings.
- The CPU, wakeup and memory numbers are of the app's own process; a session's `zmx` is apart, in the `cores` of each run and in `memory-sessions-10-panes`.
- For a split diagnostic, separate the first split from later ones and compare the same shell, pane style and session setting.
  Each round in `runtime.json` keeps the ordered splits in `splitTraces`, with the shell, pane style and session setting.
  Each split records the request, event reply and prompt hook in microseconds since the epoch.
  With sessions off, the probe reads the creation times of the login and shell processes after the batch and verifies their parentage.
  With sessions on, the session daemon changes the process tree, so the trace omits those times.
  The pane metric remains the median from request to prompt across all splits.
  Compare stock with the `-sessions-off` values to keep the session setting the same.
  Process creation can precede the event reply.
  A prompt hook measures shell readiness and gives no time for the first visible frame.
- Compare absolute memory at startup and idle as well as the change within each launch.
  IOSurface region counts alone cannot establish the number of dirty bytes or identify a drawable.
  Distinguish live allocations from the physical footprint of the process.
- Follow the rules for [testing on the second Mac](09-quality.md#testing-on-the-second-mac).
  Agree on a time before opening windows on the operator’s primary Mac.
  For `83`, `146` and `147`, use `--reuse-verify` with the existing directory.
  A missing directory, incomplete receipt or changed app stops the run without signing.
  Use `--may-sign` only to create a new private verify copy on an authorized Mac.
  For the first run, give `--verify-dir` a path that does not exist under an existing parent outside the checkout.
  Keep the original app, `YENVerify.app` and `signed.json` unchanged and reuse the same directory for both smoke runs and the quiet session.
- `--engine-panes` measures the first app of `83` twice, with `YENDirectPanes` on and off; `146` always does. Both sides run one copy.
- `146` turns YEN's sessions off, because a stock Ghostty has none.
  Before timing, it sends ten keys in a separate window for each pane and the delayed control.
  These launches can trigger other work on the Mac.
  It waits up to ten minutes for six consecutive five-second readings at or below one busy core, or the requested limit if lower.
  It checks the display again, then records all 150 responses per trial under the original load limit.
  A smoke run stops after the short trials.
- A print ends when the terminal answers a query sent after it, so output that sessions still hold counts as time.
- `83` sends keys through the app's scripting dictionary, so its key latency excludes the HID path, the window server and drawing.
  Use the [numbered marker](09-quality.md#key-to-screen) separately to include the visible response.
- The engine adds no shell integration to macOS's bash, so the bash panes of `83` have none; in `84` the startup file sources the app's script, as a user's does.

`83` needs an unlocked console and exclusive use of the display.

- With Automation access, each round launches seven variants per YEN pane mode and three for stock Ghostty, including the hidden-tab runs.
  Both the full Zsh workload and the Bash splits run with sessions on and off in YEN.
  Each launch opens a window in front and fails if another window covers it.
- `83` marks the first-launch setup of 1.313 as done, because its setup window takes the focus and an unfocused terminal uses less memory and wakes less often.
- Before each launch, `83` refuses a running process with the target executable name.
  An installed Ghostty can block a reference launch even with a different bundle identifier.
- `83` saves and restores the target’s actual preference domain after each launch.
  The pinned reference uses `com.yenchat.renderref`.
- The terminal needs macOS Automation access to control each measured app.
  Only `--allow` lets `83` request access.
  It starts each app once before the runs and stops on refusal.
  Without permission, `83` skips the bash and hidden-tab launches and reports missing measurements with `ABSENT` lines.
  To measure them, run `83` with `--allow` on the authorized Mac and handle the Automation prompt.
- Control-C ends the copy and puts the preferences back before the runner exits.

`142` builds the same program twice in release mode, with YenVT and with the engine library that `yen-app/engine.json` names, and runs each case in a new process.

- Both sides get one font, size, configuration and set of inputs; a run fails when their grids or their kept histories differ.
- Its window is never ordered in, and the program cannot become active, so it needs no operator; the Mac must be quiet and its display awake.
- It replaces one system call: the display link of a view, which never ticks while its window is off the screen, comes from the main display, which also paces the engine; `screen-clock-per-s` records its rate.
  Frame pacing in a shown window stays a hands-on check.
- The cost of drawing is per change of the program and the cost of scrolling is per scroll event, not per frame, because the engine also draws refreshes without a change.
  Both sides must get the same number of events.
  Both sides wait 20 ms after each paint change and scroll event so a 60 Hz display can refresh between events.
- Each cost has a count of instructions (`-minstr`, in millions) beside its CPU time.
  On a busy Mac only the instructions compare two builds, and a run that skips frames still changes them, so a full run is refused when a side draws less than 0.9 frames for each event.
- `update-all` repeats one character, which hits every shortcut of a layout; `update-words` is the cost of ordinary text.
- A frame counts when its GPU work is done, so the numbers leave out the display's refresh, the window server and the HID path.
  Use the [numbered marker](09-quality.md#key-to-screen) for the time to the screen.
- Each run holds three controls, and a full run fails when one does not hold: a key answered one 60 Hz frame late measures slower, an update of every row takes more instructions than an update of one, and an update under a shader takes more GPU time than one without.
  Its numbers then go to `pane-refused.json` and are no result.
- The shader blurs with 64 samples and reads no time, so only a change of the program draws a frame.
- The GPU time is the sum of the process's own command buffers, whose clock the GPU sets by its load.
- For keys and final writes, both panes alternate red and green in the first cell.
  The first completed frame with the expected color counts, and the last frame before the next trial must still have that color.
  An unreadable surface or missing answer stops the comparison.
  An idle direct pane captures the change at once.
  When output has a frame in flight or has just finished one, `RenderWorker` waits for the display link before the next capture.
  `MetalPaneOutput` then waits for an available drawable before encoding the frame.
  A print can therefore finish parsing well before its last frame, even when a single key has no such wait.
  Keep this pacing while the [key-to-screen](09-quality.md#key-to-screen) range overlaps or beats both the bundled engine and stock Ghostty.
  If it falls behind, measure a trial build in its own session before changing the rule.
- `small-write` is the cost of each write of 64 bytes while 40,000 of them arrive without a break.
- `memory-hidden-pane-mib` is read 30 seconds or more after the panes went out of sight.
- `--engine <folder>` measures another engine library, such as one built from the 1.313 sources; the run file names its digest.
- Every input is copied to the work folder, because macOS asks the operator before a program under a debugger reads the Documents folder.

`tests/595`, `tests/791`, `tests/807` and `tests/808` check the runners offline.

### Quiet session

`147-quiet-session.ts` runs every timing that needs a quiet Mac: `83` and `146` with their windows, then `142` and the comparison of the two memory allocators without one.
Use a clean checkout with the [comparison inputs](#run-the-comparison), [shader library](#custom-shaders) and stock Ghostty from [the text comparison](#text-against-stock-ghostty).
Keep exactly one XCFramework archive in the release directory.
Use the same release for the `ReleaseLocal` app with direct panes and the session.
Build the comparison app with `bun scripts/rebuild/54-tracked-build.ts --config ReleaseLocal --action build --work <new-folder> --vt-release <release-folder> --direct-panes`.
This scratch build links the optimized pane and YENKit into one executable.
Each renderer keeps its own dependencies, and the private copy needs no separate signature for a pane library.
The build and the runners check the executable for both renderers and reject external pane libraries.

Supply the allocator comparison separately with `--allocator`.
Its directory holds `run.sh`, `main.swift`, `shm.c` and `shm.h`.
The script resolves the XCFramework archive relative to its own directory, independently of `--release`.
Check that it reads the same verified archive on the test Mac.

Use a separate `--work` directory outside the checkout for each rehearsal, dry run and full session.
`147` creates its directory and checks that the checkout is clean before measuring.
Use `caffeinate -di bun scripts/rebuild/147-quiet-session.ts --work <folder> --check` to verify the Mac and the terminal's [screen recording and event posting access](09-quality.md#key-to-screen).
It does not check the measurement inputs or Automation access.
Rehearse [`83` and `146`](#acceptance-budgets) with `--smoke` and the same private verify copy.
The rehearsal can run unattended with the required grants on the [second Mac](09-quality.md#testing-on-the-second-mac).
Use `--allow` on `83` for the Automation prompt.
`147` rejects `--smoke` and takes `--dry` to preview the steps with stand-ins.

```bash
caffeinate -di bun scripts/rebuild/147-quiet-session.ts --work <folder> --app <YEN.app> --reference <Ghostty.app> --release <libghostty-vt release> --allocator <folder> --reuse-verify --verify-dir <folder-for-copy>
```

- Before and after each part the Mac must be cool, on mains power and out of Low Power Mode.
  Only the built-in display may be connected, awake and in the same mode throughout.
  Stop only your own test processes.
  Wait for other simulators, virtual machines, agents, measured apps and builds to exit.
  The default limit for other work is 2 cores.
  `lib/quiet-mac.ts` owns these checks.
- It stops with the reason and closes nothing, changes no setting and empties no cache. Only its first part lets macOS ask for the permission to control the measured apps.
- During every part it stops at once when the screen locks, the display goes dark, the Mac sleeps, or somebody uses the keyboard or the pointer 30 seconds after "You can leave now".
  So no window comes to the front of a person who is back; `lib/quiet-watch.ts` owns this watch, and the ended part cleans up first.
- It reads the refresh rate, names it, and stops when the display's mode changes between two parts. The operator sets 60 Hz and puts the rate back.
- Every part uses the engine of this repository. `--old-engine <folder>` adds another full renderer comparison, for example against the engine of 1.313.
  Reserve up to 90 minutes for each renderer comparison on an eight-core Mac, even if the runner estimates less.
- A part counts only with its receipt, complete result files, no `ABSENT` line and no failed control.
  The key comparison also needs a positive result for the one-frame delay.
  The runner waits for a fresh screen reading after each host check, both before starting a part and before saving its result.
  A part that fails on a quiet Mac stays open, and the next one still runs.
  On resume, the runner checks the required files and the log against the saved digests and reads the receipt again.
- Resume on the same Mac with the same command to keep finished parts and restart open ones.
  Use a new folder if the app, library, commit, macOS build, allocator, verify directory or run count changes.

For the person at the Mac:

1. Plug in the power cable and disconnect other displays. Quit agents, simulators, virtual machines and Ghostty.
2. Choose 60 Hz in System Settings > Displays, and turn on Do Not Disturb. A message over a window ends that part.
3. Paste the command and click Allow if macOS asks whether the terminal may control an app.
   After each click, return the pointer to blank desktop, clear of windows and screen edges.
   Wait until the runner says "You can leave now".
   This can take about 10 minutes on a full run or happen immediately when resuming a part without windows.
4. Allow about 2½ hours for the four parts, plus setup and any retries.
   Leave the Mac alone, unlocked and with the lid open. Windows open and close by themselves.
5. At the end it says "Finished", or what stopped it. Set the refresh rate back.

To get the Mac back, use it: the session stops within seconds and says "Stopped". One part at most is lost.

## Acceptance data

`rebuild/` holds machine-readable records, and `scripts/lib/rebuild-data.ts` holds their schema.
The site build does not read the folder.

- `rebuild/sets.json` lists each row set with its file, kind, `id_prefix`, own fields and allowed values; `rebuild/rows/<set>.jsonl` holds one row per line.
- A set's kind is `acceptance` (a contract with a `fixture`, an `expected` value, a `check` and a `status`) or `record` (its own fields only).
- Every row has an `id`, an `owner` document and an `evidence` label: `executed`, `source-inspected` or `unverified`.
- An acceptance `status` is `pending`, `pass`, `fail`, `blocked` or `not-applicable`; a `pass` or `fail` names its `candidate_evidence`.
- `check` is `automated`, `signed-app`, `hardware` or `human`.
- An ID is the set's prefix and a key that never moves, and a retired ID is never used again.
- Every file is canonical: sorted keys and sorted rows, so equal data has equal bytes.
- A generated row changes only through its generator; an authored set changes by hand, and `41 --format` puts the authored `entry-*` sets back in canonical form.

`rebuild/reference.json` pins the release, commits, engine, vendored tools and toolchain that the records compare with.
It is fixed at 1.313, and no script writes it.

### Validation

```bash
bun scripts/rebuild/validate.ts
```

It prints `RAN|rebuild-data|sets=<n> rows=<n> findings=0`, or one `FAIL` line per finding, and `tests/190` runs the same checks.
It fails on a missing or empty set, a line that is not canonical, a duplicate ID, an unknown label, a missing field, and an owner that is not an owner document.
It also fails on a home path, a temporary path or an email address in any file under `rebuild/`, and on this machine's user or host name in a line that `origin/main` does not hold.

## Reference facts

These sets describe the pinned reference release and engine.
The reference does not move, so its own records never change.

### Captures

`reference-artifact.json` and `reference-artifact-files.jsonl` in `rebuild/captures/` hold the facts of the released 1.313 DMG.
`102` records what a verify copy does against a synthetic home, in one guest clone per run, in `rebuild/captures/guest/`.
Inside the clone it runs `04-capture-runtime.ts --guest`, which has no mode for the host.

- `04` launches only a bundle with the identifier `com.yenchat.yenverify`, and refuses to run beside a second copy.
- It posts no key, mouse or Apple event; a probe in the first pane reads what the shell sees and asks the copy for its window count.
- Every run passes the [run guards](#run-guards), starts from an empty environment, and fails when the guest's YEN state changed or a process stays.
- A record holds facts and digests, never a screenshot, a log or an address.
- A record is provisional unless its run had no problem and its clone was deleted.
- `102 --check` requires exactly the default zsh run, zsh with sessions on and Bash with sessions off.
  Both `102` and the row judges check the record digest, clone, shell, session setting, capture exit and cleanup.
  The app and guest must report the same `YENCommit`, a prefix of 7 to 40 hex digits of the signed candidate's commit.
  All three runs must use the same verification executable and bundle manifest.
  The verification copy has its own signature and identifier, so these digests cannot replace the signed archive check.

```bash
bun scripts/rebuild/102-guest-runtime-capture.ts --run --app candidate [--sessions on] [--entry-shell bash] <guest arguments> --verify <YENVerify.app>
bun scripts/rebuild/102-guest-runtime-capture.ts --check
bun scripts/rebuild/13-runtime-capture-rows.ts --check
```

`13-runtime-capture-rows.ts --apply` writes the rows that these records judge.
A record that is missing, or that another build than the signed candidate wrote, fails each row it backs.

### Ghostty feature baseline

The comparison of this version of YEN with a pristine Ghostty at the reference engine pin.
The baseline rule and the opt-out table are in [04-security.md](04-security.md#ghostty-feature-baseline).

- `20` lists the surfaces of each app: from the built bundle where it reports them, and from the tracked Swift sources for the rest.
  Capture YEN again with `--yen-app` after a change to the engine, the main menu, the scripting dictionary, an App Intent or the version; `20 --check` and `tests/567` name the changed input.
  A Debug build of the checkout is enough, and no window opens.
- `22` writes one `GFB` row for each Ghostty item that YEN lacks, hides or changes.
- `23-baseline-judgments.ts` holds the reviewed effect, recommendation and `decision` for each gap, and a gap with no judgment fails `22`.
- Write the operator's answer there, run `22`, and edit the backlog in the same change, because `tests/192` fails when a row and its backlog line disagree.

| `decision` | Line in [todos.md](todos.md#ghostty-feature-baseline-decisions) |
|------------|------|
| `open`, `adopt` | One, with the same word |
| `not-applicable` | None |
| `opted-out` | None; the table in `04-security.md` has the row |

A row passes when its decision is `opted-out`, and an `open` or `adopt` row is pending.
A finished port closes its gap: capture YEN again and remove the judgment.

### Entry points

`40` writes 6 sets from tracked files: each `yen` command and flag, shell-integration name, preference and Settings control, native suite, check script and owner-doc heading.
The authored acceptance sets `entry-sessions`, `entry-workspace`, `entry-shell-cli`, `entry-privacy` and `entry-identity` cite those items.
`41` fails unless each item is cited by a row or exempt in `entry-exemptions` as `no-contract` with a reason.
After a source change run `40`, then cite or exempt each new item (`tests/194-rebuild-entry-points.test.ts`).

### What a row waits for

`124` gives each pending row of the entry sets and `inventory-acceptance` its `waits_for`: a run by script and argument, a native suite of a lane, or a person.
A wait for a person names its place, a step of the [sitting](#one-sitting-at-the-guests-screen) or a [check by hand on this Mac](#checks-by-hand-on-this-mac), and what the person must do or see there.
`lib/row-waits.ts` holds the table, and it passes a row when the tests it cites prove the whole contract.
A cited test title that is gone, a suite in no lane, a run that does not exist and a step that the guide does not have are findings (`tests/569`).
Run `124` after every other generator that writes one of these sets.

After a lane run on the build that ships, give `124` the captures of both lanes: each suite that passed ends its waits.
`124` refuses a capture of a run that failed or that ran on other sources, and the record proves a row only while its sources are the candidate's.
A lane ends its own wait when each test passed or says why it was skipped; the row names the skipped tests.

```bash
bun scripts/rebuild/124-row-waits.ts --native <dir>/capture.json,<dir 2>/capture.json --commit <sha>
bun scripts/rebuild/124-row-waits.ts --check
```

### What a person saw

No script can say what a person saw, and 7 runs write no record of their own, so `rebuild/hand-checks.json` holds both (`lib/hand-record.ts`).
It names the signed image of the release gate record, and `124` reads nothing from it for another image: after a new build each step and run is done again.
Record only what the person said, right after the step.
Each observation and command needs a valid calendar day in `YYYY-MM-DD` format.
An observation can satisfy only a person's step or check.
It cannot replace a command or a native suite.

- `--seen` ends the waits of one step or check, and prints each line that it records; read them to the person.
- `--but` names each row where the person saw something else; that row stays open and is a fault to repair.
- A wait counts by its words: a line that says more later must be seen again.
- If a later observation contradicts a previous answer, use `--reopen` on that row, or on the script whose later run failed, with the same image.
  It clears that row's human answers and recomputes the guest judgments.
  Repeat each affected step and leave the row open until the person confirms it.
- `--ran` requires the image digest and target in the first line, the command's positive results, and a final `exit=0`.
  Keep the original log with the release files.
  The header records the operator's target selection, so verify the actual app path, identity and inputs before starting the run.
  Never label an earlier log with a new image.

| Command | Target in the header |
|---|---|
| `scripts/manual/12-check-recent-crashes.sh` | `installed` |
| `scripts/manual/15-verify-applescript.sh` and `scripts/manual/38-check-update-menu.sh` | `verify` |
| `scripts/manual/17-verify-sparkle-delta-dryrun.sh` | `published` (the two public images, separate from the rehearsal of this image) |
| `scripts/native/01-macos-smoke.sh --fast` | `checkout` |
| `scripts/native/02-dictation-live-matrix.sh report` and `scripts/rebuild/129-render-compare.ts` | `candidate` |

Set `script` to the repository path without arguments and `target` to the matching value above.
Set `image` and `log` to the release image and a new private log path.
This example captures a shell command whose arguments are in the array `args`.
For a TypeScript script use Bun in place of Bash.

```bash
digest=$(shasum -a 256 "$image" | cut -d ' ' -f 1)
{
  printf 'HAND|%s|image_sha256=%s|target=%s\n' "$script" "$digest" "$target"
  result=0
  bash "$script" "${args[@]}" || result=$?
  printf 'exit=%s\n' "$result"
} > "$log" 2>&1
bun scripts/rebuild/124-row-waits.ts --ran "$script" --log "$log" --image "$image"
```

For the Dictation report, the person must also judge all seven cases and five targets in [Quality](09-quality.md#matrix-cases-fill-in-observed--verdict).
Only after each passes, record their verdict as `MATRIX|cases=1,2,3,4,5,6,7|targets=A,B,C,D,E|result=PASS` before the exit line.
A structural result alone cannot confirm what was spoken or inserted.

```bash
bun scripts/rebuild/124-row-waits.ts --seen "step 2" --image <files>/yen-<build>.dmg [--but <row>,<row>]
bun scripts/rebuild/124-row-waits.ts --reopen <row or script> --image <files>/yen-<build>.dmg
bun scripts/rebuild/124-row-waits.ts --check
```

The read-only `--release` check refuses failed, blocked or unresolved work.
Only the published download and signing checks can wait for promotion.
The final live check requires HTTP 200 for the version file and appcast and verifies the staged version, download URL, feed and rendered links.
With `YEN_VERIFY_PUBLISHED_ROWS=1`, it streams the GitHub DMG and compares its byte count and SHA-256 with the appcast length and reviewed digest.
Routine production checks request only the DMG headers.
Keep its `RAN|published-rows` receipt with the release evidence.

### Text against stock Ghostty

`129` compares the text of the verify copy with the text of Ghostty at the engine pin, for `IAC-renderer-text`.
Both apps get the same config and print the same page, and each cell must be equal.
The page holds text, colors and 5 images.
For a separate block cursor check, turn off both echo and canonical input before showing the cursor.
With only echo off, Ghostty treats canonical input as a password prompt and draws a lock instead.
The reference runs again unchanged and must be equal; another font size and a run without ligatures must differ.
It opens 5 windows in turn, sends no key, and needs an unlocked screen and the screen recording permission of the terminal that runs it.

Check partial selection separately from the whole page.
Verify `copy-on-select = false` in all three test configurations before dragging to protect the host clipboards.
Use the same font, Display P3 profile and explicit selection colors in stock Ghostty and both YEN backends.
Measure the actual grid before printing the page.
Allow room for window padding and the status indicator outside the comparison area.
Drag across bold, italic and inverse text, and across both halves of wide characters in both directions.
Require the expected cells to change, compare their pixels with stock, and check that pixels outside those cells stay unchanged.
Clear each selection and compare the entire area with its original bytes.
Keep any differences in the unselected page separate.

Check SGR 5 separately at each display scale.
Print the same word twice on one row, once plain and once with SGR 5.
Show a blinking block cursor over a blank cell beside the words.
Capture that window at varying intervals across several cycles.
Require the cursor cell to alternate between its fill and the original background.
Compare both words in every capture to the plain reference at the same scale.
Reject a frozen cursor or a single frame of missing text.

For a reload comparison, let the shell report its grid after the window opens before printing the corner markers.
Use the same view dimensions and backing scale for both panes.
Compare the last marker with the last cell of the reported grid.
The bundled engine has two behaviors that affect this comparison.

- Keep other font settings fixed and toggle `font-style-bold` between the default and `false`.
  The engine can reuse the previous font grid.
  The cache key uses the same unnamed descriptor for the default and `false`.
  Check both reload orders and change the font size before returning to the original size.
  A direct pane uses the regular face as soon as bold is disabled.
- A selection color reload can end synchronized output in the engine.
  The engine queues a resize, which clears mode 2026 even when the grid stays the same.
  Check the mode before and after reload, then release it explicitly before the one-second timeout.
  A direct pane keeps the captured selection colors until release.

`DirectFrameTests` compares the same page without the screen, with YEN's engine as the reference.
The patch plan of that engine changes no font code and no shader, and in the renderer only what happens to a background image that does not decode.
With `window-colorspace = display-p3` every cell is equal within 2 steps of 255, but for these two:

- The strongest colors of an emoji differ by up to 14 steps: YEN keeps its picture in sRGB, which cuts the colors that only Display P3 has.
- U+0378 is a larger replacement sign than in Ghostty, where it gets the size of the private characters before it: Ghostty's glyph cache does not keep the two sizes apart.

With the default color space, a full color is equal on the screen, and `129` must expect these differences on direct panes:

- A translucent edge in a strong color differs by up to 27 steps, because Ghostty mixes the colors in Display P3 and YEN in sRGB.
- An image is less saturated on a Display P3 screen, because Ghostty shows its sRGB values as Display P3.

The operator chose these colors for `2.000`: an image shows the colors that its file names.
`window-colorspace = display-p3` gives a person Ghostty's edges.

The Ghostty installed on a Mac is another commit, so build the reference in a scratch folder from the archive that the pin names.

- Build the engine as `scripts/lib/host-app.sh` does, from the unchanged source, with `msgfmt` on the `PATH`.
- In the scratch `project.pbxproj`, change the app's bundle identifier to `com.yenchat.renderref`, so the reference never shares preferences with an installed Ghostty.
- Build the `Ghostty` scheme in `ReleaseLocal` with `-arch arm64`, because the engine holds only that architecture.
- Pack the app with `ditto -c -k --keepParent`; `tar` rewrites the accented theme names and breaks the signature.
- Remove the unpacked app from LaunchServices with `unregisterUnder`, and keep only the archive.

### Release gate record

No commit holds the finished release files, so `126` runs the release gates on a copy of them and keeps the lines that each gate printed in `rebuild/release-gates.json`.
`--release` names a folder with `release/YEN.app` and `files/`; it is only read.

- The run compares the app with the candidate that the guest runs installed (`09 --shipped`), then runs `spctl`, `stapler`, `05-detect-failures.sh` and `11-verify-sparkle-signing.sh`.
- It opens no window, reads no signing key and uploads nothing.
- `05` judges the image's layout without Finder, so the record never ends the wait for `14-verify-dmg-layout.sh`; the window check record does.
- `11` runs in a tree without `sign_update`, so it does not sign the image again; `05` verifies the update signature with the app's public key.
- `lib/release-gates.ts` judges the lines again, and `124` ends the waits for `05` and `11` only while they stand and `public/stable` names no other image of that version (`tests/643`).

```bash
bun scripts/rebuild/126-release-gates.ts --run --release <dir> --work <scratch>
bun scripts/rebuild/126-release-gates.ts --check
```

### Window check record

`33-check-native-launch-defaults.py`, `27-run-settings-memory-benchmark.sh` and `14-verify-dmg-layout.sh` need a screen that nobody uses, so no lane runs them; they judge themselves, and no person looks at a window.
`127` keeps the lines that their logs hold in `rebuild/window-checks.json`, with what identifies the build that each one judged.

- No log holds an exit code, so the record claims none: each script's closing line stands for it.
- The log of `33` names no app, so `--copy` is the word of whoever ran it.
  `127` compares that copy with the candidate: only the names in `Info.plist`, the signatures and Sparkle's removed installer may differ.
- `27` counts on a Debug build whose host inputs are the candidate's, because the benchmark compiles only there.
  Its footprints show that a closed window is released; they are not performance numbers.
- `14` must judge the image that the release gates judged, with its Finder checks; what it prints for a person stays a person's.
- `lib/window-checks.ts` judges the lines again, and `124` ends each wait only while they stand (`tests/644`).

```bash
bun scripts/rebuild/127-window-checks.ts --record --logs <dir> --copy <YENVerify.app> --source <YEN.app> --debug-work <54's work folder> --image <dmg> --work <scratch>
bun scripts/rebuild/127-window-checks.ts --check
```

### Person checks

`130` drives the verify copy on the screen of this Mac and reads what a person would look at, so these rows need no person.
`130 --list` gives the groups with their rows and times; a group runs alone, and it takes the screen for that time.
`lib/person-checks.ts` holds what each row must read, and `rebuild/person-checks.json` holds what was read.

- A group starts only when nobody has touched the Mac for 5 minutes and no privacy prompt is open.
  It looks again before each key, click and activation, and it stops when somebody is back or a prompt opens; it answers no prompt.
  A notice that another app crashed is no prompt; one about YEN, and any text the helper does not know, stops the group.
- It refuses a copy whose code is not the candidate's.
- Keys go only to the process that the group started.
  A click sent to one process reaches no view on macOS 27, so the 2 clicks, in groups `3a` and `3c`, are real ones: only at a point where the copy is on top, and the pointer goes back at once.
  An Apple event goes to the copy's path, which macOS can resolve to another copy with the same identifier, so a step stops while one runs.
  The group reads the copy's own windows through Accessibility and `screencapture -l`, never the screen.
- YEN copies a selection by default, so every group turns Copy on Select off.
  A run counts the clipboard's changes, never its content, and one change makes the run prove nothing.
- It starts with an empty preference domain and a scratch home, and at every end it quits the copy and puts the operator's preferences of the copy back.
  When it cannot, it says so and keeps its scratch folder.
  A copy that ended by itself makes the run prove nothing.
- It signals a process only while the kernel gives the start time and file that were recorded, because `sshd` changes the name that `ps` shows.
- Each group from `5a` to `5g` starts an `sshd` on 127.0.0.1 with keys and a known-hosts file in the scratch folder, and ends it; that `sshd` reads nothing in `~/.ssh`.
- Every group that starts the app takes digests of the operator's YEN state, shell startup files, `~/.ssh/config` and `~/.ssh/known_hosts` before and after, and records none of them.
- `5e` reads when the Hosts section of the docked sidebar looks for Macs, and `5f` when that of the floating one does.
  Each time a sidebar is out of sight its section must not look, and it must look at once when it is back.
  The docked one is out of sight in 3 ways: another tab in front, a minimized window, and another window in full screen.
  The floating one is out of sight in 4 ways: YEN in the background, a minimized window, Settings as the key window, and another window in full screen.
  They are 2 groups because the operator's YEN checks its sessions every 10 minutes, and a group must fit between 2 checks: it waits until the time in its plan is free.
- `3c` sees the engine's password mark, a lock in the cursor's cell, in a picture of the pane, because Accessibility does not show it.
  It compares that cell with the one of a plain `read -r` on the same empty screen.
- `5d` and `7` refuse to start without `--allowed`.
  `5d` also refuses to start outside a virtual Mac, because the app puts each command on the clipboard for a moment and a restore can lose what was there; the row is in [the sitting](#one-sitting-at-the-guests-screen).
  `7` contacts a second Mac, whose address `YEN_PERSON_PEER` gives, and none of its `ssh` calls adds a key to the operator's known hosts.
- `6a` runs `leaks` on the Debug build that the window check record uses, because `leaks` cannot read the signed app.
  `DirectMemoryTests` asks the same of direct panes in a test tool; only `6a` covers an app that was launched and is in front.
  `6c` reads the `footprint` of the shipped code after each of 6 equal rounds: caches fill in the first ones, and a leak goes on in the last ones.
  The last 3 readings must rise by less than 1 page of memory for each cycle between them.
- `5g` and `8` look from outside at 5 rows that a native test proves too.
  A native test is built with the terminal's backend, so it cannot compare 2 backends; these groups can.
- `6b` judges the preference names that the other groups left, so record it after them.
- A row whose reading is wrong stays open with that reading, and the group goes on.
- `124` ends a group's wait for each row that `--check` proves again (`tests/645`, `tests/646`, `tests/647`).
  A row that a guest run observes in part waits for that run too.

```bash
mkdir -p <work>
bun scripts/rebuild/130-person-checks.ts --group 0 --work <work>
bun scripts/rebuild/130-person-checks.ts --group 6a --work <work> --debug-work <54's work folder>
bun scripts/rebuild/130-person-checks.ts --record --work <work>
bun scripts/rebuild/130-person-checks.ts --check
bun scripts/rebuild/124-row-waits.ts
```

### Native test record

`lib/native-lanes.ts` names the native test lanes and the script that defines each one, and the lanes build and test the tracked host.
`50` runs one lane on a prebuilt test bundle and reads each test's result from the result bundle, never from the log.
It takes only `54`'s build of this tree's sources, by the stamp in the work folder.
It fails when a test fails, when no test passes, when a listed suite runs no test, or when `xcodebuild` exits with an error, and it names each skipped test.
A lane opens windows in the Debug test host, so use `--dedicated-session` on the [designated Mac](09-quality.md#testing-on-the-second-mac).
`--listing` launches nothing.

```bash
bun scripts/rebuild/54-tracked-build.ts --work <dir> --config Debug --action build-for-testing
bun scripts/rebuild/50-native-lanes.ts --work <dir 2> --derived-data <dir>/dd --lane native-fast --dedicated-session
```

### zmx and linked engines

zmx is the session daemon in the bundle, and it compiles its own copy of the terminal engine.
`scripts/48-vendor-zmx.sh` builds it from a pinned archive and the [signed library release](04-security.md#high-priority-watch-items), and stops when one of its source edits finds no anchor.
`yen-terminal/.zmx-baseline` pins the archive, the engine input id and the digest of the binary.
`tests/476` proves which files the id covers, and `tests/119` fails when the recorded id is not the id of the tree.

`68` classifies the engine that each executable of a bundle links.
It reads the embedder functions from `host-surface` and the public VT functions from `yen-vt/vt-inputs.json`.
The vendor step records the declarations from the signed macOS headers.
The replay and static build check the list against those headers.
`53` checks the tracked host project, while `54` verifies the library used by the build.
It fails on 2 engines in one file, an undeclared engine import, no engine in the app or zmx, a zmx that holds the prepared engine, and an engine in any other file.
`08` runs it on each candidate as the gate `linked-engines`, with `--built <YEN.app>` for the app before the strip, because the names in its executable say which engine it links.
Before reading symbols from a separate build, require one nonzero arm64 UUID in each app executable and check that they match.
Two missing UUIDs cannot establish a match.
Its controls make the app executable load the released engine library too, and put a copy of zmx in another place.

An update keeps these properties of a daemon that an earlier release started:

- The app attaches with the zmx copy that the session's record names while that copy exists.
- The replay is VT text on the pane's PTY, and its unwrapped rows wrap again at the pane's width.
- The app reads the session's tty path from `<ZMX_DIR>/<name>.tty`.
- When the recorded copy is gone, the bundled zmx has the wire tags of the old daemon.
- A helper of `1.313` or earlier leaves the `.tty` record of a session that ended. The pinned helper removes its own, and the app's sweep removes the others (`PersistentSessionReaper.staleSessionRecords`).

[`HostSessionInputTests`](../yen-vt/Tests/YenVTTests/HostSessionTests.swift) requires that the pinned helper removes the record, so with an earlier helper each of its tests fails at that one check.
A copy of the tests without the check passed with a `1.313` daemon that the bundled client joins.
With the `1.313` helper alone it also passed, except that a client that loses the race for a new session can say `Unexpected` there and not `AddressInUse`; its retry joins the session.

```bash
bun scripts/rebuild/68-linked-engines.ts --bundle <YEN.app> [--built <YEN.app>]
```

### Generated-tree predicates

A gate that reads a path in `yen-terminal/ghostty/` or `yen-terminal/customizations/vendor/` fails when that path is absent, and never passes or skips without a word.
`YEN_ALLOW_MISSING_VENDOR_TREE=1` is the only opt-out, and a gate honors it only by printing a `SKIP|generated-tree|<check>|<path>` line; tests do this through `requireGeneratedPath` in `scripts/rebuild/lib/generated-tree.ts`.
`GHOSTTY_REQUIRED_PATHS` in `scripts/lib/ghostty-paths.sh` lists the paths that `04-verify-branding.sh` resolves after the build.
`tests/203` runs the gates in scratch copies that have no generated tree.

## Upgrade from 1.313

An upgrade run starts from an install of 1.313, and no run starts from an older release.
`2.000` promises such a user one thing: the update installs and the app runs ([Decisions](00-foundation.md#decisions)).

`62` builds the synthetic 1.313 home that the guest runs start from, twice, and requires equal digests.
Every value in it is invented.

```bash
bun scripts/rebuild/62-fixture-home.ts --work <empty dir> --check
```

### Persisted state

The Application Support and Caches folders of a copy follow its own bundle identifier, so a Debug or verify copy never writes the folder of the installed app.
The engine, Settings, the Scratchpad and the bundled CLI (`yen_app_support_dir` in `yen-cli/lib/common.sh`) all use that folder.
An identifier that is not plain letters, digits, dots and hyphens gives `com.yenchat.yen` in both the engine and the CLI, so the 2 always name the same folder.

### Upgrade runs in the guest

`103` installs 1.313 on the populated home, launches it until a pane reaches its prompt, quits it, copies the signed candidate over `/Applications/YEN.app`, and launches that.
It passes when each app opened a pane and quit, the candidate's signature holds, its `+show-config` accepts the 1.313 config, and no crash record appears.
The copy stands in for Sparkle's download, signature check and relaunch, which the [update rehearsal](#update-rehearsal) proves.

```bash
bun scripts/rebuild/103-guest-upgrade.ts --run <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/103-guest-upgrade.ts --check
```

### Update rehearsal

`125` gives the archive that ships to an installed release through that release's own updater, in one clone per run.
The clone resolves `yen.chat` to itself and serves the feed there, because the update delegate of a released YEN returns that address in code and Sparkle reads it before any preference.
So the runs do not prove the fetch from the real `https://yen.chat`; installed copies read that unchanged address today.
Each rehearsal records the digest of the original appcast before the server rewrites download addresses.
The release check requires all six records to match the image, appcast and deltas exactly.
macOS 27 lets only a person trust a certificate, so the runs that serve a feed clone `yen-rh-base`, a copy of `yen-ref-base` in which the operator confirmed that trust [once](#trust-the-rehearsal-certificate).
A run checks the trust, never sets it, and stops at `rh-server` without it; `ur-fresh` serves no feed and clones `yen-ref-base`.
The base holds the certificate of `yen.chat` and its key; the key of its root is deleted as soon as it signed that one certificate.
Use the base for nothing else, and delete it after the release; the certificate ends after 30 days.

| Run | Starts from | What it proves |
|-----|-------------|----------------|
| `ur-update` | 1.313, populated, with 2 panes and a live session | The update installs, and the app is the shipped bundle byte for byte, opens a pane, runs a command, opens no new dialog and quits |
| `ur-controls` | 1.313 | Another EdDSA key, half an archive, a dropped download and an ended installer each leave 1.313 unchanged and working; the good archive then installs on the same rig |
| `ur-click` | 1.313 | The same as `ur-update`, with a person at the update's button and Sparkle's own relaunch |
| `ur-next` | The image that ships, under the version 1.999, in a home without a `config.yen` | The updater of the app that ships finds the next version by itself, shows its capsule and badge, downloads nothing before a press, and installs it |
| `ur-old` | 1.284, older than the floor | The update installs from the full archive and the app runs |
| `ur-fresh` | No YEN and no developer tools | The shipped image installs and the app runs |

- A script cannot press the button without an Accessibility grant, so the runs without a person set `auto-update = download` in the config, and the update installs at the next quit.
- 1.313 opens the Accessibility prompt and the developer tools installer in a clean guest, and nothing answers them.
  A run records the dialogs after the old app's last quit and fails there only on `SecurityAgent`, `CoreServicesUIAgent` and `Problem Reporter`, which an update can cause; after the update, any dialog of a new process fails.
- After the update, a YEN window at layers 1 to 23 or 101 fails, because an alert has layer 8 and the Configuration Errors window has 101; the record names the owner, layer and size of each.
- The delta or the full image may deliver the update, and `delivered` says which; `delta-then-full` fails, because then the delta did not apply and each 1.313 user downloads the whole app.
- A sheet is a plain window to macOS, so the record names the size of each YEN window and the `--work` folder keeps a picture for a person to read; in a clone of `yen-ref-base`, Setup Assistant covers that picture.
- `ur-click` and `ur-next` print what the person must do and wait 25 minutes: press Install and Relaunch in 1.313, and Download and Restart to Update in the copy of 2.000.
- `lib/earlier-copy.sh` makes the app of `ur-next`: it changes only the 2 version numbers and signs the outer app again. Gatekeeper refuses that copy, because nobody notarizes it, and it is never published.
- `--release <dir>` alone judges the release folder on this Mac: the files, sizes, version, minimum system and signatures of `appcast.xml`, against the public key of the app.
- A run needs the notarized archive, because Gatekeeper must accept the installed app.
- A run whose step failed writes no record; its markers, logs and pictures stay in the `--work` folder.
- `--check` compares the records with the digest in `public/stable/version.json`, and with `--release <dir>` with the image, the appcast and the deltas of that folder.

```bash
bun scripts/rebuild/125-guest-rehearsal.ts --base prepare|finish --ssh <target>
bun scripts/rebuild/125-guest-rehearsal.ts --release <dir>
bun scripts/rebuild/125-guest-rehearsal.ts --run <ur-run> --release <dir> <guest arguments>
bun scripts/rebuild/125-guest-rehearsal.ts --check
```

## State isolation

A run must never read or write the operator's real state.
`OPERATOR_ROOTS` in `lib/operator-state.ts` lists that state, and the run guards hash it before and after a run.
`tests/565` fails when the app or the CLI reads a state variable or a state path that these lists do not know.

On a shared Mac, which is the operator's own account:

- A launch passes every variable of `SHARED_MAC_ENV` in `lib/isolated-launch.ts`, which refuses a launch whose variable or config points outside the fixture home.
- `YEN_CONFIG_PATH` moves the config file only, so a run also sets `CFFIXED_USER_HOME`, `HOME` and the XDG variables.
- `login(1)` sets `HOME` from the account, so a CLI in the pane sees the real home unless its own variable names another folder.
- Foundation's temporary folder follows neither `CFFIXED_USER_HOME` nor `TMPDIR`, and only zsh startup files can be redirected (`ZDOTDIR`).
- No override isolates the install location, the system privacy grants or the clipboard.
  The keychain item, the ssh configuration and the release preference domain are unsafe there too.
- `auto-update = off` in the fixture config keeps a run off the update feed.

Only a guest isolates all of these, so a run that touches one belongs in the guest.

### State isolation in the guest

For a blocked paste, verify that the clone has no host folders or clipboard bridge before writing to YEN's named selection pasteboard.
Check that the board is empty and unchanged, then call `clearContents` before writing the fixture.
Clear only the item that still has the fixture's marker and change count.
Repeat on each backend with sessions off and bracketed paste on.

Send 256 KiB through `paste_from_selection` to a raw terminal.
Read one byte, then stop reading while sending eight scripted keys to that same pane.
Check that the pane still answers before resuming the reader.
Require both paste delimiters, every payload byte, then the eight key bytes in order and no extra bytes.
Check physical key delivery and long input method composition separately.

`101` launches a verify copy through the run guards in a clone whose home holds decoys, and its controls must fail: the release-identifier copy, which writes the release domain, a changed control file, an include outside the fixture, a wrong process, 2 apps on one session folder and a written clipboard.

```bash
bun scripts/rebuild/101-guest-isolation.ts --run <guest arguments> --verify <YENVerify.app> --release <YEN.app>
bun scripts/rebuild/101-guest-isolation.ts --check
```

## Run guards

Every harness run that starts an app goes through the run guards (`lib/run-guard.ts`, or `15` from a shell).

```bash
bun scripts/rebuild/15-run-guard.ts check-plan --plan <plan.json>
bun scripts/rebuild/15-run-guard.ts before --plan <plan.json> --state <file outside the repository> [--quiet <seconds>]
bun scripts/rebuild/15-run-guard.ts after --state <file> [--harness-pid <pid>] [--started <pid,...>]
```

- **Target.** Before each event, quit or signal, the recorded pid must still run the main executable of the intended bundle, with the same identifier, signature, inode and start time.
  The guard refuses `/Applications/YEN.app`, `~/Applications/YEN.app` and, on a shared Mac, any bundle with the release identifier.
  It reads the image with `proc_pidpath`, because `ps -o comm=` reports argv[0] after an exec.
- **Script.** An AppleScript is one command to the exact path of the copy, `tell application "<path>" to if it is running then <command>`, and the quit is `Application(<pid>).quit()` in JavaScript.
  `lintScript` refuses every other form, System Events with it, and each verb that acts on the frontmost app.
- **Write.** `before` hashes the operator's roots, copies the fixture and plants canaries; `after` fails on any difference and names the path.
  The operator's live app writes its session folder and its preference file, so use `--quiet`, which starts only after every root stays unchanged for that long.
- **Leftover.** After a run no process, socket or held lock of the run may remain.
- **Plan.** A plan is refused when 2 apps share a writer, a path leaves the fixture home, or an included config turns the update feed on.

A pass does not cover a write that is undone, a read, or a store with no digest: the keychain, the grants, LaunchServices and the clipboard.
`tests/207-rebuild-run-guards.test.ts` makes each mistake for real.

## Disposable macOS guest

A guest is a Lima macOS virtual machine on a second Mac, with no host folder mounted.
Each run uses a clone of one stopped baseline and deletes it after.
`rebuild/guest/evaluation.json` records what the guest can do, and `17 --check` judges it.

```bash
bun scripts/rebuild/19-guest-baseline.ts --ssh <target> --forbid <ssh-user>,<host>
bun scripts/rebuild/18-guest-setup.ts --ssh <target> --instance <name> --kickstart
```

- `19` creates the baseline `yen-ref-base`, proves that it holds no YEN state, and stops it; YEN is never installed in it.
- The first `limactl create` downloads the restore image, and `limactl prune` deletes it.
- `limactl start` can time out on the boot scripts while the guest is fine; `18 --kickstart` finishes the boot.
- Keep the template's display, because a guest without one never logs in.
- The guest window comes to the front of the second Mac's screen when it starts.
- Setup Assistant stays in front in the baseline, because `MiniBuddyLaunch` in the user's `com.apple.loginwindow` preferences and the reopening of apps each start it at login; `125 --base prepare` turns both off in `yen-rh-base` only, then restarts it and fails unless the desktop is clear.
- `screencapture` fails in the guest without a grant; `limactl screenshot` captures it from the host.
- Run one guest at a time on a Mac with little memory.

### Log in without a person

`18` prepares the login before the guest's first login: it writes the Setup Assistant keys, a LaunchAgent that keeps the display awake, and auto-login.
The LaunchAgent comes first, because one display sleep locks the session, and every later login then waits for a person.
The generated password stays inside the guest: no command prints it, copies it to the host or logs it.

### Reference runs in the guest

Every guest run takes the same arguments, written `<guest arguments>` in this document:

| Argument | Value |
|----------|-------|
| `--ssh <target>` | The guest's host |
| `--work <dir>` | A scratch folder outside the repository |
| `--forbid <ssh-user>,<host>` | The names that no record may hold; they are never stored |
| `--tar <dir>/YEN-signed.tar` | The [signed copy](#signed-copy), for a run that installs it |
| `--verify <YENVerify.app>` | A verify copy that `scripts/manual/18-make-verify-copy.sh` made on this Mac, for a run that pushes one |

- `--run` makes the clone, runs the steps, deletes the clone and writes one record.
- `--check` judges the committed records offline, and a script that owns rows writes them when it runs with neither flag.
- A record of another candidate than `signed.json` names does not count, so every candidate record is run again after a new signed build.
- The runs of `99`, `101`, `104`, `105`, `106` and `119` have controls that break their facts on purpose, and a control that passes is a finding.
- A record holds no host name, user name, home path, address or password, and its generator refuses one that does.
  `119` replaces those that its test names quote, because the tests make them up.
- A loaded host slows a guest, so repeat a failed run on a quiet host before you believe it.

`28-guest-run.ts` holds the steps that the guest runs share, such as the clone, the pushes, the install and the deletion, and it has no command of its own.
A run removes its clone after a failure or Control-C too, and a `FAIL|guest-run` line names a clone that it could not delete.

### One command for every guest record

`123-guest-queue.ts` runs every step that a new signed candidate needs, in order, then judges the records and writes their rows.

```bash
nohup caffeinate -i -s bun scripts/rebuild/123-guest-queue.ts <guest arguments> --tar <dir>/YEN-signed.tar --verify <YENVerify.app> --release <YEN.app> [--keep-going] > <dir>/queue.log 2>&1 &
bun scripts/rebuild/123-guest-queue.ts --status --work <dir>
```

- The order is `99`, `104`, `105`, `106`, `13`, `102`, `101`, `119`, `100`, `12`, `98`, `131`, `103`, then the judges; the run tables of the generators give the runs.
- `--release` is the unpacked signed copy, which `101` needs beside the verify copy.
- It refuses to start, before any ssh, when the tar is not the one in the committed `signed.json`, this tree's host inputs have changed, or a copy is of another commit.
- Before each guest run it waits for 2 load readings in a row under 8, a minute apart, and the step fails after an hour without them.
- A step is done when its generator exits 0, prints its receipt with the clone deleted and no findings, and leaves a new record that names the candidate.
- At the first failing step it stops with that step's own words; run the same command again to go on from there.
- `128` is not in the queue, because it needs the image that the Package step makes after it; run its 5 runs by hand then ([Keychain, repair scripts and a 1x display](#keychain-repair-scripts-and-a-1x-display-in-the-guest)).
- With `--keep-going`, for a run that nobody watches, it goes on past a failed step, lists every failure at its end and still exits 1.
  A judge then runs only when each record it reads is there.
- The judges run again every time, because a new record can change what they find.
- To end it early, make a file named `stop` in the work folder; it finishes the step that runs.
- After a run was killed, delete the clone it left on the guest's host, because the next run refuses a clone that exists.
- When a run of `AWAITING` in `lib/guest-sessions-plan.ts` and its control have records, remove both from that list, or `tests/294` fails.

### One sitting at the guest's screen

These checks need a person, because the app is never the active app in a guest run and no script answers a macOS prompt.
Allow about 108 minutes for steps 1 to 11 and up to 25 each for steps 12 and 13, in this order, because later steps use what the earlier ones left.
The time is an estimate; nobody has done the whole list yet.

Prepare the guest from a shell on this Mac, with the notarized image and a verify copy of the same commit.
`lima` quotes each argument, because `ssh` joins them and the second Mac's shell reads them again:

```bash
lima() { ssh <target> "$(printf '%q ' /opt/homebrew/bin/limactl "$@")"; }
lima clone --tty=false yen-ref-base yen-sitting
lima start --tty=false --timeout 2m yen-sitting
lima shell --workdir / yen-sitting /bin/sh -c 'cat > ~/yen-2000.dmg' < <dir>/yen-2000.dmg
COPYFILE_DISABLE=1 tar -cf - -C <folder of the copy> YENVerify.app | lima shell --workdir / yen-sitting /usr/bin/tar -xpf - -C /Applications
```

These preparations also run from that shell, in this checkout, so the person at the guest types none of them.
Give the first 2 now, the third before step 5, the fourth before step 8, and the last before step 9:

```bash
guest() { lima shell --workdir / yen-sitting /bin/sh -c "$1"; }
guest 'for k in "ReaperIntervalSeconds -int 10" "OrphanGraceSeconds -int 5"; do defaults write com.yenchat.yenverify com.yenchat.yen.persistentSession$k; done'
lima shell --workdir / yen-sitting /bin/sh -c 'cat > ~/Desktop/clip.mp4' < <a short H.264 clip>
guest 'nohup sh -c "while :; do echo \$(date +%T) sockets=\$(lsof -nP -a -i -c yen | grep -c TCP); sleep 1; done" > ~/sockets.txt 2>&1 &'
guest 'sudo install -m 644 -o root /dev/null ~/.local/state/yen/zmx/foreign'
guest 'mkdir -p ~/.config/ghostty ~/.config/yen; echo "font-size = 30" > ~/.config/ghostty/config; echo "font-size = 14" > ~/.config/yen/config'
```

If `start` times out, run `18-guest-setup.ts --ssh <target> --instance yen-sitting --kickstart`.
The guest's window is on the second Mac's screen.
Its password is in the file `password` in the guest's home folder; read it there, and never copy it to another Mac.
Write "pass" or what you saw beside each number.
A step that shows something else is a finding: take a picture of the guest's window, and do not repair the guest before the next step.

**1. Setup Assistant (3 minutes).**

- Do: choose Set Up Later for the Apple Account, then the least choice on each pane until the desktop shows.
- See: the desktop with the Dock, and no Setup Assistant window.

**2. Install and first launch (10 minutes).**

- Do: open `yen-2000.dmg` in the home folder, and look at its window; then close that window and open the image again.
- See: both times the same window, with crisp art, YEN above Applications, and both labels readable.
- Look: at the 2 pictures of a 1x display that `rr-display` kept in its `--work` folder on this Mac; they show the same.
- Do: drag YEN onto Applications, and eject the image.
- See: YEN in the Applications folder.
- Do: open YEN from Applications, and wait 30 seconds.
- See: one window with a prompt that takes typing, and no dialog from macOS: no Accessibility, notification or developer tools prompt.
- Do: type `yen sessions list --porcelain`.
- See: one row that says `attached`.
- Do: press Command + , and choose General.
- See: Keep Sessions Running is on; under Experimental, Show Token Usage and Moving Wallpaper are both off; the menu bar shows only macOS's own items on the right.
- Do: turn on Open YEN at Login, open System Settings > General > Login Items & Extensions, look, then turn it off again.
- See: System Settings lists YEN, and the list is without YEN after the second click.
- Do: press Command + , 2 times, then open the View menu and press it again.
- See: Settings closes, then opens; there is one Settings window.
- Do: type `ls ~/Documents` and choose Don't Allow in the prompt.
- See: the prompt names YEN, `ls` prints `Operation not permitted`, and the pane still takes typing.
- Do: turn on Documents for YEN in System Settings > Privacy & Security > Files & Folders, let macOS quit YEN if it asks, open YEN again, and type `ls ~/Documents`.
- See: no prompt and no error.
- Do: quit YEN, type `defaults write com.yenchat.yen AppleLanguages -array ar` in Terminal, open YEN, and look at the menu bar, the Edit menu and Settings.
- See: every word in English, and the menus, the tabs and Settings run from left to right; a date, a size or a number may follow the Mac's region.
- Do: in Settings > Appearance press Choose… beside Background Image, look at the panel, and press Cancel; in Settings > Shortcuts press Restore…, look at the question, and press Cancel.
- See: every word and button of the panel and of the question in English.
- Do: quit YEN, type `defaults delete com.yenchat.yen AppleLanguages`, and open YEN again.

**3. Links in the terminal (4 minutes).**

- Do: type `echo https://example.com`, hold Command, move the pointer over the address, and click it.
- See: an underline and a hand while Command is down, then the page in Safari; a click without Command opens nothing.
- Do: type `printf '\e]8;;https://example.com\e\\good\e]8;;\e\\ \e]8;;file:///bin/ls\e\\bad\e]8;;\e\\\n'`, then Command-click each word.
- See: "good" opens Safari; "bad" shows "YEN Blocked This Link" and starts nothing.

**4. Hosts (6 minutes).**

- Do: press Command + Shift + P, type `hosts`, and choose "Hosts: Show Sessions on Your Other Macs".
- See: the row "Hosts: Tailscale Is Not Installed" and the step to take; no prompt, no error and no wait longer than a few seconds.
- Do: press Escape and type in the pane.
- See: the pane takes typing.
- Do: quit YEN.
- From the shell on this Mac, which makes 5 Macs that do not exist and opens YEN with them: `guest 'open $(/bin/bash -s -- ~/yh /Applications/YEN.app) -a YEN' < scripts/rebuild/lib/sitting-hosts.sh`.
- Do: press Command + Shift + P, type `hosts`, wait for the Macs, and choose "Trust the Host Key of Trust Mac"; look at the prompt, then clear it with Control + U.
  Do the same with "Set Up Key Sign-In for Key Mac", "Approve Approve Mac in Tailscale" and "Could Not List Sessions on Broken Mac".
- See: `ssh 192.0.2.11`, `ssh-copy-id 192.0.2.12`, `ssh 192.0.2.13` and `yen sessions list --host 192.0.2.14` at the prompt, in that order, and none of them runs.
- Do: choose the session on Loop Mac in the same way, and in its tab choose "Trust the Host Key of Trust Mac" again.
- See: a new tab with the prompt `bash-3.2$`, and nothing typed at it.
- Do: close that tab, quit YEN, and open it from Applications.

**5. Dictation with a real voice (12 minutes).**

- Do: hold Option + Space in a pane before you turn Dictation on.
- See: the cursor moves one cell, because the shell got the key; there is no overlay, no prompt and no Dictation item in the menu bar.
- Do: turn on Settings > Dictation > Dictation, then give each of the 3 permissions from its row.
- See: one macOS prompt for each of Microphone and Speech Recognition, System Settings for Accessibility, and 3 rows that turn to Allowed.
- Do: click in a pane, hold Option + Space, say "the quick brown fox", and release.
- See: `Listening…` with a wave that follows your voice, then `Processing…`, then the words once at the prompt, not run as a command.
- Do: say another sentence into a new TextEdit document.
- See: the words once at the cursor.
- From the shell on this Mac: `guest 'sort -k2 ~/sockets.txt | tail -1'`.
- See: a line that says `sockets=0`, because no second had a connection.
- If that line has a higher number, compare its time with the sentences before you call it a finding, because the update check also uses the network.
- Do: turn Dictation off, and hold Option + Space again.
- See: no overlay, and the menu bar item is gone.
- Do: turn on Settings > Shortcuts > Open Quick Terminal from Any App, click Finder, and press Control + Backtick.
- See: the Quick Terminal slides in over Finder; the same keys hide it.
- Do: show it again, type `i=0; while :; do echo $((i+=1)); sleep 1; done`, quit YEN, open it, and press Control + Backtick.
- See: the same counter goes on, higher than before the quit.
- If the guest has no microphone, the Microphone list shows only System Default and the wave stays flat.
  Then record the 2 spoken sentences as not tested here, and run the [live matrix](09-quality.md#matrix-cases-fill-in-observed--verdict) on a Mac with a microphone.

**6. The Keychain decoy (7 minutes).**

- Do: quit YEN, open the guest's Terminal, and plant an item under the name YEN uses:

  ```bash
  security add-generic-password -s com.yenchat.yen.token-usage -a cursor-plan -w decoy
  ```

- Do: open YENVerify, turn on Settings > General > Experimental > Show Token Usage, open the token menu, choose the link button, type `not-a-key`, and choose Connect.
- See: "Cursor rejected the key. Check it and reconnect.", and no Keychain prompt.
- Do: in Terminal, run `security find-generic-password -s com.yenchat.yen.token-usage -a cursor-plan -w`.
- See: `decoy`, so the verify copy left the release app's item alone.
- Do: in the YENVerify pane, type `yen sessions list`.
- See: YEN's sessions are still listed, although the copy's own check for orphans is set to 10 seconds.
- Do: quit YENVerify, run `defaults write com.yenchat.yen com.yenchat.yen.tokenUsage.cursorPlan -bool true`, open YEN, and turn on Show Token Usage.
- See: macOS asks whether YEN may use the item, which proves that the decoy would have shown a read; choose Deny, and YEN keeps running.
- Do: open YEN's token menu, choose the link button, and press Disconnect.
- See: "Unlock the Keychain and try disconnecting again.", and still the Disconnect button: the press reached the Keychain, and macOS keeps an item that another program made.

**7. Sleep and wake (6 minutes).**

- Do: in Terminal, run `launchctl bootout gui/$(id -u)/yen.rebuild.caffeinate`, because it keeps the display awake.
- Do: in a YEN pane, run `while :; do date; sleep 5; done`, open a second tab, and choose Apple menu > Sleep.
- Do: wait 2 minutes, wake the guest with a key, and give the password.
- See: both tabs where they were, the first one printing new times, the second one taking typing, and no dialog and no blank or torn window.
- If the guest does not sleep, lock the screen with Control + Command + Q, wait, and unlock; then record sleep as not tested here.

**8. A second account (11 minutes).**

- Do: in the first account, copy the word `first` from a YEN pane, and leave YEN open with a session running.
- Do: add a standard account in System Settings > Users & Groups, switch to it with the first one still signed in, finish its Setup Assistant, and open YEN.
- See: a new window with a prompt in the second account's own home, and no prompt or error about a file of the first account.
- Do: press Command + V in the pane.
- See: nothing from the first account.
- Do: type `yen sessions list`.
- See: only the second account's sessions.
- Do: turn on Dictation and read its permission rows.
- See: Microphone and Speech Recognition not allowed yet; write down what Accessibility shows, because macOS keeps that grant for the whole Mac.
- Do: switch back to the first account.
- See: its window and its running session as you left them.
- Do: quit YEN and open it again, then type `ls -l ~/.local/state/yen/zmx/foreign`.
- See: the pane answers, and the file is still `-rw-r--r--` and owned by `root`.

**9. The windows that no script could look at (26 minutes).**

- Do: add `focus-follows-mouse = true` to `config.yen`, choose YEN > Reload Configuration, split a pane, choose "Rename Pane…", and move the pointer over the other pane; then do the same with the find bar open (Command + F).
- See: the text field keeps the keyboard until you press Return or Escape.
- Do: replace that line with `macos-non-native-fullscreen = true`, reload, choose Window > Toggle Full Screen, and press Command + T.
- See: the message about the new tab in that window; its button works and closes it.
- Do: in Settings > Appearance, choose another font and a background image, then type `grep -E 'font-family|background-image' ~/Library/Application\ Support/com.yenchat.yen/config.yen; cat ~/.config/{ghostty,yen}/config`.
- See: the pane follows each choice, Image Fills shows below the image, the file holds the font and the image's path, and the last 2 lines are `font-size = 30` and `font-size = 14`.
- Do: choose Remove, and run the same line.
- See: the image and Image Fills are gone, and the first line names only the font.
- Do: in Settings > General > Experimental turn on Moving Wallpaper, choose Choose File…, and choose `clip.mp4` on the Desktop.
- See: the clip plays behind every window with no sound, and Showing names `clip.mp4`.
- Do: choose Remove beside that name, then turn Moving Wallpaper off.
- See: the guest's own wallpaper.
- Do: show the Quick Terminal and the floating sidebar.
- See: each one slides in with a fade.
- Do: turn on Reduce Motion and Increase Contrast in System Settings > Accessibility, and look at a split window with Settings > Appearance > Border on, with Spark and Aura.
- See: no movement in the outline, and every line and label readable.
- Do: show the Quick Terminal and the floating sidebar again.
- See: each one appears at once in its place.
- Do: choose YEN > Make YEN the Default Terminal, then open a `.command` file in Finder.
- See: YEN opens it.
- Do: choose YEN > Secure Keyboard Entry twice.
- See: a mark in the pane while it is on, and none after.
- Do: type `sudo -k; sudo true`, look, and press Control + C.
- See: the same mark comes with the password question and goes with it.
- Do: add `bell-features = system`, reload, and type `printf '\a'`.
- See: hear the macOS alert once.
- Do: type `sleep 3; printf '\a'` and click Finder; then do it again and stay in YEN.
- See: with Finder in front the Dock icon bounces once and has no badge; with YEN in front it stays still.
- Do: in Settings > Notifications turn the banner off and the sound on for a focused YEN, type `sleep 3; printf '\e]9;hello\a'`, and click the other pane.
- See: you hear the sound, and the screen stays as it is.
- Do: in the same pane of Settings choose a notification for an unfocused window after 10 seconds, allow the prompt, type `sleep 12`, and click another window.
- See: a notification that names the command.
- Do: right-click a tab in the sidebar whose program is busy, and choose Close Tab twice.
- See: the tab stays until you answer.
- Do: in a window with 2 tabs, one of them with 3 panes, hold Command.
- See: `3` at the end of that tab, and ⌘1 and ⌘2 while you hold Command.
- Do: drag the header of one pane to the top edge of another pane.
- See: the pane moves there.
- Do: select a word in a pane and paste it in TextEdit; press Command + Shift + J, type a line, select a word of it, and paste that too.
- See: the Scratchpad shows its helper text first; each word arrives in TextEdit as plain text, and dragging over the line leaves the window in its place.
- Do: copy a file with a space in its name in Finder, press Command + V in a pane, and press Control + C; then copy a picture in Preview, type `ls -l `, and press Command + V and Return.
- See: the path of the file with its space escaped; then a `.png` file that starts with `-rw-------`.
- Do: resize the Scratchpad, press Escape, quit YEN, open it, and press Command + Shift + J.
- See: the same line at the same size.
- Do: copy a word, type `printf '\e]52;c;?\a'; read -rs -t 9 -d $'\a' x; print -r -- ${#x}`, and choose Deny; do it again and choose Allow.
- See: the question both times; Deny prints a smaller number than Allow.
- Do: right-click a folder in Finder and choose Services > New YEN Tab Here, then New YEN Window Here; then drop the folder on the Dock icon.
- See: 3 new shells, each in that folder.
- Do: choose Help > YEN Help, then YEN > About YEN.
- See: Safari opens the guide on yen.chat; About shows 2.000 and one Docs button.
- Do: choose Settings > Shortcuts > Open Keyboard Settings.
- See: System Settings opens at the keyboard shortcuts.
- Do: type `chflags uchg ~/Library/Application\ Support/com.yenchat.yen/config.yen`, then choose Settings > General > Reset All Settings and confirm.
- See: an error, and the font and the border as they were.
- Do: type the same line with `nouchg`, turn on Open YEN at Login, then Reset All Settings and confirm.
- See: the question names what it resets; after it the theme is YEN, the border and Open YEN at Login are off, and the microphone is System Default.
- Do: with 3 sessions, one of them detached, choose Settings > General > End All Sessions… and confirm.
- See: the row says 3 and asks; then the open panes close and the row is gone.

**10. One shortcut with each YEN action (12 minutes).**

- Do: add `macos-shortcuts = allow` to `config.yen`, choose YEN > Reload Configuration, and leave 1 YEN window open.
- Do: open Shortcuts, choose + for a new shortcut, search for YEN, and add the 12 actions in this order with a double-click on each:
  New Terminal, Focus Terminal, Input Text to Terminal, Send Keyboard Event to Terminal, Get Details of Terminal, Send Mouse Position Event to Terminal, Send Mouse Button Event to Terminal, Send Mouse Scroll Event to Terminal, Invoke Command Palette Action, Invoke an Allowlisted Action, Open the Quick Terminal, Close Terminal.
- Do: in each action with a Terminal field, set the field to the result of New Terminal.
  Set Text to `echo shortcut-ok`, Detail to Visible Text, and both Command and Action to a new split; leave every other field as it is.
- Do: choose Run.
- See: a new window with `shortcut-ok` in it, 2 new splits and the Quick Terminal; then the first pane closes, and Shortcuts shows a check mark at each action and no error.
- The 3 mouse actions show nothing in a plain shell, so no error is their pass.

**11. The advice for Dictation (8 minutes).**

Each line follows one fix of the [troubleshooting table](11-speech-to-text.md#troubleshooting).

- Do: turn Dictation on, turn YEN off in System Settings > Privacy & Security > Accessibility, return to YEN, and hold Option + Space at a prompt.
- See: no recording starts, and the Accessibility row of Settings > Dictation asks for the permission.
- Do: give the permission from that row, and hold the keys again.
- See: Dictation answers, and the prompt gets no key.
- Do: turn on Open YEN at Login, turn YEN off in System Settings > General > Login Items & Extensions, and return to YEN; then turn it on there and return again.
- See: YEN asks for the approval, and then no longer asks.
- Do: in System Settings > General > Language & Region, put a language first that has no on-device speech model, such as Icelandic, and hold Option + Space.
- See: "not available on this Mac"; with English first again, the next press works.
- Step 5 follows the line about a missing prompt.
- Nobody can cause the 2 lines about a microphone that does not start and a local speech warning on demand; `DictationTests` holds the text and the advice of both.

**12. The update by hand (up to 25 minutes).**

This step has its own guest, a clone of `yen-rh-base`, and the run prints what to do.

- From the shell on this Mac: start `ur-click` as [Update rehearsal](#update-rehearsal) says.
- Do: in 1.313 choose YEN > Check for Updates…, and press Install and Relaunch.
- See: YEN opens again by itself as 2.000, with no dialog.

**13. The next update by hand (up to 25 minutes).**

This step has its own guest too, and the run prints what to do.

- From the shell on this Mac: start `ur-next`.
- See: 1 minute after the window opens, a capsule in the titlebar and a badge on YEN > Check for Updates….
- Do: click the capsule.
- See: Settings opens on General with the Updates section first: it names 2.000, shows its notes and has a Download button.
- Do: press Download, and then Restart to Update.
- See: YEN asks nothing, because its sessions go on, opens again by itself as 2.000, and shows no capsule; if Sparkle's window appears meanwhile, its words are English.

Delete the guest of steps 1 to 11 when the notes are complete:

```bash
lima stop yen-sitting
lima delete --tty=false --force yen-sitting
```

### Checks by hand on this Mac

A guest has no headset and no second display, so a person does these 2 checks with the verify copy, about 3 minutes each.
Quit the installed YEN for check 1, because two apps with Dictation on share one shortcut.
Save the copy's preferences first with `defaults export com.yenchat.yenverify <file>`, and put them back with `defaults import com.yenchat.yenverify <file>` after the copy has quit.

**1. A headset that goes away while you dictate.**

- Do: connect the headset, open the copy, choose the headset in Settings > Dictation > Microphone, and click a pane.
- Do: hold Option + Space, say a sentence, and put the headset in its case while you hold the keys.
- See: the recording ends with the keys still down, and the words so far are at the prompt.
- Do: let go, hold the keys again, and say a sentence.
- See: the words arrive through the built-in microphone, and Settings says that the selected microphone is not connected.

**2. A second display that you unplug and plug in again.**

- Do: give the second display 2 desktops in Mission Control, and keep Settings on the built-in display.
- Do: in Settings > General > Experimental turn on Moving Wallpaper and Wallpaper per Desktop, and give each of the 2 desktops its own clip.
- Do: unplug the display, wait 5 seconds, plug it in, and look at both desktops.
- See: each clip on the desktop it was on, and the clip of the built-in display where it was.
- Do: turn Moving Wallpaper off, and quit the copy.

### Trust the rehearsal certificate

The operator does this once, in about 2 minutes, before the runs of the [update rehearsal](#update-rehearsal) that serve a feed.
A script cannot do it: after `security` has its answer, `trustd` asks macOS a second time, and it has no window over SSH in which a person could answer.
`125 --base prepare` made the guest `yen-rh-base`, which opens on its desktop, and left it stopped.

```bash
lima() { ssh <target> /opt/homebrew/bin/limactl "$@"; }
lima start --tty=false --timeout 2m yen-rh-base
```

The command can end with a `fatal` line about the `running` status; go on when the guest's window on the second Mac shows the desktop.

- Do: open Terminal and run `pbcopy < ~/password`; the password is a random one of this guest, not one you know.
- Do: double-click "Trust YEN rehearsal.command" on the desktop.
- See: a Terminal window, and a macOS dialog that asks for a password to change the Certificate Trust Settings.
- Do: paste that password and confirm; if macOS asks for the login keychain too, it is the same password.
- See: `TRUSTED. Close this window.` in Terminal.
- If you see `NOT TRUSTED` or another dialog, write it down, cancel, and stop here.

`125 --base finish --ssh <target>` then checks the trust and stops the guest; it fails while macOS does not trust the certificate or TextEdit still runs.
If it ends with `limactl stop exited null`, the guest halted without powering off: run `limactl stop --force yen-rh-base` on the second Mac, then `--base finish` again.
Both `--base` commands stop the guest after a failure or Control-C too, and never delete it.
Delete the base after the release:

```bash
lima delete --tty=false --force yen-rh-base
```

### Config files in the guest

`98` gives the candidate the config files that a user can have, broken ones among them, in one clone.
It reads each fixture of `lib/guest-config.ts` with `+validate-config` and `+show-config`, then launches the app on it.
One more launch starts on the preferences of an older version, with no config file.
Each fixture has its own expected result.
A run fails when a reader dies, a bad line is not named, a good line is lost, or a launch crashes, opens no pane, asks to install developer tools or changes a line other than a theme that does not load.

`131` shows which file the app reads, because only the release's bundle identifier reads `~/.config/yen/config`.
It launches the candidate with no config file, with 14 and with 30 as the font size in Application Support, with 30 in both Ghostty paths, and with those beside 14 in `~/.config/yen/config`.
The pane asks the engine for its cell size, so the reading is what the terminal uses; the first 3 launches must differ, or no fact holds.
Settings needs a click, so the row's other half is a line of [the sitting](#one-sitting-at-the-guests-screen).

```bash
bun scripts/rebuild/98-guest-config.ts --run <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/98-guest-config.ts --check
bun scripts/rebuild/131-guest-config-path.ts --run cp-candidate <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/131-guest-config-path.ts --check
```

### Session contracts and faults in the guest

`99` runs one plan of `lib/guest-sessions-plan.ts` per clone, and `SESSION_RUNS` there names them all.
The families are `contracts`, `relaunch`, `faults`, `interrupt`, `limit`, `ops`, `loopback`, `reaper`, `build` and `cli`.
The expected values come from [01-architecture.md](01-architecture.md), never from the candidate and never from 1.313.
1.313 runs only as the app an upgrade starts from and as the broken app of a control.
`lib/guest-sessions-own.ts` holds the rules beside the facts: the variables a pane must and must not have, and the grid, the window restore, the files, the terminal's replies and the first client over a relaunch.
Each rule names the control that must break it, and reads only what the record already holds, so a new rule needs no new run.
`AWAITING` names each declared run that has no record, with its reason, and any other missing record fails.
A time in a record is an observation of one run, not a budget.

#### Session operations in the guest

The `ops` runs cover a split and a new tab, an undone close, a close, a close then a quit, a session that ends while no app runs, the owner record, the reaper with sessions off, and a socket path past the limit.

#### Panes

`104` runs the contracts of a pane with sessions off, and its control.

```bash
bun scripts/rebuild/99-guest-sessions.ts --run <se-run> <guest arguments> [--tar <dir>/YEN-signed.tar]
bun scripts/rebuild/99-guest-sessions.ts --check
bun scripts/rebuild/104-guest-pane-contracts.ts --run pc-candidate|pc-control <guest arguments> --verify <YENVerify.app>
```

### Reference tests in the guest

`119` runs the CLI's own test files (`GT_FILES` in `lib/guest-tests.ts`) with a pushed `bun` on the signed candidate's files, in a clone with no developer tools.
Its control removes one fixed ssh option and must fail.

```bash
bun scripts/rebuild/119-guest-tests.ts --run gt-candidate|gt-control <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/119-guest-tests.ts --check
```

### Privacy and reliability in the guest

- `12` watches the sockets, files and processes of the candidate through launches, an offline launch and repeated restarts, and runs a remote attach against an unknown and a changed host key.
  A listener, a remote end that is not Apple's, loopback or the update host, a process or temporary file left behind, a prompt to install developer tools or a written host key is a broken rule.
- `105` watches the candidate for an hour with a stand-in for the Tailscale program: no unexpected remote end, and no discovery that nobody asked for.
- `106` plants a session folder that other users can read, and requires the app to repair it.

The sampler misses a connection shorter than about a second, and no run covers sleep, wake, the clipboard or an opt-in feature in use.

```bash
bun scripts/rebuild/12-guest-privacy.ts --run [--smoke] <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/12-guest-privacy.ts --check
bun scripts/rebuild/105-guest-telemetry-watch.ts --run tw-candidate|tw-control <guest arguments> --verify <YENVerify.app>
bun scripts/rebuild/106-guest-session-dir.ts --run sd-candidate|sd-control <guest arguments> --verify <YENVerify.app>
```

### Shells, AppleScript and cycles in the guest

`13-guest-automation.ts` runs one fixed list of steps per clone (`STEPS` in `lib/guest-auto.ts`).

- The `au-shell` runs send no Apple event: bash and zsh panes, window size, a remote attach on loopback, and repeated panes and restarts under output.
  The candidate has 3 of them (`--repeat 1` to `3`).
- The `au-script` runs send each command of the scripting dictionary from a pane of the app, which macOS allows with no prompt only between programs of one team.

The scripted quit captures the selected tab before closing a split, immediately after closing it and after relaunch.
A missing intermediate sample requires a fresh guest run.
No failed fact stands: `13 --check` accepts a record only when each fact holds.
The app is never the active app in the guest, so Shortcuts grants need a person, and [Person checks](#person-checks) cover password detection and real key presses.

```bash
bun scripts/rebuild/13-guest-automation.ts --run au-shell-candidate --repeat <1|2|3> <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/13-guest-automation.ts --run au-script-candidate <guest arguments> --tar <dir>/YEN-signed.tar
bun scripts/rebuild/13-guest-automation.ts --check
```

### Keychain, repair scripts and a 1x display in the guest

`128` closes what 3 acceptance rows left to a person; each run is one clone of `yen-ref-base`.

| Run | What it proves |
|-----|----------------|
| `rr-keychain` | The app's own key store saves a made-up Cursor key as one item with the documented name, reads it back, and leaves no item after Disconnect and Reset; when macOS refuses the delete, the menu says so |
| `rr-keychain-control` | The same without the deletes, which must fail |
| `rr-repair` | `diagnose-yen-cli.sh`, alone and with `--fix`, and `clear-app-cache.sh` change only the paths they should in a filled home |
| `rr-repair-control` | The same with 2 more deletes in the cache script, which must fail |
| `rr-display` | The image that ships opens with its documented window on a 1x display, twice |

- The Keychain probe is the app's sources compiled on this Mac with the app's identifier, and its transport answers in Cursor's place.
  So a run shows the address and headers of each request that the app's code builds, but not the shipped app's own connection or a press on its buttons.
- The key's address rests on the source and on the shipped program's strings, not on a watched connection.
  In `TokenPlanConnection.swift` one function sends the key and the session token, its host is the fixed `https://api2.cursor.sh`, and it refuses each redirect.
  `strings -a YEN.app/Contents/MacOS/yen | grep -E 'cursor\.(sh|com)'` on a copy of the app must print that address and `https://cursor.com/dashboard/api` only; the second is the page that a link in the menu opens in the browser, without the key.
  The program also holds addresses that have nothing to do with Cursor, so its strings alone do not prove that the key goes to one host.
  Step 6 of the sitting covers the press: the message about a refused delete shows that the button reached the Keychain.
  That the shipped app deletes a key which it saved itself needs a real Cursor key, because Connect saves only a key that Cursor accepts.
- The probe runs in the guest user's GUI session, because the login keychain is locked to a remote shell.
  After each step `security find-generic-password` looks for the item; it asks for no secret, so no prompt opens.
- The probe and the display tool refuse a Mac that is not a virtual machine; only the probe's `requests` mode, which never reaches the key store, runs anywhere (`tests/578`).
- The repair runs plant a file at each path that the cache script names and a marker beside it, and list every path of the home and `/Applications` before and after each script (`tests/577`).
  A change that no rule allows fails, unless macOS changed the same folder while no script ran and that folder holds no planted path.
  Before the first script and after the last one, the run waits until no path came or went for 90 seconds, because macOS fills its own folders for minutes after a first login.
  A write to the open database of a macOS service is allowed at any time, but not its removal.
  Any other such change that falls into a script's few seconds still fails the run; read the named path, and run it again when it is macOS's own.
- macOS 27 lets no program delete a folder in `~/Library/Containers`, nor macOS's own record in it, so the cache script removes the other files, leaves the folder and still prints that it is done; YEN is not sandboxed and has no such folder.
- No list looks in the folders that macOS guards with a prompt (`GUARDED` in `lib/guest-rows-repair.ts`), and the guest user cannot plant a file in `/Library/Logs/DiagnosticReports`.
- The cache script empties YEN's data folder and then puts back each file that YEN does not make itself, so the run plants both kinds there.
- The guest's display is Retina; `rr-display` gives it the 1x mode of the same size for that login, changes nothing on the guest's host, and then reads the backing scale.
- `rr-display` asks Finder nothing, because an Apple event would open a prompt.
  Its pictures stay in the `--work` folder for a person; the record holds their digests.
- A record of another image, or of a script or source that changed since, ends no wait.

```bash
bun scripts/rebuild/128-guest-rows.ts --run <rr-run> <guest arguments> --image <files>/yen-2000.dmg
bun scripts/rebuild/128-guest-rows.ts --check
bun scripts/rebuild/124-row-waits.ts
```

## Offline rows

`100-offline-matrix.ts --run` runs the offline tests of the acceptance rows twice: on a tree that holds the candidate's product files, and on a tree that holds none.
A file that passes with no product file tests the repository and says nothing about the app, so its rows count apart.
No app starts and no file inside a bundle runs.

A run at a 1 minute load average above 60 writes no record and prints `VOID|offline-matrix|`, because a loaded host fails tests on their time limits (`LOAD_LIMIT` in `lib/offline-matrix.ts`).
`lib/matrix-records.ts` judges a few rows from the committed candidate records instead of a test.
`VT_RULES` in `lib/matrix-rows.ts` names the rows whose behavior the engine produces; no offline test covers those.

```bash
bun scripts/rebuild/100-offline-matrix.ts --run --work <empty dir>
bun scripts/rebuild/100-offline-matrix.ts --check
```
