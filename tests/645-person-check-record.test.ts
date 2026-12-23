import { describe, expect, test } from "bun:test";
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

/** Per key that a pattern or a rule judges: a value that proves it, then one that a fault would give. */
const READ: Record<string, [good: string, bad: string]> = {
	"probe.query": ["set", "no"],
	"probe.rows": ["Settings: Shortcuts", ""],
	"errors.text": ["no-such-key: unknown field", "unknown field"],
	"long.bytes": ["131", "90"],
	"font.preview": ["YEN theme, Menlo 15 point", "YEN theme, SF Mono 13 point"],
	"font.columns": ["100 > 86", "100 > 100"],
	"cursor.width": ["16 > 2", "16 > 16"],
	"cursor.steady": ["3 > 0", "3 > 2"],
	"opacity.alpha": ["255 > 204 > 204", "255 > 255 > 204"],
	"notice.text": ["Apply failed: You don’t have permission", "Applied"],
	"notice.warm": ["80", "0"],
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
	"labels.on": ["2 headers: zsh in ~/work; zsh in ~", "0 headers"],
	"labels.icon": ["90", "0"],
	"border.header": ["41 60", "61 60"],
	"border.full": ["9000 > 0", "9000 > 9000"],
	"border.quick": ["0", "4000"],
	"border.click": ["1;12", "nothing"],
	"rules.drift": [
		"320,100 800x600 | 320,100 800x600",
		"320,100 800x600 | 320,122 800x600",
	],
	"image.titlebar": ["70", "2"],
	"browser.title": ["YEN: /tmp/yp1-abcdef/work", "zsh"],
	// The upper and lower half of the cursor's cell: a block fills both, a lock
	// the lower one more. The bad ones are a bar, an underline and a lock that stays.
	"password.ephemeral_mark": ["100/100 > 29/81", "100/100 > 12/12"],
	"password.session_mark": ["100/100 > 45/83", "100/100 > 0/12"],
	"password.control_mark": ["100/100 > 100/100", "100/100 > 29/81"],
	"inspector.height": ["600 > 300 > 600", "600 > 600 > 600"],
	"click.menu": ["Paste, Split Right", "Copy, Paste, Split Right"],
	"click.kept": [
		"the same, Copy, Paste, Split Right",
		"another, Copy, Paste, Split Right",
	],
	"tokens.item": [
		"Token usage today: 1,500 from 2 of 4 sources",
		"Reading local token usage",
	],
	"tokens.position": [
		"Verified all four menu bar displays at (1.0, 2.0).",
		"Press failed.",
	],
	"wallpaper.window": ["1", "0"],
	"wallpaper.moves": ["5000", "0"],
	"german.upstream": ["80 rows, 0 named", "80 rows, 1 named"],
	"looks.open": ["3 in 65 s", "9 in 65 s"],
	"section.back": ["1", "0"],
	"floating.tab": ["1 section, 1 run in 35 s", "2 sections, 1 run in 35 s"],
	"attach.command": [
		`/bin/bash yen sessions attach --host 192.0.2.10 ${UUID}`,
		"/bin/zsh",
	],
	"listen.zmx": ["2 of zmx, 1 of the copy", "0 of zmx, 1 of the copy"],
	"mark.before": ["Remote session on Loop Mac", "none"],
	"mark.lost": ["Reconnecting to Loop Mac", "Remote session on Loop Mac"],
	"mark.after": ["Remote session on Loop Mac", "Reconnecting to Loop Mac"],
	"restore.command": [
		"yen sessions attach --host 192.0.2.10 --retry-unreachable x",
		"yen sessions attach --host 192.0.2.10 x",
	],
	"restore.waited": ["20 s without a peer", "a peer at once"],
	"typed.trust": ["ssh 192.0.2.11", "nothing"],
	"typed.key": ["ssh-copy-id 192.0.2.12", "ssh 192.0.2.12"],
	"typed.approve": ["ssh 192.0.2.13", "nothing"],
	"typed.failed": ["yen sessions list --host 192.0.2.14", "nothing"],
	"leaks.bytes": ["4096 > 4096", "4096 > 8192"],
	"leaks.checked": ["900", "0"],
	"footprint.bytes": [
		"900000 1200000 1500000 1510000 1510000 1520000",
		"900000 1200000 1500000 1800000 2100000 2400000",
	],
	"keys.groups": [
		"0, 1, 2a, 2b, 3a, 3b, 3c, 4, 5a, 5b, 5c, 5e, 5f, 5g, 8",
		"0, 1",
	],
	"sign.columns": ["120 > 109 > 120", "120 > 120 > 120"],
	"chrome.start": [
		"109,38,37 109,38,37 108,38,37 110,40,38",
		"109,38,37 109,38,37 40,43,51 109,38,37",
	],
	"chrome.reload": [
		"47,95,41 47,95,41 47,95,41 47,95,41",
		"109,38,37 109,38,37 109,38,37 109,38,37",
	],
	"themes.color": ["31,48,154", "40,43,51"],
	"keys.count": ["42", "0"],
	"peer.commit": ["e96bf38", ""],
};

const wants = Object.entries(GROUPS).flatMap(([group, { rows }]) =>
	Object.entries(rows).flatMap(([row, list]) =>
		list.map(({ key, want }) => {
			const [good = "", bad = ""] =
				typeof want === "string" ? [want, `not ${want}`] : (READ[key] ?? []);
			return { group, row, key, good, bad, ruled: typeof want !== "string" };
		}),
	),
);

function run(group: string, values: Values = {}): PersonRun {
	const plan = GROUPS[group];
	if (!plan) throw new Error(group);
	const own = wants.filter((w) => w.group === group);
	return {
		commit: facts.commit.slice(0, 7),
		code: plan.app === "debug" ? facts.host_inputs : copyCode(facts.unsigned),
		values: {
			...Object.fromEntries(own.map(({ key, good }) => [key, good])),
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
	test("has an example here when a pattern or a rule judges it, and no key is read by 2 rows", () => {
		const ruled = wants.filter((w) => w.ruled).map((w) => w.key);
		expect(ruled.sort()).toEqual(Object.keys(READ).sort());
		expect(new Set(wants.map((w) => w.key)).size).toBe(wants.length);
	});

	test("proves its row with the asked value, and leaves only that row open with another", () => {
		const open = (group: string, values: Values = {}) =>
			openRows(record(group, { values: run(group, values).values }), group);
		const good = Object.keys(GROUPS).flatMap((group) => open(group));
		expect(good).toEqual([]);
		const wrong = wants.flatMap(({ group, row, key, bad }) => {
			const left = open(group, { [key]: bad }).join();
			return left === row ? [] : [`${key} "${bad}" opens "${left}"`];
		});
		expect(wrong).toEqual([]);
	});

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

test("the opacity is asked for with the 2 decimals that Settings writes", () => {
	const wants = GROUPS["2b"]?.rows["EWS-appearance-opacity"];
	expect(wants?.find((w) => w.key === "opacity.file")?.want).toBe(
		`background-opacity = ${(0.8).toFixed(2)}`,
	);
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

test("the memory of the shipped code levels off", () => {
	const row = "EPV-memory-leaks";
	const opens = (...mb: number[]) =>
		openRows(
			record(
				"6c",
				run("6c", {
					"footprint.bytes": mb.map((n) => Math.round(n * 2 ** 20)).join(" "),
				}),
			),
			"6c",
		);
	// Caches fill in the first rounds; 16 cycles may then add less than 16 pages of 16 KB.
	expect(opens(292, 294.1, 294.5, 294.6, 294.6, 294.7)).toEqual([]);
	expect(opens(292, 294.1, 294.5, 294.6, 294.5, 294.3)).toEqual([]);
	// What each cycle leaves behind never ends, also when one reading falls between.
	expect(opens(292, 292.5, 293, 293.5, 294, 294.5)).toEqual([row]);
	expect(opens(292, 292.5, 293, 293.5, 293.2, 293.75)).toEqual([row]);
	expect(opens(292, 294.1, 294.5, 294.6, 294.6, 294.85)).toEqual([row]);
	expect(opens(292, 294.1, 294.5, 294.6, 294.6)).toEqual([row]);
	expect(opens(292, 294.1, 0, 294.6, 294.6, 294.6)).toEqual([row]);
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
