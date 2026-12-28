/** Work that is left before a direct pane does what the engine does. `partly` allows code that already reads the name. */
export interface Open {
	owner: string;
	need: string;
	names: string[];
	partly?: true;
}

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
		names: ["shell-integration-features"],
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
];

export const OPEN_ACTIONS: Open[] = [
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
];
