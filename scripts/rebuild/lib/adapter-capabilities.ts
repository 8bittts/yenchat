// One proposed implementation per host-owned capability of the Phase 1
// classification (`scripts/rebuild/lib/engine-classes.ts`), plus the six
// configuration facets the Phase 4 plan names and accessibility, which the
// plan names but the classification has no capability for
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment).
// Every row is a proposal: the Phase 4 exit decides.
//
// `recommended` is the implementation for the direct VT backend and
// `fallback` the extracted-host option the stop rule falls back to. An option
// whose upstream groups import the VT core is `extracted-host` by definition;
// tests/210 fails when such an option is marked `direct-vt`.

export type Source = "maintained-component" | "upstream-code" | "yen-owned";
export type Mode = "direct-vt" | "extracted-host";
export type CapKind = "capability" | "config-facet" | "plan-named";

export interface Option {
	name: string;
	source: Source;
	mode: Mode;
	/** Upstream directory groups (`adapter-upstream.ts`) the option reuses. */
	groups: string[];
	license: string;
	update_path: string;
	/** False when the option does not exist today. */
	available: boolean;
}

export interface Assignment {
	key: string;
	kind: CapKind;
	covers: string;
	options: Option[];
	recommended: string;
	fallback: string;
	reason: string;
	/** Groups measuring the upstream code the direct VT backend must replace. */
	comparator: string[];
	pane: string[];
	budgets: string[];
	/** Workload sentences quoted from the fourth Phase 4 checkbox. */
	comparison: string[];
	owner_role: string;
}

const MIT_UPSTREAM = "MIT (Ghostty; LICENSE keeps its notice)";
const BUMP =
	"Pinned engine commit, moved by the /update-yen vendor phase with a disposition per upstream change";
const YEN = "MIT (YEN)";
const YEN_UPDATE =
	"YEN maintains it; each libghostty-vt release is read against the guides at the start of a phase";
const APPLE = "Apple SDK license (system framework)";
const APPLE_UPDATE = "Ships with macOS; follows the SDK YEN builds against";

const extracted = (
	groups: string[],
	name = "Upstream engine code",
): Option => ({
	name,
	source: "upstream-code",
	mode: "extracted-host",
	groups,
	license: MIT_UPSTREAM,
	update_path: BUMP,
	available: true,
});
const owned = (name: string, groups: string[] = []): Option => ({
	name,
	source: "yen-owned",
	mode: "direct-vt",
	groups,
	license: YEN,
	update_path: YEN_UPDATE,
	available: true,
});
const apple = (name: string): Option => ({
	name,
	source: "maintained-component",
	mode: "direct-vt",
	groups: [],
	license: APPLE,
	update_path: APPLE_UPDATE,
	available: true,
});

const W = {
	cover:
		"Cover alternate screen, reflow, cursor and selection, search, links, colors, graphics, font fallback, ligatures, wide and combining characters, emoji, display scale and theme changes.",
	tui: "Exercise real shell and full-screen TUI input, mouse capture, bracketed paste, keyboard layouts, dead keys, IME marked text and VoiceOver.",
	replay:
		"Replay identical synthetic byte streams at varying chunk boundaries and compare screen, scrollback, outbound bytes and exit status.",
	frames:
		"Compare captured frames at a fixed font and scale, and fail when ligatures are disabled.",
	keys: "Compare the bytes that reach the PTY for a key matrix across layouts, dead keys and one IME commit, and fail when the option-as-alt setting is flipped.",
	sync: "Redraw a full-screen program under synchronized output, and fail when the render-hold callback is removed.",
	password:
		"Detect a password prompt in a local pane and a persistent pane, and fail when the session’s tty record is removed.",
};

const RUNTIME = [
	"BUD-launch-first-window",
	"BUD-memory-after-workload",
	"BUD-idle-cpu",
];
const MAINTAIN = ["BUD-lines-total", "BUD-bump-patch-interventions"];
const CONFIG_BUDGETS = ["BUD-launch-first-window", ...MAINTAIN];

function facet(
	key: string,
	covers: string,
	reason: string,
	comparison: string[] = [W.cover],
): Assignment {
	return {
		key: `configuration.${key}`,
		kind: "config-facet",
		covers,
		options: [owned("YEN-owned Swift config layer"), extracted(["config"])],
		recommended: "YEN-owned Swift config layer",
		fallback: "Upstream engine code",
		reason,
		comparator: [],
		pane: ["PAN-configuration"],
		budgets: CONFIG_BUDGETS,
		comparison,
		owner_role: "configuration owner",
	};
}

export const ASSIGNMENTS: Assignment[] = [
	{
		key: "renderer",
		kind: "capability",
		covers:
			"Drawing render state to a Metal surface: cells, cursor, selection, images, underlines, padding, display scale, occlusion and frame pacing.",
		options: [
			{
				name: "Upstream public rendering library",
				source: "maintained-component",
				mode: "direct-vt",
				groups: [],
				license: "unknown until released",
				update_path: "None: upstream has not released it",
				available: false,
			},
			owned("YEN-owned Metal renderer on render state"),
			extracted(["renderer"]),
		],
		recommended: "YEN-owned Metal renderer on render state",
		fallback: "Upstream engine code",
		reason:
			"No maintained renderer exists for the released render state, and upstream's Metal renderer imports the VT core and the font stack, so direct VT means a YEN renderer; the throwaway pane draws only with CoreGraphics, so it must first meet the frame and runtime budgets in a real pane.",
		comparator: ["renderer"],
		pane: [
			"PAN-draw-cells",
			"PAN-render-state",
			"PAN-dirty-tracking",
			"PAN-colors",
			"PAN-cursor",
			"PAN-images",
			"PAN-threading",
			"PAN-effect-render-hold",
		],
		budgets: [...RUNTIME, "BUD-scroll-throughput", ...MAINTAIN],
		comparison: [W.frames, W.sync, W.cover],
		owner_role: "renderer owner",
	},
	{
		key: "font",
		kind: "capability",
		covers:
			"Font discovery, fallback, shaping, ligatures, metrics, sizing, the glyph atlas and the Quick Look font.",
		options: [
			apple("CoreText for discovery, fallback and shaping"),
			owned("YEN-owned glyph atlas, metrics and fallback policy on CoreText"),
			extracted(["font", "pkg-macos"]),
		],
		recommended: "CoreText for discovery, fallback and shaping",
		fallback: "Upstream engine code",
		reason:
			"Upstream's macOS build already shapes with CoreText, so the maintained component is the same; the atlas, metrics, fallback order and font-size actions around it are still YEN code, which the throwaway pane only began.",
		comparator: ["font", "pkg-macos"],
		pane: ["PAN-font"],
		budgets: [...RUNTIME, ...MAINTAIN],
		comparison: [W.frames, W.cover],
		owner_role: "font owner",
	},
	{
		key: "pty-process",
		kind: "capability",
		covers:
			"Spawning the shell on a PTY, the IO thread, back-pressure, resize, signals, exit, process queries and the session daemon hand-off.",
		options: [
			apple("forkpty and posix_spawn from the macOS libc"),
			owned("YEN-owned IO thread and process model"),
			extracted(["termio", "pty", "os"]),
		],
		recommended: "YEN-owned IO thread and process model",
		fallback: "Upstream engine code",
		reason:
			"The released library has no PTY; the pane already spawns a shell through a forkpty shim, so the remaining work is the IO thread, back-pressure and the persistent-session paths, which upstream's termio implements against the VT core.",
		comparator: ["termio", "pty", "os"],
		pane: ["PAN-pty-spawn", "PAN-pty-io", "PAN-threading", "PAN-resize"],
		budgets: [
			"BUD-scroll-throughput",
			"BUD-key-latency-send-key",
			...RUNTIME,
			...MAINTAIN,
		],
		comparison: [W.replay, W.password, W.tui],
		owner_role: "process owner",
	},
	{
		key: "configuration",
		kind: "capability",
		covers:
			"The config file format, every key the engine and the app read, conditional themes and the color scheme switch.",
		options: [owned("YEN-owned Swift config layer"), extracted(["config"])],
		recommended: "YEN-owned Swift config layer",
		fallback: "Upstream engine code",
		reason:
			"No maintained component reads Ghostty's format, and upstream's config package imports the VT core; YEN's Settings already writes the file, so the parser, defaults and diagnostics become YEN code that must accept every 1.313 config.",
		comparator: ["config"],
		pane: ["PAN-configuration"],
		budgets: CONFIG_BUDGETS,
		comparison: [W.cover],
		owner_role: "configuration owner",
	},
	facet(
		"parsing",
		"Reading config files, CLI arguments and included files, with the same syntax and precedence as 1.313.",
		"The parser must accept every config 1.313 accepts; the upgrade corpus is its fixture.",
	),
	facet(
		"defaults",
		"The default value of every key, including the generated defaults the engine computes.",
		"Defaults come from upstream's key table today; a YEN table must list each key with its default and a test against the baseline capture.",
	),
	facet(
		"aliases",
		"Renamed and deprecated keys that still load.",
		"Upstream keeps compatibility aliases in the config package; a YEN parser needs the same list for every alias a 1.313 config can hold.",
	),
	facet(
		"keybindings",
		"The keybind syntax in the config file: triggers, chords, key tables, prefixes and unbind.",
		"The trigger syntax is parsed by upstream's binding module, which imports config and the VT core; YEN's own key table already parses its subset.",
		[W.keys, W.cover],
	),
	facet(
		"reload",
		"Reloading the config at runtime and applying it to every pane, including conditional themes.",
		"Reload ordering today is the engine's (every surface first, then CONFIG_CHANGE); a YEN layer must keep that order with multiple panes.",
	),
	facet(
		"errors",
		"Diagnostics for unknown keys, bad values and unreadable files, and how the app shows them.",
		"Diagnostics come from the engine today; a YEN parser must produce the same messages or a recorded replacement for each.",
	),
	{
		key: "keybinding",
		kind: "capability",
		covers:
			"Binding tables, triggers, chords, key tables, global keybinds, menu shortcuts and dispatching every binding action a config can name.",
		options: [
			owned("YEN-owned binding layer extending KeybindRegistry"),
			extracted(["input"]),
		],
		recommended: "YEN-owned binding layer extending KeybindRegistry",
		fallback: "Upstream engine code",
		reason:
			"No released header declares a binding table, and upstream's binding module imports the VT core; YEN already owns a key table for its own actions, and every engine binding action a config can name, used in Swift or not, must still dispatch.",
		comparator: ["input"],
		pane: ["PAN-keybindings"],
		budgets: ["BUD-key-latency-send-key", ...MAINTAIN],
		comparison: [W.keys, W.tui],
		owner_role: "input owner",
	},
	{
		key: "input",
		kind: "capability",
		covers:
			"Routing AppKit key, text, IME, mouse and focus events to the library encoders and the PTY, option-as-alt, read-only mode and the IME position.",
		options: [
			apple("AppKit NSTextInputClient and NSEvent"),
			owned("YEN-owned input routing on the released encoders"),
			extracted(["core"]),
		],
		recommended: "YEN-owned input routing on the released encoders",
		fallback: "Upstream engine code",
		reason:
			"The released key, mouse, focus and paste encoders replace the encoding; the routing that upstream does in its core surface (which imports the VT core) moves into the adapter beside the existing Swift input code.",
		comparator: ["core"],
		pane: [
			"PAN-key-events",
			"PAN-key-encode",
			"PAN-mouse-encode",
			"PAN-focus-encode",
			"PAN-paste",
			"PAN-selection-gesture",
		],
		budgets: ["BUD-key-latency-send-key", ...MAINTAIN],
		comparison: [W.keys, W.tui],
		owner_role: "input owner",
	},
	{
		key: "app-lifecycle",
		kind: "capability",
		covers:
			"The app object, the event loop and wakeups, quit confirmation, update checks and the build info the app shows.",
		options: [
			owned("YEN-owned app object and main-actor event loop"),
			extracted(["apprt-embedded"]),
		],
		recommended: "YEN-owned app object and main-actor event loop",
		fallback: "Upstream engine code",
		reason:
			"The release creates no threads and has no app object; the mailbox and tick the embedder API provides become a YEN loop that keeps the thread contract in rebuild/adapter/contract.json.",
		comparator: ["apprt-embedded"],
		pane: ["PAN-threading", "PAN-build-info", "PAN-effect-program-status"],
		budgets: [...RUNTIME, ...MAINTAIN],
		comparison: [W.replay, W.tui],
		owner_role: "adapter owner",
	},
	{
		key: "windowing",
		kind: "capability",
		covers:
			"Windows, tabs, splits, Quick Terminal, fullscreen, the command palette, title prompts, the search bar, undo and redo.",
		options: [
			owned("The existing Swift window, tab and split code"),
			{
				name: "Upstream macOS app",
				source: "upstream-code",
				mode: "direct-vt",
				groups: ["macos-app"],
				license: MIT_UPSTREAM,
				update_path:
					"Inherited Swift files pinned by upstream hash in the tracked host (Phase 3)",
				available: true,
			},
		],
		recommended: "The existing Swift window, tab and split code",
		fallback: "The existing Swift window, tab and split code",
		reason:
			"The Swift code already owns windows, tabs and splits in both backends; only the split, tab and window actions the engine dispatches today move into the adapter.",
		comparator: [],
		pane: ["PAN-window"],
		budgets: ["BUD-launch-first-window", ...MAINTAIN],
		comparison: [W.cover],
		owner_role: "app owner",
	},
	{
		key: "clipboard",
		kind: "capability",
		covers:
			"Copy, paste, paste from selection, copy-on-select and the pasteboard side of OSC 52 reads and writes.",
		options: [
			apple("NSPasteboard with the released formatter and paste encoder"),
			owned("The existing Swift clipboard and confirmation code"),
		],
		recommended: "NSPasteboard with the released formatter and paste encoder",
		fallback: "The existing Swift clipboard and confirmation code",
		reason:
			"The library formats selections and frames pastes; the pasteboard and the confirmation dialogs are already Swift.",
		comparator: [],
		pane: [
			"PAN-copy-text",
			"PAN-paste",
			"PAN-effect-clipboard-read",
			"PAN-effect-clipboard-write",
		],
		budgets: MAINTAIN,
		comparison: [W.tui],
		owner_role: "app owner",
	},
	{
		key: "macos-integration",
		kind: "capability",
		covers:
			"Secure input, URL opening and link hover, pointer shape and visibility, Quick Look, force touch and writing the screen to a file.",
		options: [
			apple("AppKit and Quick Look"),
			owned("The existing Swift integration code"),
		],
		recommended: "AppKit and Quick Look",
		fallback: "The existing Swift integration code",
		reason:
			"Each item is AppKit work the Swift code already does; plain-text link detection, which the engine does today, has no released replacement and becomes YEN code.",
		comparator: [],
		pane: [],
		budgets: MAINTAIN,
		comparison: [W.cover],
		owner_role: "app owner",
	},
	{
		key: "inspector",
		kind: "capability",
		covers: "The terminal inspector window and its Metal drawing.",
		options: [
			owned("A YEN-owned SwiftUI inspector on the released introspection API"),
			extracted(["inspector", "pkg-dcimgui"]),
		],
		recommended:
			"A YEN-owned SwiftUI inspector on the released introspection API",
		fallback: "Upstream engine code",
		reason:
			"The engine inspector is a Dear ImGui surface the release does not ship and it imports the VT core; a smaller SwiftUI inspector, or a recorded opt-out in the feature baseline, is the direct VT choice.",
		comparator: ["inspector", "pkg-dcimgui"],
		pane: [],
		budgets: MAINTAIN,
		comparison: [W.cover],
		owner_role: "app owner",
	},
	{
		key: "cli",
		kind: "capability",
		covers:
			"The engine +actions the app binary runs: list fonts, themes, keybinds, colors and actions, show and validate config, new window and tab, ssh helpers and the version.",
		options: [owned("YEN-owned Swift +action dispatcher"), extracted(["cli"])],
		recommended: "YEN-owned Swift +action dispatcher",
		fallback: "Upstream engine code",
		reason:
			"The release is a library with no executable; each +action reads the config, font or binding layer, so each one follows the owner of the layer it lists.",
		comparator: ["cli"],
		pane: [],
		budgets: MAINTAIN,
		comparison: [W.cover],
		owner_role: "configuration owner",
	},
	{
		key: "accessibility",
		kind: "plan-named",
		covers:
			"VoiceOver access to the screen text, the cursor and the selection.",
		options: [
			apple(
				"AppKit NSAccessibility with the released formatter and grid references",
			),
			extracted(["a11y"]),
		],
		recommended:
			"AppKit NSAccessibility with the released formatter and grid references",
		fallback: "Upstream engine code",
		reason:
			"The plan asks for VoiceOver and for evaluating accessibility reuse, but the Phase 1 classification has no accessibility capability; upstream's text extraction imports the VT core, and the release provides formatted text and grid references.",
		comparator: ["a11y"],
		pane: [],
		budgets: MAINTAIN,
		comparison: [W.tui],
		owner_role: "app owner",
	},
];
