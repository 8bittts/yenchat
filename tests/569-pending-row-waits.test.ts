import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import { readBuild } from "../scripts/rebuild/lib/candidate-builds";
import {
	halfEnds,
	laneEnds,
	laneSuites,
	nativeRecord,
	openBeforeRelease,
	type Ruling,
	rowWaitFindings,
	ruled,
	runWaits,
	testFindings,
	waitFindings,
	waitRows,
	waitWrites,
} from "../scripts/rebuild/lib/row-waits";

// A pending acceptance row must say what ends it: a run that exists, a native
// suite that a lane runs, or a person with the step. A row that waits for
// nothing nameable stays pending for ever, and hides a feature nobody checked.

const root = join(import.meta.dir, "..");
const writes = waitWrites(root);
const rows = writes.flatMap((w) => w.rows);
const lanes = laneSuites(root);
const row: Row = {
	id: "EWS-example",
	status: "pending",
	check: "automated",
	candidate_evidence: null,
	notes: null,
};

describe("the committed rows", () => {
	test("are what the table gives", () => {
		for (const { path, text } of writes)
			expect(readFileSync(join(root, path), "utf8") === text, path).toBe(true);
	});

	test("each pending row names a run, a lane suite or a person, and no other row waits", () => {
		expect(rows.length).toBeGreaterThan(0);
		expect(rowWaitFindings(rows, root)).toEqual([]);
		expect(
			rows
				.filter((r) => r.status !== "pending")
				.filter((r) => "waits_for" in r || /^Pending:/.test(String(r.notes)))
				.map((r) => r.id),
		).toEqual([]);
	});
});

describe("the release", () => {
	const waits = (...waits_for: string[]) => ({ ...row, waits_for });

	test("waits for each row that can still be proved before it", () => {
		for (const wait of [
			"run scripts/rebuild/129-render-compare.ts",
			"suite DictationTests",
			"person: step 9 of the sitting: answer the clipboard question",
		])
			expect(openBeforeRelease([waits(wait)])).toEqual([
				`EWS-example waits for ${wait}`,
			]);
	});

	test("defers only the exact publication checks on their own rows", () => {
		const live = "run tests/10-production.prod.ts";
		const links = "run scripts/06-verify-download-links.sh";
		const route = { ...waits(live), id: "EPV-download-route" };
		const signing = { ...waits(links), id: "EPV-signing-notarization" };
		expect(openBeforeRelease([route, signing])).toEqual([]);
		expect(
			openBeforeRelease([
				{ ...route, waits_for: [live, links, "suite A"] },
				{ ...signing, waits_for: [live] },
				waits(links),
			]),
		).toEqual([
			`${route.id} waits for ${links}`,
			`${route.id} waits for suite A`,
			`${signing.id} waits for ${live}`,
			`EWS-example waits for ${links}`,
		]);
	});

	test("rejects empty inputs and missing or malformed waits", () => {
		expect(openBeforeRelease([])).not.toEqual([]);
		for (const waits_for of [[], "", null, [" "]])
			expect(openBeforeRelease([{ ...row, waits_for }])).not.toEqual([]);
	});

	test("rejects failed, blocked and unexpected states even on publication rows", () => {
		const route = {
			...waits("run tests/10-production.prod.ts"),
			id: "EPV-download-route",
		};
		for (const status of ["fail", "blocked", "unknown", "", undefined])
			expect(openBeforeRelease([{ ...route, status }])).not.toEqual([]);
	});

	test("allows only a justified not-applicable row without a test case", () => {
		const retired = {
			...row,
			status: "not-applicable",
			reason: "The feature is absent on macOS.",
			check: null,
			fixture: null,
			expected: null,
		};
		expect(openBeforeRelease([retired])).toEqual([]);
		expect(openBeforeRelease([{ ...retired, reason: " " }])).not.toEqual([]);
		expect(openBeforeRelease([{ ...retired, check: "human" }])).not.toEqual([]);
	});

	test("waits for a pending row that names no wait", () => {
		expect(openBeforeRelease([row])).toEqual([
			"EWS-example waits for a wait that names it",
		]);
	});

	test("does not wait for a row that passed", () => {
		expect(openBeforeRelease([{ ...row, status: "pass" }])).toEqual([]);
	});
});

describe("the lane record of other sources than the candidate's", () => {
	const LANES = "native-lanes.json";

	/** The rows of a tree that differs from this one in its lane record only. */
	function rowsWith(change: (record: { host_inputs: string }) => void): Row[] {
		const tree = mkdtempSync(join(tmpdir(), "yen-569-"));
		const link = (dir: string, skip: string) => {
			mkdirSync(join(tree, dir), { recursive: true });
			for (const name of readdirSync(join(root, dir)))
				if (name !== skip && !name.startsWith(".env"))
					symlinkSync(join(root, dir, name), join(tree, dir, name));
		};
		try {
			link("", "rebuild");
			link("rebuild", LANES);
			const record = JSON.parse(
				readFileSync(join(root, "rebuild", LANES), "utf8"),
			);
			change(record);
			writeFileSync(join(tree, "rebuild", LANES), JSON.stringify(record));
			return waitWrites(tree).flatMap((w) => w.rows);
		} finally {
			rmSync(tree, { recursive: true, force: true });
		}
	}
	const proved = (all: Row[]) =>
		all.filter((r) => String(r.candidate_evidence).includes(LANES)).length;

	test("proves no row", () => {
		const provedOn = (sources: string) =>
			proved(
				rowsWith((record) => {
					record.host_inputs = sources;
				}),
			);
		expect(
			provedOn(readBuild(root).receipt.host_inputs.sha256),
		).toBeGreaterThan(0);
		expect(provedOn(`sha256:${"0".repeat(64)}`)).toBe(0);
	});
});

describe("a row that a person check reads", () => {
	const id = "IAC-undo-timeout-default";
	const pending = { ...row, id, check: "signed-app" };
	const group = "run scripts/rebuild/130-person-checks.ts --group cli";
	const guest =
		"run scripts/rebuild/13-guest-automation.ts --run au-script-candidate";
	const seen = { [group]: { file: "record.json", by: "group cli" } };
	const scf = (result: string) =>
		["undo.pane", "undo.late"].map((fact) => ({
			run: "au-script-candidate",
			session: "app",
			stage: "run",
			fact,
			result,
			cause: "none",
			observed: "",
			record: "guest.json",
		}));
	const held = halfEnds(scf("holds"), new Map())[id];
	const outcome = (own: Parameters<typeof waitRows>[3]) => {
		const [r] = waitRows([pending], null, {}, own);
		return [r?.status, r?.waits_for];
	};

	test("passes only with its group and its guest run, and no other row's", () => {
		expect(outcome({})).toEqual(["pending", [guest, group]]);
		expect(outcome({ [id]: seen })).toEqual(["pending", [guest]]);
		expect(outcome({ [id]: { ...held } })).toEqual(["pending", [group]]);
		expect(outcome({ [id]: { ...held, ...seen } })).toEqual([
			"pass",
			undefined,
		]);
		expect(outcome({ "IAC-other": { ...held, ...seen } })[0]).toBe("pending");
	});

	test("keeps the wait for a guest run that fails, does not stand or is gone", () => {
		const fallen = new Map([["au-script-candidate", "has findings"]]);
		expect(halfEnds(scf("fails"), new Map())[id]).toEqual({});
		expect(halfEnds(scf("holds"), fallen)[id]).toEqual({});
		expect(halfEnds([], new Map())[id]).toEqual({});
	});
});

describe("a wait that nothing can end is a finding", () => {
	test.each([
		["suite NoSuchTests", "no native lane runs NoSuchTests"],
		[
			"run scripts/rebuild/no-such.ts",
			"scripts/rebuild/no-such.ts does not exist",
		],
		[
			"run scripts/rebuild/119-guest-tests.ts --run gt-nothing",
			"no plan is named gt-nothing",
		],
		[
			"run scripts/rebuild/130-person-checks.ts --group 9",
			"no group is named 9",
		],
		["person", '"person" names no step of the guide'],
		["person: look", '"person: look" names no step of the guide'],
		[
			"person: step 99 of the sitting: look at the window and see the prompt",
			"the sitting has no step 99",
		],
		[
			"person: check 99 on this Mac: look at the window and see the prompt",
			"the guide has no check 99 on this Mac",
		],
		["the tools base", '"the tools base" is no run, suite or person'],
	])("%s", (wait, finding) => {
		expect(waitFindings(wait, root, lanes)).toEqual([finding]);
	});

	test("but not a group that exists", () => {
		const wait = "run scripts/rebuild/130-person-checks.ts --group cli";
		expect(waitFindings(wait, root, lanes)).toEqual([]);
	});

	test.each([
		"person: step 2 of the sitting: look at the window and see the prompt",
		"person: check 1 on this Mac: look at the window and see the prompt",
	])("but not %s", (wait) => {
		expect(waitFindings(wait, root, lanes)).toEqual([]);
	});

	test("and so is a pending row with no wait, or an automated one left to a person", () => {
		const own = (r: Row) =>
			rowWaitFindings([...rows, r], root).filter((f) =>
				f.includes(row.id as string),
			);
		expect(own({ ...row, waits_for: [] })).toEqual([
			"EWS-example: pending and waits for nothing",
		]);
		const step = "person: step 2 of the sitting: look and see the prompt";
		expect(own({ ...row, waits_for: [step] })).toEqual([
			"EWS-example: automated, but only a person can judge it",
		]);
	});

	test("but not an automated row whose suites passed and left the person's step", () => {
		const id = "EWS-shortcut-conflicts";
		const step =
			"person: step 9 of the sitting: open Keyboard Settings from the pane";
		const left = rows.map((r) =>
			r.id === id ? { ...r, status: "pending", waits_for: [step] } : r,
		);
		expect(rowWaitFindings(left, root).filter((f) => f.includes(id))).toEqual(
			[],
		);
	});

	test("a cited Swift test is found by its function", () => {
		const file =
			"yen-terminal/overlays/macos/Tests/Sessions/RemotePanesTests.swift";
		const cited = (title: string) =>
			testFindings({ tests: { [file]: [title] } }, root);
		expect(
			cited("savedIdentitiesDropOnlyTheEntriesThatFailValidation"),
		).toEqual([]);
		expect(cited("savedIdentities")).toEqual([
			`${file} has no test "savedIdentities"`,
		]);
	});

	test("a ruling whose row is gone, and a cited test that is gone, are findings", () => {
		const gone = String(rows.find((r) => r.id === "EWS-smoke")?.id);
		expect(
			rowWaitFindings(
				rows.filter((r) => r.id !== gone),
				root,
			),
		).toEqual(["EWS-smoke: a ruling for no row"]);
		expect(
			testFindings(
				{
					tests: {
						"tests/569-pending-row-waits.test.ts": [["no", "such"].join(" ")],
					},
				},
				root,
			),
		).toHaveLength(1);
	});
});

test("closed pane release requires all three suites and the external check", () => {
	const id = "EWS-closed-pane-released";
	const outside = "run scripts/rebuild/130-person-checks.ts --group 8";
	const suites = [
		"ClosedPaneReleaseTests",
		"DeveloperPaneLifetimeTests",
		"DeveloperPaneRouteTests",
	];
	const result = (missing?: string, observed = true) => {
		const tests = suites
			.filter((s) => s !== missing)
			.map((suite) => ({
				suite,
				test: "holds()",
				result: "passed" as const,
				reason: null,
			}));
		const native = nativeRecord("a".repeat(40), `sha256:${"b".repeat(64)}`, [
			{ lane: "native-fast", tests },
		]);
		return waitRows(
			[{ id, status: "pending" }],
			native,
			observed ? { [outside]: { file: "fixture", by: "group 8" } } : {},
		)[0];
	};
	for (const suite of suites) {
		expect(result(suite)).toMatchObject({
			status: "pending",
			waits_for: [`suite ${suite}`],
		});
	}
	expect(result(undefined, false)?.waits_for).toEqual([outside]);
	expect(result()?.status).toBe("pass");
});

describe("the outcome of a ruling", () => {
	const ruling: Ruling = {
		tests: { "tests/a.test.ts": ["it holds"] },
		waits: ["suite ATests", "suite BTests"],
	};
	const INPUTS = `sha256:${"d".repeat(64)}`;
	const ran = (
		suite: string,
		result: "passed" | "failed" | "skipped",
		reason: string | null = null,
	) => ({ suite, test: "holds()", result, reason });
	const capture = (
		result: "passed" | "failed" | "skipped",
		lane = "native-fast",
		reason: string | null = null,
	) => ({
		lane,
		tests: [
			ran("ATests", "passed"),
			ran("BTests", "passed"),
			ran("BTests", result, reason),
		],
	});

	test("a row passes only when no wait is left", () => {
		expect(ruled(row, ruling, null)).toMatchObject({
			status: "pending",
			candidate_evidence: null,
			waits_for: ["suite ATests", "suite BTests"],
		});
		const half = nativeRecord("a".repeat(40), INPUTS, [capture("failed")]);
		expect(half.suites).toEqual({ ATests: 1 });
		expect(ruled(row, ruling, half)).toMatchObject({
			status: "pending",
			waits_for: ["suite BTests"],
		});
		const all = nativeRecord("a".repeat(40), INPUTS, [capture("passed")]);
		const passed = ruled({ ...row, waits_for: ["person"] }, ruling, all);
		expect(passed).toMatchObject({
			status: "pass",
			candidate_evidence: "tests/a.test.ts, rebuild/native-lanes.json",
		});
		expect(passed).not.toHaveProperty("waits_for");
	});

	test("a person's half keeps the row pending after the suites passed", () => {
		const both: Ruling = { waits: ["suite ATests", "person"] };
		const all = nativeRecord("a".repeat(40), INPUTS, [capture("passed")]);
		expect(ruled(row, both, all)).toMatchObject({
			status: "pending",
			waits_for: ["person"],
		});
	});

	test("a run that a record proves ends its wait, and the row names the record", () => {
		const gate = "run scripts/05-detect-failures.sh";
		const both: Ruling = { waits: [gate, "person"] };
		const ends = { [gate]: { file: "rebuild/gates.json", by: "05 at aaaa" } };
		expect(ruled(row, both, null, ends)).toMatchObject({
			status: "pending",
			waits_for: ["person"],
			notes: "Proved in part by rebuild/gates.json (05 at aaaa).",
		});
		expect(ruled(row, { waits: [gate] }, null, ends)).toMatchObject({
			status: "pass",
			candidate_evidence: "rebuild/gates.json",
			notes: "Proved by rebuild/gates.json (05 at aaaa).",
		});
	});

	describe("a lane's own wait", () => {
		const LANE = "run scripts/rebuild/50-native-lanes.ts --lane native-fast";
		const ends = (result: "failed" | "skipped", reason: string | null = null) =>
			laneEnds(
				nativeRecord("a".repeat(40), INPUTS, [
					capture(result, "native-fast", reason),
				]),
			);

		test("ends when each test passed or says why it was skipped, and names those", () => {
			const done = ends("skipped", "Microphone not granted");
			expect(Object.keys(done)).toEqual([LANE]);
			expect(done[LANE]?.by).toContain("2 passed");
			expect(done[LANE]?.by).toContain("BTests/holds()");
		});

		test("does not end on a failure, an unexplained skip or no record", () => {
			expect(ends("failed", "it broke")).toEqual({});
			expect(ends("skipped")).toEqual({});
			expect(laneEnds(null)).toEqual({});
			expect(
				laneEnds(
					nativeRecord("a".repeat(40), INPUTS, [
						{ lane: "native-fast", tests: [] },
					]),
				),
			).toEqual({});
		});
	});

	test("each guest row names its run and its control", () => {
		expect(runWaits()["ESS-remote-status-in-band"]).toEqual([
			"run scripts/rebuild/119-guest-tests.ts --run gt-candidate",
			"run scripts/rebuild/119-guest-tests.ts --run gt-control",
		]);
	});
});
