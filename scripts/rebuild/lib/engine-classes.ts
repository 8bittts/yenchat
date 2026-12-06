// The engine-surface classification table (`_docs/16-rebuild.md` → Engine
// surface). Each used item gets one provider:
//
// - `library`: released symbols replace it; `symbols` names them.
// - `host-callback`: the host registers the named libghostty-vt effects.
// - `host-owned`: the host implements `capability`; `uses` names released
//   symbols that implementation would build on, which is not a replacement.
//
// A `library` label is the expensive mistake, so an item whose whole contract
// the released headers do not clearly cover is `host-owned`. Every basis cites
// the 1.0.2 header or guide it rests on. tests/193 checks every named symbol
// against rows/vt-release.jsonl and every used item against this table.

export const PROVIDERS = ["library", "host-callback", "host-owned"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const CAPABILITIES = [
	"app-lifecycle",
	"cli",
	"clipboard",
	"configuration",
	"font",
	"input",
	"inspector",
	"keybinding",
	"macos-integration",
	"pty-process",
	"renderer",
	"windowing",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export interface Rule {
	provider: Provider;
	/** Released functions or constants that replace the item (`library`). */
	symbols?: string[];
	/** Released effect options the host registers (`host-callback`). */
	callbacks?: string[];
	capability?: Capability;
	/** Released symbols a host-owned implementation builds on. */
	uses?: string[];
	basis: string;
}

const B = {
	config:
		"The released headers declare no configuration loader, parser or diagnostics (no ghostty_config_* symbol in vt.h or any header it includes), so the host owns configuration.",
	window:
		"guide-effects: libghostty-vt has no window, clipboard or pty, and no released header declares a window, tab, split or title-prompt function.",
	pty: 'guide-effects: "libghostty-vt has no window, no clipboard and no pty. Those are yours"; no released header declares a process, pty or shell function.',
	lifecycle:
		"The release has no app object, event loop or worker thread: guide-effects says callbacks run synchronously inside ghostty_terminal_vt_write(), so the host drives the loop.",
	renderer:
		"render.h exposes render state for the host to draw (guide-rendering) but declares no draw call, Metal context, display link or occlusion hook.",
	font: "No released header declares font discovery, shaping, metrics or sizing; render.h hands the host cells and styles to shape (guide-rendering).",
	keybinding:
		"key/encoder.h encodes keys, but no released header declares a binding table, trigger parser or binding-action dispatcher (guide-input).",
	input:
		"key/encoder.h, mouse/encoder.h and focus.h encode events to bytes; the host receives AppKit events, routes and gates them, and writes the bytes to its pty (guide-input).",
	ime: "guide-input leaves composition to the host: key/event.h carries a composing flag, and no released header declares a preedit or IME-position function.",
	inspector:
		"No released header declares an inspector; the engine inspector is a Dear ImGui surface the library does not ship.",
	macos:
		"No released header declares secure input, URL opening, Quick Look, pointer visibility or force-touch handling; these are AppKit work.",
	cli: "The release is a C library and headers (vt.h, release notes packaging) with no executable or +action dispatcher.",
	clipboardRead:
		"guide-effects: GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ asks the host for clipboard contents; the host asks the user unless granted and answers through the request's reply function.",
	clipboardWrite:
		"guide-effects: GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE hands the host each OSC 52/1337/5522 write; the host asks the user unless granted and replies.",
	pasteboard:
		"No released header reads or writes the system pasteboard; formatter.h produces the text and paste.h encodes a paste, and the host moves bytes to and from NSPasteboard.",
	selectionText:
		"formatter.h formats a GhosttySelection through GHOSTTY_FORMATTER_OPT_SELECTION into a buffer the caller frees with ghostty_free().",
	search:
		"search.h declares the search engine: needle option, run, select next and previous, and match counts through ghostty_search_get().",
	searchUi:
		"search.h runs the search but declares no find bar; opening and closing the search UI is host work around ghostty_search_new() and ghostty_search_free().",
	scroll:
		"terminal.h declares ghostty_terminal_scroll_viewport() with TOP, BOTTOM, ROW, DELTA and DELTA_PROMPT targets (guide-scrollback).",
} as const;

const ENC_KEY = [
	"ghostty_key_event_new",
	"ghostty_key_encoder_new",
	"ghostty_key_encoder_set_from_terminal",
	"ghostty_key_encoder_encode",
];
const ENC_MOUSE = [
	"ghostty_mouse_event_new",
	"ghostty_mouse_encoder_new",
	"ghostty_mouse_encoder_set_from_terminal",
	"ghostty_mouse_encoder_encode",
	"ghostty_selection_gesture_event",
];
const FORMAT = [
	"ghostty_formatter_terminal_new",
	"ghostty_formatter_set",
	"GHOSTTY_FORMATTER_OPT_SELECTION",
	"ghostty_formatter_format_alloc",
	"ghostty_free",
];
const SEARCH = ["ghostty_search_new", "ghostty_search_free"];

function owned(
	capability: Capability,
	basis: string,
	uses: string[] = [],
): Rule {
	return { provider: "host-owned", capability, basis, uses };
}
function lib(symbols: string[], basis: string): Rule {
	return { provider: "library", symbols, basis };
}
function effect(callbacks: string[], basis: string, uses: string[] = []): Rule {
	return { provider: "host-callback", callbacks, basis, uses };
}

const FUNCTIONS: Record<string, Rule> = {
	ghostty_init: owned("app-lifecycle", B.lifecycle),
	ghostty_info: owned(
		"app-lifecycle",
		"ghostty_build_info() and ghostty_version() report the library's version, but the app's build mode and version come from the host bundle (build_info.h).",
		["ghostty_version"],
	),
	ghostty_string_free: owned(
		"app-lifecycle",
		"ghostty_string_s is the embedder's string type; the release returns GhosttyString views and frees its own allocations with ghostty_free() (allocator.h), so this ownership protocol is the host's.",
		["ghostty_free"],
	),
	ghostty_cli_try_action: owned("cli", B.cli),
	ghostty_config_new: owned("configuration", B.config),
	ghostty_config_free: owned("configuration", B.config),
	ghostty_config_clone: owned("configuration", B.config),
	ghostty_config_load_cli_args: owned("configuration", B.config),
	ghostty_config_load_file: owned("configuration", B.config),
	ghostty_config_load_default_files: owned("configuration", B.config),
	ghostty_config_load_recursive_files: owned("configuration", B.config),
	ghostty_config_finalize: owned("configuration", B.config),
	ghostty_config_get: owned("configuration", B.config),
	ghostty_config_diagnostics_count: owned("configuration", B.config),
	ghostty_config_get_diagnostic: owned("configuration", B.config),
	ghostty_config_open_path: owned("configuration", B.config),
	ghostty_config_trigger: owned("keybinding", B.keybinding),
	ghostty_config_key_is_binding: owned("keybinding", B.keybinding),
	ghostty_app_new: owned("app-lifecycle", B.lifecycle, [
		"ghostty_terminal_new",
	]),
	ghostty_app_free: owned("app-lifecycle", B.lifecycle, [
		"ghostty_terminal_free",
	]),
	ghostty_app_tick: owned("app-lifecycle", B.lifecycle, [
		"ghostty_terminal_vt_write",
	]),
	ghostty_app_userdata: owned("app-lifecycle", B.lifecycle),
	ghostty_app_set_focus: owned("app-lifecycle", B.lifecycle),
	ghostty_app_key: owned("keybinding", B.keybinding),
	ghostty_app_has_global_keybinds: owned("keybinding", B.keybinding),
	ghostty_app_keyboard_changed: owned("input", B.ime),
	ghostty_app_update_config: owned("configuration", B.config, [
		"ghostty_terminal_set",
	]),
	ghostty_app_needs_confirm_quit: owned("app-lifecycle", B.lifecycle, [
		"GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT",
	]),
	ghostty_app_set_color_scheme: owned(
		"configuration",
		"color_scheme.h encodes the mode 2031 report and GHOSTTY_TERMINAL_OPT_COLOR_SCHEME answers queries, but switching a conditional theme is configuration the release does not declare.",
		["ghostty_color_scheme_report_encode", "GHOSTTY_TERMINAL_OPT_COLOR_SCHEME"],
	),
	ghostty_surface_config_new: owned("configuration", B.config),
	ghostty_surface_new: owned(
		"pty-process",
		`${B.pty.slice(0, -1)}; the host spawns the shell, feeds a terminal and draws its render state, Kitty images included (guide-images).`,
		[
			"ghostty_terminal_new",
			"GHOSTTY_TERMINAL_OPT_WRITE_PTY",
			"ghostty_render_state_new",
			"ghostty_render_state_update",
			"ghostty_render_state_image_iterator_new",
			"ghostty_kitty_graphics_get",
		],
	),
	ghostty_surface_free: owned("pty-process", B.pty, [
		"ghostty_terminal_free",
		"ghostty_render_state_free",
	]),
	ghostty_surface_userdata: owned("app-lifecycle", B.lifecycle, [
		"GHOSTTY_TERMINAL_OPT_USERDATA",
	]),
	ghostty_surface_app: owned("app-lifecycle", B.lifecycle),
	ghostty_surface_inherited_config: owned("configuration", B.config),
	ghostty_surface_update_config: owned("configuration", B.config, [
		"ghostty_terminal_set",
	]),
	ghostty_surface_needs_confirm_quit: owned("pty-process", B.pty, [
		"GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT",
	]),
	ghostty_surface_process_exited: owned("pty-process", B.pty),
	ghostty_surface_set_content_scale: owned("renderer", B.renderer),
	ghostty_surface_set_focus: owned("input", B.input, ["ghostty_focus_encode"]),
	ghostty_surface_set_occlusion: owned("renderer", B.renderer),
	ghostty_surface_set_size: owned(
		"renderer",
		`${B.renderer.slice(0, -1)}; ghostty_terminal_resize() takes a grid the host computes from its own cell metrics.`,
		["ghostty_terminal_resize"],
	),
	ghostty_surface_size: owned(
		"renderer",
		"GHOSTTY_TERMINAL_DATA_COLS, ROWS, WIDTH_PX and HEIGHT_PX report the grid, but the cell size in ghostty_surface_size_s comes from font metrics the release does not have.",
		["GHOSTTY_TERMINAL_DATA_COLS", "GHOSTTY_TERMINAL_DATA_ROWS"],
	),
	ghostty_surface_foreground_pid: owned("pty-process", B.pty),
	ghostty_surface_tty_name: owned("pty-process", B.pty),
	ghostty_surface_set_color_scheme: owned(
		"configuration",
		"color_scheme.h encodes the mode 2031 report and GHOSTTY_TERMINAL_OPT_COLOR_SCHEME answers queries, but switching a conditional theme is configuration the release does not declare.",
		["ghostty_color_scheme_report_encode", "GHOSTTY_TERMINAL_OPT_COLOR_SCHEME"],
	),
	ghostty_surface_key_translation_mods: owned(
		"input",
		"key/event.h takes the modifiers the host computed; option-as-alt translation of macOS modifiers is not declared in any released header.",
		["ghostty_key_event_set_mods"],
	),
	ghostty_surface_key: owned("input", B.input, ENC_KEY),
	ghostty_surface_key_is_binding: owned("keybinding", B.keybinding),
	ghostty_surface_text: owned("input", B.input, [
		"GHOSTTY_TERMINAL_OPT_WRITE_PTY",
	]),
	ghostty_surface_paste_text: lib(
		["ghostty_terminal_paste", "ghostty_paste_is_safe"],
		"paste.h: ghostty_terminal_paste() frames a paste for the terminal's modes (bracketed or Kitty clipboard) and streams it through write_pty, and ghostty_paste_is_safe() flags unsafe text.",
	),
	ghostty_surface_preedit: owned("input", B.ime, [
		"ghostty_key_event_set_composing",
	]),
	ghostty_surface_ime_point: owned("input", B.ime, [
		"GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_X",
		"GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_Y",
	]),
	ghostty_surface_mouse_captured: lib(
		["ghostty_terminal_get", "GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING"],
		"terminal.h: GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING returns whether any mouse tracking mode (X10, normal, button or any-event) is active.",
	),
	ghostty_surface_mouse_button: owned("input", B.input, ENC_MOUSE),
	ghostty_surface_mouse_pos: owned("input", B.input, ENC_MOUSE),
	ghostty_surface_mouse_scroll: owned("input", B.input, [
		...ENC_MOUSE,
		"ghostty_terminal_scroll_viewport",
	]),
	ghostty_surface_mouse_pressure: owned("macos-integration", B.macos),
	ghostty_surface_request_close: owned("windowing", B.window),
	ghostty_surface_split: owned("windowing", B.window),
	ghostty_surface_split_focus: owned("windowing", B.window),
	ghostty_surface_split_resize: owned("windowing", B.window),
	ghostty_surface_split_equalize: owned("windowing", B.window),
	ghostty_surface_binding_action: owned("keybinding", B.keybinding),
	ghostty_surface_complete_clipboard_request: effect(
		["GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ"],
		B.clipboardRead,
	),
	ghostty_surface_deny_clipboard_request: effect(
		["GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ"],
		"guide-effects: returning from the clipboard read callback without calling reply denies the read (empty clipboard for OSC 52, EPERM for OSC 5522).",
	),
	ghostty_surface_has_selection: lib(
		["ghostty_terminal_get", "GHOSTTY_TERMINAL_DATA_SELECTION"],
		"terminal.h: GHOSTTY_TERMINAL_DATA_SELECTION returns the active selection or GHOSTTY_NO_VALUE when there is none.",
	),
	ghostty_surface_read_selection: lib(FORMAT, B.selectionText),
	ghostty_surface_read_text: lib(FORMAT, B.selectionText),
	ghostty_surface_free_text: lib(
		["ghostty_free"],
		"allocator.h: ghostty_free() releases a buffer the library allocated, such as the output of ghostty_formatter_format_alloc().",
	),
	ghostty_surface_set_display_id: owned("renderer", B.renderer),
	ghostty_surface_quicklook_font: owned("font", B.font),
	ghostty_surface_quicklook_word: owned("macos-integration", B.macos, [
		"ghostty_terminal_select_word",
		...FORMAT,
	]),
	ghostty_surface_inspector: owned("inspector", B.inspector),
	ghostty_inspector_free: owned("inspector", B.inspector),
	ghostty_inspector_set_focus: owned("inspector", B.inspector),
	ghostty_inspector_set_content_scale: owned("inspector", B.inspector),
	ghostty_inspector_set_size: owned("inspector", B.inspector),
	ghostty_inspector_mouse_button: owned("inspector", B.inspector),
	ghostty_inspector_mouse_pos: owned("inspector", B.inspector),
	ghostty_inspector_mouse_scroll: owned("inspector", B.inspector),
	ghostty_inspector_key: owned("inspector", B.inspector),
	ghostty_inspector_text: owned("inspector", B.inspector),
	ghostty_inspector_metal_init: owned("inspector", B.inspector),
	ghostty_inspector_metal_render: owned("inspector", B.inspector),
	ghostty_set_window_background_blur: owned("windowing", B.window),
};

const WINDOW_TAGS = [
	"QUIT",
	"NEW_WINDOW",
	"NEW_TAB",
	"CLOSE_TAB",
	"NEW_SPLIT",
	"CLOSE_ALL_WINDOWS",
	"TOGGLE_MAXIMIZE",
	"TOGGLE_FULLSCREEN",
	"TOGGLE_QUICK_TERMINAL",
	"TOGGLE_COMMAND_PALETTE",
	"TOGGLE_VISIBILITY",
	"TOGGLE_BACKGROUND_OPACITY",
	"MOVE_TAB",
	"GOTO_TAB",
	"GOTO_SPLIT",
	"GOTO_WINDOW",
	"RESIZE_SPLIT",
	"EQUALIZE_SPLITS",
	"TOGGLE_SPLIT_ZOOM",
	"PRESENT_TERMINAL",
	"RESET_WINDOW_SIZE",
	"INITIAL_SIZE",
	"CLOSE_WINDOW",
	"FLOAT_WINDOW",
	"PROMPT_TITLE",
	"SET_TAB_TITLE",
	"COPY_TITLE_TO_CLIPBOARD",
	"MOVE_TAB_TO_NEW_WINDOW",
	"SET_WINDOW_THEME",
	"UNDO",
	"REDO",
	"START_SEARCH",
	"END_SEARCH",
];

const TAGS: Record<string, Rule> = {
	...Object.fromEntries(
		WINDOW_TAGS.map((t) => [
			`GHOSTTY_ACTION_${t}`,
			owned("windowing", B.window),
		]),
	),
	GHOSTTY_ACTION_CELL_SIZE: owned("font", B.font),
	GHOSTTY_ACTION_SCROLLBAR: lib(
		["ghostty_terminal_get", "GHOSTTY_TERMINAL_DATA_SCROLLBAR"],
		"terminal.h: GHOSTTY_TERMINAL_DATA_SCROLLBAR returns total, offset and length, with no change notification by design; callers poll it per frame or write batch.",
	),
	GHOSTTY_ACTION_INSPECTOR: owned("inspector", B.inspector),
	GHOSTTY_ACTION_RENDER_INSPECTOR: owned("inspector", B.inspector),
	GHOSTTY_ACTION_EXPORT_TERMINAL_IO: owned("pty-process", B.pty),
	GHOSTTY_ACTION_DESKTOP_NOTIFICATION: effect(
		["GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION"],
		"guide-effects: GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION fires for OSC 9 and OSC 777 notifications.",
	),
	GHOSTTY_ACTION_SET_TITLE: effect(
		["GHOSTTY_TERMINAL_OPT_TITLE_CHANGED"],
		"guide-effects: GHOSTTY_TERMINAL_OPT_TITLE_CHANGED fires for OSC 0 and OSC 2, and the callback reads the title with GHOSTTY_TERMINAL_DATA_TITLE.",
		["GHOSTTY_TERMINAL_DATA_TITLE"],
	),
	GHOSTTY_ACTION_PWD: effect(
		["GHOSTTY_TERMINAL_OPT_PWD_CHANGED"],
		"guide-effects: GHOSTTY_TERMINAL_OPT_PWD_CHANGED fires for OSC 7, OSC 9 and OSC 1337 directory reports.",
		["GHOSTTY_TERMINAL_DATA_PWD"],
	),
	GHOSTTY_ACTION_MOUSE_SHAPE: owned(
		"macos-integration",
		"terminal.h: GHOSTTY_TERMINAL_DATA_MOUSE_SHAPE is the OSC 22 request and excludes host hover overrides, so the pointer the user sees is the host's decision.",
		["GHOSTTY_TERMINAL_DATA_MOUSE_SHAPE"],
	),
	GHOSTTY_ACTION_MOUSE_VISIBILITY: owned("macos-integration", B.macos),
	GHOSTTY_ACTION_MOUSE_OVER_LINK: owned(
		"macos-integration",
		"grid_ref.h returns an OSC 8 URI with ghostty_grid_ref_hyperlink_uri(), but no released header detects plain-text links or tracks hover.",
		["ghostty_grid_ref_hyperlink_uri"],
	),
	GHOSTTY_ACTION_RENDERER_HEALTH: owned("renderer", B.renderer),
	GHOSTTY_ACTION_OPEN_CONFIG: owned("configuration", B.config),
	GHOSTTY_ACTION_RELOAD_CONFIG: owned("configuration", B.config),
	GHOSTTY_ACTION_CONFIG_CHANGE: owned("configuration", B.config),
	GHOSTTY_ACTION_SECURE_INPUT: owned("macos-integration", B.macos),
	GHOSTTY_ACTION_KEY_SEQUENCE: owned("keybinding", B.keybinding),
	GHOSTTY_ACTION_KEY_TABLE: owned("keybinding", B.keybinding),
	GHOSTTY_ACTION_COLOR_CHANGE: owned(
		"renderer",
		"terminal.h reports the current colors through GHOSTTY_TERMINAL_DATA_COLOR_* but declares no color-change effect, so the host compares them after each write.",
		[
			"GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND",
			"GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND",
		],
	),
	GHOSTTY_ACTION_RING_BELL: effect(
		["GHOSTTY_TERMINAL_OPT_BELL"],
		"guide-effects: GHOSTTY_TERMINAL_OPT_BELL fires for BEL (0x07) and carries no data.",
	),
	GHOSTTY_ACTION_SELECTION_CHANGED: owned(
		"clipboard",
		"terminal.h reports the selection through GHOSTTY_TERMINAL_DATA_SELECTION but declares no selection-change effect; copy-on-select is pasteboard work.",
		["GHOSTTY_TERMINAL_DATA_SELECTION", ...FORMAT],
	),
	GHOSTTY_ACTION_CHECK_FOR_UPDATES: owned("app-lifecycle", B.lifecycle),
	GHOSTTY_ACTION_OPEN_URL: owned("macos-integration", B.macos),
	GHOSTTY_ACTION_SHOW_CHILD_EXITED: owned("pty-process", B.pty),
	GHOSTTY_ACTION_PROGRESS_REPORT: effect(
		["GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT"],
		"guide-effects: GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT fires for OSC 9;4 progress reports.",
	),
	GHOSTTY_ACTION_COMMAND_FINISHED: effect(
		["GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT"],
		"terminal.h: GhosttyTerminalSemanticPrompt reports COMMAND_END with has_exit_code and exit_code; the host times the command between its own events.",
	),
	GHOSTTY_ACTION_SEARCH_TOTAL: lib(
		["ghostty_search_get", "GHOSTTY_SEARCH_DATA_TOTAL_MATCHES"],
		B.search,
	),
	GHOSTTY_ACTION_SEARCH_SELECTED: lib(
		["ghostty_search_get", "GHOSTTY_SEARCH_DATA_SELECTED_INDEX"],
		B.search,
	),
	GHOSTTY_ACTION_READONLY: owned("input", B.input),
	GHOSTTY_ACTION_RESIZE_WINDOW: effect(
		["GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW"],
		"guide-effects: GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW fires for the CSI 8 t window resize request.",
	),
};

const CALLBACKS: Record<string, Rule> = {
	wakeup_cb: owned("app-lifecycle", B.lifecycle),
	action_cb: owned(
		"app-lifecycle",
		"guide-effects lists 19 terminal effects and nothing else; every other engine action is a host event the host dispatches itself.",
	),
	read_clipboard_cb: effect(
		["GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ"],
		B.clipboardRead,
	),
	confirm_read_clipboard_cb: effect(
		["GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ"],
		"guide-effects: the clipboard read request carries a granted flag; the host asks the user when it is false before it replies.",
	),
	write_clipboard_cb: effect(
		["GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE"],
		B.clipboardWrite,
	),
	close_surface_cb: owned("pty-process", B.pty),
};

const WINDOW_BINDINGS = [
	"new_window",
	"new_tab",
	"previous_tab",
	"next_tab",
	"last_tab",
	"goto_tab",
	"prompt_surface_title",
	"prompt_tab_title",
	"new_split",
	"goto_split",
	"toggle_split_zoom",
	"resize_split",
	"equalize_splits",
	"reset_window_size",
	"close_surface",
	"close_tab",
	"close_window",
	"close_all_windows",
	"toggle_fullscreen",
	"toggle_window_float_on_top",
	"toggle_quick_terminal",
	"toggle_visibility",
	"toggle_command_palette",
	"undo",
	"redo",
];

const KEY_TABLE_ONLY = [
	"jump_to_prompt_alt",
	"layout",
	"yen_dictation_push_to_talk",
	"yen_open_file_browser",
	"yen_show_settings",
	"yen_take_screenshot",
	"yen_toggle_scratchpad",
	"yen_toggle_tab_sidebar",
];

const BINDINGS: Record<string, Rule> = {
	...Object.fromEntries(
		WINDOW_BINDINGS.map((b) => [b, owned("windowing", B.window)]),
	),
	...Object.fromEntries(
		KEY_TABLE_ONLY.map((b) => [
			b,
			owned(
				"keybinding",
				"The name is in YEN's own key table, not the engine's Binding.Action, and no released header declares a binding table.",
			),
		]),
	),
	unbind: owned("keybinding", B.keybinding),
	esc: owned(
		"pty-process",
		`${B.pty.slice(0, -1)}; the bytes go to the host's pty.`,
	),
	text: owned(
		"pty-process",
		`${B.pty.slice(0, -1)}; the bytes go to the host's pty.`,
	),
	reset: lib(
		["ghostty_terminal_reset"],
		"terminal.h: ghostty_terminal_reset() performs a full terminal reset (RIS).",
	),
	copy_to_clipboard: owned("clipboard", B.pasteboard, FORMAT),
	paste_from_clipboard: owned("clipboard", B.pasteboard, [
		"ghostty_terminal_paste",
		"ghostty_paste_is_safe",
	]),
	paste_from_selection: owned("clipboard", B.pasteboard, [
		"ghostty_terminal_paste",
		"ghostty_paste_is_safe",
	]),
	increase_font_size: owned("font", B.font),
	decrease_font_size: owned("font", B.font),
	reset_font_size: owned("font", B.font),
	search: lib(
		[
			"ghostty_search_new",
			"ghostty_search_set",
			"GHOSTTY_SEARCH_OPT_NEEDLE",
			"ghostty_search_run",
		],
		B.search,
	),
	navigate_search: lib(
		["ghostty_search_select_next", "ghostty_search_select_prev"],
		B.search,
	),
	search_selection: owned("windowing", B.searchUi, [...SEARCH, ...FORMAT]),
	start_search: owned("windowing", B.searchUi, SEARCH),
	end_search: owned("windowing", B.searchUi, SEARCH),
	clear_screen: owned(
		"pty-process",
		"No released header declares a clear-screen operation; the engine also signals the shell to redraw its prompt, which needs the host's pty.",
		["ghostty_terminal_vt_write", "GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT"],
	),
	select_all: lib(
		["ghostty_terminal_select_all"],
		"selection.h: ghostty_terminal_select_all() selects the whole screen and scrollback (guide-selection).",
	),
	scroll_to_top: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_TOP",
		],
		B.scroll,
	),
	scroll_to_bottom: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM",
		],
		B.scroll,
	),
	scroll_to_row: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_ROW",
		],
		B.scroll,
	),
	scroll_page_up: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA",
			"GHOSTTY_TERMINAL_DATA_ROWS",
		],
		B.scroll,
	),
	scroll_page_down: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA",
			"GHOSTTY_TERMINAL_DATA_ROWS",
		],
		B.scroll,
	),
	scroll_to_selection: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_ROW",
			"GHOSTTY_TERMINAL_DATA_SELECTION",
			"ghostty_terminal_point_from_grid_ref",
		],
		B.scroll,
	),
	jump_to_prompt: lib(
		[
			"ghostty_terminal_scroll_viewport",
			"GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA_PROMPT",
		],
		"terminal.h: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA_PROMPT scrolls by a number of prompts using the shell's semantic prompt marks.",
	),
	write_screen_file: owned(
		"macos-integration",
		"formatter.h produces the screen text, but no released header writes, names or opens a file.",
		FORMAT,
	),
	toggle_readonly: owned("input", B.input),
	inspector: owned("inspector", B.inspector),
	open_config: owned("configuration", B.config),
	reload_config: owned("configuration", B.config),
	toggle_secure_input: owned("macos-integration", B.macos),
	check_for_updates: owned("app-lifecycle", B.lifecycle),
	quit: owned("app-lifecycle", B.lifecycle),
};

/** Rules for every used item, keyed `<kind>:<name>`. */
export const RULES: Record<string, Rule> = {
	...prefixed("function", FUNCTIONS),
	...prefixed("action-tag", TAGS),
	...prefixed("callback", CALLBACKS),
	...prefixed("binding-action", BINDINGS),
};

function prefixed(
	kind: string,
	rules: Record<string, Rule>,
): Record<string, Rule> {
	return Object.fromEntries(
		Object.entries(rules).map(([k, v]) => [`${kind}:${k}`, v]),
	);
}

/** One rule for every item of a kind that has no per-item rule. */
export const KIND_RULES: Record<string, Rule> = {
	"config-key": owned("configuration", B.config),
	"cli-action": owned("cli", B.cli),
};
