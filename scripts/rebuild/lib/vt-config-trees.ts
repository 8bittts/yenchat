import { type Case, damage, names, random } from "./vt-config-cases";
import { configFields, type Field } from "./vt-config-keys";

const TRIGGERS = [
	...["ctrl+a", "a", "super+t", "shift+cmd+Z", "ctrl+a>b", "ctrl+a>b>c"],
	...["f1", "KeyA", "physical:one", "ctrl++", "ctrl+=", "catch_all"],
	...["ctrl+catch_all", "\xc3\xa9", "opt+left", "shift", "a+b", "ctrl+ctrl+a"],
	...["super+shift+v", "super+c", "\xff", "ctrl+", "digit_1", ">a", "x>"],
];

const ACTIONS = [
	...["new_tab", "quit", "ignore", "unbind", "unbind", "text:\\x41b"],
	...["text:\xff", "text:a=b", "csi:0m", "copy_to_clipboard", "nope", ""],
	...["copy_to_clipboard:html", "new_split", "new_split:right", "goto_tab:3"],
	...["goto_tab:1_0", "goto_tab:x", "increase_font_size:1.50", "close_tab"],
	...["resize_split:up,10", "resize_split:up", "write_screen_file:copy"],
	...["write_screen_file:open,html", "scroll_page_lines:-3", "new_tab:"],
	...["activate_key_table:t", "open_config", "move_tab:+2", "quit:x"],
];

const SIDES = ["", "", "left_", "right_"];
const MODIFIERS = ["ctrl", "alt", "super", "shift", "cmd", "opt", "x", "fn"];
const FLAGS = ["", "", "", "global:", "all:", "performable:", "unconsumed:"];
const TABLES = ["", "", "", "t/", "t/", "\xff/", "a+/"];

const FILES = [
	"a.yen",
	"sub/b.yen",
	"sub/deep/c.yen",
	"d e.yen",
	"\xc3\xa9.yen",
];
const PATHS = [
	...["pic.png", "sub/x", "../x", "./sub/../x", "~/x", "/abs/x", "a.yen"],
	...['"q x"', "sub", "\xff", "sub/b.yen", "\xc3\xa9.yen", "~", ".", "a//b/"],
];
const THEME_NAMES = [
	"one",
	"two",
	"\xff",
	"sub",
	"gone",
	"both",
	"a/b",
	"$HOME/x",
];

type Next = (limit: number) => number;
type Pick = <T>(items: readonly T[]) => T;

function binding(pick: Pick, next: Next) {
	if (!next(12)) return pick(["", "clear", "t/", "x", "="]);
	if (!next(4)) return `${pick(["", "", "", "t/"])}chain=${pick(ACTIONS)}`;
	return `${pick(TABLES)}${pick(FLAGS)}${pick(TRIGGERS)}=${pick(ACTIONS)}`;
}

const modifier = (pick: Pick) => `${pick(SIDES)}${pick(MODIFIERS)}`;

/** The engine stops on a single path with no name while the setting is empty. */
function path(key: string, pick: Pick, next: Next) {
	const name = pick(PATHS);
	const value = `${pick(["", "", "?"])}${name}`;
	if (/^(background-image|bell-audio-path)$/.test(key))
		return next(5) ? value : "";
	return next(6) ? value : pick(["", "?", '""']);
}

const PATH_KEYS = [
	...["background-image", "bell-audio-path", "custom-shader"],
	"gtk-custom-css",
];

function theme(pick: Pick, next: Next) {
	if (next(3)) return pick(THEME_NAMES);
	return pick([
		`light:${pick(THEME_NAMES)},dark:${pick(THEME_NAMES)}`,
		`dark:"${pick(THEME_NAMES)}", light : ${pick(THEME_NAMES)}`,
		...["", "light:one", "a,b", 'light:"\\x6fne",dark:"t\\u{77}o"'],
	]);
}

function include(pick: Pick, next: Next) {
	if (!next(6)) return pick(["", "?", '""']);
	const name = pick([...FILES, "../a.yen", "gone.yen", "./a.yen", "sub"]);
	const form = pick([name, name, `"${name}"`, `?"${name}"`]);
	return pick(["", "", "?"]) + (form.startsWith("?") ? form.slice(1) : form);
}

/** One setting of the ordinary kind, sometimes damaged. */
function setting(field: Field, pick: Pick, next: Next) {
	const { valid, invalid } = names(field);
	let value = next(8) ? (pick([...valid, ...valid, ...invalid]) ?? "") : "";
	if (!next(6)) value = damage(value, next) ?? "";
	return `${field.key} = ${value.replaceAll("cursor_key", "")}`;
}

function remap(pick: Pick) {
	const pair = `${modifier(pick)}=${modifier(pick)}`;
	return pick([pair, pair, pair, "", "x"]);
}

// A chain that comes before every binding makes the engine loop forever. A theme with a byte-order mark loses a line.
const START = "keybind = f24=ignore";

function content(
	fields: Field[],
	pick: Pick,
	next: Next,
	inTheme: boolean,
	chained: boolean,
) {
	const start = chained ? `keybind = chain=${pick(ACTIONS)}` : START;
	const lines = Array.from({ length: next(9) }, () => {
		const kind = next(20);
		if (kind < 5) return `keybind = ${binding(pick, next)}`;
		if (kind === 5) return `key-remap = ${remap(pick)}`;
		if (kind < 9) {
			const key = pick(PATH_KEYS);
			return `${key} = ${path(key, pick, next)}`;
		}
		if (kind < 12) return `config-file = ${include(pick, next)}`;
		if (kind === 12) return `theme = ${theme(pick, next)}`;
		return kind === 13
			? "title = \xe9t\xe9"
			: setting(pick(fields), pick, next);
	});
	if (inTheme && next(3)) lines.push("background-image = theme.png");
	const end = pick(["\n", "\n", "\r\n"]);
	const mark = pick(["", "", "", "\xef\xbb\xbf"]);
	const text = [start, ...(mark ? [start] : []), ...lines].join(end);
	return `${mark}${text}${next(3) ? end : ""}`;
}

/**
 * Folders of default files, includes and themes, from one seed each.
 * `chained` files are for the new reader alone: the engine does not end on many of them.
 */
export function treeCases(count: number, first = 1, chained = false): Case[] {
	const special = /^(theme|config-file|keybind|key-remap)$/;
	const fields = configFields().filter(
		({ key }) => !special.test(key) && !PATH_KEYS.includes(key),
	);
	return Array.from({ length: count }, (_, i) => {
		const next = random(first + i);
		const pick: Pick = (items) => items[next(items.length)] as never;
		const file = (inTheme = false) =>
			content(fields, pick, next, inTheme, chained);
		const files = (chance: number, paths: string[], inTheme = false) =>
			Object.fromEntries(
				paths
					.filter(() => next(10) < chance)
					.map((path) => [path, next(12) ? file(inTheme) : ""]),
			);
		return {
			in: next(5) ? file() : "",
			files: {
				...files(7, [...FILES]),
				...files(3, ["config"]),
				...files(8, ["themes/one", "themes/two"], true),
				...files(7, ["../resources/themes/both"], true),
				"themes/sub/x": "",
			},
			support: files(6, ["config", "config.yen", ...FILES.slice(0, 2)]),
		};
	});
}
