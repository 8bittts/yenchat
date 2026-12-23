// The steps of each group of person checks on the verify copy
// (`_docs/16-rebuild.md` → Person checks). They only do and read: each `see`
// writes what was read, in the words that `person-checks.ts` judges.

import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { run } from "./host";
import { pause, waitFor } from "./interrupt";
import { PANES, SIDEBAR_OFF } from "./person-checks";
import {
	APP_MENU,
	type AxWindow,
	type Copy,
	type Element,
	PALETTE_FIELD,
} from "./person-copy";
import type { Notes, Steps } from "./person-run";
import { procInfo } from "./run-guard-proc";

/** Virtual key codes of a US keyboard. */
const KEY = {
	z: 6,
	b: 11,
	one: 18,
	three: 20,
	five: 23,
	o: 31,
	return: 36,
	escape: 53,
	q: 12,
};
const WINDOW = ["1200", "800"] as const;

export const count = (n: number, noun: string): string =>
	`${n} ${noun}${n === 1 ? "" : "s"}`;
const mode = (path: string): string =>
	(statSync(path).mode & 0o777).toString(8).padStart(3, "0");
const digest = (path: string): string =>
	createHash("sha256").update(readFileSync(path)).digest("hex");

/** The programs above a process, up to the copy. */
export function above(pid: number, copy: number): string[] {
	const found: string[] = [];
	for (let at = procInfo(pid)?.ppid ?? 0; at > 1; ) {
		const info = procInfo(at);
		if (!info) break;
		found.push(info.executable ?? "");
		if (at === copy) break;
		at = info.ppid;
	}
	return found;
}

const sockets = (dir: string): number =>
	existsSync(dir)
		? readdirSync(dir).filter((n) => statSync(join(dir, n)).isSocket()).length
		: 0;

async function answers(copy: Copy, id: string): Promise<string> {
	return (await copy.say(id, "print -r -- one-$((1 + 1))")) === "one-2"
		? "answers"
		: "silent";
}

/** Put the front terminal window at a known size and place. */
async function place(copy: Copy, x = 60, y = 60): Promise<void> {
	const [left, top] = copy.status().visible;
	copy.ax(
		"place",
		copy.window().title,
		String(left + x),
		String(top + y),
		...WINDOW,
	);
	await pause(500);
}

interface Look {
	alpha: number;
	red: number;
	blue: number;
	warm: number;
	warm_top: number;
	/** Where the warm pixels are: x, y, width and height. */
	warm_box: Frame;
	ink: number;
	width: number;
	height: number;
}
interface Diff {
	same_size: boolean;
	pixels: number;
	w: number;
}
type Frame = [number, number, number, number];

/** Look at a frame of the screen inside a picture of the window at `window`. */
function lookAt(copy: Copy, png: string, window: Frame, part: Frame): Look {
	const [x, y, w, h] = window;
	return copy.image<Look>(
		"look",
		png,
		String((part[0] - x) / w),
		String((part[1] - y) / h),
		String(part[2] / w),
		String(part[3] / h),
	);
}

function shoot(copy: Copy, name: string): { png: string; window: AxWindow } {
	const window = copy.window();
	return { png: copy.shot(copy.windowId(window.frame), name), window };
}

/** A picture check of `scripts/manual`: its output, or its complaint. */
function python(script: string, ...pictures: string[]): string {
	const r = run("uv", [
		"run",
		"--no-project",
		"--with",
		"Pillow>=12.1",
		"python",
		`scripts/manual/${script}`,
		...pictures,
	]);
	const last = r.stderr.trim().split("\n").at(-1) ?? "";
	return r.status === 0 ? r.stdout.trim() : last || r.stdout.trim();
}

const probe: Steps = (notes) => probeWith(notes, theCopy());

let current: Copy | null = null;
/** The groups act on one copy, which the runner names before it starts one. */
export function driveCopy(copy: Copy): void {
	current = copy;
}
export function theCopy(): Copy {
	if (!current) throw new Error("no copy to drive");
	return current;
}

async function probeWith(notes: Notes, copy: Copy): Promise<void> {
	copy.config();
	await copy.launch();
	await notes.row("probe", async () => {
		notes.see("probe.query", await copy.palette("Settings: Shortcuts"));
		notes.see(
			"probe.rows",
			copy
				.tree("AXButton", "Settings: ")
				.map((e) => e.title || e.label)
				.join("; "),
		);
		await copy.press("AXButton", "Settings: Shortcuts");
		await waitFor(() => copy.settingsTitle() !== "", 5000, 150);
		notes.see("probe.pressed", copy.settingsTitle());
		await copy.settings("Appearance");
		await copy.choose("Font", "Menlo");
		const font = await copy.configSays("font-family = Menlo", "font-family");
		notes.see("probe.popup", font.replace("font-family = ", "") || "none");
		const off = await copy.turn("Cursor Blink", "off");
		notes.see(
			"probe.switch",
			`${off} > ${await copy.turn("Cursor Blink", "on")}`,
		);
	});
}

// Group 1.

const launches: Steps = async (notes) => {
	const copy = theCopy();
	await notes.row("EPV-untrusted-config", async () => {
		copy.config("no-such-key = 1");
		await copy.launch();
		const title = "Configuration Errors";
		await waitFor(
			() => copy.windows().some((w) => w.title === title),
			6000,
			150,
		);
		notes.see(
			"errors.window",
			copy.windows().find((w) => w.title === title)?.title ?? "none",
		);
		const named = copy
			.tree("", "no-such-key")
			.map((e) => e.value || e.title || e.label);
		notes.see("errors.text", named[0]?.slice(0, 200) ?? "nothing");
		notes.see("errors.pane", await answers(copy, copy.focused()));
	});
	await copy.close();
	copy.config();
	await notes.row("EPV-crash-records-private", async () => {
		const folders = [".local/state/yen", ".cache/yen"].map((d) =>
			join(copy.home, d),
		);
		for (const dir of folders) {
			mkdirSync(dir, { recursive: true });
			chmodSync(dir, 0o755);
		}
		notes.see("folders.before", folders.map(mode).join(" "));
		await copy.launch({ homeCache: true });
		await waitFor(() => folders.every((d) => mode(d) === "700"), 5000, 200);
		notes.see("folders.after", folders.map(mode).join(" "));
	});
	await copy.close();
	await notes.row("ESS-long-socket-path-stays-ephemeral", async () => {
		copy.setPref("persistentSessions", "-bool", "true");
		const held = (dir: string): string => {
			const shell = copy.shell(copy.focused());
			const zmx = above(shell.pid, copy.pid).some((p) => /zmx/i.test(p));
			return `${count(sockets(dir), "socket")}, under ${zmx ? "zmx" : "the app"}`;
		};
		const short = join(copy.home, ".local/state/yen/zmx");
		await copy.launch();
		await waitFor(() => sockets(short) > 0, 4000);
		notes.see("short.session", held(short));
		await copy.close();
		const home = join(copy.home, "long-".repeat(14));
		mkdirSync(home);
		const long = join(home, ".local/state/yen/zmx");
		await copy.launch({ env: { CFFIXED_USER_HOME: home } });
		await pause(2000);
		const id = copy.focused();
		notes.see("long.bytes", Buffer.byteLength(join(long, id)));
		notes.see("long.session", held(long));
		const windows = copy.windows();
		const asked =
			windows.filter((w) => w.subrole.includes("Dialog")).length +
			copy.tree("AXSheet").length;
		notes.see(
			"long.windows",
			`${count(windows.length - asked, "window")}, ${count(asked, "dialog")}`,
		);
		notes.see("long.pane", await answers(copy, id));
	});
};

// Groups 2a and 2b.

async function paneRows(notes: Notes, copy: Copy): Promise<void> {
	const switcher = copy
		.tree("AXRadioButton")
		.filter((e) => PANES.includes(e.title || e.label))
		.sort((a, b) => a.frame[0] - b.frame[0]);
	notes.see("panes.order", switcher.map((e) => e.title || e.label).join(", "));
	for (const pane of PANES) {
		await copy.command(`Settings: ${pane}`);
		await waitFor(() => copy.settingsTitle() === pane, 4000, 100);
		// The theme dock counts its themes.
		const themes = copy.tree("AXStaticText", " themes").length > 0;
		notes.see(
			`panes.${pane}`,
			`${copy.settingsTitle()}, ${themes ? "themes" : "no themes"}`,
		);
	}
}

/** The pixels that change between pictures of a new window's pane: the frames that differ, and the widest change. */
async function blinking(
	copy: Copy,
): Promise<{ frames: number; width: number }> {
	copy.tell("new window");
	await copy.ready();
	await copy.front();
	const id = copy.windowId(copy.window().frame);
	await pause(700);
	const shots: string[] = [];
	for (let i = 0; i < 12; i += 1) {
		shots.push(copy.shot(id, `blink-${i}`));
		await pause(120);
	}
	const changes = shots
		.slice(1)
		.map((png, i) => copy.image<Diff>("diff", shots[i] ?? "", png))
		.filter((d) => d.pixels > 0);
	return {
		frames: changes.length,
		width: Math.max(0, ...changes.map((d) => d.w)),
	};
}

const settingsPanes: Steps = async (notes) => {
	const copy = theCopy();
	// The shell integration would draw its own cursor at the prompt.
	copy.config("shell-integration-features = no-cursor");
	await copy.launch();
	await notes.row("EWS-settings-last-pane", async () => {
		const stored = copy.pref("settings.lastPane");
		await copy.settings();
		notes.see("last.first", `${copy.settingsTitle()}, stored ${stored}`);
		await copy.settings("Dictation");
		await copy.close();
		await copy.launch();
		const kept = copy.pref("settings.lastPane").toLowerCase();
		await copy.settings();
		notes.see("last.again", `${copy.settingsTitle()}, stored ${kept}`);
	});
	await notes.row("EWS-settings-panes", () => paneRows(notes, copy));
	await notes.row("EWS-appearance-font", async () => {
		const pane = copy.focused();
		const columns = async () => (await copy.grid(pane)).split("x")[0];
		const before = await columns();
		await copy.settings("Appearance");
		await copy.choose("Font", "Menlo");
		await copy.slide("Font Size", 14);
		const want = "font-family = Menlo, font-size = 15";
		notes.see(
			"font.file",
			await copy.configSays(want, "font-family", "font-size"),
		);
		const preview = copy.tree("", "Terminal preview")[0];
		notes.see("font.preview", preview?.value ?? "none");
		await pause(500);
		notes.see("font.columns", `${before} > ${await columns()}`);
	});
	await notes.row("EWS-appearance-cursor", async () => {
		const block = await blinking(copy);
		await copy.settings("Appearance");
		await copy.press("AXRadioButton", "=Bar");
		await copy.configSays("cursor-style = bar", "cursor-style");
		const bar = await blinking(copy);
		await copy.settings("Appearance");
		await copy.turn("Cursor Blink", "off");
		const want = "cursor-style = bar, cursor-style-blink = false";
		notes.see(
			"cursor.file",
			await copy.configSays(want, "cursor-style", "cursor-style-blink"),
		);
		const still = await blinking(copy);
		notes.see("cursor.width", `${block.width} > ${bar.width}`);
		notes.see("cursor.steady", `${bar.frames} > ${still.frames}`);
	});
};

/** The windows, their tabs, their panes and their frames, in an order that a relaunch keeps. */
function layout(copy: Copy): string {
	const windows = Number(copy.tell("get count of windows"));
	const tabs: string[] = [];
	for (let w = 1; w <= windows; w += 1) {
		const n = Number(copy.tell(`get count of tabs of window ${w}`));
		const panes = Array.from({ length: n }, (_, t) =>
			copy.tell(`get count of terminals of tab ${t + 1} of window ${w}`),
		);
		tabs.push(`${count(n, "tab")} of ${panes.join(",")}`);
	}
	const frames = copy
		.status()
		.windows.filter((w) => w.on && w.layer === 0 && w.frame[3] > 200)
		.map((w) => w.frame.join(","));
	return `${count(windows, "window")}: ${tabs.sort().join(", ")}; frames ${frames.sort().join(" ")}`;
}

/** The longest text in line with the notice's button: what the notice says, and where. */
function noticeMessage(copy: Copy, button: Frame) {
	const words = (e: Element) => e.value || e.label;
	const message = copy
		.tree("AXStaticText")
		.filter((e) => Math.abs(e.frame[1] - button[1]) < 24)
		.sort((a, b) => words(b).length - words(a).length)[0];
	if (!message) throw new Error("the notice has no text");
	return { text: words(message), frame: message.frame };
}

const settingsEffects: Steps = async (notes) => {
	const copy = theCopy();
	copy.config();
	await copy.launch();
	await notes.row("EWS-appearance-opacity", async () => {
		const alpha = (name: string): number => {
			const { png } = shoot(copy, name);
			return Math.round(
				copy.image<Look>("look", png, "0.6", "0.6", "0.2", "0.2").alpha,
			);
		};
		const before = alpha("solid");
		await copy.settings("Appearance");
		copy.ax("set", "AXSlider", "Background Opacity", "0.85");
		await pause(200);
		copy.ax("dec", "AXSlider", "Background Opacity");
		const want = "background-opacity = 0.80";
		notes.see(
			"opacity.file",
			await copy.configSays(want, "background-opacity"),
		);
		copy.ax("close", copy.settingsTitle());
		await pause(500);
		const after = alpha("changed");
		await copy.close();
		await copy.launch();
		notes.see("opacity.alpha", `${before} > ${after} > ${alpha("again")}`);
	});
	await notes.row("EWS-settings-status-notice", async () => {
		await copy.settings("Appearance");
		const before = digest(copy.configPath);
		const button = "Dismiss message";
		const shown = () => copy.tree("AXButton", button)[0];
		chmodSync(copy.configPath, 0o000);
		try {
			const said = await copy.hears(4, async () => {
				await copy.press("AXRadioButton", "=Underline");
				await waitFor(() => shown() !== undefined, 3000, 100);
			});
			const at = shown()?.frame;
			if (!at) throw new Error("no notice opened");
			const { text, frame } = noticeMessage(copy, at);
			notes.see("notice.text", text);
			const same = said.some((s) => s.includes(text) || text.includes(s));
			notes.see(
				"notice.said",
				same ? "the same text" : said.join("; ") || "nothing",
			);
			const settings = copy
				.windows()
				.find((w) => w.title === copy.settingsTitle());
			if (!settings) throw new Error("Settings closed");
			const png = copy.shot(copy.windowId(settings.frame), "notice");
			// The symbol stands in front of the message, on its first line.
			const [x, y] = frame;
			const strip: Frame = [x - 28, y - 4, 26, at[3] + 8];
			notes.see("notice.warm", lookAt(copy, png, settings.frame, strip).warm);
			await pause(8000);
			notes.see("notice.stays", `${shown() ? "shown" : "gone"} after 8 s`);
			await copy.press("AXButton", button);
			await waitFor(() => shown() === undefined, 2000, 100);
			notes.see("notice.dismissed", shown() ? "shown" : "gone");
		} finally {
			chmodSync(copy.configPath, 0o600);
		}
		notes.see(
			"notice.file",
			digest(copy.configPath) === before ? "same bytes" : "other bytes",
		);
	});
	await copy.close();
	await notes.row("EWS-config-window-save-state", async () => {
		const read = () =>
			copy.configLines("window-save-state").replace("window-save-state = ", "");
		const change = async () => {
			const before = read();
			await copy.settings("Appearance");
			await copy.slide("Font Size", 13);
			await copy.configSays("font-size = 14", "font-size");
			copy.ax("close", copy.settingsTitle());
			return `${before || "absent"} > ${read() || "absent"}`;
		};
		copy.config("window-save-state = never");
		await copy.launch();
		const kept = await change();
		await copy.close();
		copy.config();
		await copy.launch();
		await copy.split(copy.focused(), "right");
		await place(copy, 20, 20);
		copy.tell("new window");
		await copy.ready();
		copy.tell("new tab in window 1");
		await copy.ready();
		await place(copy, 160, 90);
		notes.see("windows.file", `${kept}, ${await change()}`);
		await pause(1500);
		const laid = layout(copy);
		await copy.close();
		await copy.launch({ restore: true });
		await waitFor(() => layout(copy) === laid, 6000, 400);
		notes.see("windows.layout", `${laid} | ${layout(copy)}`);
	});
};

// Group 3a.

export const headers = (copy: Copy): string[] =>
	copy
		.tree("AXButton", "Focus pane: ")
		.map((e) => (e.title || e.label).replace("Focus pane: ", ""));

function border(copy: Copy, width: number): void {
	copy.setPref("windowBorder.enabled", "-bool", "true");
	copy.setPref("windowBorder.scope", "focused-split");
	copy.setPref("windowBorder.width", "-float", String(width));
	copy.setPref("windowBorder.colorMode", "manual");
}

/** The points between the 2 panes that lie side by side. */
function gap(copy: Copy): number {
	const [left, right] = copy.terminals();
	if (!left || !right) throw new Error("the window has no 2 panes");
	return right.frame[0] - (left.frame[0] + left.frame[2]);
}

async function paneStyle(notes: Notes, copy: Copy): Promise<void> {
	await place(copy);
	const first = copy.focused();
	const single = shoot(copy, "single").png;
	const second = await copy.split(first, "right");
	await pause(400);
	notes.see(
		"style.top",
		python("31-check-pane-top.py", single, shoot(copy, "split").png),
	);
	const third = await copy.split(second, "down");
	const grids = async () => {
		const all: string[] = [];
		for (const id of [first, second, third]) all.push(await copy.grid(id));
		return all.join(" ");
	};
	copy.tell(`focus terminal id "${first}"`);
	const before = await grids();
	copy.tell(`focus terminal id "${third}"`);
	await pause(400);
	notes.see("style.grids", `${before} | ${await grids()}`);
	await copy.close();

	// A border keeps room for its corner in both styles, so the gap is measured without one.
	copy.setPref("windowBorder.enabled", "-bool", "false");
	await copy.launch();
	await place(copy);
	await copy.split(copy.focused(), "right");
	await pause(400);
	const comfortable = gap(copy);
	await copy.settings("General");
	await copy.press("AXRadioButton", "=Compact");
	await pause(400);
	notes.see("style.gap", `${comfortable} > ${gap(copy)}`);
	const divider = () => copy.tree("", "pane divider")[0];
	await waitFor(() => divider() !== undefined, 3000, 150);
	const was = divider();
	if (!was) throw new Error("Compact shows no divider");
	copy.ax("inc", was.role, "pane divider");
	await pause(300);
	notes.see("style.divider", `${was.value} > ${divider()?.value}`);
	await copy.press("AXRadioButton", "=Comfortable");
	await copy.close();

	border(copy, 8);
	await copy.launch();
	await place(copy);
	const right = await copy.split(copy.focused(), "right");
	const [columns, rows] = (await copy.grid(right)).split("x").map(Number);
	const at = (row: number, column: number) => `\\033[${row};${column}HTEST`;
	const end = (columns ?? 0) - 3;
	const cells = [at(1, 1), at(1, end), at(rows ?? 0, 1), at(rows ?? 0, end)];
	// The shell holds the labels until the picture is read, however slow the Mac is.
	const drawn = join(copy.home, "out/corners-drawn");
	const seen = join(copy.home, "out/corners-seen");
	copy.type(
		right,
		`printf '\\033[2J\\033[?25l\\033[30;46m${cells.join("")}\\033[0m'; : > ${drawn}; until [ -e ${seen} ]; do sleep 0.2; done`,
	);
	await waitFor(() => existsSync(drawn), 10000, 150);
	const look = () =>
		python("32-check-pane-clearance.py", shoot(copy, "corners").png);
	let found = "";
	await waitFor(
		() => {
			found = look();
			return !found.includes("Missing corner label");
		},
		10000,
		600,
	);
	writeFileSync(seen, "");
	const clear = found.match(/clearance: \d+ pixels/g)?.length ?? 0;
	notes.see("style.corners", clear > 0 ? `${clear} corners clear` : found);
	await copy.close();
}

async function paneLabels(notes: Notes, copy: Copy): Promise<void> {
	await place(copy);
	const first = copy.focused();
	const second = await copy.split(first, "right");
	await waitFor(() => headers(copy).length === 2, 4000, 200);
	const on = headers(copy);
	notes.see("labels.on", `${count(on.length, "header")}: ${on.join("; ")}`);
	const pencil = copy
		.tree("AXButton", "Rename Pane: ")
		.sort((a, b) => b.frame[0] - a.frame[0])[0];
	if (!pencil) throw new Error("no header has a rename button");
	copy.tell(`focus terminal id "${second}"`);
	await copy.press("AXButton", `=${pencil.title || pencil.label}`);
	await copy.find("AXTextField", "Rename Pane");
	copy.ax("type", "build");
	copy.key(KEY.return);
	const named = () =>
		headers(copy).includes("build") ? "build" : headers(copy).join("; ");
	await waitFor(() => named() === "build", 3000, 150);
	notes.see("labels.renamed", named());
	// With a fixed name, only the folder can change the header's pixels.
	const strip = (name: string) => {
		const { png, window } = shoot(copy, name);
		const header = copy.tree("AXButton", "Focus pane: build")[0];
		if (!header) throw new Error("the renamed header is gone");
		const [x, y, , h] = header.frame;
		return lookAt(copy, png, window.frame, [x, y, h, h]).ink;
	};
	notes.see("labels.icon", strip("header"));
	copy.tell(`close terminal id "${second}"`);
	await waitFor(() => copy.panes().length === 1, 3000, 150);
	copy.item("Edit", "Undo*");
	await waitFor(() => named() === "build", 3000, 150);
	notes.see("labels.undone", named());
	await pause(1500);
	await copy.close();
	await copy.launch({ restore: true });
	await waitFor(() => named() === "build", 5000, 200);
	notes.see("labels.relaunched", named());
	await copy.settings("General");
	await copy.turn("Pane Labels", "off");
	await waitFor(() => headers(copy).length === 0, 3000, 150);
	notes.see("labels.off", count(headers(copy).length, "header"));
	await copy.turn("Pane Labels", "on");
	await copy.close();
}

async function layouts(notes: Notes, copy: Copy): Promise<void> {
	await copy.front();
	const panes = () => copy.panes().length;
	const press = async (want: number, ...key: [number, ...string[]]) => {
		copy.key(...key);
		await waitFor(() => panes() === want, 2500, 150);
		return panes();
	};
	await copy.split(copy.focused(), "right");
	const two = panes();
	const quad = await press(5, KEY.five, "command", "option");
	const undone = await press(2, KEY.z, "command");
	notes.see("layouts.quad", `${two} > ${quad} > ${undone}`);
	copy.key(KEY.one, "command", "option");
	await pause(700);
	const once = panes();
	const twice = await press(1, KEY.one, "command", "option");
	notes.see("layouts.single", `${undone} > ${once} > ${twice}`);
	await copy.settings();
	copy.key(KEY.three, "command", "option");
	await pause(1500);
	notes.see("layouts.settings", `${twice} > ${panes()}`);
	copy.ax("close", copy.settingsTitle());
	await copy.close();
}

async function borders(notes: Notes, copy: Copy): Promise<void> {
	await place(copy);
	const left = copy.focused();
	const right = await copy.split(left, "right");
	const half = async (id: string, name: string) => {
		copy.tell(`focus terminal id "${id}"`);
		await pause(500);
		const { png } = shoot(copy, name);
		const warm = ["0", "0.5"].map(
			(x) => copy.image<Look>("look", png, x, "0", "0.5", "1").warm,
		);
		return (warm[0] ?? 0) > (warm[1] ?? 0) ? "left" : "right";
	};
	const first = await half(left, "left");
	notes.see("border.follows", `${first} > ${await half(right, "right")}`);
	const { png, window } = shoot(copy, "outline");
	const all = copy.image<Look>("look", png, "0", "0", "1", "1");
	const scale = all.height / window.frame[3];
	const header = copy
		.tree("AXButton", "Focus pane: ")
		.sort((a, b) => b.frame[0] - a.frame[0])[0];
	const top = header ? header.frame[1] - window.frame[1] : 0;
	notes.see("border.header", `${Math.round(all.warm_top / scale)} ${top}`);

	const known = new Set(copy.status().windows.map((w) => w.id));
	copy.item("View", "Quick Terminal*");
	const quick = () =>
		copy
			.status()
			.windows.find((w) => w.on && !known.has(w.id) && w.frame[3] > 100);
	if (!(await waitFor(() => quick() !== undefined, 5000, 200)))
		throw new Error("the Quick Terminal did not open");
	await pause(700);
	const drop = copy.shot(quick()?.id ?? 0, "quick");
	notes.see(
		"border.quick",
		copy.image<Look>("look", drop, "0", "0", "1", "1").warm,
	);
	copy.item("View", "Quick Terminal*");
	await waitFor(() => quick() === undefined, 3000, 200);

	const title = copy.window().title;
	copy.ax("full", title, "on");
	await waitFor(() => copy.windows().some((w) => w.full), 5000, 200);
	await pause(1500);
	const full = shoot(copy, "full").png;
	const inFull = copy.image<Look>("look", full, "0", "0", "1", "1").warm;
	notes.see("border.full", `${all.warm} > ${inFull}`);
	copy.ax("full", copy.window().title, "off");
	await waitFor(() => !copy.windows().some((w) => w.full), 5000, 200);
	await pause(1500);

	// Last, because a click is the one step here that no earlier run has proved.
	const out = join(copy.home, "out/click");
	copy.type(
		right,
		`printf '\\033[?1000h\\033[?1006h'; IFS= read -rs -d M x; printf '\\033[?1000l'; print -r -- "\${x#*<}" > ${out}`,
	);
	await pause(600);
	const pane = copy.terminals().at(-1)?.frame;
	if (!pane) throw new Error("no pane");
	copy.ax(
		"click",
		String(copy.windowId(copy.window().frame)),
		String(pane[0] + 1),
		String(pane[1] + Math.round(pane[3] / 2)),
		"left",
	);
	await waitFor(() => existsSync(out), 3000, 150);
	const cell = existsSync(out) ? readFileSync(out, "utf8").trim() : "nothing";
	notes.see("border.click", cell.replace(/^0;/, ""));
	await copy.close();
}

const paneLooks: Steps = async (notes) => {
	const copy = theCopy();
	// The default cursor has the outline's color.
	copy.config("cursor-color = #ffffff");
	border(copy, 2);
	const rows: [string, (n: Notes, c: Copy) => Promise<void>][] = [
		["EWS-pane-style", paneStyle],
		["EWS-pane-labels", paneLabels],
		["EWS-split-layouts", layouts],
		["EWS-border-rendering", borders],
	];
	for (const [id, steps] of rows)
		await notes.row(id, async () => {
			border(copy, id === "EWS-border-rendering" ? 4 : 2);
			await copy.launch();
			try {
				if (id === "EWS-border-rendering") {
					await copy.front();
					const bare = shoot(copy, "bare").png;
					const ends = python("30-check-outline-corners.py", bare);
					const joined = [...ends.matchAll(/bottom-(\w+) connected=True/g)];
					notes.see(
						"border.corners",
						joined.map((m) => m[1]).join(" ") || ends,
					);
				}
				await steps(notes, copy);
			} finally {
				if (copy.pid) await copy.close();
			}
		});
};

// Group 3b.

async function windowRules(notes: Notes, copy: Copy): Promise<void> {
	await place(copy);
	await copy.front();
	const [x, y, w, h] = copy.status().visible;
	const frames: number[][] = [];
	for (const item of ["Fill", "Center", "Fill", "Center", "Fill", "Center"]) {
		copy.item("Window", item);
		await pause(900);
		frames.push(copy.window().frame);
	}
	const inside = frames.filter(
		([a = 0, b = 0, c = 0, d = 0]) =>
			a >= x - 1 && b >= y - 1 && a + c <= x + w + 1 && b + d <= y + h + 1,
	);
	notes.see(
		"rules.frames",
		`${inside.length} of ${frames.length} inside the visible frame`,
	);
	const text = ([a, b, c, d]: number[]) => `${a},${b} ${c}x${d}`;
	notes.see(
		"rules.drift",
		`${text(frames[1] ?? [])} | ${text(frames[5] ?? [])}`,
	);
}

const rail = (copy: Copy): string =>
	`${copy.tree("", "=Open tabs").filter((e) => e.frame[2] > 0).length} shown`;

async function sidebar(notes: Notes, copy: Copy): Promise<void> {
	const shortcut = async (want?: string) => {
		copy.tell(`focus terminal id "${copy.focused()}"`);
		await copy.front();
		copy.key(KEY.b, "command", "shift");
		if (want) await waitFor(() => rail(copy) === want, 2500, 150);
	};
	await copy.settings("General");
	await copy.choose("Tab Sidebar", "Off");
	await shortcut();
	await waitFor(
		() => copy.tree("AXStaticText", SIDEBAR_OFF).length > 0,
		2500,
		100,
	);
	const toast = copy.tree("AXStaticText", SIDEBAR_OFF)[0]?.value;
	const enabled = copy.pref("tabSidebarEnabled");
	notes.see("sidebar.off", `enabled ${enabled}, ${toast ?? "no message"}`);
	for (const [name, key] of [
		["Floating", "sidebar.floating"],
		["Docked", "sidebar.docked"],
	] as const) {
		await copy.settings("General");
		await copy.choose("Tab Sidebar", name);
		await waitFor(() => rail(copy) === "1 shown", 1500, 150);
		if (rail(copy) !== "1 shown") await shortcut("1 shown");
		notes.see(key, `${copy.pref("tabSidebarPresentationMode")}, ${rail(copy)}`);
	}
	copy.ax("close", copy.settingsTitle());
	await copy.close();
	await copy.launch();
	await waitFor(() => rail(copy) === "1 shown", 3000, 200);
	notes.see("sidebar.shown", rail(copy));
	await shortcut("0 shown");
	await copy.close();
	await copy.launch();
	await pause(1500);
	notes.see("sidebar.hidden", rail(copy));
}

/** The color of each half of the 2 panes, half-way down, where no text is. */
function halves(copy: Copy, name: string): { colors: string; bar: number } {
	const { png, window } = shoot(copy, name);
	const colors = copy.terminals().flatMap(({ frame: [x, y, w, h] }) =>
		[0.2, 0.7].map((at) => {
			const part: Frame = [x + w * at, y + h * 0.45, w * 0.1, h * 0.1];
			const c = lookAt(copy, png, window.frame, part);
			const lead = c.red - c.blue;
			return Math.abs(lead) < 60 ? "neither" : lead > 0 ? "red" : "blue";
		}),
	);
	const [x, y, w] = window.frame;
	const c = lookAt(copy, png, window.frame, [x + w * 0.75, y + 4, w * 0.1, 6]);
	return {
		colors: colors.join(" "),
		bar: Math.round(Math.abs(c.red - c.blue)),
	};
}

async function imageScope(notes: Notes, copy: Copy): Promise<void> {
	const picture = join(copy.home, "work/halves.png");
	copy.image("halves", picture);
	copy.config(`background-image = ${picture}`);
	const start = async () => {
		await copy.launch();
		await place(copy);
		await copy.split(copy.focused(), "right");
		await pause(1200);
	};
	const fill = async (name: string) => {
		await copy.settings("Appearance");
		await copy.choose("Background Image Fills", name);
		copy.ax("close", copy.settingsTitle());
		await pause(1200);
	};
	await start();
	notes.see("image.each", halves(copy, "each").colors);
	await fill("Whole Window");
	const whole = halves(copy, "whole");
	notes.see("image.whole", whole.colors);
	notes.see("image.titlebar", whole.bar);
	await copy.close();
	await start();
	notes.see("image.relaunched", halves(copy, "relaunched").colors);
	await fill("Each Pane");
	notes.see("image.back", halves(copy, "back").colors);
	const keys = readFileSync(copy.configPath, "utf8").match(
		/^background-image[\w-]*/gm,
	);
	notes.see("image.file", [...new Set(keys ?? [])].sort().join(", "));
}

const windowLooks: Steps = async (notes) => {
	const copy = theCopy();
	copy.config();
	await copy.launch();
	await notes.row("EWS-window-rules", () => windowRules(notes, copy));
	await notes.row("EWS-tab-sidebar-modes", () => sidebar(notes, copy));
	if (copy.pid) await copy.close();
	await notes.row("EWS-background-image-scope", () => imageScope(notes, copy));
};

// Group 3c.

async function fileBrowser(notes: Notes, copy: Copy): Promise<void> {
	await copy.front();
	const pane = copy.focused();
	const typed = join(copy.home, "out/typed");
	copy.type(pane, `print ran > ${typed}`, false);
	copy.key(KEY.o, "command", "shift");
	const title = () => copy.tell(`get name of terminal id "${pane}"`);
	await waitFor(() => title().startsWith("YEN: "), 6000, 200);
	notes.see("browser.title", title());
	notes.see("browser.typed", existsSync(typed) ? "ran" : "discarded");
	copy.type(pane, "q", false);
	await pause(800);
	copy.ax("close", copy.window().title);
	await waitFor(() => copy.windows().length === 0, 4000, 150);
	await copy.front();
	copy.key(KEY.o, "command", "shift");
	await pause(1500);
	const alive = copy.running().includes(copy.pid) ? "alive" : "gone";
	notes.see(
		"browser.none",
		`${count(copy.windows().length, "window")}, ${alive}`,
	);
}

/** A red block that does not blink, so that a picture shows the cursor alone in warm pixels. */
const RED_CURSOR = [
	"cursor-color = ff0000",
	"cursor-opacity = 1",
	"cursor-style = block",
	"cursor-style-blink = false",
	"shell-integration-features = no-cursor",
];

interface Cursor extends Look {
	png: string;
}

/** The pane's cursor. The app's badge of secure input is warm too, at the right edge, so only the left half counts. */
async function cursorOf(copy: Copy, name: string): Promise<Cursor> {
	await pause(500);
	const { png, window } = shoot(copy, name);
	const pane = copy.terminals()[0];
	if (!pane) throw new Error("no pane");
	const [x, y, w, h] = pane.frame;
	return { png, ...lookAt(copy, png, window.frame, [x, y, w / 2, h]) };
}

/** How much of the upper and of the lower half of the block's cell the cursor fills, in percent. */
function fill(copy: Copy, cursor: Cursor, block: Cursor): string {
	const [x, y, w, h] = block.warm_box;
	if (block.warm === 0 || h < 2) throw new Error("the pane shows no cursor");
	const upper = Math.floor(h / 2);
	const share = (from: number, rows: number) => {
		const { warm } = copy.image<Look>(
			"look",
			cursor.png,
			// Half a pixel in, so that no rounding reaches the row or column before.
			String((x + 0.5) / cursor.width),
			String((from + 0.5) / cursor.height),
			String(w / cursor.width),
			String(rows / cursor.height),
		);
		return Math.round((100 * warm) / (w * rows));
	};
	return `${share(y, upper)}/${share(y + upper, h - upper)}`;
}

async function passwords(notes: Notes, copy: Copy): Promise<void> {
	const secure = async (want: boolean) => {
		await waitFor(() => copy.status().secure_input === want, 3000, 150);
		return copy.status().secure_input ? "yes" : "no";
	};
	const enter = (id: string) =>
		copy.tell(`send key "enter" to terminal id "${id}"`);
	/** The cursor while a line is read that shows: the same screen, with no password. */
	const block = async (id: string, name: string) => {
		copy.type(id, "clear; read -r plain");
		const seen = await cursorOf(copy, name);
		enter(id);
		return seen;
	};
	const ask = async (id: string, want: boolean) => {
		copy.type(id, "clear; read -rs secret");
		if (!want) await pause(2500);
		return secure(want);
	};
	const mark = async (name: string, was: Cursor) =>
		`${fill(copy, was, was)} > ${fill(copy, await cursorOf(copy, name), was)}`;
	await copy.launch();
	await copy.front();
	const plain = copy.focused();
	const shown = await block(plain, "line-pane");
	const before = await secure(false);
	const waits = await ask(plain, true);
	notes.see("password.ephemeral_mark", await mark("password-pane", shown));
	enter(plain);
	notes.see(
		"password.ephemeral",
		`${before} > ${waits} > ${await secure(false)}`,
	);
	await copy.close();
	copy.setPref("persistentSessions", "-bool", "true");
	await copy.launch();
	await copy.front();
	const pane = copy.focused();
	if (copy.shell(pane).session === "none")
		throw new Error("the pane has no session");
	const line = await block(pane, "line-session");
	const idle = await secure(false);
	notes.see("password.session", `${idle} > ${await ask(pane, true)}`);
	notes.see("password.session_mark", await mark("password-session", line));
	enter(pane);
	await secure(false);
	const record = join(copy.home, `.local/state/yen/zmx/${pane}.tty`);
	if (!existsSync(record)) throw new Error("the session has no tty file");
	rmSync(record);
	notes.see("password.control", await ask(pane, false));
	notes.see("password.control_mark", await mark("password-control", line));
	enter(pane);
	await copy.close();
	copy.setPref("persistentSessions", "-bool", "false");
}

async function inspector(notes: Notes, copy: Copy): Promise<void> {
	const height = () => copy.terminals()[0]?.frame[3] ?? 0;
	const before = height();
	copy.item("View", "Terminal Inspector");
	await waitFor(() => height() < before, 4000, 200);
	await pause(800);
	const open = height();
	copy.item("View", "Terminal Inspector");
	await waitFor(() => height() === before, 4000, 200);
	notes.see("inspector.height", `${before} > ${open} > ${height()}`);
	const crash = join(copy.home, ".local/state/yen/crash");
	const records = existsSync(crash)
		? readdirSync(crash).filter((n) => n.endsWith("crash"))
		: [];
	notes.see("inspector.crashes", count(records.length, "record"));
}

async function rightClick(notes: Notes, copy: Copy): Promise<void> {
	await copy.front();
	const pane = copy.focused();
	const [columns, rows] = (await copy.grid(pane)).split("x").map(Number);
	const word = "bravo".repeat(4);
	copy.type(pane, `clear; print -r -- alpha ${word} charlie`);
	await pause(700);
	const at = copy.terminals()[0];
	if (!at || !columns || !rows) throw new Error("no pane");
	const line = at.value
		.split("\n")
		.findIndex((l) => l.startsWith(`alpha ${word}`));
	if (line < 0) throw new Error("the pane does not show the words");
	const selected = () => copy.terminals()[0]?.selected || "nothing";
	notes.see("click.before", selected());
	const [x, y, w, h] = at.frame;
	const menu = async () => {
		copy.ax(
			"click",
			String(copy.windowId(copy.window().frame)),
			String(Math.round(x + (16.5 * w) / columns)),
			String(Math.round(y + ((line + 0.7) * h) / rows)),
			"right",
		);
		const items = () =>
			copy
				.tree("AXMenuItem")
				.map((e) => e.title)
				.filter(Boolean);
		await waitFor(() => items().includes("Paste"), 3000, 150);
		return items().slice(0, 12).join(", ") || "no menu";
	};
	notes.see("click.menu", await menu());
	notes.see("click.word", selected());
	copy.key(KEY.escape);
	await pause(400);
	copy.item("Edit", "Select All");
	await waitFor(() => selected() !== "nothing", 3000, 150);
	const all = selected();
	const offered = await menu();
	const kept = all.includes(word) && selected() === all;
	notes.see("click.kept", `${kept ? "the same" : "another"}, ${offered}`);
	copy.key(KEY.escape);
	await pause(400);
}

const inPane: Steps = async (notes) => {
	const copy = theCopy();
	copy.config(...RED_CURSOR);
	await notes.row("ESS-password-detection-in-session", () =>
		passwords(notes, copy),
	);
	if (copy.pid) await copy.close();
	copy.config();
	for (const [id, steps] of [
		["EWS-file-browser-open", fileBrowser],
		["IAC-terminal-inspector", inspector],
		["IAC-right-click-selection", rightClick],
	] as const)
		await notes.row(id, async () => {
			await copy.launch();
			try {
				await steps(notes, copy);
			} finally {
				if (copy.pid) await copy.close();
			}
		});
};

// Group 4.

/** 1 record of Claude Code and 1 of Codex for today: 1,000 and 500 tokens. */
export function writeUsage(home: string, now: Date): void {
	const timestamp = now.toISOString();
	const claude = join(home, ".claude/projects/-work");
	const codex = join(home, ".codex/sessions");
	for (const dir of [claude, codex]) mkdirSync(dir, { recursive: true });
	const usage = { input_tokens: 900, output_tokens: 100 };
	const message = { id: "m", model: "claude-sonnet", content: [], usage };
	const said = { type: "assistant", timestamp, requestId: "r", message };
	writeFileSync(join(claude, "one.jsonl"), `${JSON.stringify(said)}\n`);
	const tokens = { input_tokens: 500 };
	const info = { total_token_usage: tokens, last_token_usage: tokens };
	const payload = { type: "token_count", info };
	const event = { timestamp, type: "event_msg", payload };
	writeFileSync(join(codex, "rollout-one.jsonl"), `${JSON.stringify(event)}\n`);
}

async function tokenMenu(notes: Notes, copy: Copy): Promise<void> {
	writeUsage(copy.home, new Date());
	copy.setPref("showTokenUsage", "-bool", "true");
	copy.setDefault("AppleLocale", "en_US");
	// macOS hides the newest item of a full menu bar, also from Accessibility; this place is beside the clock.
	copy.setDefault(
		"NSStatusItem Preferred Position YENTokenUsage",
		"-float",
		"150",
	);
	await copy.launch();
	const item = () =>
		copy
			.ax<{ title: string; label: string; value: string }[]>("extras")
			.map((e) => [e.label, e.title].find((t) => t.includes("oken")) ?? "")
			.filter(Boolean);
	await waitFor(
		() => item()[0]?.startsWith("Token usage today") ?? false,
		20_000,
		300,
	);
	notes.see("tokens.item", item()[0] ?? "none");
	const cli = join(copy.bundle, "Contents/Resources/bin/yen");
	const asked = run(cli, ["usage", "--json"], { env: copy.env() });
	notes.see(
		"tokens.cli",
		asked.status === 0
			? String((JSON.parse(asked.stdout) as { total?: number }).total)
			: asked.stderr,
	);
	copy.ax("extra", "Token usage today");
	await waitFor(
		() => copy.windows().some((w) => w.title === "YEN Token Usage"),
		4000,
		150,
	);
	await pause(800);
	const tools = ["Claude Code", "Codex"].filter(
		(t) => copy.tree("", t).length > 0,
	);
	notes.see("tokens.panel", tools.join(", ") || "none");
	const placed = run("/usr/bin/xcrun", [
		"swift",
		"scripts/manual/37-check-token-panel-position.swift",
		String(copy.pid),
	]);
	notes.see(
		"tokens.position",
		placed.status === 0 ? placed.stdout : placed.stderr,
	);
	await copy.settings("General");
	await copy.turn("Show Token Usage", "off");
	await waitFor(() => item().length === 0, 4000, 150);
	const report = copy.env().YEN_TOKEN_USAGE_REPORT ?? "";
	notes.see(
		"tokens.off",
		`${count(item().length, "item")}, ${existsSync(report) ? "a" : "no"} report`,
	);
	await copy.close();
}

async function wallpaper(notes: Notes, copy: Copy): Promise<void> {
	const clip = join(copy.home, "work/clip.mov");
	copy.image("clip", clip);
	await copy.launch();
	const { display, desktop_level } = copy.status();
	await copy.close();
	if (!display) throw new Error("the main display has no UUID");
	const dict = (space: number) =>
		`<dict><key>displayUUID</key><string>${display}</string><key>spaceID</key><integer>${space}</integer><key>path</key><string>${clip}</string></dict>`;
	const assign = (mode_: string, ...spaces: number[]) => {
		copy.setPref("movingWallpaper.enabled", "-bool", "true");
		copy.setPref("movingWallpaper.wallpaperMode", mode_);
		copy.setPref(
			"movingWallpaper.desktopFiles",
			`<array>${spaces.map(dict).join("")}</array>`,
		);
	};
	/** The desktops of the main display that have a clip; the other displays have records of their own. */
	const kept = (): number[] =>
		copy
			.pref("movingWallpaper.desktopFiles")
			.split("displayUUID = ")
			.filter((record) => record.startsWith(`"${display}"`))
			.map((record) => Number(record.match(/spaceID = (\d+)/)?.[1]));
	const shown = () =>
		copy
			.status()
			.windows.filter((w) => w.on && w.layer < 0 && w.frame[2] > 600);
	assign("allDesktops", 0);
	await copy.launch();
	await waitFor(() => shown().length > 0, 8000, 200);
	const [window] = shown();
	if (!window) throw new Error("no window shows the clip");
	notes.see("wallpaper.window", window.layer - desktop_level);
	const one = copy.shot(window.id, "clip-1");
	await pause(500);
	const two = copy.shot(window.id, "clip-2");
	notes.see("wallpaper.moves", copy.image<Diff>("diff", one, two).pixels);
	await copy.settings("General");
	await copy.find("AXStaticText", "=Showing");
	await copy.scroll(1);
	// The button says what it would do.
	const offers = (title: string) => copy.tree("AXButton", `=${title}`).length;
	await waitFor(() => offers("Sound On") + offers("Sound Off") > 0, 3000, 150);
	const sound = offers("Sound Off") > 0 ? "on" : "not shown";
	notes.see("wallpaper.sound", offers("Sound On") > 0 ? "muted" : sound);
	notes.see(
		"wallpaper.showing",
		copy.tree("AXStaticText", basename(clip))[0]?.value ?? "",
	);
	// Per desktop: the app then names the desktop in use, and a second one gets the clip too.
	await copy.turn("Wallpaper per Desktop", "on");
	await waitFor(() => kept().some((s) => s > 0), 3000, 150);
	const here = kept().find((s) => s > 0);
	if (!here) throw new Error("no desktop of its own was stored");
	await copy.close();
	assign("perDesktop", here, 999_999);
	await copy.launch();
	await waitFor(() => shown().length > 0, 8000, 200);
	await copy.settings("General");
	await copy.turn("Moving Wallpaper", "off");
	await waitFor(() => shown().length === 0, 4000, 150);
	notes.see(
		"wallpaper.off",
		`${count(shown().length, "window")}, ${count(kept().length, "desktop")} kept`,
	);
	await copy.turn("Moving Wallpaper", "on");
	await copy.press("AXButton", "=Remove");
	await waitFor(() => kept().length === 1, 4000, 150);
	const left = kept();
	notes.see(
		"wallpaper.removed",
		left.includes(here)
			? "this desktop kept"
			: `${count(left.length, "desktop")} kept`,
	);
	await copy.close();
	copy.setPref("movingWallpaper.enabled", "-bool", "false");
}

async function german(notes: Notes, copy: Copy): Promise<void> {
	copy.setDefault("AppleLanguages", "-array", "de");
	copy.setDefault("AppleLocale", "de_DE");
	await copy.launch({ env: { LANG: "de_DE.UTF-8" } });
	const titles = new Set<string>();
	const found: string[] = [];
	for (const title of ["Neues Fenster", "Neuer Tab", "Nach rechts teilen"]) {
		await copy.palette(title);
		if (
			copy.tree("AXStaticText", `=${title}`).length +
				copy.tree("AXButton", title).length >
			0
		)
			found.push(title);
	}
	for (const query of ["Fenster", "Tab", "teilen", "Schrift", "Ghostty"]) {
		copy.tries("set", "AXTextField", PALETTE_FIELD, query);
		await pause(700);
		for (const e of copy.tree("AXButton")) {
			const title = (e.title || e.label).split(", ")[0];
			if (title) titles.add(title);
		}
	}
	notes.see("german.titles", found.join(", ") || "none");
	const named = [...titles].filter((t) => /ghostty/i.test(t));
	notes.see("german.upstream", `${titles.size} rows, ${named.length} named`);
}

const extras: Steps = async (notes) => {
	const copy = theCopy();
	copy.config();
	for (const [id, steps] of [
		["EWS-token-menu", tokenMenu],
		["EWS-wallpaper", wallpaper],
		["IAC-locale-palette", german],
	] as const) {
		await notes.row(id, () => steps(notes, copy));
		if (copy.pid) await copy.close();
	}
};

// Group 6a, on the Debug build: menu items and keys only, no Apple event.

const ownClasses = (): string[] => {
	const found = run("/usr/bin/grep", [
		"-rhoE",
		"(final |@Observable |open |public )*class [A-Z][A-Za-z0-9]+",
		"yen-terminal/overlays/macos/Sources",
	]).stdout.match(/[A-Z][A-Za-z0-9]+$/gm);
	return [...new Set(found ?? [])].sort();
};

/** Open and close a split, the palette, the sidebar and Settings once; a step that does not happen ends the row. */
async function openAndClose(copy: Copy): Promise<void> {
	const field = PALETTE_FIELD;
	const until = async (what: string, check: () => boolean) => {
		if (!(await waitFor(check, 4000, 60))) throw new Error(`no ${what}`);
	};
	copy.item("File", "Split Right");
	await until("split", () => copy.terminals().length === 2);
	copy.item("File", "Close");
	await until("closed split", () => copy.terminals().length === 1);
	copy.item("View", "Command Palette*");
	await copy.find("AXTextField", field);
	copy.key(KEY.escape);
	await until(
		"closed palette",
		() => copy.tree("AXTextField", field).length === 0,
	);
	for (const want of ["1 shown", "0 shown"]) {
		copy.key(KEY.b, "command", "shift");
		await until(`sidebar with ${want}`, () => rail(copy) === want);
	}
	copy.item(APP_MENU, "Settings…");
	await until("Settings", () => copy.settingsTitle() !== "");
	copy.ax("close", copy.settingsTitle());
	await until("closed Settings", () => copy.settingsTitle() === "");
}

const memory: Steps = async (notes) => {
	const copy = theCopy();
	copy.config();
	copy.setPref("tabSidebarEnabled", "-bool", "true");
	await notes.row("EPV-memory-leaks", async () => {
		await copy.launch();
		await copy.front();
		const classes = ownClasses();
		const measure = async () => {
			// The undo of a closed split keeps its pane for 5 s.
			await pause(8000);
			const text = run("/usr/bin/leaks", [String(copy.pid)]).stdout;
			const bytes = text.match(
				/(\d+) leaks? for (\d+) total leaked bytes/,
			)?.[2];
			if (!bytes) throw new Error("leaks printed no total");
			const words = new Set(text.match(/[A-Z][A-Za-z0-9]+/g) ?? []);
			return { bytes, own: classes.filter((c) => words.has(c)) };
		};
		let done = 0;
		for (; done < 10; done += 1) await openAndClose(copy);
		const ten = await measure();
		for (; done < 50; done += 1) await openAndClose(copy);
		const fifty = await measure();
		notes.see("leaks.rounds", done);
		notes.see("leaks.bytes", `${ten.bytes} > ${fifty.bytes}`);
		notes.see("leaks.checked", classes.length);
		notes.see(
			"leaks.classes",
			fifty.own.length === 0 ? "0" : fifty.own.join(", "),
		);
	});
};

// Group 6c, on the shipped code, which `leaks` may not read.

const CYCLES = 8;

/** The lowest of 5 readings in 5 s, because a frame that is being drawn adds to one of them. */
async function footprint(pid: number): Promise<number> {
	const seen: number[] = [];
	for (let i = 0; i < 5; i += 1) {
		await pause(1000);
		const bytes = run("/usr/bin/footprint", [
			"-f",
			"bytes",
			"--noCategories",
			String(pid),
		]).stdout.match(/phys_footprint: (\d+) B/)?.[1];
		if (!bytes) throw new Error("footprint printed no total");
		seen.push(Number(bytes));
	}
	return Math.min(...seen);
}

/** The same start for both runs: a window in front that has drawn its first prompt. */
async function warm(copy: Copy): Promise<void> {
	await copy.launch();
	await copy.front();
	await openAndClose(copy);
	await pause(8000);
}

const shippedMemory: Steps = async (notes) => {
	const copy = theCopy();
	copy.config();
	copy.setPref("tabSidebarEnabled", "-bool", "true");
	await notes.row("EPV-memory-leaks", async () => {
		await warm(copy);
		const rounds: number[] = [];
		const cycles: number[] = [];
		let seconds = 0;
		while (rounds.length < 3) {
			const began = Date.now();
			let done = 0;
			for (; done < CYCLES; done += 1) await openAndClose(copy);
			// The undo of a closed split keeps its pane for 5 s.
			await pause(8000);
			rounds.push(await footprint(copy.pid));
			cycles.push(done);
			seconds = Math.ceil((Date.now() - began) / 1000);
		}
		await copy.close();
		await warm(copy);
		// Untouched for as long as round 3 took: what it adds by itself is the bound.
		const idle: number[] = [];
		const began = Date.now();
		const watched = () => Math.floor((Date.now() - began) / 1000);
		while (idle.length < 5 || watched() < seconds)
			idle.push(await footprint(copy.pid));
		notes.see("footprint.rounds", cycles.join(" "));
		notes.see("footprint.seconds", `${watched()} s, ${seconds} s`);
		notes.see("footprint.bytes", `${idle.join(" ")} > ${rounds.join(" ")}`);
	});
};

export const STEPS: Record<string, Steps> = {
	"0": probe,
	"1": launches,
	"2a": settingsPanes,
	"2b": settingsEffects,
	"3a": paneLooks,
	"3b": windowLooks,
	"3c": inPane,
	"4": extras,
	"6a": memory,
	"6c": shippedMemory,
};
