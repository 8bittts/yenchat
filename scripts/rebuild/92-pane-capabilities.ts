// Write rebuild/rows/pane-capabilities.jsonl (`PAN`, `_docs/16-rebuild.md` →
// Throwaway pane): one row per capability a terminal pane needs, what provides
// it in the pane, its state, the proof in the committed report, the guide it
// follows and what the full app still owns. Each cited `ESR-` ID must exist
// in the release surface, each `executed` proof must hold in the committed
// report, and host line counts come from the committed source.
//
// Usage: bun scripts/rebuild/92-pane-capabilities.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	CAPABILITY_SET,
	EVIDENCE_DIR,
	ownedCode,
	PANE_DIR,
	type PaneReport,
	proofHolds,
	REPORT_FILE,
} from "./lib/pane";

const OWNER = "_docs/16-rebuild.md";

type Provider = "library" | "host-callback" | "host-owned";
type State = "works" | "partial" | "missing" | "not-attempted";

interface Capability {
	key: string;
	area: string;
	capability: string;
	provider: Provider;
	esr: string[];
	host: string[];
	state: State;
	proof: string[];
	doc: string;
	owns: string;
}

const P = "Sources/Pane/";
const PTY = "Sources/PanePTY/pane_pty.c";

/** `function:ghostty_terminal_new` → `ESR-function.ghostty-terminal-new`. */
function esr(...refs: string[]): string[] {
	return refs.map((ref) => {
		const [kind, name] = ref.split(":") as [string, string];
		return `ESR-${kind}.${name.replaceAll("_", "-")}`;
	});
}

function effect(
	key: string,
	option: string,
	fn: string,
	doc: string,
	owns: string,
	state: State = "works",
	proof: string[] = [`check:effect-${key.replaceAll("-", "_")}`],
): Capability {
	return {
		key: `effect-${key}`,
		area: "effects",
		capability: `Answer the ${key} effect`,
		provider: "host-callback",
		esr: esr(`option:${option}`, `callback:${fn}`),
		host: [`${P}Effects.swift`],
		state,
		proof,
		doc,
		owns,
	};
}

const CAPABILITIES: Capability[] = [
	{
		key: "terminal-create",
		area: "terminal-core",
		capability: "Create and free a terminal with a size",
		provider: "library",
		esr: esr("function:ghostty_terminal_new", "function:ghostty_terminal_free"),
		host: [`${P}Pane.swift`],
		state: "works",
		proof: ["check:shell-prompt"],
		doc: "first-terminal",
		owns: "One terminal per pane, created by the window and tab model.",
	},
	{
		key: "vt-parse",
		area: "terminal-core",
		capability: "Parse program output into terminal state",
		provider: "library",
		esr: esr("function:ghostty_terminal_vt_write"),
		host: [`${P}Pane.swift`],
		state: "works",
		proof: ["check:frame-1-text", "check:print-10000"],
		doc: "first-terminal",
		owns: "Nothing beyond feeding bytes; the parser is the library's.",
	},
	{
		key: "pty-spawn",
		area: "pty-process",
		capability: "Start a shell on a pseudo-terminal with a chosen environment",
		provider: "host-owned",
		esr: [],
		host: [PTY, "Sources/PanePTY/include/pane_pty.h", `${P}Pane.swift`],
		state: "works",
		proof: ["check:shell-prompt", "check:child-exit"],
		doc: "guide-effects",
		owns: "Login shell choice, environment and working directory policy, process groups, shell integration injection and persistent sessions (zmx).",
	},
	{
		key: "pty-io",
		area: "pty-process",
		capability:
			"Read the PTY and feed the terminal, write replies and input back",
		provider: "host-owned",
		esr: [],
		host: [`${P}Pane.swift`],
		state: "partial",
		proof: [
			"check:print-10000",
			"field:measurements.print_10000_lines_per_second",
		],
		doc: "guide-rendering",
		owns: "A dedicated IO thread with back-pressure and a lock shared with the renderer; the pane polls on one thread.",
	},
	effect(
		"write-pty",
		"GHOSTTY_TERMINAL_OPT_WRITE_PTY",
		"GhosttyTerminalWritePtyFn",
		"guide-effects",
		"Queueing replies when the PTY is full instead of retrying inline.",
		"works",
		["check:effect-write_pty", "check:replies-read-by-shell"],
	),
	effect(
		"bell",
		"GHOSTTY_TERMINAL_OPT_BELL",
		"GhosttyTerminalBellFn",
		"guide-effects",
		"The bell's sound, dock bounce and tab badge.",
	),
	effect(
		"title",
		"GHOSTTY_TERMINAL_OPT_TITLE_CHANGED",
		"GhosttyTerminalTitleChangedFn",
		"guide-effects",
		"Window and tab titles, and the title prompt override.",
		"works",
		["check:title", "field:title"],
	),
	effect(
		"pwd",
		"GHOSTTY_TERMINAL_OPT_PWD_CHANGED",
		"GhosttyTerminalPwdChangedFn",
		"guide-effects",
		"Decoding the file URI and using it for new tabs, splits and the proxy icon.",
		"works",
		["check:effect-pwd_changed"],
	),
	effect(
		"enquiry",
		"GHOSTTY_TERMINAL_OPT_ENQUIRY",
		"GhosttyTerminalEnquiryFn",
		"guide-effects",
		"The configured answerback string.",
	),
	effect(
		"xtversion",
		"GHOSTTY_TERMINAL_OPT_XTVERSION",
		"GhosttyTerminalXtversionFn",
		"guide-effects",
		"The product name and version it reports.",
	),
	effect(
		"size",
		"GHOSTTY_TERMINAL_OPT_SIZE",
		"GhosttyTerminalSizeFn",
		"guide-effects",
		"Real pixel geometry from the view and backing scale.",
	),
	effect(
		"color-scheme",
		"GHOSTTY_TERMINAL_OPT_COLOR_SCHEME",
		"GhosttyTerminalColorSchemeFn",
		"guide-effects",
		"The system appearance and theme pairing; the pane always answers dark.",
	),
	effect(
		"device-attributes",
		"GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES",
		"GhosttyTerminalDeviceAttributesFn",
		"guide-effects",
		"Nothing if the library default is kept; the pane returns false for it.",
	),
	effect(
		"clipboard-write",
		"GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE",
		"GhosttyTerminalClipboardWriteFn",
		"guide-effects",
		"The permission prompt, remembered grants and NSPasteboard writes; the pane denies every write.",
		"partial",
	),
	effect(
		"clipboard-read",
		"GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ",
		"GhosttyTerminalClipboardReadFn",
		"guide-effects",
		"The permission prompt and NSPasteboard reads; the pane denies every read.",
		"partial",
	),
	effect(
		"desktop-notification",
		"GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION",
		"GhosttyTerminalDesktopNotificationFn",
		"guide-effects",
		"UserNotifications delivery and its permission.",
	),
	effect(
		"progress-report",
		"GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT",
		"GhosttyTerminalProgressReportFn",
		"guide-effects",
		"The progress indicator in the tab and dock.",
	),
	effect(
		"program-status",
		"GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS",
		"GhosttyTerminalProgramStatusFn",
		"guide-effects",
		"Showing the status; the pane saw the callback only as a side effect of a full reset and never sent OSC 7501.",
		"partial",
		["field:effects"],
	),
	effect(
		"unknown-sequence",
		"GHOSTTY_TERMINAL_OPT_UNKNOWN_SEQUENCE",
		"GhosttyTerminalUnknownSequenceFn",
		"guide-custom-sequences",
		"Any custom APC or OSC protocol; reporting needs GHOSTTY_TERMINAL_OPT_UNKNOWN_MAX_BYTES above zero.",
	),
	effect(
		"render-hold",
		"GHOSTTY_TERMINAL_OPT_RENDER_HOLD",
		"GhosttyTerminalRenderHoldFn",
		"guide-rendering",
		"Capturing the frame inside the callback, the one-second timeout and the renderer thread lock; the pane only skips updates while held.",
		"partial",
	),
	effect(
		"semantic-prompt",
		"GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT",
		"GhosttyTerminalSemanticPromptFn",
		"guide-effects",
		"Shell integration that emits OSC 133, prompt marks and jump-to-prompt.",
	),
	effect(
		"reset",
		"GHOSTTY_TERMINAL_OPT_RESET",
		"GhosttyTerminalResetFn",
		"guide-effects",
		"Re-applying host state a reset clears, if any.",
	),
	effect(
		"resize-window",
		"GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW",
		"GhosttyTerminalResizeWindowFn",
		"guide-effects",
		"Whether to honor a program's window resize request; the pane ignores it.",
	),
	{
		key: "render-state",
		area: "renderer",
		capability: "Capture a frame: rows, cells, styles, colors and cursor",
		provider: "library",
		esr: esr(
			"function:ghostty_render_state_new",
			"function:ghostty_render_state_update",
			"function:ghostty_render_state_get",
			"function:ghostty_render_state_row_iterator_next",
			"function:ghostty_render_state_row_get",
			"function:ghostty_render_state_row_cells_next",
			"function:ghostty_render_state_row_cells_get",
			"function:ghostty_render_state_clean",
		),
		host: [`${P}Renderer.swift`],
		state: "works",
		proof: [
			"frame:frame-1-prompt.png",
			"frame:frame-2-scrollback.png",
			"check:frame-1-text",
		],
		doc: "guide-rendering",
		owns: "Nothing for the capture itself.",
	},
	{
		key: "dirty-tracking",
		area: "renderer",
		capability: "Redraw only dirty rows and cache rows by id",
		provider: "library",
		esr: esr(
			"function:ghostty_render_state_row_iterator_next_dirty",
			"data:GHOSTTY_RENDER_STATE_ROW_DATA_ID",
		),
		host: [`${P}Renderer.swift`],
		state: "partial",
		proof: ["field:frames"],
		doc: "guide-rendering",
		owns: "A row cache keyed by row id; the pane reads the frame's dirty state and redraws every row.",
	},
	{
		key: "draw-cells",
		area: "renderer",
		capability: "Draw cells, backgrounds, styles and selection to pixels",
		provider: "host-owned",
		esr: [],
		host: [`${P}Renderer.swift`],
		state: "partial",
		proof: ["frame:frame-1-prompt.png", "frame:frame-3-select-search.png"],
		doc: "guide-rendering",
		owns: "A GPU renderer (Metal), glyph atlas, underline styles, wide and combining cells, damage-based redraw and a display link; the pane draws one CTLine per cell on the CPU.",
	},
	{
		key: "font",
		area: "font",
		capability: "Choose fonts, measure cells, shape text and fall back",
		provider: "host-owned",
		esr: [],
		host: [`${P}Renderer.swift`],
		state: "partial",
		proof: ["field:cell_px"],
		doc: "guide-rendering",
		owns: "Font discovery and configuration, shaping and ligatures, fallback for missing glyphs and emoji, cell metrics adjustments and backing-scale rendering; the pane uses Menlo 13 at scale 1.",
	},
	{
		key: "colors",
		area: "renderer",
		capability: "Resolve default, palette and true colors",
		provider: "library",
		esr: esr(
			"data:GHOSTTY_RENDER_STATE_DATA_COLORS",
			"data:GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR",
			"data:GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR",
		),
		host: [`${P}Renderer.swift`],
		state: "works",
		proof: ["frame:frame-3-select-search.png"],
		doc: "guide-rendering",
		owns: "Themes and the configured palette, set through the color options.",
	},
	{
		key: "cursor",
		area: "renderer",
		capability: "Draw the cursor in its style and blink state",
		provider: "library",
		esr: esr("data:GHOSTTY_RENDER_STATE_DATA_CURSOR"),
		host: [`${P}Renderer.swift`],
		state: "partial",
		proof: ["frame:frame-1-prompt.png", "field:cursor"],
		doc: "guide-rendering",
		owns: "Bar, underline and block shapes, blinking, focus state and password input; the pane draws a hollow box.",
	},
	{
		key: "key-encode",
		area: "input",
		capability: "Encode key presses for the terminal's current modes",
		provider: "library",
		esr: esr(
			"function:ghostty_key_encoder_new",
			"function:ghostty_key_encoder_set_from_terminal",
			"function:ghostty_key_event_new",
			"function:ghostty_key_encoder_encode",
		),
		host: [`${P}Input.swift`],
		state: "works",
		proof: [
			"check:encode-ctrl-c",
			"check:encode-arrow-modes",
			"field:key_events",
		],
		doc: "guide-input",
		owns: "Release and repeat events and the macOS option-as-alt setting after every sync.",
	},
	{
		key: "key-events",
		area: "input",
		capability: "Turn NSEvent key events and the input method into key events",
		provider: "host-owned",
		esr: [],
		host: [`${P}Input.swift`],
		state: "missing",
		proof: [],
		doc: "guide-input",
		owns: "NSTextInputClient, marked text and composition, dead keys, keyboard layouts and the physical key map; the pane maps ASCII through a US ANSI table.",
	},
	{
		key: "keybindings",
		area: "keybinding",
		capability: "Bind keys to app actions before they reach the terminal",
		provider: "host-owned",
		esr: [],
		host: [],
		state: "missing",
		proof: [],
		doc: "guide-input",
		owns: "The whole keybinding layer: parsing, defaults, chords, menus and the command palette.",
	},
	{
		key: "mouse-encode",
		area: "input",
		capability: "Encode mouse events for the tracking mode and format",
		provider: "library",
		esr: esr(
			"function:ghostty_mouse_encoder_new",
			"function:ghostty_mouse_encoder_set_from_terminal",
			"function:ghostty_mouse_encoder_encode",
		),
		host: [`${P}Input.swift`],
		state: "works",
		proof: ["check:encode-mouse-sgr"],
		doc: "guide-input",
		owns: "NSEvent mouse and scroll-wheel mapping to surface pixels, button state and motion deduplication.",
	},
	{
		key: "focus-encode",
		area: "input",
		capability: "Report focus changes when mode 1004 is on",
		provider: "library",
		esr: esr("function:ghostty_focus_encode"),
		host: [`${P}Input.swift`],
		state: "works",
		proof: ["check:encode-focus"],
		doc: "guide-input",
		owns: "Window and split focus events.",
	},
	{
		key: "paste",
		area: "clipboard",
		capability:
			"Paste text framed for the terminal's modes, refusing unsafe text",
		provider: "library",
		esr: esr(
			"function:ghostty_terminal_paste",
			"function:ghostty_paste_is_safe",
		),
		host: [`${P}Input.swift`],
		state: "works",
		proof: [
			"check:paste-bracketed",
			"check:paste-ran",
			"check:paste-unsafe-detected",
		],
		doc: "guide-input",
		owns: "NSPasteboard reads and the unsafe-paste confirmation dialog; the pane pastes a fixed string.",
	},
	{
		key: "resize",
		area: "terminal-core",
		capability: "Resize the terminal and the PTY together",
		provider: "library",
		esr: esr("function:ghostty_terminal_resize"),
		host: [`${P}Pane.swift`, PTY],
		state: "partial",
		proof: [
			"check:resize-pty",
			"check:resize-terminal",
			"field:measurements.finding_reset_osc133_resize",
		],
		doc: "guide-scrollback",
		owns: "View-size to grid math and resize debouncing; a grow after a full reset and OSC 133 lost scrollback matches in 1.0.2.",
	},
	{
		key: "scrollback",
		area: "scrollback",
		capability: "Keep a sized history",
		provider: "library",
		esr: esr(
			"option:GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES",
			"data:GHOSTTY_TERMINAL_DATA_TOTAL_ROWS",
		),
		host: [`${P}Pane.swift`],
		state: "works",
		proof: ["check:scrollback-kept", "field:measurements.total_rows"],
		doc: "guide-scrollback",
		owns: "The configured limit; the default is one page, so every host must set one.",
	},
	{
		key: "viewport-scroll",
		area: "scrollback",
		capability: "Scroll the viewport and read the scrollbar",
		provider: "library",
		esr: esr(
			"function:ghostty_terminal_scroll_viewport",
			"data:GHOSTTY_TERMINAL_DATA_SCROLLBAR",
		),
		host: [`${P}Pane.swift`],
		state: "works",
		proof: [
			"check:scroll-viewport",
			"check:scroll-bottom",
			"frame:frame-2-scrollback.png",
		],
		doc: "guide-scrollback",
		owns: "Scroll-wheel and trackpad mapping, smooth scrolling with overscan and a native scroller.",
	},
	{
		key: "selection",
		area: "selection",
		capability: "Select a word, a range or the terminal's own selection",
		provider: "library",
		esr: esr(
			"function:ghostty_terminal_select_word",
			"function:ghostty_terminal_grid_ref",
			"option:GHOSTTY_TERMINAL_OPT_SELECTION",
			"data:GHOSTTY_TERMINAL_DATA_SELECTION",
		),
		host: [`${P}Queries.swift`],
		state: "works",
		proof: [
			"check:select-word",
			"check:select-range",
			"check:terminal-selection",
			"check:frame-3-selection",
		],
		doc: "guide-selection",
		owns: "Selection colors and the copy-on-select setting.",
	},
	{
		key: "selection-gesture",
		area: "selection",
		capability: "Turn clicks and drags into selections",
		provider: "library",
		esr: esr(
			"function:ghostty_selection_gesture_new",
			"function:ghostty_selection_gesture_event",
		),
		host: [],
		state: "not-attempted",
		proof: [],
		doc: "guide-selection",
		owns: "Mouse event plumbing into the gesture and autoscroll while dragging.",
	},
	{
		key: "copy-text",
		area: "clipboard",
		capability: "Read selected text the way Ghostty copies it",
		provider: "library",
		esr: esr(
			"function:ghostty_formatter_terminal_new",
			"option:GHOSTTY_FORMATTER_OPT_SELECTION",
			"function:ghostty_formatter_format_alloc",
		),
		host: [`${P}Queries.swift`],
		state: "works",
		proof: ["check:select-word", "field:measurements.selection"],
		doc: "guide-selection",
		owns: "The NSPasteboard write and rich-text formats.",
	},
	{
		key: "search",
		area: "search",
		capability: "Find text in the screen and scrollback and highlight matches",
		provider: "library",
		esr: esr(
			"function:ghostty_search_new",
			"function:ghostty_search_run",
			"function:ghostty_search_select_next",
			"data:GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES",
			"function:ghostty_terminal_point_from_grid_ref",
		),
		host: [`${P}Queries.swift`, `${P}Renderer.swift`],
		state: "works",
		proof: [
			"check:search-visible",
			"check:search-scrollback",
			"frame:frame-3-select-search.png",
		],
		doc: "guide-search",
		owns: "The find bar and driving tick and feed from the event loop instead of the blocking run.",
	},
	{
		key: "threading",
		area: "renderer",
		capability: "Render on its own thread with a short terminal lock",
		provider: "library",
		esr: esr(
			"function:ghostty_render_state_begin_update",
			"function:ghostty_render_state_end_update",
		),
		host: [],
		state: "not-attempted",
		proof: [],
		doc: "guide-rendering",
		owns: "The IO and render threads and the lock between them.",
	},
	{
		key: "images",
		area: "images",
		capability: "Kitty graphics images",
		provider: "library",
		esr: esr("function:ghostty_kitty_graphics_get"),
		host: [],
		state: "not-attempted",
		proof: [],
		doc: "guide-images",
		owns: "Image decoding (PNG through ghostty_sys_set), storage limits and drawing placements.",
	},
	{
		key: "window",
		area: "windowing",
		capability: "Show the pane in a window, tab or split",
		provider: "host-owned",
		esr: [],
		host: [],
		state: "missing",
		proof: [],
		doc: "guide-effects",
		owns: "NSView or CAMetalLayer hosting, backing scale, windows, tabs, splits, Quick Terminal and fullscreen; the pane is headless.",
	},
	{
		key: "configuration",
		area: "configuration",
		capability: "Read and apply user configuration",
		provider: "host-owned",
		esr: [],
		host: [],
		state: "missing",
		proof: [],
		doc: "guide-effects",
		owns: "The config file format, parsing, defaults, reload and the settings UI; the library only takes options.",
	},
	{
		key: "build-info",
		area: "diagnostics",
		capability: "Report the linked library's version and features",
		provider: "library",
		esr: esr("function:ghostty_build_info", "function:ghostty_version"),
		host: [`${P}Queries.swift`],
		state: "works",
		proof: [
			"field:build_info.version_string",
			"field:build_info.header_version",
		],
		doc: "getting-started",
		owns: "Showing the version in About and diagnostics.",
	},
];

function readJsonl(path: string): Row[] {
	return readFileSync(join(REPO_ROOT, path), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Row);
}

function main(): void {
	const releaseIds = new Set(
		readJsonl("rebuild/rows/vt-release.jsonl").map((r) => String(r.id)),
	);
	const report = JSON.parse(
		readFileSync(join(REPO_ROOT, REPORT_FILE), "utf8"),
	) as PaneReport;
	const code = ownedCode(join(REPO_ROOT, PANE_DIR));
	const rows = CAPABILITIES.map((c) => {
		for (const id of c.esr) {
			if (!releaseIds.has(id)) throw new Error(`${c.key}: unknown ${id}`);
		}
		for (const ref of c.proof) {
			if (!proofHolds(report, ref, join(REPO_ROOT, EVIDENCE_DIR)))
				throw new Error(`${c.key}: proof ${ref} does not hold`);
		}
		const hostLines = c.host.reduce((sum, file) => {
			if (!(file in code)) throw new Error(`${c.key}: no source ${file}`);
			return sum + (code[file] ?? 0);
		}, 0);
		return {
			id: `PAN-${c.key}`,
			owner: OWNER,
			evidence: c.proof.length > 0 ? "executed" : "source-inspected",
			area: c.area,
			capability: c.capability,
			provider: c.provider,
			esr: c.esr,
			host_code: c.host,
			host_lines: hostLines,
			state: c.state,
			proof: c.proof,
			doc: c.doc,
			full_app_owns: c.owns,
		};
	});
	writeChecked(`rebuild/${CAPABILITY_SET}`, canonicalJsonl(rows));
	console.log(`RAN|pane-capabilities|rows=${rows.length}`);
}

if (import.meta.main) main();
