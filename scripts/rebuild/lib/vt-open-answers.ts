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
		owner: "b-sessions",
		need: "Take the value into the shell preparation of a pane.",
		names: ["shell-integration", "shell-integration-features"],
	},
	{
		owner: "a-keys",
		need: "Apply the `output` part; `keystroke` only needs the value.",
		names: ["scroll-to-bottom"],
		partly: true,
	},
	{
		owner: "a-keys",
		need: "No pane code does this yet.",
		names: ["clipboard-codepoint-map", "vt-kam-allowed"],
	},
	{
		owner: "a-config",
		need: "Pass the found faces from the file to the pane.",
		names: [...faces("font-family"), ...faces("font-style")],
		partly: true,
	},
	{
		owner: "a-config",
		need: "Pass the value from the file to the font of the pane, which can draw it.",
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
		],
	},
	{
		owner: "b-drafts",
		need: "Merge b-effects-c020, then paint with the typed value.",
		names: [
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
		need: "Write the color of each reply in the configured form, in YEN.",
		names: ["osc-color-report-format"],
	},
	{
		owner: "a-process",
		need: "Check what the library does by itself; bring proof if nothing can apply the value.",
		names: ["scrollback-compression"],
	},
];

export const OPEN_ACTIONS: Open[] = [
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
		owner: "b-zmx",
		need: "Build the inspector of a direct pane: DirectEvents refuses it.",
		names: ["inspector"],
		partly: true,
	},
	{
		owner: "a-process",
		need: "End the app on the named thread, as the engine does; the pane refuses.",
		names: ["crash"],
	},
];
