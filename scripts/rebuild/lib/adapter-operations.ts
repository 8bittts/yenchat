// The terminal adapter defined from what the app calls today
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment).
// Each operation groups used engine items (`ESU`) under one of the areas
// the Phase 3 plan names, with the thread facts, ownership and ordering an
// adapter must keep. Items are named explicitly, except binding actions, CLI
// actions and config keys, which are selected by kind and classification.
// `operationFindings` fails when a used item lands in no operation or in two.

import type { CiteName } from "./adapter-cites";
import type { Area, GuideRef } from "./adapter-model";

export interface Select {
	functions?: string[] | undefined;
	tags?: string[] | undefined;
	callbacks?: string[] | undefined;
	/** Every used item of these kinds. */
	kinds?: string[] | undefined;
	/** Used binding actions whose `ESC` row has this capability or provider. */
	bindings?:
		| { capabilities?: string[] | undefined; provider?: string | undefined }
		| undefined;
}

export type ThreadEvidence = "source-inspected" | "unverified";

export interface Operation {
	key: string;
	area: Area;
	does: string;
	select: Select;
	call_thread: string;
	callback_thread: string | null;
	thread_evidence: ThreadEvidence;
	/** The run that would settle an `unverified` thread fact. */
	settle_by?: string | undefined;
	cites: CiteName[];
	crossing: string;
	ordering: string;
	guides: GuideRef[];
}

const MAIN =
	"main thread: the caller is an AppKit view, window controller or app delegate method";
const MAIN_TICK =
	"main thread, inside yen_app_tick or inside the main-thread call that triggered it";
const MAIN_CITES: CiteName[] = ["viewIsNSView", "surfaceMainActor"];
const CALLBACK_CITES: CiteName[] = [
	"engineMailboxThreads",
	"engineSurfaceMailbox",
	"engineTickDrains",
	"wakeupToMain",
];
const NONE = "No pointer crosses beyond the call; values are copied.";

const B = (...capabilities: string[]): Select => ({
	bindings: { capabilities },
});

export const OPERATIONS: Operation[] = [
	{
		key: "surface.create",
		area: "surface-creation",
		does: "Create a pane's engine surface from a surface config, inheriting font size and working directory from a parent pane, and map engine handles back to Swift objects.",
		select: {
			functions: [
				"ghostty_surface_new",
				"ghostty_surface_config_new",
				"ghostty_surface_inherited_config",
				"ghostty_surface_userdata",
				"ghostty_surface_app",
			],
		},
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [
			"viewSurfaceNew",
			"embedAddSurface",
			"engineRendererThread",
			"engineIoThread",
			"surfaceUserdataUnretained",
		],
		crossing:
			"The surface config's strings are borrowed for the call; the userdata is the SurfaceView passed unretained, so the view must outlive the engine surface; the returned surface is owned by YEN.Surface.",
		ordering:
			"yen_app_new before any surface; creation registers the surface with the app and starts its renderer and IO threads before it returns, so a resize or focus can follow at once.",
		guides: ["conventions#Handles", "conventions#Threads"],
	},
	{
		key: "surface.free",
		area: "surface-creation",
		does: "Free a pane's engine surface when its Swift wrapper goes away.",
		select: { functions: ["ghostty_surface_free"] },
		call_thread:
			"main thread; when the wrapper's deinit runs off the main thread the free is deferred to a detached main-actor task",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [
			"surfaceFreeOnMain",
			"surfaceFreeDeferred",
			"embedDeleteSurface",
			"engineStopSearchFirst",
			"engineRendererJoin",
			"engineIoJoin",
		],
		crossing:
			"The engine still holds the SurfaceView as unretained userdata until the free runs; a deferred free leaves that pointer live after the view is gone.",
		ordering:
			"The app removes the surface from its list first, so a queued message for it is dropped; then the search, renderer and IO threads stop and join in that order before memory is freed.",
		guides: ["conventions#Handles"],
	},
	{
		key: "surface.split",
		area: "surface-creation",
		does: "Ask the engine to split, focus, resize or equalize panes; the engine answers with window actions the app then performs.",
		select: {
			functions: [
				"ghostty_surface_split",
				"ghostty_surface_split_focus",
				"ghostty_surface_split_resize",
				"ghostty_surface_split_equalize",
			],
		},
		call_thread: MAIN,
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedAction"],
		crossing: NONE,
		ordering:
			"The request returns before the new pane exists: the engine emits NEW_SPLIT, GOTO_SPLIT, RESIZE_SPLIT or EQUALIZE_SPLITS through action_cb, and the app creates or moves the pane.",
		guides: [],
	},
	{
		key: "lifecycle.init",
		area: "lifecycle",
		does: "Initialize the engine's global state from the process arguments and report its build info.",
		select: {
			functions: ["ghostty_init", "ghostty_info", "ghostty_string_free"],
		},
		call_thread: "main thread, in main.swift before NSApplicationMain",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: ["mainInit", "embedTtyNameOwned"],
		crossing:
			"ghostty_info returns static strings; a yen_string_s the engine allocates (such as a tty name) is freed by the caller with ghostty_string_free.",
		ordering: "yen_init first, before any other engine call.",
		guides: ["conventions#Handles"],
	},
	{
		key: "lifecycle.cli",
		area: "lifecycle",
		does: "Run an engine +action from the command line and exit instead of starting the app.",
		select: { functions: ["ghostty_cli_try_action"], kinds: ["cli-action"] },
		call_thread: "main thread, in main.swift after yen_init",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: ["mainCliAction", "cliDoesNotReturn"],
		crossing: NONE,
		ordering:
			"After yen_init and before the app object exists; when an action is named the call exits the process.",
		guides: [],
	},
	{
		key: "lifecycle.app",
		area: "lifecycle",
		does: "Create and free the one engine app object and recover the Swift app from it.",
		select: {
			functions: [
				"ghostty_app_new",
				"ghostty_app_free",
				"ghostty_app_userdata",
			],
		},
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [
			"appRuntimeConfig",
			"appNewAfterConfig",
			"appUserdataUnretained",
			"appFreeOnReplace",
		],
		crossing:
			"The runtime config holds the Swift App unretained as userdata and six C callbacks; the finalized config is borrowed by yen_app_new.",
		ordering:
			"A finalized config before yen_app_new; every surface freed before yen_app_free.",
		guides: ["conventions#Handles"],
	},
	{
		key: "lifecycle.tick",
		area: "lifecycle",
		does: "Drain the engine's app mailbox when it asks to be woken.",
		select: { functions: ["ghostty_app_tick"], callbacks: ["wakeup_cb"] },
		call_thread:
			"main thread: wakeup schedules yen_app_tick with DispatchQueue.main.async",
		callback_thread:
			"any engine thread: IO, renderer, search and main push to the app mailbox and call wakeup",
		thread_evidence: "source-inspected",
		cites: [
			"wakeupAnyThread",
			"wakeupToMain",
			"engineMailboxWakes",
			"engineTickDrains",
		],
		crossing: "The wakeup userdata is the Swift App, unretained.",
		ordering:
			"Ticks run in mailbox order; a message for a surface freed since it was queued is dropped.",
		guides: ["conventions#Threads"],
	},
	{
		key: "lifecycle.focus",
		area: "lifecycle",
		does: "Tell the engine whether the app is active.",
		select: { functions: ["ghostty_app_set_focus"] },
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "After yen_app_new; on every app activate and resign.",
		guides: ["guide-input#Focus"],
	},
	{
		key: "lifecycle.quit",
		area: "lifecycle",
		does: "Ask whether quitting needs a confirmation, and ask the engine to close a pane.",
		select: {
			functions: [
				"ghostty_app_needs_confirm_quit",
				"ghostty_surface_request_close",
			],
		},
		call_thread: MAIN,
		callback_thread: "main thread, through close_surface_cb",
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedCloseSurface"],
		crossing: NONE,
		ordering:
			"A close request returns at once; the pane closes only when close_surface_cb arrives, possibly after the user confirms.",
		guides: [],
	},
	{
		key: "events.window",
		area: "events",
		does: "Receive window, tab, split, title-prompt, search-UI and undo actions the engine raises for the app to perform.",
		select: {
			tags: [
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
			],
		},
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction", "actionTargets", ...CALLBACK_CITES],
		crossing:
			"The action union and any strings in it are borrowed for the callback; the target is the app or a surface handle.",
		ordering:
			"A surface target may name a pane that is closing; the handler looks the view up through userdata and does nothing when it is gone.",
		guides: [],
	},
	{
		key: "events.terminal",
		area: "events",
		does: "Receive what the running program asked for: title, working directory, bell, notification, progress, command finished and a window resize request.",
		select: {
			tags: [
				"SET_TITLE",
				"PWD",
				"RING_BELL",
				"DESKTOP_NOTIFICATION",
				"PROGRESS_REPORT",
				"COMMAND_FINISHED",
				"RESIZE_WINDOW",
			],
		},
		call_thread:
			"engine to app: the IO thread parses, the surface mailbox carries it, action_cb delivers it",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction", ...CALLBACK_CITES],
		crossing:
			"Strings (title, pwd, notification text) are borrowed for the callback; copy them.",
		ordering:
			"Delivered in mailbox order after the bytes that caused them; with direct VT the effect callback runs inside the write call instead, so the host must move it to the main thread itself.",
		guides: [
			"guide-effects#The effects",
			"guide-effects#The rules for callbacks",
		],
	},
	{
		key: "events.search",
		area: "events",
		does: "Receive the search match count and the selected match.",
		select: { tags: ["SEARCH_TOTAL", "SEARCH_SELECTED"] },
		call_thread:
			"engine to app: the search thread reports through the surface mailbox",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["engineSearchJoin", ...CALLBACK_CITES],
		crossing: NONE,
		ordering:
			"Counts may arrive after END_SEARCH; the app ignores them when no search is open.",
		guides: [],
	},
	{
		key: "events.render",
		area: "events",
		does: "Receive cell size, color changes, renderer health and the scrollbar position.",
		select: {
			tags: ["CELL_SIZE", "COLOR_CHANGE", "RENDERER_HEALTH", "SCROLLBAR"],
		},
		call_thread:
			"engine to app: the renderer and IO threads report through the surface mailbox",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["engineRendererThread", ...CALLBACK_CITES],
		crossing: NONE,
		ordering:
			"CELL_SIZE follows a font or scale change; the app recomputes window size increments from it.",
		guides: [
			"guide-scrollback#The scrollbar",
			"guide-rendering#Drawing a frame",
		],
	},
	{
		key: "events.pointer",
		area: "events",
		does: "Receive pointer shape, pointer visibility, link hover, URL open and secure-input requests.",
		select: {
			tags: [
				"MOUSE_SHAPE",
				"MOUSE_VISIBILITY",
				"MOUSE_OVER_LINK",
				"OPEN_URL",
				"SECURE_INPUT",
			],
		},
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction", ...CALLBACK_CITES],
		crossing: "The URL string is borrowed for the callback.",
		ordering: "None beyond mailbox order.",
		guides: ["guide-input#Mouse"],
	},
	{
		key: "events.config",
		area: "events",
		does: "Receive open-config, reload-config and config-changed notices.",
		select: { tags: ["OPEN_CONFIG", "RELOAD_CONFIG", "CONFIG_CHANGE"] },
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction", "engineUpdateConfigMain"],
		crossing:
			"CONFIG_CHANGE carries a config the engine owns; the app clones it if it keeps it.",
		ordering:
			"CONFIG_CHANGE arrives inside yen_app_update_config or yen_surface_update_config, after every surface took the new config.",
		guides: [],
	},
	{
		key: "events.keybinding",
		area: "events",
		does: "Receive the pending key sequence and the active key table for the UI.",
		select: { tags: ["KEY_SEQUENCE", "KEY_TABLE"] },
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction", "embedKey"],
		crossing: NONE,
		ordering:
			"Raised synchronously inside yen_surface_key when a chord starts or ends.",
		guides: [],
	},
	{
		key: "events.inspector",
		area: "events",
		does: "Receive inspector show, hide and redraw requests.",
		select: { tags: ["INSPECTOR", "RENDER_INSPECTOR"] },
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction"],
		crossing: NONE,
		ordering: "None beyond mailbox order.",
		guides: [],
	},
	{
		key: "events.process",
		area: "events",
		does: "Receive the child-exited notice and the terminal IO export request.",
		select: { tags: ["SHOW_CHILD_EXITED", "EXPORT_TERMINAL_IO"] },
		call_thread:
			"engine to app: the IO thread reports exit through the surface mailbox",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["engineIoThread", ...CALLBACK_CITES],
		crossing: "The exported bytes are borrowed for the callback.",
		ordering:
			"SHOW_CHILD_EXITED can arrive for a pane the user is closing; the handler finds no view and does nothing.",
		guides: [],
	},
	{
		key: "events.app",
		area: "events",
		does: "Receive the check-for-updates request.",
		select: { tags: ["CHECK_FOR_UPDATES"] },
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction"],
		crossing: NONE,
		ordering: "None.",
		guides: [],
	},
	{
		key: "events.state",
		area: "events",
		does: "Receive the read-only state and selection changes.",
		select: { tags: ["READONLY", "SELECTION_CHANGED"] },
		call_thread: "engine to app: delivered through action_cb",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["embedAction"],
		crossing: NONE,
		ordering:
			"SELECTION_CHANGED follows the mouse or key call that changed the selection.",
		guides: ["guide-selection#The terminal's selection"],
	},
	{
		key: "render.geometry",
		area: "rendering",
		does: "Give the engine the pane's pixel size, backing scale and display, and read back the grid and cell size.",
		select: {
			functions: [
				"ghostty_surface_set_size",
				"ghostty_surface_size",
				"ghostty_surface_set_content_scale",
				"ghostty_surface_set_display_id",
			],
		},
		call_thread:
			"main thread for scale and display; set_size is documented in the caller as possibly running off the main thread under SwiftUI",
		callback_thread: null,
		thread_evidence: "unverified",
		settle_by:
			"A Debug verify copy with a Thread.isMainThread assertion in setSurfaceSize, driven through window resize, fullscreen and split-drag workloads with two panes.",
		cites: [
			"viewSetSize",
			"viewSizeMaybeOffMain",
			"embedSetSize",
			"engineResizeQueued",
		],
		crossing: NONE,
		ordering:
			"set_size queues a resize to the IO thread and the renderer; a size read right after may still show the previous grid.",
		guides: ["guide-scrollback#Resizing", "guide-rendering#Drawing a frame"],
	},
	{
		key: "render.visibility",
		area: "rendering",
		does: "Tell the engine whether the pane is visible so it can stop drawing.",
		select: { functions: ["ghostty_surface_set_occlusion"] },
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedOcclusion"],
		crossing: NONE,
		ordering: "Any time after creation.",
		guides: [],
	},
	{
		key: "render.blur",
		area: "rendering",
		does: "Apply the configured background blur to a window.",
		select: { functions: ["ghostty_set_window_background_blur"] },
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: "The NSWindow is passed unretained for the call.",
		ordering: "After the window exists and after each config change.",
		guides: [],
	},
	{
		key: "render.font-query",
		area: "rendering",
		does: "Read the pane's primary font for Quick Look and dictionary popovers.",
		select: { functions: ["ghostty_surface_quicklook_font"] },
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing:
			"Returns a retained CTFont the caller takes ownership of with takeRetainedValue.",
		ordering: "None.",
		guides: [],
	},
	{
		key: "render.inspector",
		area: "rendering",
		does: "Drive the terminal inspector: create, size, focus, feed input and render it with Metal.",
		select: {
			functions: [
				"ghostty_surface_inspector",
				"ghostty_inspector_free",
				"ghostty_inspector_set_focus",
				"ghostty_inspector_set_content_scale",
				"ghostty_inspector_set_size",
				"ghostty_inspector_mouse_button",
				"ghostty_inspector_mouse_pos",
				"ghostty_inspector_mouse_scroll",
				"ghostty_inspector_key",
				"ghostty_inspector_text",
				"ghostty_inspector_metal_init",
				"ghostty_inspector_metal_render",
			],
		},
		call_thread:
			"main thread: the inspector view's input handlers and its MTKView draw",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "inspectorRender"],
		crossing:
			"The Metal device, command buffer and render pass descriptor are passed unretained for the call.",
		ordering: "Inspector freed before its surface.",
		guides: [],
	},
	{
		key: "input.key",
		area: "input",
		does: "Send a key event to a pane, with the option-as-alt translation, and tell the engine the keyboard layout changed.",
		select: {
			functions: [
				"ghostty_surface_key",
				"ghostty_surface_key_translation_mods",
				"ghostty_app_keyboard_changed",
			],
		},
		call_thread: MAIN,
		callback_thread:
			"main thread: a bound key raises its action through action_cb before the call returns",
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedKey", "embedAction"],
		crossing: "The key event's text pointer is borrowed for the call.",
		ordering:
			"Translation mods are computed before the key is sent; the encoded bytes reach the IO thread through its mailbox.",
		guides: ["guide-input#Keys", "guide-input#Following the terminal's modes"],
	},
	{
		key: "input.binding-query",
		area: "input",
		does: "Ask whether a key is bound, for the surface, the app's global keybinds and menu shortcuts.",
		select: {
			functions: [
				"ghostty_surface_key_is_binding",
				"ghostty_config_key_is_binding",
				"ghostty_config_trigger",
				"ghostty_app_key",
				"ghostty_app_has_global_keybinds",
			],
		},
		call_thread:
			"main thread, including the global event tap, whose run-loop source is on the main run loop",
		callback_thread:
			"main thread: an app-level binding raises its action through action_cb",
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "globalTapMainRunLoop"],
		crossing: "The trigger string and key event are borrowed for the call.",
		ordering: "Needs a finalized config; answers change after a config update.",
		guides: [],
	},
	{
		key: "input.binding-dispatch",
		area: "input",
		does: "Run a binding action by name on a pane.",
		select: { functions: ["ghostty_surface_binding_action"] },
		call_thread: MAIN,
		callback_thread:
			"main thread: the action's effect arrives through action_cb before or after the call returns",
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedAction"],
		crossing: "The action string is borrowed for the call.",
		ordering: "A false return means the engine did not recognize the action.",
		guides: [],
	},
	{
		key: "input.binding-window",
		area: "input",
		does: "Binding actions that open, close, move and arrange windows, tabs and splits, prompt for titles and run undo and redo.",
		select: B("windowing"),
		call_thread:
			"main thread, through input.binding-dispatch or YEN's key table",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "The engine answers with an events.window action.",
		guides: [],
	},
	{
		key: "input.binding-clipboard",
		area: "input",
		does: "Binding actions that copy and paste.",
		select: B("clipboard"),
		call_thread:
			"main thread, through input.binding-dispatch or YEN's key table",
		callback_thread:
			"main thread, through write_clipboard_cb or read_clipboard_cb",
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering:
			"A paste may wait for the user's confirmation before bytes reach the program.",
		guides: ["guide-input#Paste", "guide-selection#Copying it out"],
	},
	{
		key: "input.binding-font",
		area: "input",
		does: "Binding actions that change the font size.",
		select: B("font"),
		call_thread: "main thread, through input.binding-dispatch",
		callback_thread: "main thread: CELL_SIZE follows",
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "A grid resize follows the cell size change.",
		guides: [],
	},
	{
		key: "input.binding-terminal",
		area: "input",
		does: "Binding actions the released library performs itself: scrolling, search, select-all, reset and jump to prompt.",
		select: { bindings: { provider: "library" } },
		call_thread: "main thread, through input.binding-dispatch",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "None beyond the terminal lock the engine takes.",
		guides: [
			"guide-scrollback#Scrolling the viewport",
			"guide-selection#Making a selection",
		],
	},
	{
		key: "input.binding-pty",
		area: "input",
		does: "Binding actions that write text or escapes to the program and clear the screen.",
		select: B("pty-process"),
		call_thread:
			"main thread, through input.binding-dispatch or YEN's key table",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "Bytes reach the IO thread in call order.",
		guides: [],
	},
	{
		key: "input.binding-app",
		area: "input",
		does: "Binding actions for the app: quit and check for updates.",
		select: B("app-lifecycle"),
		call_thread: "main thread, through YEN's key table",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "Quit asks lifecycle.quit for confirmation first.",
		guides: [],
	},
	{
		key: "input.binding-keytable",
		area: "input",
		does: "Binding actions that exist only in YEN's own key table, and unbind.",
		select: B("keybinding"),
		call_thread: "main thread, YEN's key table",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "None.",
		guides: [],
	},
	{
		key: "input.binding-config",
		area: "input",
		does: "Binding actions that open and reload the configuration.",
		select: B("configuration"),
		call_thread: "main thread, through YEN's key table",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "Reload ends in events.config.",
		guides: [],
	},
	{
		key: "input.binding-other",
		area: "input",
		does: "Binding actions for the inspector, read-only mode, secure input and writing the screen to a file.",
		select: B("inspector", "input", "macos-integration"),
		call_thread:
			"main thread, through input.binding-dispatch or YEN's key table",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "None.",
		guides: [],
	},
	{
		key: "input.text",
		area: "input",
		does: "Send text to a pane as typed input or as a paste.",
		select: {
			functions: ["ghostty_surface_text", "ghostty_surface_paste_text"],
		},
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: "The text is borrowed for the call.",
		ordering:
			"Bytes reach the IO thread in call order; bracketed paste framing follows the program's mode.",
		guides: ["guide-input#Paste", "guide-input#What gets written"],
	},
	{
		key: "input.ime",
		area: "input",
		does: "Show marked text while composing and place the input method window at the cursor.",
		select: {
			functions: ["ghostty_surface_preedit", "ghostty_surface_ime_point"],
		},
		call_thread: "main thread, from NSTextInputClient",
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: "The preedit text is borrowed for the call.",
		ordering: "Preedit is cleared before the committed text is sent.",
		guides: ["guide-input#Keys"],
	},
	{
		key: "input.mouse",
		area: "input",
		does: "Send mouse buttons, motion, scroll and pressure to a pane, and ask whether the program captured the mouse.",
		select: {
			functions: [
				"ghostty_surface_mouse_button",
				"ghostty_surface_mouse_pos",
				"ghostty_surface_mouse_scroll",
				"ghostty_surface_mouse_captured",
				"ghostty_surface_mouse_pressure",
			],
		},
		call_thread: MAIN,
		callback_thread:
			"main thread: link hover and pointer shape arrive through action_cb",
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "A position precedes the button event it belongs to.",
		guides: ["guide-input#Mouse", "guide-selection#Mouse gestures"],
	},
	{
		key: "input.focus",
		area: "input",
		does: "Tell a pane it gained or lost focus.",
		select: { functions: ["ghostty_surface_set_focus"] },
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: ["viewSetFocus", "engineFocusQueued"],
		crossing: NONE,
		ordering:
			"The focus report reaches the IO thread through its mailbox; only the pane the user sees as focused may hold focus.",
		guides: ["guide-input#Focus"],
	},
	{
		key: "input.selection-read",
		area: "input",
		does: "Read the selection or a range of screen text, and free what the engine allocated.",
		select: {
			functions: [
				"ghostty_surface_has_selection",
				"ghostty_surface_read_selection",
				"ghostty_surface_read_text",
				"ghostty_surface_free_text",
				"ghostty_surface_quicklook_word",
			],
		},
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedFreeText"],
		crossing:
			"The engine allocates the text; the caller frees it with ghostty_surface_free_text on the same surface.",
		ordering: "Free before the surface is freed.",
		guides: ["guide-selection#Copying it out", "conventions#Handles"],
	},
	{
		key: "config.load",
		area: "configuration",
		does: "Create, load, finalize, clone and free a config, read its diagnostics and find its file.",
		select: {
			functions: [
				"ghostty_config_new",
				"ghostty_config_free",
				"ghostty_config_clone",
				"ghostty_config_load_cli_args",
				"ghostty_config_load_file",
				"ghostty_config_load_default_files",
				"ghostty_config_load_recursive_files",
				"ghostty_config_finalize",
				"ghostty_config_diagnostics_count",
				"ghostty_config_get_diagnostic",
				"ghostty_config_open_path",
			],
		},
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: ["configNew", "configFinalize", "configFreeOnDeinit"],
		crossing:
			"The Swift Config owns the config and frees it in deinit; diagnostics are borrowed until the config is freed; the open path is a yen_string_s the caller frees.",
		ordering:
			"new, load, recursive files, finalize, then diagnostics; finalize before the config reaches yen_app_new.",
		guides: [],
	},
	{
		key: "config.read",
		area: "configuration",
		does: "Read one config value by key.",
		select: { functions: ["ghostty_config_get"], kinds: ["config-key"] },
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: ["configGetExport"],
		crossing:
			"The value is written into caller memory; string values point into the config and live as long as it.",
		ordering: "After finalize.",
		guides: [],
	},
	{
		key: "config.apply",
		area: "configuration",
		does: "Apply a new config to the app and every pane, or to one pane.",
		select: {
			functions: ["ghostty_app_update_config", "ghostty_surface_update_config"],
		},
		call_thread: "main thread, which the engine requires",
		callback_thread:
			"main thread: CONFIG_CHANGE arrives before the call returns",
		thread_evidence: "source-inspected",
		cites: ["engineUpdateConfigMain"],
		crossing:
			"The config is borrowed for the call; the caller may free it right after.",
		ordering: "Every surface takes the config before CONFIG_CHANGE is raised.",
		guides: [],
	},
	{
		key: "config.color-scheme",
		area: "configuration",
		does: "Tell the app and each pane whether the system appearance is light or dark.",
		select: {
			functions: [
				"ghostty_app_set_color_scheme",
				"ghostty_surface_set_color_scheme",
			],
		},
		call_thread: MAIN,
		callback_thread:
			"main thread: a conditional theme change arrives as CONFIG_CHANGE",
		thread_evidence: "source-inspected",
		cites: MAIN_CITES,
		crossing: NONE,
		ordering: "After the surface exists; again on every appearance change.",
		guides: [],
	},
	{
		key: "callbacks.action",
		area: "callbacks",
		does: "The one callback through which every engine action reaches the app.",
		select: { callbacks: ["action_cb"] },
		call_thread: "registered once in yen_runtime_config_s",
		callback_thread: MAIN_TICK,
		thread_evidence: "source-inspected",
		cites: ["appRuntimeConfig", "embedAction", "actionTargets"],
		crossing: "The action and target are borrowed for the callback.",
		ordering:
			"Registered before yen_app_new; a false return tells the engine the action was not handled.",
		guides: ["guide-effects#The rules for callbacks"],
	},
	{
		key: "callbacks.clipboard-read",
		area: "callbacks",
		does: "Answer a program's or a paste's clipboard read, with a confirmation when needed.",
		select: {
			functions: [
				"ghostty_surface_complete_clipboard_request",
				"ghostty_surface_deny_clipboard_request",
			],
			callbacks: ["read_clipboard_cb", "confirm_read_clipboard_cb"],
		},
		call_thread: "main thread, which completes or denies the request later",
		callback_thread:
			"main thread, while yen_app_tick handles the surface's clipboard message",
		thread_evidence: "source-inspected",
		cites: [
			"embedReadClipboard",
			"embedClipboardStateContract",
			"engineClipboardReadMessage",
			"viewDeinitClipboard",
		],
		crossing:
			"The request state pointer is the engine's and must be completed or denied exactly once; confirmation contents are borrowed only for the confirm callback.",
		ordering:
			"Every started request is completed or denied before the surface is freed; the view resolves a pending confirmation in deinit.",
		guides: ["guide-effects#Clipboard reads"],
	},
	{
		key: "callbacks.clipboard-write",
		area: "callbacks",
		does: "Write a program's clipboard request to the pasteboard, with a confirmation when needed.",
		select: { callbacks: ["write_clipboard_cb"] },
		call_thread: "registered once in yen_runtime_config_s",
		callback_thread:
			"main thread, while yen_app_tick handles the surface's clipboard message",
		thread_evidence: "source-inspected",
		cites: ["embedWriteClipboard", "engineSurfaceMailbox", "engineTickDrains"],
		crossing: "The contents are borrowed for the callback; copy them.",
		ordering: "None beyond mailbox order.",
		guides: ["guide-effects#Clipboard writes"],
	},
	{
		key: "callbacks.close-surface",
		area: "callbacks",
		does: "Close a pane the engine decided to close, saying whether its process is still alive.",
		select: { callbacks: ["close_surface_cb"] },
		call_thread: "registered once in yen_runtime_config_s",
		callback_thread: "main thread; the app turns it into a notification",
		thread_evidence: "source-inspected",
		cites: ["embedCloseSurface", "closeSurfaceNotification"],
		crossing: "The userdata is the SurfaceView, unretained.",
		ordering:
			"The surface is still valid during the callback; it is freed later, when its view goes away.",
		guides: [],
	},
	{
		key: "process.query",
		area: "process-state",
		does: "Read a pane's foreground process, tty name, whether its process exited and whether closing it needs a confirmation.",
		select: {
			functions: [
				"ghostty_surface_foreground_pid",
				"ghostty_surface_tty_name",
				"ghostty_surface_process_exited",
				"ghostty_surface_needs_confirm_quit",
			],
		},
		call_thread: MAIN,
		callback_thread: null,
		thread_evidence: "source-inspected",
		cites: [...MAIN_CITES, "embedTtyNameOwned"],
		crossing:
			"The tty name is a yen_string_s the caller frees with ghostty_string_free.",
		ordering:
			"Valid until the surface is freed; a persistent pane answers for its session client, not the shell.",
		guides: [],
	},
];

/** Why an item the app never calls is outside the adapter, by kind. */
export const EXCLUDED_REASON: Record<string, string> = {
	function:
		"No Swift call site in the app; recreating it would add an adapter operation the product does not use.",
	"action-tag":
		"No Swift case handles it; the app's action switch returns false for it, so the product has no behavior to keep.",
	"binding-action":
		"No Swift call site names it, so it is not an adapter operation; it stays reachable from a config keybind or the command palette, so the keybinding capability keeps it.",
	"cli-action":
		"An internal engine CLI action the bundled shell CLI and the app never run.",
};
