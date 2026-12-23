// The steps of group 8 of person checks (`_docs/16-rebuild.md` → Person checks):
// what a native test alone covered. A native test is built with the backend of
// the terminal, so it cannot compare 2 of them; these steps look from outside.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./host";
import { pause, waitFor } from "./interrupt";
import type { AxWindow, Copy } from "./person-copy";
import { headers, theCopy } from "./person-groups";
import type { Notes, Steps } from "./person-run";
import { procInfo } from "./run-guard-proc";

/** Virtual key codes of a US keyboard. */
const EQUAL = 24;
const ZERO = 29;

/** The terminals that a process holds open. */
const openTerminals = (pid: number): number =>
	run("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "/dev/ptmx"])
		.stdout.split("\n")
		.filter((line) => line.includes("/dev/ptmx")).length;

async function closedPanes(notes: Notes, copy: Copy): Promise<void> {
	const first = copy.focused();
	const second = await copy.split(first, "right");
	const third = await copy.split(second, "right");
	const names = new Map([
		[first, "first"],
		[second, "second"],
		[third, "third"],
	]);
	const shells = [first, second].map((id) => copy.shell(id).pid);
	const held = [openTerminals(copy.pid)];
	copy.tell(`focus terminal id "${first}"`);
	const focus: string[] = [];
	for (const id of [first, second]) {
		copy.tell(`close terminal id "${id}"`);
		await waitFor(() => copy.focused() !== id, 3000, 100);
		focus.push(names.get(copy.focused()) ?? "another");
	}
	notes.see("closed.focus", focus.join(", "));
	// An undo can bring a closed pane back for 5 s.
	await waitFor(() => openTerminals(copy.pid) === 1, 12_000, 500);
	held.push(openTerminals(copy.pid));
	notes.see("closed.terminals", held.join(" > "));
	const left = shells.filter((pid) => procInfo(pid) !== null).length;
	notes.see("closed.shells", `${left} of ${shells.length} left`);
}

async function shiftedSign(notes: Notes, copy: Copy): Promise<void> {
	const pane = copy.focused();
	const columns = async () => (await copy.grid(pane)).split("x")[0];
	await copy.front();
	const seen = [await columns()];
	for (const [code, ...modifiers] of [
		[EQUAL, "command", "shift"],
		[ZERO, "command"],
	] as const) {
		copy.key(code, ...modifiers);
		await pause(600);
		seen.push(await columns());
	}
	notes.see("sign.columns", seen.join(" > "));
}

type Color = [number, number, number];

/** The mean color of the part of the window's picture at these points from its top left corner. */
function colorAt(
	copy: Copy,
	png: string,
	window: AxWindow,
	[x, y, w, h]: AxWindow["frame"],
): Color {
	const [, , width, height] = window.frame;
	const { red, green, blue } = copy.image<Record<string, number>>(
		"look",
		png,
		String(x / width),
		String(y / height),
		String(w / width),
		String(h / height),
	);
	return [red ?? 0, green ?? 0, blue ?? 0];
}

/** The color of the terminal, then of the title bar, the sidebar and a pane header, each where nothing else is drawn. */
async function chromeColors(copy: Copy, name: string): Promise<string> {
	await pause(1000);
	const window = copy.window();
	const png = copy.shot(copy.windowId(window.frame), name);
	const pane = copy.terminals()[0];
	if (!pane || headers(copy).length !== 2)
		throw new Error("the window shows no 2 panes with their headers");
	const [left, top] = window.frame;
	const [x, y, width, height] = pane.frame;
	const spots: AxWindow["frame"][] = [
		[x - left + width / 2, y - top + height / 2, 60, 60],
		[110, 12, 60, 16],
		[100, y - top + height / 2, 60, 60],
		[x - left + width / 2, y - top - 22, 60, 12],
	];
	return spots
		.map((spot) => colorAt(copy, png, window, spot).map(Math.round).join(","))
		.join(" ");
}

const THEME = "Atom One Dark";

async function chrome(notes: Notes, copy: Copy): Promise<void> {
	const over = (color: string) =>
		copy.config(`theme = ${THEME}`, `background = ${color}`);
	copy.setPref("tabSidebarEnabled", "-bool", "true");
	copy.setPref("tabSidebarPresentationMode", "persistent");
	copy.setPref("tabSidebarPersistentVisible", "-bool", "true");
	copy.setPref("splitPaneLabelsEnabled", "-bool", "true");
	over("#702020");
	await copy.launch();
	await copy.split(copy.focused(), "right");
	notes.see("chrome.start", await chromeColors(copy, "chrome-start"));
	over("#206020");
	copy.tell(
		`perform action "reload_config" on terminal id "${copy.focused()}"`,
	);
	notes.see("chrome.reload", await chromeColors(copy, "chrome-reload"));
}

async function themes(notes: Notes, copy: Copy): Promise<void> {
	const dir = join(copy.home, ".config/yen/themes");
	mkdirSync(dir, { recursive: true });
	// The same name as a theme of the app, with another background.
	writeFileSync(join(dir, THEME), "background = #1030a0\n");
	copy.config("theme = Dracula", "background = #702020");
	await copy.launch();
	await copy.settings("Appearance");
	const tiles = () =>
		copy
			.tree("AXButton")
			.filter((e) => e.label !== "" && e.help === e.label)
			.map((e) => e.label);
	await waitFor(() => tiles().length > 3, 4000, 150);
	const all = tiles();
	notes.see("themes.first", all.slice(0, 3).join(", "));
	notes.see("themes.named", all.filter((t) => t === THEME).length);
	await copy.press("AXButton", `=${THEME}`);
	const want = `theme = ${THEME}`;
	notes.see("themes.file", await copy.configSays(want, "theme", "background"));
	copy.ax("close", copy.settingsTitle());
	await pause(1000);
	const window = copy.window();
	const png = copy.shot(copy.windowId(window.frame), "theme");
	const [, , width, height] = window.frame;
	const middle: AxWindow["frame"] = [width / 2, height / 2, 60, 60];
	notes.see(
		"themes.color",
		colorAt(copy, png, window, middle).map(Math.round).join(","),
	);
}

const outside: Steps = async (notes) => {
	const copy = theCopy();
	// "+" must find its own binding, not the one of "=". Command + = says nothing here, because macOS lets it choose a menu item whose key is "+".
	copy.config("keybind = super+==unbind");
	await copy.launch();
	await notes.row("EWS-shift-optional-symbols", () => shiftedSign(notes, copy));
	await notes.row("EWS-closed-pane-released", () => closedPanes(notes, copy));
	await copy.close();
	await notes.row("EWS-chrome-appearance", () => chrome(notes, copy));
	if (copy.pid) await copy.close();
	await notes.row("EWS-theme-catalog", () => themes(notes, copy));
};

export const OUTSIDE_STEPS: Record<string, Steps> = { "8": outside };
