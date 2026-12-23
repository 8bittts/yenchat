// The acceptance rows that a script proves by driving the verify copy on this
// Mac's screen (`_docs/16-rebuild.md` → Person checks): which group proves which
// row, the value that each reading must have, and the committed record.
// `person-groups.ts`, `person-groups-hosts.ts` and `person-groups-outside.ts` do
// the steps and only write down what they read; this file alone decides what a reading means, so
// `130-person-checks.ts --check` can judge the record again with no app.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import type { Ends } from "./release-gates";
import { copyMachos, type WindowFacts } from "./window-checks";

export const PERSON_RECORD = "rebuild/person-checks.json";
export const PERSON_SCRIPT = "scripts/rebuild/130-person-checks.ts";
/** Nobody touched the Mac for this long before a group starts or acts. */
export const IDLE_SECONDS = 300;

export type Values = Record<string, string>;

export interface Fact {
	key: string;
	/** The whole value, a pattern of it, or a rule. */
	want: string | RegExp | ((value: string) => boolean);
	/** What the value shows, for a person who reads a finding. */
	says: string;
}

export interface Group {
	title: string;
	/** The longest run so far with room to spare; the run waits for a gap of this length between two session checks. */
	seconds: number;
	app: "none" | "verify" | "debug";
	rows: Record<string, Fact[]>;
	/** Why the group does not run without a word from the lead. */
	asks?: string;
	/** The group starts only in a virtual Mac, whatever it is allowed. */
	guest?: true;
}

const f = (key: string, want: Fact["want"], says: string): Fact => ({
	key,
	want,
	says,
});

const numbers = (value: string): number[] =>
	(value.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
/** The numbers of the value in this relation; a value with another count of numbers fails. */
const relation =
	(count: number, holds: (...n: number[]) => boolean) =>
	(value: string): boolean => {
		const n = numbers(value);
		return n.length === count && holds(...n);
	};
/** `<state> | <state>`: both are the same, and the state is this one. */
const unchanged =
	(state: RegExp) =>
	(value: string): boolean => {
		const [before, after, ...more] = value.split(" | ");
		return more.length === 0 && before === after && state.test(before ?? "");
	};
/** The greatest rise between a reading and a later one. */
const rise = (readings: number[]): number =>
	Math.max(
		0,
		...readings.flatMap((from, i) =>
			readings.slice(i + 1).map((to) => to - from),
		),
	);
/** The rounds of 6c, and the cycles in each. */
export const ROUNDS = 6;
export const CYCLES = 8;
const PAGE = 16_384;
/**
 * One reading after each round. Caches fill in the first rounds, and what a cycle
 * leaves behind never ends, so the last 3 readings may rise by less than one page
 * of memory for each cycle between them.
 */
const levelsOff = (value: string): boolean => {
	const readings = numbers(value);
	return (
		readings.length === ROUNDS &&
		readings.every((n) => n > 0) &&
		rise(readings.slice(-3)) < 2 * CYCLES * PAGE
	);
};
/** The percent of the upper and of the lower half of a cell that a block cursor fills. */
const block = (upper = 0, lower = 0): boolean => upper >= 95 && lower >= 95;
/**
 * The same 2 numbers for a block, then for the engine's lock in its place. The
 * lock fills 12 to 45 and 67 to 88 percent at 12 to 15 pt; every other cursor
 * fills both halves alike, or the upper one not at all.
 */
const lock = relation(
	4,
	(u, l, upper, lower) =>
		block(u, l) &&
		upper >= 5 &&
		upper <= 60 &&
		lower >= 55 &&
		lower <= 95 &&
		lower - upper >= 20,
);
const near = (a: number, b: number, by = 4): boolean => Math.abs(a - b) <= by;
/**
 * 4 colors as red, green and blue: the terminal, then the title bar, the sidebar
 * and a pane header. The strong channel tells the color of config.yen from the
 * theme's, and the chrome has the terminal's color, not one that looks like it.
 */
const chromeIn = (strong: 0 | 1 | 2) =>
	relation(12, (...n) => {
		const pane = n.slice(0, 3);
		const rest = pane.filter((_, i) => i !== strong);
		return (
			rest.every((value) => (pane[strong] ?? 0) - value > 40) &&
			n.every((value, i) => near(value, pane[i % 3] ?? 0, 6))
		);
	});

export const PANES = [
	"Appearance",
	"General",
	"Notifications",
	"Dictation",
	"Shortcuts",
];
export const SIDEBAR_OFF =
	"Tab Sidebar is off — enable it in Settings › General";

/** No look while the floating sidebar is out of sight, and 1 at once when it is back, because the data is old by then. */
const AWAY = "0 runs in 35 s, then 1 run";

/** The groups whose preference names `EPV-preferences-domain` needs. */
export const KEY_GROUPS = [
	"0",
	"1",
	"2a",
	"2b",
	"3a",
	"3b",
	"3c",
	"4",
	"5a",
	"5b",
	"5c",
	"5e",
	"5f",
	"5g",
	"8",
];

export const GROUPS: Record<string, Group> = {
	cli: {
		title: "The copy's own list of default settings; no window",
		seconds: 5,
		app: "none",
		rows: {
			"IAC-undo-timeout-default": [
				f("undo.default", "undo-timeout = 5s", "the default undo time"),
			],
		},
	},
	"0": {
		title: "Whether a script can drive the palette and Settings at all",
		seconds: 200,
		app: "verify",
		rows: {
			probe: [
				f("probe.query", /^(set|typed)$/, "how the palette took a query"),
				f("probe.rows", /Settings: Shortcuts/, "the rows of that query"),
				f("probe.pressed", "Shortcuts", "the pane that the row opened"),
				f("probe.popup", "Menlo", "a pop-up chosen in Settings"),
				f("probe.switch", "off > on", "a switch pressed in Settings"),
			],
		},
	},
	"1": {
		title: "Launches: a bad config line, open folders, a long socket path",
		seconds: 75,
		app: "verify",
		rows: {
			"EPV-untrusted-config": [
				f(
					"errors.window",
					"Configuration Errors",
					"the window that opens for a bad config.yen",
				),
				f("errors.text", /no-such-key/, "the bad line is named"),
				f("errors.pane", "answers", "the pane works beside it"),
			],
			"EPV-crash-records-private": [
				f("folders.before", "755 755", "the state and cache folders, opened"),
				f("folders.after", "700 700", "the same folders after a launch"),
			],
			"ESS-long-socket-path-stays-ephemeral": [
				f("short.session", "1 socket, under zmx", "the control: a short path"),
				f(
					"long.bytes",
					relation(1, (n) => n > 103),
					"the long socket path",
				),
				f("long.session", "0 sockets, under the app", "the same with it"),
				f("long.windows", "1 window, 0 dialogs", "nothing else opened"),
				f("long.pane", "answers", "the shell works"),
			],
		},
	},
	"2a": {
		title: "Settings: the panes, the last pane, the font and the cursor",
		seconds: 160,
		app: "verify",
		rows: {
			"EWS-settings-panes": [
				f("panes.order", PANES.join(", "), "the switcher from left to right"),
				...PANES.map((pane) =>
					f(
						`panes.${pane}`,
						`${pane}, ${pane === "Appearance" ? "themes" : "no themes"}`,
						`what "Settings: ${pane}" in the palette opened`,
					),
				),
			],
			"EWS-settings-last-pane": [
				f("last.first", "Appearance, stored nothing", "the first open"),
				f("last.again", "Dictation, stored dictation", "after a relaunch"),
			],
			"EWS-appearance-font": [
				f("font.file", "font-family = Menlo, font-size = 15", "config.yen"),
				f("font.preview", /Menlo 15 point$/, "the preview"),
				f(
					"font.columns",
					relation(2, (before, after) => after > 0 && after < before),
					"the columns of the open terminal, before and after",
				),
			],
			"EWS-appearance-cursor": [
				f(
					"cursor.file",
					"cursor-style = bar, cursor-style-blink = false",
					"config.yen",
				),
				f(
					"cursor.width",
					relation(2, (block, bar) => bar > 0 && bar * 2 < block),
					"the pixels that blink: the block, then the bar",
				),
				f(
					"cursor.steady",
					relation(2, (blinking, off) => blinking > 0 && off === 0),
					"the frames that differ: with blink on, then off",
				),
			],
		},
	},
	"2b": {
		title: "Settings: opacity, an error notice, and the windows of a relaunch",
		seconds: 280,
		app: "verify",
		rows: {
			"EWS-appearance-opacity": [
				f("opacity.file", "background-opacity = 0.80", "config.yen"),
				f(
					"opacity.alpha",
					relation(
						3,
						(before, after, relaunched) =>
							before === 255 && near(after, 204) && near(relaunched, 204),
					),
					"the window's alpha: before, after the change, after a relaunch",
				),
			],
			"EWS-settings-status-notice": [
				f(
					"notice.text",
					/(failed|permission|could not|couldn.t|can.t)/i,
					"the notice for a config.yen of mode 000",
				),
				f(
					"notice.warm",
					relation(1, (n) => n > 20),
					"its colored symbol",
				),
				f("notice.said", "the same text", "what VoiceOver is given"),
				f("notice.stays", "shown after 8 s", "an error waits for its answer"),
				f("notice.dismissed", "gone", "after Dismiss message"),
				f("notice.file", "same bytes", "config.yen"),
			],
			"EWS-config-window-save-state": [
				f(
					"windows.file",
					"never > never, absent > absent",
					"window-save-state over a change in Settings: with the line, and without it",
				),
				f(
					"windows.layout",
					unchanged(/^2 windows: .*1 tab of 2.*2 tabs of 1,1/),
					"windows, tabs, panes and frames before and after the relaunch",
				),
			],
		},
	},
	"3a": {
		title: "Pane style, pane labels, layouts and the border",
		seconds: 170,
		app: "verify",
		rows: {
			"EWS-pane-style": [
				f(
					"style.gap",
					relation(
						2,
						(comfortable, compact) => comfortable >= 4 && compact <= 1,
					),
					"the points between 2 panes without a border: Comfortable, then Compact",
				),
				f(
					"style.divider",
					/^\d+% > \d+%$/,
					"the divider of Compact, before and after a step",
				),
				f(
					"style.grids",
					unchanged(/^\d+x\d+ \d+x\d+ \d+x\d+$/),
					"the grids of 3 panes over a change of focus",
				),
				f("style.top", /^Single .* split /, "31-check-pane-top.py"),
				f("style.corners", "4 corners clear", "32-check-pane-clearance.py"),
			],
			"EWS-pane-labels": [
				f("labels.on", /^2 headers: .+/, "the headers with their folders"),
				f(
					"labels.icon",
					relation(1, (n) => n > 10),
					"the pixels of its icon",
				),
				f("labels.off", "0 headers", "Pane Labels off"),
				f("labels.renamed", "build", "the new name of a header"),
				f("labels.undone", "build", "after that pane closed and came back"),
				f("labels.relaunched", "build", "after a relaunch"),
			],
			"EWS-split-layouts": [
				f("layouts.quad", "2 > 5 > 2", "the panes: 2, Quad in one, one undo"),
				f("layouts.single", "2 > 2 > 1", "Single Pane pressed 2 times"),
				f("layouts.settings", "1 > 1", "a layout key while Settings is key"),
			],
			"EWS-border-rendering": [
				f(
					"border.follows",
					"left > right",
					"the half with the outline as the focus moves",
				),
				f(
					"border.header",
					relation(2, (outline, header) => outline < header),
					"the top of the outline and of the header",
				),
				f("border.corners", "left right", "30-check-outline-corners.py"),
				f(
					"border.full",
					relation(2, (window, full) => window > 0 && full === 0),
					"the outline's pixels in a window and in full screen",
				),
				f(
					"border.quick",
					relation(1, (n) => n === 0),
					"its pixels in the Quick Terminal",
				),
				f("border.click", /^\d+;\d+$/, "the cell that a click on it reached"),
			],
		},
	},
	"3b": {
		title: "Window rules, the sidebar's modes and one image for the window",
		seconds: 170,
		app: "verify",
		rows: {
			"EWS-window-rules": [
				f(
					"rules.frames",
					"6 of 6 inside the visible frame",
					"Fill then Center, 3 times",
				),
				f(
					"rules.drift",
					unchanged(/^-?\d+,-?\d+ \d+x\d+$/),
					"the frame after the first and the last Center",
				),
			],
			"EWS-tab-sidebar-modes": [
				f("sidebar.off", `enabled 0, ${SIDEBAR_OFF}`, "Off, then its shortcut"),
				f("sidebar.floating", "transient, 1 shown", "Floating"),
				f("sidebar.docked", "persistent, 1 shown", "Docked"),
				f("sidebar.shown", "1 shown", "a relaunch with the rail visible"),
				f("sidebar.hidden", "0 shown", "a relaunch with the rail hidden"),
			],
			"EWS-background-image-scope": [
				f(
					"image.each",
					"red blue red blue",
					"the halves of 2 panes with Each Pane",
				),
				f("image.whole", "red red blue blue", "with Whole Window"),
				f(
					"image.titlebar",
					relation(1, (n) => n > 20),
					"the image behind the title bar",
				),
				f("image.relaunched", "red red blue blue", "after a relaunch"),
				f("image.back", "red blue red blue", "Each Pane again"),
				f("image.file", "background-image", "the image keys of config.yen"),
			],
		},
	},
	"3c": {
		title: "File browser, password mark, inspector and right click",
		seconds: 150,
		app: "verify",
		rows: {
			"EWS-file-browser-open": [
				f("browser.title", /^YEN: .*\/work$/, "the title of the pane"),
				f("browser.typed", "discarded", "the text at the prompt"),
				f("browser.none", "0 windows, alive", "the same with no window"),
			],
			"ESS-password-detection-in-session": [
				f("password.ephemeral", "no > yes > no", "secure input in a pane"),
				f("password.session", "no > yes", "secure input in a session"),
				f("password.control", "no", "the session without its tty file"),
				f("password.ephemeral_mark", lock, "the cursor of the pane"),
				f("password.session_mark", lock, "the cursor of the session"),
				f(
					"password.control_mark",
					relation(
						4,
						(u, l, upper, lower) => block(u, l) && block(upper, lower),
					),
					"the cursor of the session without its tty file",
				),
			],
			"IAC-terminal-inspector": [
				f(
					"inspector.height",
					relation(
						3,
						(before, open, closed) => open < before && closed === before,
					),
					"the terminal's height: before, open, closed",
				),
				f("inspector.crashes", "0 records", "the crash folder"),
			],
			"IAC-right-click-selection": [
				f("click.before", "nothing", "the selection before"),
				f("click.word", "nothing", "the selection after"),
				f("click.menu", /^Paste, /, "the items of its menu"),
				f(
					"click.kept",
					/^the same, Copy, Paste, /,
					"with all the text selected: the selection after, and the menu",
				),
			],
		},
	},
	"4": {
		title: "Token menu, moving wallpaper and the palette in German",
		seconds: 280,
		app: "verify",
		rows: {
			"EWS-token-menu": [
				f("tokens.item", /: 1,500 from 2 of 4 sources$/, "the menu bar item"),
				f("tokens.panel", "Claude Code, Codex", "the tools in its panel"),
				f("tokens.position", /^Verified all four /, "37-check-token-panel"),
				f("tokens.cli", "1500", "`yen usage --json` for today"),
				f("tokens.off", "0 items, no report", "Show Token Usage off"),
			],
			"EWS-wallpaper": [
				f(
					"wallpaper.window",
					relation(1, (n) => n === 1),
					"the levels between the desktop and the clip",
				),
				f(
					"wallpaper.moves",
					relation(1, (n) => n > 0),
					"the pixels that change in half a second",
				),
				f("wallpaper.sound", "muted", "the clip's sound"),
				f("wallpaper.showing", "clip.mov", "the name in Settings"),
				f("wallpaper.off", "0 windows, 2 desktops kept", "the switch off"),
				f("wallpaper.removed", "1 desktop kept", "Remove, then per desktop"),
			],
			"IAC-locale-palette": [
				f(
					"german.titles",
					"New Window, New Tab, Split Right",
					"3 titles of the engine",
				),
				f(
					"german.upstream",
					relation(2, (rows, named) => rows > 20 && named === 0),
					"the rows read, and those that name the upstream product",
				),
			],
		},
	},
	"5a": {
		title: "Hosts: how often YEN looks for Macs",
		seconds: 350,
		app: "verify",
		rows: {
			"EPV-discovery-on-request": [
				f("looks.closed", "0", "the runs of the stand-in with Hosts closed"),
				f("looks.first", "1", "the runs just after Hosts opened"),
				f(
					"looks.open",
					relation(2, (runs, seconds) => runs >= 2 && runs <= 2 + seconds / 30),
					"the runs, and the seconds that Hosts stayed open",
				),
				f("looks.parent", "the copy", "who started each run"),
			],
		},
	},
	"5e": {
		title: "Hosts: when the section of the docked sidebar looks",
		seconds: 200,
		app: "verify",
		rows: {
			"ESS-hosts-sidebar-section": [
				f("section.new", "Collapsed, 0 runs", "a new sidebar"),
				f("section.expanded", "Expanded, 1 run", "after one press"),
				f("section.background", "0 runs in 35 s", "in a background tab"),
				f("section.minimized", "0 runs in 35 s", "in a minimized window"),
				f("section.space", "0 runs in 35 s", "behind a full screen window"),
				f(
					"section.back",
					relation(1, (n) => n > 0),
					"the control: the runs once it shows again",
				),
			],
		},
	},
	"5f": {
		title: "Hosts: when the section of the floating sidebar looks",
		seconds: 520,
		app: "verify",
		rows: {
			"ESS-hosts-sidebar-section": [
				f("floating.new", "Collapsed, 0 runs", "a new sidebar"),
				f("floating.expanded", "Expanded, 1 run", "after one press"),
				f(
					"floating.tab",
					relation(
						3,
						(sections, runs, seconds) =>
							sections === 1 && runs >= 1 && runs <= 1 + seconds / 30,
					),
					"with a background tab: the 1 section, which goes with the front tab, and its runs",
				),
				f("floating.background", AWAY, "with YEN in the background, then back"),
				f("floating.minimized", AWAY, "in a minimized window, then back"),
				f(
					"floating.settings",
					AWAY,
					"with Settings as the key window, then back",
				),
				f("floating.space", AWAY, "behind a full screen window, then back"),
			],
		},
	},
	"5b": {
		title: "Hosts: a pane on another Mac, its splits and a lost link",
		seconds: 80,
		app: "verify",
		rows: {
			"ESS-remote-pane-open-or-focus": [
				f("attach.first", "1 tab > 2 tabs", "the first choice of a session"),
				f(
					"attach.command",
					/sessions attach --host \S+ [0-9A-F-]{36}$/,
					"the command of its pane",
				),
				f(
					"attach.second",
					"2 tabs, the same pane",
					"the second, from the other tab",
				),
			],
			"ESS-remote-pane-split-is-local": [
				f("split.shell", "local zsh", "the shell of a split of that pane"),
				f("split.label", "no host", "its header"),
			],
			"EPV-no-listener": [
				f(
					"listen.zmx",
					/^[1-9]\d* of zmx, 1 of the copy$/,
					"what was looked at",
				),
				f("listen.control", "1", "a listener of the test that lsof finds"),
				f("listen.found", "0", "the listeners of those processes"),
			],
			"ESS-reconnecting-mark-tab": [
				f("mark.before", /^Remote session on /, "the row with a link"),
				f("mark.lost", /^Reconnecting to /, "the row after the link is cut"),
				f("mark.after", /^Remote session on /, "the row after it is back"),
				f("mark.bar", "0", "progress bars in the pane"),
				f("mark.quiet", "no mark", "with progress-style = false"),
			],
		},
	},
	"5c": {
		title: "Hosts: quit and relaunch with a pane on another Mac",
		seconds: 90,
		app: "verify",
		rows: {
			"ESS-quit-skips-remote-pane": [
				f("quit.asked", "no question", "Quit with only a remote pane"),
				f("quit.peer", "detached", "the session on the other Mac"),
			],
			"ESS-remote-pane-restore": [
				f("restore.command", / --retry-unreachable /, "the restored pane"),
				f("restore.waited", /^\d+ s without a peer$/, "the peer started late"),
				f("restore.attached", "attached", "the session after that"),
				f("restore.window", "1 window, 1 tab", "what came back"),
			],
		},
	},
	"5g": {
		title: "Hosts: closing a pane, a tab and a window on another Mac",
		seconds: 110,
		app: "verify",
		rows: {
			"ESS-remote-close-no-confirmation": [
				f(
					"closing.tab",
					"no question, 2 tabs > 1 tab",
					"Close Tab on a tab with only a remote pane",
				),
				f("closing.session", "detached", "its session on the other Mac"),
				f(
					"closing.mixed",
					"a question, 2 tabs > 2 tabs",
					"the control: Close Tab beside a local process, then Cancel",
				),
				f(
					"closing.pane",
					"no question, 2 panes > 1 pane",
					"Close on the remote pane of that tab",
				),
				f(
					"closing.window",
					"no question, 2 windows > 1 window",
					"Close Window on a window with only a remote pane",
				),
			],
		},
	},
	"5d": {
		title: "Hosts: the rows that only type a command",
		seconds: 60,
		app: "verify",
		guest: true,
		asks: "never on the operator's Mac, because the app puts each command on the clipboard for a moment and a restore can lose what was there; a person does this row in the guest sitting",
		rows: {
			"ESS-hosts-action-rows-type-only": [
				f("typed.trust", /^ssh 192\.0\.2\.\d+$/, "Trust the Host Key"),
				f("typed.key", /^ssh-copy-id 192\.0\.2\.\d+$/, "Set Up Key Sign-In"),
				f("typed.approve", /^ssh 192\.0\.2\.\d+$/, "Approve in Tailscale"),
				f(
					"typed.failed",
					/^yen sessions list --host 192\.0\.2\.\d+$/,
					"Could Not List Sessions",
				),
				f("typed.ran", "0", "the commands that ran"),
				f("typed.remote", "nothing", "with a remote pane in focus"),
			],
		},
	},
	"6a": {
		title: "Memory after 50 rounds, on the Debug build",
		seconds: 240,
		app: "debug",
		rows: {
			"EPV-memory-leaks": [
				f("leaks.rounds", "50", "the rounds done"),
				f(
					"leaks.bytes",
					relation(2, (ten, fifty) => ten >= 0 && fifty <= ten),
					"the leaked bytes after round 10 and round 50",
				),
				f("leaks.classes", "0", "the leaked classes of YEN's own code"),
				f(
					"leaks.checked",
					relation(1, (n) => n > 100),
					"YEN's own classes that were looked for",
				),
			],
		},
	},
	"6c": {
		title: "Memory over 6 equal rounds, on the shipped code",
		seconds: 340,
		app: "verify",
		rows: {
			"EPV-memory-leaks": [
				f("footprint.bytes", levelsOff, "the reading after each round"),
			],
		},
	},
	"6b": {
		title: "The preference keys that the other groups left; no window",
		seconds: 5,
		app: "none",
		rows: {
			"EPV-preferences-domain": [
				f(
					"keys.groups",
					(value) => KEY_GROUPS.every((g) => value.split(", ").includes(g)),
					"the groups whose keys were read",
				),
				f(
					"keys.count",
					relation(1, (n) => n > 10),
					"the keys read",
				),
				f("keys.other", "none", "the keys outside the 2 prefixes and macOS's"),
			],
		},
	},
	"8": {
		title: "Closed panes, a shifted sign, chrome colors and themes",
		seconds: 120,
		app: "verify",
		rows: {
			"EWS-shift-optional-symbols": [
				f(
					"sign.columns",
					relation(3, (start, plus, reset) => plus < start && reset === start),
					"the columns: at first, after Command + Shift + =, after Command + 0",
				),
			],
			"EWS-closed-pane-released": [
				f(
					"closed.focus",
					"second, third",
					"the pane with the focus after the first closed, and after the second",
				),
				f(
					"closed.terminals",
					"3 > 1",
					"the terminals that the copy holds open: with 3 panes, and once 2 closed ones cannot come back",
				),
				f("closed.shells", "0 of 2 left", "the shells of the closed panes"),
			],
			"EWS-chrome-appearance": [
				f(
					"chrome.start",
					chromeIn(0),
					"the terminal, title bar, sidebar and header with a red background over a theme",
				),
				f("chrome.reload", chromeIn(1), "the same after a reload to green"),
			],
			"EWS-theme-catalog": [
				f(
					"themes.first",
					"YEN, Retro Terminal, CutePretzel",
					"the first themes of the dock",
				),
				f("themes.named", "1", "the themes with the name of the user's copy"),
				f(
					"themes.file",
					"theme = Atom One Dark",
					"theme and background in config.yen after a click",
				),
				f(
					"themes.color",
					relation(3, (r, g, b) => b - r > 60 && b - g > 60),
					"the terminal: the blue of the user's copy, not the gray of the app's",
				),
			],
		},
	},
	"7": {
		title: "A session on a second Mac",
		seconds: 120,
		app: "verify",
		asks: "it contacts the second Mac, so it waits until no guest runs there",
		rows: {
			"ESS-two-mac-end-to-end": [
				f("peer.commit", /^[0-9a-f]{7}$/, "the build staged on that Mac"),
				f("peer.listed", "1 row", "the session in Hosts"),
				f("peer.attached", "1 tab > 2 tabs", "the choice of that row"),
				f("peer.program", "the staged one", "the program that served it"),
				f("peer.removed", "removed", "the staged folder after the run"),
			],
		},
	},
};

/** A preference name that YEN or macOS owns. `SecureInput` comes from Ghostty and keeps its name. */
const OWN_KEY = /^(com\.yenchat\.yen\.|YENNotification)/;
const SYSTEM_KEY =
	/^(NS|Apple|SU[A-Z]|com\.apple\.|AK|WebKit|MetalForce|_HI|CGFont|KB_|TB |TSM|userNotificationsAlertStyle)/;

/** The keys that are neither YEN's, nor macOS's, nor the one that is named. */
export function otherKeys(keys: string[]): string[] {
	return keys.filter(
		(k) => !OWN_KEY.test(k) && !SYSTEM_KEY.test(k) && k !== "SecureInput",
	);
}

export interface PersonRun {
	/** The commit in the app's Info.plist. */
	commit: string;
	/** The digest of every Mach-O file of the copy without its signature, or of the Debug build's sources. */
	code: string;
	/** What was read, by key. */
	values: Values;
	/** Why a row's steps stopped, by row. */
	faults: Record<string, string>;
	/** The names of the copy's preferences when the group ended. */
	keys: string[];
	end: {
		idle_at_start: number;
		seconds: number;
		stopped_by: string;
		prefs: "restored" | "not touched" | "not restored";
		/** Whether anything wrote to the clipboard during the run. */
		clipboard: "unchanged" | "changed" | "not read";
		/** What the guards found after the run. */
		problems: string[];
	};
}

/** What group 6b reads: the names of the preferences that the groups on the verify copy left. */
export function keyValues(groups: Record<string, PersonRun>): Values {
	const read = Object.entries(groups).filter(
		([id, run]) => GROUPS[id]?.app === "verify" && run.keys.length > 0,
	);
	const all = [...new Set(read.flatMap(([, run]) => run.keys))].sort();
	return {
		"keys.groups": read
			.map(([id]) => id)
			.sort()
			.join(", "),
		"keys.count": String(all.length),
		"keys.other": otherKeys(all).join(", ") || "none",
	};
}

export interface PersonRecord {
	/** The commit of the candidate. */
	commit: string;
	groups: Record<string, PersonRun>;
}

/** The digest that a copy of the candidate must have. */
export function copyCode(unsigned: Record<string, string>): string {
	return sha256(canonicalJson(copyMachos(unsigned)));
}

const holds = ({ want }: Fact, value: string): boolean =>
	typeof want === "string"
		? value === want
		: want instanceof RegExp
			? want.test(value)
			: want(value);

/** Why the values do not prove the row; empty when they do. */
export function rowReasons(
	id: string,
	facts: Fact[],
	run: PersonRun,
): string[] {
	const fault = run.faults[id];
	return [
		...(fault ? [`its steps stopped: ${fault}`] : []),
		...facts.flatMap((fact) => {
			const value = run.values[fact.key];
			if (value === undefined) return [`${fact.key} was not read`];
			return holds(fact, value)
				? []
				: [`${fact.key} (${fact.says}) is "${value}"`];
		}),
	];
}

/** The ends that count: a run whose copy ended in another way proves nothing. */
export const QUIT = ["no app", "apple-event-quit-by-pid", "quit by the test"];

/** Why a whole run proves nothing: another build, or an end that was not clean. */
export function runReasons(
	id: string,
	run: PersonRun,
	facts: WindowFacts,
): string[] {
	const app = GROUPS[id]?.app;
	const code = app === "debug" ? facts.host_inputs : copyCode(facts.unsigned);
	const { end } = run;
	const checks: [boolean, string][] = [
		[
			app === "debug" || facts.commit.startsWith(run.commit),
			"it ran another commit",
		],
		[run.commit.length >= 7, "it names no commit"],
		[run.code === code, "the app is not the candidate"],
		[
			app === "none" || end.idle_at_start >= IDLE_SECONDS,
			"the operator was at the Mac when it started",
		],
		[
			app === "none" || QUIT.includes(end.stopped_by),
			`the copy ended by ${end.stopped_by}`,
		],
		[end.prefs !== "not restored", "the copy's preferences were not restored"],
		[
			app === "none" || end.clipboard === "unchanged",
			`the clipboard was ${end.clipboard}`,
		],
		...end.problems.map((p): [boolean, string] => [false, p]),
	];
	return checks.filter(([ok]) => !ok).map(([, why]) => why);
}

/** Every group or key that the plan does not know, and each run that proves nothing. */
export function personFindings(
	record: PersonRecord | null,
	facts: WindowFacts,
): string[] {
	if (!record) return [];
	return [
		...(record.commit === facts.commit
			? []
			: ["the record is of another candidate"]),
		...privateTokenFindings(canonicalJson(record), {
			privacy: machinePrivacyContext(),
			forbid: [],
		}).map((f) => `it holds a private value: ${f.problem}`),
		...Object.entries(record.groups).flatMap(([id, run]) => {
			const group = GROUPS[id];
			if (!group) return [`no group ${id}`];
			const known = Object.values(group.rows)
				.flat()
				.map((fact) => fact.key);
			return [
				...runReasons(id, run, facts),
				...Object.keys(run.values)
					.filter((key) => !known.includes(key))
					.map((key) => `it holds a value ${key} that no row reads`),
				...(id === "6b" &&
				canonicalJson(run.values) !== canonicalJson(keyValues(record.groups))
					? ["its values are not those of the groups in this record"]
					: []),
				...Object.keys(run.faults)
					.filter((row) => !(row in group.rows))
					.map((row) => `it names a row ${row} that is not its own`),
			].map((why) => `group ${id}: ${why}`);
		}),
	];
}

/** Each row of the plan with the reasons why it is still open; none when it is proved. */
export function rowStates(
	record: PersonRecord | null,
	facts: WindowFacts,
): { group: string; row: string; open: string[] }[] {
	return Object.entries(GROUPS).flatMap(([group, plan]) =>
		Object.entries(plan.rows).map(([row, wants]) => {
			const run = record?.commit === facts.commit && record.groups[group];
			if (!run) return { group, row, open: ["the group has not run"] };
			return {
				group,
				row,
				open: [
					...runReasons(group, run, facts),
					...rowReasons(row, wants, run),
				],
			};
		}),
	);
}

export const groupWait = (group: string): string =>
	`run ${PERSON_SCRIPT} --group ${group}`;

/** The groups that together prove a row. */
export function groupsOf(row: string): string[] {
	const found = Object.keys(GROUPS).filter(
		(id) => row in (GROUPS[id]?.rows ?? {}),
	);
	if (found.length === 0) throw new Error(`no group proves ${row}`);
	return found;
}

/** For each proved row, the wait that the record ends and the values that end it. */
export function personEnds(
	record: PersonRecord | null,
	facts: WindowFacts,
): Record<string, Ends> {
	const ends: Record<string, Ends> = {};
	for (const { group, row, open } of rowStates(record, facts)) {
		if (open.length > 0) continue;
		const read = GROUPS[group]?.rows[row] ?? [];
		const values = record?.groups[group]?.values ?? {};
		const by = read.map((fact) => `${fact.key} "${values[fact.key]}"`);
		ends[row] = {
			...ends[row],
			[groupWait(group)]: {
				file: PERSON_RECORD,
				by: `group ${group}: ${by.join("; ")}`,
			},
		};
	}
	return ends;
}

export function readPersonRecord(root: string): PersonRecord | null {
	const path = join(root, PERSON_RECORD);
	return existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as PersonRecord)
		: null;
}
