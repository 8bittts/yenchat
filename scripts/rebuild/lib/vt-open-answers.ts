/** Work that is left before a direct pane does what the engine does. `partly` allows code that already reads the name. */
export interface Open {
	owner: string;
	need: string;
	names: string[];
	partly?: true;
}

const faces = (key: string) =>
	["", "-bold", "-italic", "-bold-italic"].map((face) => key + face);

/** Settings that YEN leaves out by choice. `_docs/04-security.md` records each one. */
export const OPTED_OUT = [
	...["auto-update-channel", "macos-icon", "macos-custom-icon"],
	...["macos-icon-frame", "macos-icon-ghost-color", "macos-icon-screen-color"],
];

/** Engine code reads or offers these on every system, but they do nothing in the Mac app. */
export const NOT_ON_MACOS: Record<string, string> = {
	"freetype-load-flags": "Only the FreeType font backend uses it.",
	cursor_key: "No text names it, so no binding can hold it.",
	set_window_title: "The Mac app has no case for it.",
	show_gtk_inspector: "The Mac app has no case for it.",
	show_on_screen_keyboard: "The Mac app has no case for it.",
	toggle_tab_overview: "The Mac app has no case for it.",
	toggle_window_decorations: "The Mac app has no case for it.",
};

export const OPEN_KEYS: Open[] = [
	{
		owner: "b-values",
		need: "Merge part 2 (b-values-aa34), which applies it to a live pane.",
		names: [
			...["background", "foreground", "palette", "palette-generate"],
			...["palette-harmonious", "cursor-color", "cursor-text", "font-size"],
			...["selection-foreground", "selection-background", "cursor-style"],
			...["cursor-style-blink", "keybind", "key-remap", "title"],
			...["window-padding-x", "window-padding-y", "window-padding-balance"],
			...["wait-after-command", "scrollback-limit-bytes"],
			...["scrollback-limit-lines", "image-storage-limit"],
			"macos-option-as-alt",
		],
	},
	{
		owner: "b-values",
		need: "Merge part 2: no pane is built from a file's settings yet.",
		names: ["font-feature", ...faces("font-variation")],
		partly: true,
	},
	{
		owner: "b-values",
		need: "Fill HostSettings.Resolved.input from the typed value; the pane already has the behavior.",
		names: [
			...["selection-clear-on-typing", "selection-clear-on-copy"],
			...["selection-word-chars", "clipboard-trim-trailing-spaces"],
			...["copy-on-select", "click-repeat-interval", "mouse-reporting"],
			...["mouse-shift-capture", "mouse-scroll-multiplier"],
			...["mouse-hide-while-typing", "cursor-click-to-move"],
			...["right-click-action", "middle-click-action"],
			...["link", "link-url", "link-osc8", "link-previews"],
		],
	},
	{
		owner: "b-values",
		need: "Read it in HostSettings or HostLaunch; the pane already has the field.",
		names: [
			...["desktop-notifications", "vt-window-resize-allowed"],
			...["enquiry-response", "command", "initial-command", "env"],
			...["working-directory", "input", "term"],
		],
	},
	{
		owner: "b-sessions",
		need: "Take the value into the shell preparation of a pane.",
		names: ["shell-integration", "shell-integration-features"],
	},
	{
		owner: "a-keys",
		need: "Apply the `output` part; `keystroke` only needs the value.",
		names: ["scroll-to-bottom"],
	},
	{
		owner: "a-keys",
		need: "No pane code does this yet.",
		names: ["clipboard-codepoint-map", "vt-kam-allowed"],
	},
	{
		owner: "a-text",
		need: "Find the font by its name or style.",
		names: [...faces("font-family"), ...faces("font-style")],
		partly: true,
	},
	{
		owner: "a-text",
		need: "No pane code does this yet.",
		names: [
			...["font-synthetic-style", "font-codepoint-map", "font-thicken"],
			...["font-thicken-strength", "font-shaping-break"],
			...["adjust-cell-width", "adjust-cell-height", "adjust-font-baseline"],
			...["adjust-underline-position", "adjust-underline-thickness"],
			...["adjust-strikethrough-position", "adjust-strikethrough-thickness"],
			...["adjust-overline-position", "adjust-overline-thickness"],
			...["adjust-cursor-thickness", "adjust-cursor-height"],
			...["adjust-box-thickness", "adjust-icon-height"],
		],
	},
	{
		owner: "a-render",
		need: "Paint with the typed value.",
		names: [
			...["cursor-opacity", "faint-opacity", "bold-color", "alpha-blending"],
			...["minimum-contrast", "background-opacity-cells"],
			...["window-padding-color", "window-colorspace"],
			...["window-vsync", "search-foreground", "search-background"],
			...["search-selected-foreground", "search-selected-background"],
			...["background-image", "background-image-opacity"],
			...["background-image-position", "background-image-fit"],
			...["background-image-repeat", "custom-shader"],
			"custom-shader-animation",
		],
	},
	{
		owner: "a-render",
		need: "Paint with the typed value; only the blur reads it.",
		names: ["background-opacity"],
		partly: true,
	},
	{
		owner: "b-surface",
		need: "Call WindowBlur.set where EngineBoundary asks the engine for the blur.",
		names: ["background-blur"],
		partly: true,
	},
	{
		owner: "a-process",
		need: "Pass the value to the library, which has an option for it.",
		names: [
			...["title-report", "vt-xt-checksum-report"],
			...["vt-xt-checksum-extension", "grapheme-width-method"],
			"clipboard-write-limit-bytes",
		],
	},
	{
		owner: "a-process",
		need: "The library has no option for it: do it in YEN, or record a gap.",
		names: ["osc-color-report-format", "scrollback-compression"],
	},
	{
		owner: "b-surface",
		need: "Use the typed value where a pane or its window asks.",
		names: [
			...["clipboard-read", "clipboard-write", "clipboard-paste-protection"],
			...["clipboard-paste-bracketed-safe", "confirm-close-surface"],
			...["window-width", "window-height"],
		],
	},
];

export const OPEN_ACTIONS: Open[] = [
	{
		owner: "a-keys",
		need: "Merge a-keys-4ea6, which copies the link under the pointer.",
		names: ["copy_url_to_clipboard"],
	},
	{
		owner: "a-render",
		need: "Call the pane's search from HostPane+Actions.",
		names: ["search", "navigate_search"],
	},
	{
		owner: "a-render",
		need: "Answer what the end of the search answers, not always false.",
		names: ["end_search"],
		partly: true,
	},
	{
		owner: "b-surface",
		need: "Decide what the inspector of a direct pane is: DirectEvents refuses it.",
		names: ["inspector"],
		partly: true,
	},
	{
		owner: "lead",
		need: "Keep or drop: the engine ends the app on purpose, and the pane refuses.",
		names: ["crash"],
	},
];
