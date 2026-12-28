import { configFields, type Field } from "./vt-config-keys";

/** One configuration. Text is Latin-1, so each character is one byte. `$HOME` is the private home. */
export interface Case {
	in: string;
	/** Files beside the main one. */
	files?: Record<string, string>;
	/** The app started the engine, so the account and not SHELL names the shell. */
	app?: true;
	/** Files of Application Support. With these the engine finds its default files itself, under a home of its own. */
	support?: Record<string, string>;
}

const utf8 = (text: string) => Buffer.from(text, "utf8").toString("latin1");

const NUMBERS: Record<string, string[]> = {
	bool: ["true", "false", "1", "0", "t", "F"],
	u8: ["0", "255", "0x1F", "1_0", "+7"],
	u32: ["1", "4294967295", "0b101", "0o17", "-0"],
	u64: ["1", "18446744073709551615", "0xFF"],
	i16: ["-1", "32767", "-0x10"],
	f32: ["0.5", "1e2", "-3", "0x1p3", "nan", "inf", "1_0.5", ".25"],
	f64: ["0.5", "1e2", "-3", "0x1p3", "nan", "inf", "0.05", "1e-7"],
};

/** Valid values that reach each branch of a parser. */
const VALID: Record<string, string[]> = {
	...NUMBERS,
	"[]const u8": ["one", '"two words"', utf8("héllo"), "\xff\xfe", "a=b"],
	"[:0]const u8": ["one", '"two words"', utf8("héllo"), "\xff\xfe"],
	Color: ["#102030", "abc", "red", "medium spring green"],
	TerminalColor: ["#102030", "cell-foreground", "cell-background", "red"],
	BoldColor: ["bright", "#102030", "red"],
	ColorList: ["#102030", "red, blue,#fff", ",red,"],
	MetricModifier: ["10%", "-20%", "-100%", "-150%", "3", "-4", "0.5%", "+2"],
	Path: ["pic.png", "?gone.png", "/abs/x", "~/x", '"quoted name"', "../up/./x"],
	RepeatablePath: ["one", "?two", "/abs/three", "~/four", '?"five"'],
	Command: [
		"ls -l",
		"direct:ls  -l",
		"shell: ls -l ",
		"direct: ls",
		"other:x",
		"\xff",
	],
	WorkingDirectory: ["home", "inherit", "/tmp", "~/x", '" /a "', "\xff"],
	Duration: [
		"1h30m",
		"5ms",
		"0",
		"2 s",
		"1y 2w 3d",
		"7us",
		utf8("9µs"),
		"11ns",
	],
	WindowPadding: ["4", "2,6", " 3 , 5 "],
	MouseScrollMultiplier: [
		"2",
		"precision:3",
		"discrete:4,precision:0.5",
		"99999",
		"discrete:0",
	],
	QuickTerminalSize: ["50%", "300px", "20%,400px", "0%,0px"],
	BackgroundBlur: ["true", "false", "macos-glass-regular", "7", "0x10"],
	WindowDecoration: ["auto", "none", "server", "true", "false"],
	SelectionWordChars: ["abc", "\\t\\x41", utf8("é\\u{1F600}"), "\\\\"],
	RepeatableStringMap: ["A=1", "B= two ", "A=3", "C=x=y", "B="],
	RepeatableReadableIO: ["hello\\n", "raw:a\\x41", "path:/tmp/in", "other:x"],
	RepeatableCodepointMap: [
		"U+41=Menlo",
		"U+100-U+200=Courier New",
		"U+1,U+2-U+3=X",
	],
	RepeatableClipboardCodepointMap: ["U+41=U+42", "U+100-U+200=text", "U+5="],
	RepeatableCommand: [
		"title:One,action:new_tab",
		'title:"a, b",description:"c\\"d",action:text:hi',
		"title:R,action:goto_tab:0x10",
		'title:W,action:"write_screen_file:action:copy,emit:html"',
		'title:S,action:"resize_split:0:up,1:10"',
		"title:F,action:increase_font_size:1.5",
		"title:F,action:scroll_page_fractional:-1e-3",
		"title:N,action:new_split:left",
		"clear",
	],
	RepeatableLink: [""],
	RepeatableString: ["Menlo", "Courier New", "Monaco"],
	"font-feature": ["calt", "-liga", "ss01=2, kern"],
	RepeatableFontVariation: ["wght=200", "slnt = -5.5", "wght=1e2"],
	FontStyle: ["Heavy", "default", "false"],
	Palette: ["0=#102030", "0x1F=red", "255=abc"],
	Keybinds: ["ctrl+q=quit"],
	KeyRemapSet: ["ctrl=super", "left_alt=right_alt"],
	Theme: [],
	"Limit(": ["100", "0", "unlimited", "0x10", "18446744073709551615"],
};

const INVALID: Record<string, string[]> = {
	bool: ["yes", "TRUE"],
	int: ["x", "-1", "1_", "0x", "99999999999999999999", "1.5"],
	float: ["x", "1__0", "0x", "1e"],
	color: ["#12", "nocolor", "#gggggg"],
	names: ["nope", "NONE"],
	Path: ["?", '""', '?""'],
	RepeatablePath: ["?", '""'],
	Command: ["direct:", "shell:", '" "'],
	WorkingDirectory: ['"  "'],
	Duration: ["5", "x", "1h x", "1.5s", "99999999999999999999s"],
	WindowPadding: ["a", "1,", "1,2,3", "-1", "0x4"],
	MouseScrollMultiplier: ["x", "precision:x", "other:1", 'precision:"1'],
	QuickTerminalSize: ["5", "x%", "-1%", "5%,3", "5%,3%,4%", ",5%", "4.5px"],
	BackgroundBlur: ["x", "256", "-1"],
	MetricModifier: ["x", "x%", "1.5", "0x10"],
	SelectionWordChars: ["\\q", "\xff", "\\u{}", "a\\"],
	RepeatableStringMap: ["A", '" "'],
	RepeatableReadableIO: ["\\q", "\\u{d800}"],
	RepeatableCodepointMap: ["x", "U+=a", "U+5-U+1=x", "U+1,=x", "U+1=\xff"],
	RepeatableClipboardCodepointMap: ["x", "U+41=U+zz", "U+41,U+x=b"],
	RepeatableCommand: [
		"title:x",
		"action:new_tab",
		"x",
		"title:x,action:nope",
		"title:x,action:goto_tab",
		"title:x,action:resize_split:up",
		"title:x,other:1,action:new_tab",
		'title:"x,action:new_tab',
		"title:\\q,action:new_tab",
	],
	RepeatableLink: ["x"],
	RepeatableFontVariation: ["a", "wgh=1", "wght=x"],
	Palette: ["x", "256=red", "1=nocolor"],
	Keybinds: ["x", "ctrl+q=nope"],
	KeyRemapSet: ["x", "a=b"],
	Theme: ["light:a", "light:a,dark:b,other:c", "a,b"],
};

const KINDS: [pattern: RegExp, kind: string][] = [
	[/^[ui]\d+$|^Limit\(/, "int"],
	[/^f\d+$/, "float"],
	[/Color$|^ColorList$/, "color"],
];

export function names(field: Field) {
	const limit = field.zig.startsWith("Limit(") ? "Limit(" : field.zig;
	const valid = VALID[field.key] ?? VALID[limit] ?? [...field.names];
	if (field.flags) {
		const [first = "", last = ""] = [field.names[0], field.names.at(-1)];
		valid.push(`no-${first}, ${last}`, `${first},no-${last}`, "true", "false");
	}
	const kind = KINDS.find(([pattern]) => pattern.test(field.zig))?.[1];
	const text = /^\[/.test(field.zig) || field.zig === "FontStyle";
	const invalid =
		INVALID[field.zig] ??
		INVALID[kind ?? ""] ??
		(text || /^Repeatable/.test(field.zig) ? [] : INVALID.names);
	return { valid, invalid: invalid ?? [] };
}

/** Lines the engine cannot survive, so no answer exists to compare. */
export const CRASHES = [
	"background-image",
	"bell-audio-path",
	"background-image = ?",
	"bell-audio-path = ?",
	'command-palette-entry = title:x,action:"cursor_key:normal:a,application:b"',
];

// These sequences meet a value of the setting first, because the engine asserts one.
const SAFE_PATH = /^(background-image|bell-audio-path)$/;

/** For each key: every valid value, none, empty, every invalid value and repeats around them. */
function sequences(field: Field): string[][] {
	const { valid, invalid } = names(field);
	const { key } = field;
	const [one = "", two = one] = valid;
	const set = (value: string) => `${key} = ${value}`;
	const result = [
		[SAFE_PATH.test(key) ? set("") : key],
		[set("")],
		[set(one), set("")],
		[set(one), set(two), key],
		[set(one), set(""), set(two)],
		valid.map(set),
		...valid.map((value) => [set(value)]),
		...invalid.map((value) => [set(one), set(value)]),
		...invalid
			.filter(() => !SAFE_PATH.test(key))
			.map((value) => [set(value), set(value)]),
	];
	return SAFE_PATH.test(key)
		? result.map((lines) => lines.filter((line) => line !== key))
		: result;
}

/** One file holds one sequence of every key, so a few runs of the engine answer all of them. */
function rounds(): Case[] {
	const skipped = /^(theme|config-file)$/;
	const all = configFields()
		.filter((field) => !skipped.test(field.key))
		.map(sequences);
	const count = Math.max(...all.map((lines) => lines.length));
	return Array.from({ length: count }, (_, i) => ({
		in: all.flatMap((lines) => lines[i] ?? []).join("\n"),
	}));
}

const file = (...lines: string[]): Case => ({ in: lines.join("\n") });

const FORMER = [
	["background-blur-radius", "20", "x", ""],
	["adw-toolbar-style", "flat", "x", ""],
	["scrollback-limit", "5", "x", ""],
	["gtk-tabs-location", "hidden", "top", "x"],
	["gtk-single-instance", "desktop", "x"],
	["macos-dock-drop-behavior", "window", "x"],
	["copy-on-select", "true", "false", "x"],
	["bold-is-bright", "true", "false", "x", ""],
	["cursor-invert-fg-bg", "true", "false", "x", ""],
	["selection-invert-fg-bg", "true", "false", "x", ""],
].flatMap(([key = "", ...values]) => [
	file(key),
	...values.map((value) => file(`${key} = ${value}`)),
]);

const FINAL = [
	file("term ="),
	file("click-repeat-interval = 0"),
	...["0", "-1", "nan", "2", "0.05"].map((value) =>
		file(
			`unfocused-split-opacity = ${value}`,
			`minimum-contrast = ${value}`,
			`faint-opacity = ${value}`,
			`mouse-scroll-multiplier = ${value}`,
			`background-opacity = ${value}`,
		),
	),
	file("minimum-contrast = 90", "mouse-scroll-multiplier = 1e9"),
	file(
		'mouse-scroll-multiplier = a"b:"c\\"',
		'command-palette-entry = a"b:"c\\"',
	),
	file("window-width = 1", "window-height = 1"),
	file("window-width = 100", "window-height = 50"),
	file("link-url = false"),
	file("font-family = Menlo", "font-family-bold = Monaco"),
	file("working-directory = ~/x", "working-directory ="),
	file("= x", "nope = 1", "nope", "_arena = 1", "\xff = 1"),
	file("# note", "", "  title  =  spaced  ", "\ttitle=tab\t"),
];

const THEMED =
	"background = #101010\nforeground = #e0e0e0\npalette = 1=#ff0000\n";
const themes = (light: string, dark: string) =>
	`theme = light:$HOME/.themes/${light},dark:$HOME/.themes/${dark}`;

/** Files that the engine finds under the private home. */
export const THEMES: Record<string, string> = {
	one: THEMED,
	two: "background = #202020\ncursor-color = red\nnope = 1\nwindow-width = x\n",
	nested: "theme = a,b\nconfig-file\nconfig-file = a.yen\ntheme = one\n",
	paths:
		"background-image = theme.png\ncustom-shader = theme.glsl\nfont-size = 20\n",
};

const FILES: Case[] = [
	{ in: "config-file = child.yen", files: { "child.yen": "title = child\n" } },
	{
		in: "title = root\nconfig-file = a/child.yen\nbackground-image = root.png",
		files: {
			"a/child.yen":
				"background-image = pic.png\ncustom-shader = s.glsl\nnope = 1",
			"a/pic.png": "x",
		},
	},
	{
		in: "custom-shader = one.glsl\nconfig-file = a/child.yen",
		files: { "a/child.yen": "custom-shader =\ncustom-shader = two.glsl" },
	},
	{ in: "config-file = ?gone.yen\ntitle = root" },
	file("theme = $HOME/.themes/one"),
	file("theme = $HOME/.themes/two"),
	file("theme = $HOME/.themes/two", "nope = 2", "window-height = x"),
	file(
		"theme = $HOME/.themes/one",
		"background = red",
		"title = mine",
		"x = 1",
	),
	file("theme = $HOME/.themes/paths", "font-size = 9"),
	file(themes("one", "two")),
	file(themes("one", "one")),
	file(themes("one", "two"), "window-theme = dark"),
	file(themes("one", "two"), "window-theme = auto"),
	file(themes("one", "gone")),
	file("theme = a", "theme ="),
	...["light:a", "a,b", "light:a,dark:b,x:c"].map((name) =>
		file("window-theme = light", `theme = ${name}`),
	),
	file("theme"),
	file("config-file"),
	file('theme = light:"a""b",dark:c'),
	file('theme = light:"\\q",dark:b', 'theme = light:"a,dark:b'),
	file('theme = light:"a\\"'),
	...["a/b", "/gone", "/tmp", "~/gone"].map((name) => file(`theme = ${name}`)),
	file("config-file = gone", "config-file = ./gone", "config-file = ?/tmp"),
	file("config-file = config.yen/x", "background-image = config.yen/x"),
	{
		in: "theme = $HOME/.themes/nested",
		files: { "a.yen": "title = never" },
	},
	{ in: "", app: true },
	{ in: "command = ls\nworking-directory = inherit", app: true },
	{ in: "working-directory = home" },
];

export const fixedCases = (): Case[] => [
	...rounds(),
	...FORMER,
	...FINAL,
	...FILES,
];

/** A small generator with a seed, so a failing file can be made again. */
export function random(seed: number) {
	let state = seed * 2654435761 + 1;
	return (limit: number) => {
		state = Math.imul(state ^ (state >>> 15), 2246822519) >>> 0;
		state = Math.imul(state ^ (state >>> 13), 3266489917) >>> 0;
		return ((state ^ (state >>> 16)) >>> 0) % limit;
	};
}

const NOISE = [...' \t,:="\\?%-+_.0123456789abcxyzU{}#\xff\xc3\xa9'];

export function damage(value: string, next: (limit: number) => number) {
	const at = next(value.length + 1);
	const noise = NOISE[next(NOISE.length)] ?? "";
	return [
		value.slice(0, at) + noise + value.slice(at),
		value.slice(0, at) + value.slice(at + 1),
		value.slice(0, at),
		value + value,
	][next(4)];
}

// The engine stops on these, and its key-binding errors have their own tests.
const UNSAFE =
	/^(theme|config-file|keybind|key-remap|background-image|bell-audio-path)$/;

/** Files of mixed settings with damaged values, from one seed each. */
export function fuzzCases(count: number, first = 1): Case[] {
	const fields = configFields().filter((field) => !UNSAFE.test(field.key));
	return Array.from({ length: count }, (_, i) => {
		const next = random(first + i);
		const lines = Array.from({ length: 4 + next(12) }, () => {
			const former = FORMER[next(FORMER.length * 12)];
			const field = fields[next(fields.length)];
			if (former || !field) return former?.in ?? "";
			const { valid, invalid } = names(field);
			const values = [...valid, ...invalid];
			let value = values[next(values.length)] ?? "";
			for (let n = next(3); n > 0; n--) value = damage(value, next) ?? "";
			// A damaged cursor_key action stops the engine, and a line break would split the value.
			return `${field.key}${next(12) ? " = " : ""}${value.replaceAll("cursor_key", "")}`;
		});
		return { in: lines.join("\n") };
	});
}
