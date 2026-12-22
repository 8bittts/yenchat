import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	copyCode,
	GROUPS,
	groupWait,
	keyValues,
	otherKeys,
	type PersonRecord,
	type PersonRun,
	personEnds,
	personFindings,
	readPersonRecord,
	rowStates,
	SIDEBAR_OFF,
	type Values,
} from "../scripts/rebuild/lib/person-checks";
import { readWindowFacts } from "../scripts/rebuild/lib/window-checks";

// The rows that a script proves on this Mac's screen
// (`_docs/16-rebuild.md` → Person checks). `--check` judges the record with no
// app, so each reading here is given once as the row asks for it and once as a
// fault would leave it.

const ROOT = join(import.meta.dir, "..");
const facts = readWindowFacts(ROOT);
const UUID = "00000000-0000-4000-8000-000000000003";
const LAYOUT =
	"2 windows: 1 tab of 2 @10,40,800,600; 2 tabs of 1,1 @60,90,700,500";

/** No look while the floating sidebar is out of sight, and one once it is back. */
const AWAY = "0 runs in 35 s, then 1 run";

/** Per key: the value that the row asks for, then one that a fault would give. */
const READ: Record<string, [good: string, bad: string]> = {
	"undo.default": ["undo-timeout = 5s", "undo-timeout = 0"],
	"probe.query": ["set", "no"],
	"probe.rows": ["Settings: Shortcuts", ""],
	"probe.pressed": ["Shortcuts", "Appearance"],
	"probe.popup": ["Menlo", "none"],
	"probe.switch": ["off > on", "off > off"],
	"errors.window": ["Configuration Errors", ""],
	"errors.text": ["no-such-key: unknown field", "unknown field"],
	"errors.pane": ["answers", "silent"],
	"folders.before": ["755 755", "700 700"],
	"folders.after": ["700 700", "700 755"],
	"short.session": ["1 socket, under zmx", "0 sockets, under the app"],
	"long.bytes": ["131", "90"],
	"long.session": ["0 sockets, under the app", "1 socket, under zmx"],
	"long.windows": ["1 window, 0 dialogs", "1 window, 1 dialog"],
	"long.pane": ["answers", "silent"],
	"panes.order": [
		"Appearance, General, Notifications, Dictation, Shortcuts",
		"General, Appearance, Notifications, Dictation, Shortcuts",
	],
	"panes.Appearance": ["Appearance, themes", "Appearance, no themes"],
	"panes.General": ["General, no themes", "General, themes"],
	"panes.Notifications": ["Notifications, no themes", "General, no themes"],
	"panes.Dictation": ["Dictation, no themes", "Dictation, themes"],
	"panes.Shortcuts": ["Shortcuts, no themes", ""],
	"last.first": ["Appearance, stored nothing", "General, stored nothing"],
	"last.again": ["Dictation, stored dictation", "Appearance, stored dictation"],
	"font.file": [
		"font-family = Menlo, font-size = 15",
		"font-family = Menlo, font-size = 13",
	],
	"font.preview": ["YEN theme, Menlo 15 point", "YEN theme, SF Mono 13 point"],
	"font.columns": ["100 > 86", "100 > 100"],
	"cursor.file": [
		"cursor-style = bar, cursor-style-blink = false",
		"cursor-style = bar",
	],
	"cursor.width": ["16 > 2", "16 > 16"],
	"cursor.steady": ["3 > 0", "3 > 2"],
	"opacity.file": ["background-opacity = 0.8", ""],
	"opacity.alpha": ["255 > 255 > 204", "255 > 204 > 204"],
	"notice.text": ["Apply failed: You don’t have permission", "Applied"],
	"notice.warm": ["80", "0"],
	"notice.said": ["the same text", "nothing"],
	"notice.stays": ["shown after 8 s", "gone after 8 s"],
	"notice.dismissed": ["gone", "shown"],
	"notice.file": ["same bytes", "other bytes"],
	"windows.file": ["never > always", "never > never"],
	"windows.layout": [
		`${LAYOUT} | ${LAYOUT}`,
		`${LAYOUT} | 1 window: 1 tab of 1`,
	],
	"style.gap": ["10 > 1", "10 > 10"],
	"style.divider": ["50% > 52%", "none"],
	"style.grids": [
		"40x20 40x9 40x9 | 40x20 40x9 40x9",
		"40x20 40x9 40x9 | 39x20 40x9 40x9",
	],
	"style.top": [
		"Single ((1600, 1200), 88), split ((1600, 1200), 88)",
		"The focused pane moves when the window splits.",
	],
	"style.corners": [
		"4 corners clear",
		"A corner cell needs at least two points inside the stroke.",
	],
	"labels.on": ["2 headers: zsh in ~/work; zsh in ~", "0 headers"],
	"labels.icon": ["90", "0"],
	"labels.off": ["0 headers", "2 headers: zsh in ~/work; zsh in ~"],
	"labels.renamed": ["build", "zsh"],
	"labels.undone": ["build", "zsh"],
	"labels.relaunched": ["build", "zsh"],
	"layouts.quad": ["2 > 4 > 2", "2 > 4 > 3"],
	"layouts.single": ["2 > 2 > 1", "2 > 1 > 1"],
	"layouts.settings": ["1 > 1", "1 > 3"],
	"border.follows": ["left > right", "left > left"],
	"border.header": ["41 60", "61 60"],
	"border.corners": ["left right", "left"],
	"border.full": ["9000 > 0", "9000 > 9000"],
	"border.quick": ["0", "4000"],
	"border.click": ["1;12", "nothing"],
	"rules.frames": [
		"6 of 6 inside the visible frame",
		"5 of 6 inside the visible frame",
	],
	"rules.drift": [
		"320,100 800x600 | 320,100 800x600",
		"320,100 800x600 | 320,122 800x600",
	],
	"sidebar.off": [`enabled 0, ${SIDEBAR_OFF}`, "enabled 0, no message"],
	"sidebar.floating": ["transient, 1 shown", "transient, 0 shown"],
	"sidebar.docked": ["persistent, 1 shown", "transient, 1 shown"],
	"sidebar.shown": ["1 shown", "0 shown"],
	"sidebar.hidden": ["0 shown", "1 shown"],
	"image.each": ["red blue red blue", "red red blue blue"],
	"image.whole": ["red red blue blue", "red blue red blue"],
	"image.titlebar": ["70", "2"],
	"image.relaunched": ["red red blue blue", "red blue red blue"],
	"image.back": ["red blue red blue", "red red blue blue"],
	"image.file": [
		"background-image",
		"background-image, background-image-scope",
	],
	"browser.title": ["YEN: /tmp/yp1-abcdef/work", "zsh"],
	"browser.typed": ["discarded", "ran"],
	"browser.none": ["0 windows, alive", "1 window, alive"],
	"password.ephemeral": ["no > yes > no", "no > no > no"],
	"password.session": ["no > yes", "no > no"],
	"password.control": ["no", "yes"],
	// The upper and lower half of the cursor's cell: a block fills both, a lock
	// the lower one more. The bad ones are a bar, an underline and a lock that stays.
	"password.ephemeral_mark": ["100/100 > 29/81", "100/100 > 12/12"],
	"password.session_mark": ["100/100 > 45/83", "100/100 > 0/12"],
	"password.control_mark": ["100/100 > 100/100", "100/100 > 29/81"],
	"inspector.height": ["600 > 300 > 600", "600 > 600 > 600"],
	"inspector.crashes": ["0 records", "1 record"],
	"click.before": ["nothing", "alpha"],
	"click.word": ["bravobravobravobravo", ""],
	"click.menu": ["Copy, Paste, Split Right", "Paste, Split Right"],
	"tokens.item": [
		"Token usage today: 1,500 from 2 of 4 sources",
		"Reading local token usage",
	],
	"tokens.panel": ["Claude Code, Codex", "Codex"],
	"tokens.position": [
		"Verified all four menu bar displays at (1.0, 2.0).",
		"Press failed.",
	],
	"tokens.cli": ["1500", "0"],
	"tokens.off": ["0 items, no report", "0 items, a report"],
	"wallpaper.window": ["1", "0"],
	"wallpaper.moves": ["5000", "0"],
	"wallpaper.sound": ["muted", "on"],
	"wallpaper.showing": ["clip.mov", ""],
	"wallpaper.off": ["0 windows, 2 desktops kept", "0 windows, 0 desktops kept"],
	"wallpaper.removed": ["1 desktop kept", "0 desktops kept"],
	"german.titles": [
		"Neues Fenster, Neuer Tab, Nach rechts teilen",
		"New Window, New Tab, Split Right",
	],
	"german.upstream": ["80 rows, 0 named", "80 rows, 1 named"],
	"looks.closed": ["0", "1"],
	"looks.first": ["1", "2"],
	"looks.open": ["3 in 65 s", "9 in 65 s"],
	"looks.parent": ["the copy", "another process"],
	"section.new": ["Collapsed, 0 runs", "Expanded, 1 run"],
	"section.expanded": ["Expanded, 1 run", "Expanded, 0 runs"],
	"section.background": ["0 runs in 35 s", "1 run in 35 s"],
	"section.minimized": ["0 runs in 35 s", "2 runs in 35 s"],
	"section.space": ["0 runs in 35 s", "1 run in 35 s"],
	"section.back": ["1", "0"],
	"floating.new": ["Collapsed, 0 runs", "Collapsed, 1 run"],
	"floating.expanded": ["Expanded, 1 run", "Collapsed, 0 runs"],
	"floating.tab": ["1 section, 1 run in 35 s", "2 sections, 1 run in 35 s"],
	"floating.background": [AWAY, "1 run in 35 s, then 0 runs"],
	"floating.minimized": [AWAY, "1 run in 35 s, then 1 run"],
	"floating.settings": [AWAY, "1 run in 35 s, then 0 runs"],
	"floating.space": [AWAY, "0 runs in 35 s, then 0 runs"],
	"attach.first": ["1 tab > 2 tabs", "1 tab > 1 tab"],
	"attach.command": [
		`/bin/bash yen sessions attach --host 192.0.2.10 ${UUID}`,
		"/bin/zsh",
	],
	"attach.second": ["2 tabs, the same pane", "3 tabs, another pane"],
	"split.shell": ["local zsh", "yen sessions attach"],
	"split.label": ["no host", "Loop Mac"],
	"listen.zmx": ["2 of zmx, 1 of the copy", "0 of zmx, 1 of the copy"],
	"listen.control": ["1", "0"],
	"listen.found": ["0", "1"],
	"mark.before": ["Remote session on Loop Mac", "none"],
	"mark.lost": ["Reconnecting to Loop Mac", "Remote session on Loop Mac"],
	"mark.after": ["Remote session on Loop Mac", "Reconnecting to Loop Mac"],
	"mark.bar": ["0", "1"],
	"mark.quiet": ["no mark", "Reconnecting to Loop Mac"],
	"quit.asked": ["no question", "Quit YEN?"],
	"quit.peer": ["detached", "gone"],
	"restore.command": [
		"yen sessions attach --host 192.0.2.10 --retry-unreachable x",
		"yen sessions attach --host 192.0.2.10 x",
	],
	"restore.waited": ["20 s without a peer", "a peer at once"],
	"restore.attached": ["attached", "detached"],
	"restore.window": ["1 window, 1 tab", "0 windows, 0 tabs"],
	"typed.trust": ["ssh 192.0.2.11", "nothing"],
	"typed.key": ["ssh-copy-id 192.0.2.12", "ssh 192.0.2.12"],
	"typed.approve": ["ssh 192.0.2.13", "nothing"],
	"typed.failed": ["yen sessions list --host 192.0.2.14", "nothing"],
	"typed.ran": ["0", "1"],
	"typed.remote": ["nothing", "ssh 192.0.2.11"],
	"leaks.rounds": ["50", "49"],
	"leaks.bytes": ["4096 > 4096", "4096 > 8192"],
	"leaks.classes": ["0", "2"],
	"leaks.checked": ["900", "0"],
	"footprint.rounds": ["8 8 8", "8 8 7"],
	"footprint.seconds": ["46 s, 45 s", "44 s, 45 s"],
	"footprint.bytes": [
		"900 940 920 930 925 > 1100 1300 1340",
		"900 940 920 930 925 > 1100 1300 1341",
	],
	"keys.groups": ["0, 1, 2a, 2b, 3a, 3b, 3c, 4, 5a, 5b, 5c, 5e, 5f", "0, 1"],
	"keys.count": ["42", "0"],
	"keys.other": ["none", "GhosttyWindow"],
	"peer.commit": ["e96bf38", ""],
	"peer.listed": ["1 row", "0 rows"],
	"peer.attached": ["1 tab > 2 tabs", "1 tab > 1 tab"],
	"peer.program": ["the staged one", "the installed one"],
	"peer.removed": ["removed", "left"],
};

const wants = Object.entries(GROUPS).flatMap(([group, { rows }]) =>
	Object.entries(rows).flatMap(([row, list]) =>
		list.map((fact) => ({ group, row, key: fact.key })),
	),
);

function run(group: string, values: Values = {}): PersonRun {
	const plan = GROUPS[group];
	if (!plan) throw new Error(group);
	const own = wants.filter((w) => w.group === group).map((w) => w.key);
	return {
		commit: facts.commit.slice(0, 7),
		code: plan.app === "debug" ? facts.host_inputs : copyCode(facts.unsigned),
		values: {
			...Object.fromEntries(own.map((k) => [k, READ[k]?.[0] ?? ""])),
			...values,
		},
		faults: {},
		keys: [],
		end: {
			idle_at_start: 900,
			seconds: 40,
			stopped_by: "apple-event-quit-by-pid",
			prefs: "restored",
			clipboard: "unchanged",
			problems: [],
		},
	};
}
const record = (
	group: string,
	change: Partial<PersonRun> = {},
): PersonRecord => ({
	commit: facts.commit,
	groups: { [group]: { ...run(group), ...change } },
});
const openRows = (r: PersonRecord, group: string) =>
	rowStates(r, facts)
		.filter((s) => s.group === group && s.open.length > 0)
		.map((s) => s.row);

describe("each reading", () => {
	test("has a good and a bad example here, and no key is read by 2 rows", () => {
		expect(wants.map((w) => w.key).sort()).toEqual(Object.keys(READ).sort());
	});

	test.each(wants)(
		"$key: only the asked value proves $row",
		({ group, row, key }) => {
			expect(openRows(record(group), group)).toEqual([]);
			const bad = record(group, {
				values: run(group, { [key]: READ[key]?.[1] ?? "" }).values,
			});
			expect(openRows(bad, group)).toEqual([row]);
			expect(personEnds(bad, facts)[row]).toBeUndefined();
		},
	);

	test("that is missing leaves its row open", () => {
		const { "folders.after": _, ...values } = run("1").values;
		expect(openRows(record("1", { values }), "1")).toEqual([
			"EPV-crash-records-private",
		]);
	});
});

describe("a mark in the cursor's cell", () => {
	const marks = (value: string) =>
		openRows(
			record("3c", {
				values: run("3c", { "password.session_mark": value }).values,
			}),
			"3c",
		);

	test("is a lock at every size of the engine's symbol font, and no other cursor", () => {
		// Measured from U+F023 of the font that the engine embeds, 12 to 15 pt, 1x and 2x.
		for (const lock of ["12/69", "16/71", "23/87", "32/79", "45/83"])
			expect(marks(`100/100 > ${lock}`)).toEqual([]);
		// A block, a hollow block, a bar, an underline, and no cursor at all.
		for (const other of ["100/100", "28/28", "12/12", "0/12", "0/0"])
			expect(marks(`100/100 > ${other}`)).toEqual([
				"ESS-password-detection-in-session",
			]);
		// Nothing is proved by a pane whose cursor was no block before.
		expect(marks("28/28 > 29/81")).not.toEqual([]);
	});
});

describe("a row that lost a clause once", () => {
	const row = (id: string) => {
		const path = join(ROOT, "rebuild/rows/entry-sessions.jsonl");
		const found = readFileSync(path, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as Record<string, unknown>)
			.find((r) => r.id === id);
		if (!found) throw new Error(`no row ${id}`);
		return found;
	};

	test("asks for both sidebars, and waits for the group of each", () => {
		const { fixture, waits_for } = row("ESS-hosts-sidebar-section");
		expect(fixture).toStartWith("Transient and docked sidebars;");
		expect(waits_for).toEqual([groupWait("5e"), groupWait("5f")]);
	});

	test("asks for the indicator in both panes and for none in the control", () => {
		const { expected } = row("ESS-password-detection-in-session");
		expect(expected).toMatch(
			/^Both panes show the engine's password-input indicator while `read -s` waits/,
		);
		expect(expected).toMatch(
			/removing <UUID>\.tty makes the persistent pane stop showing it/,
		);
		expect(expected).toContain("secure input");
	});
});

describe("a run proves nothing", () => {
	const clean = run("1");
	const of = (change: Partial<PersonRun>) =>
		personFindings(record("1", change), facts);
	const ended = (change: Partial<PersonRun["end"]>) =>
		of({ end: { ...clean.end, ...change } });

	test("unless it is the candidate that ran to a clean end", () => {
		expect(personFindings(record("1"), facts)).toEqual([]);
		expect(of({ commit: "0000000" })).toEqual([
			"group 1: it ran another commit",
		]);
		expect(of({ commit: "" })).toEqual(["group 1: it names no commit"]);
		expect(of({ code: "sha256:other" })).toEqual([
			"group 1: the app is not the candidate",
		]);
		expect(ended({ idle_at_start: 299 })).toHaveLength(1);
		expect(ended({ stopped_by: "still-running" })).toEqual([
			"group 1: the copy ended by still-running",
		]);
		expect(ended({ prefs: "not restored" })).toHaveLength(1);
		for (const clipboard of ["changed", "not read"] as const)
			expect(ended({ clipboard })).toEqual([
				`group 1: the clipboard was ${clipboard}`,
			]);
		expect(
			ended({ problems: ["operator state changed: .ssh/config"] }),
		).toEqual(["group 1: operator state changed: .ssh/config"]);
	});

	test("and then none of its rows ends a wait", () => {
		expect(personEnds(record("1", { code: "sha256:other" }), facts)).toEqual(
			{},
		);
		expect(
			personEnds({ ...record("1"), commit: "0".repeat(40) }, facts),
		).toEqual({});
	});

	test("while it names a computer of the operator's network", () => {
		const row = "EPV-untrusted-config";
		for (const why of [
			"ssh somebody@second-mac ls exited 255",
			"no answer from 100.64.0.9",
			"no answer from second-mac.example.ts.net",
		]) {
			const found = personFindings(
				record("1", { faults: { [row]: why } }),
				facts,
			);
			expect([why, found.length > 0]).toEqual([why, true]);
			expect(found.join()).not.toContain(why);
		}
	});

	test("for another candidate, an unknown group, value or row", () => {
		expect(personFindings({ ...record("1"), commit: "x" }, facts)[0]).toContain(
			"another candidate",
		);
		expect(
			personFindings({ commit: facts.commit, groups: { "9": clean } }, facts),
		).toEqual(["no group 9"]);
		expect(of({ values: { ...clean.values, extra: "1" } })).toHaveLength(1);
		expect(of({ faults: { "EWS-pane-style": "no window" } })).toHaveLength(1);
	});
});

describe("a row", () => {
	test("whose steps stopped stays open with the reason, and the others pass", () => {
		const r = record("1", {
			faults: { "EPV-untrusted-config": "no window opened" },
		});
		expect(personFindings(r, facts)).toEqual([]);
		expect(openRows(r, "1")).toEqual(["EPV-untrusted-config"]);
		expect(Object.keys(personEnds(r, facts)).sort()).toEqual([
			"EPV-crash-records-private",
			"ESS-long-socket-path-stays-ephemeral",
		]);
	});

	test("that is proved names each value that was read", () => {
		const ends = personEnds(record("1"), facts)["EPV-crash-records-private"];
		expect(ends?.[groupWait("1")]?.by).toBe(
			'group 1: folders.before "755 755"; folders.after "700 700"',
		);
	});
});

test("a row that 2 groups prove keeps the wait for the one that is open", () => {
	const both = {
		commit: facts.commit,
		groups: { "6a": run("6a"), "6c": run("6c") },
	};
	const row = "EPV-memory-leaks";
	const waits = (r: PersonRecord) =>
		Object.keys(personEnds(r, facts)[row] ?? {}).sort();
	expect(waits(both)).toEqual([groupWait("6a"), groupWait("6c")]);
	expect(waits(record("6c"))).toEqual([groupWait("6c")]);
});

test("the shipped code may rise in round 3 by what an untouched copy rose", () => {
	const row = "EPV-memory-leaks";
	const opens = (value: string) =>
		openRows(record("6c", run("6c", { "footprint.bytes": value })), "6c");
	expect(opens("900 940 920 930 925 > 1100 1300 1340")).toEqual([]);
	// A copy that only fell by itself gives no room at all.
	expect(opens("940 930 920 910 900 > 1100 1300 1300")).toEqual([]);
	expect(opens("940 930 920 910 900 > 1100 1300 1301")).toEqual([row]);
	for (const cut of [
		"900 940 920 930 > 1100 1300 1300",
		"900 940 920 930 925 > 1100 1300",
		"900 940 920 930 925",
	])
		expect(opens(cut)).toEqual([row]);
});

test("only a preference of YEN, of macOS or SecureInput is expected", () => {
	expect(
		otherKeys([
			"com.yenchat.yen.paneStyle",
			"YENNotificationSound",
			"NSWindow Frame Settings",
			"SULastCheckTime",
			"SecureInput",
		]),
	).toEqual([]);
	expect(
		otherKeys([
			"GhosttyWindow",
			"com.mitchellh.ghostty.x",
			"CustomYENIconBuild",
		]),
	).toHaveLength(3);
});

test("the preference names of group 6b are those of the other groups", () => {
	const keys = ["com.yenchat.yen.paneStyle", "SecureInput", "Other"];
	const groups: Record<string, PersonRun> = { "1": { ...run("1"), keys } };
	expect(keyValues(groups)).toEqual({
		"keys.groups": "1",
		"keys.count": "3",
		"keys.other": "Other",
	});
	const made = { ...run("6b"), values: keyValues(groups) };
	const all = { commit: facts.commit, groups: { ...groups, "6b": made } };
	expect(personFindings(all, facts)).toEqual([]);
	made.values = { ...made.values, "keys.other": "none" };
	expect(personFindings(all, facts)).toEqual([
		"group 6b: its values are not those of the groups in this record",
	]);
});

test("the committed record stands", () => {
	expect(personFindings(readPersonRecord(ROOT), facts)).toEqual([]);
});
