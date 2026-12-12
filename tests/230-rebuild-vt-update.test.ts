// The library update rehearsal (`_docs/16-rebuild.md` → Library update
// rehearsal): the header diff and the state diff on small made-up inputs, the
// test-log reading, every rule of `77 --check` broken one at a time on a
// fixture record, and the committed record. Offline: no download, no build.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import type { State } from "../scripts/rebuild/lib/replay-compare";
import { GATED_TESTS, readInputs } from "../scripts/rebuild/lib/vt-pane-run";
import {
	declarations,
	diffHeaders,
	headerSide,
} from "../scripts/rebuild/lib/vt-update-headers";
import {
	RECORD_FILE,
	REGENERATE,
	type Rehearsal,
	ROWS_FILE,
	rehearsalProblems,
	rehearsalRows,
	versionDifferences,
} from "../scripts/rebuild/lib/vt-update-record";
import {
	changedFiles,
	listFailures,
	pinLiterals,
	type SuiteRun,
	suiteProblems,
	suiteRun,
} from "../scripts/rebuild/lib/vt-update-suite";

const ROOT = join(import.meta.dir, "..");

// ---- Made-up headers -------------------------------------------------------

const HEADER_A = `/** @file a.h */
#define GHOSTTY_VT_VERSION "9.0.1"
typedef enum GHOSTTY_ENUM_TYPED {
    GHOSTTY_THING_OPT_A = 0,
    GHOSTTY_THING_OPT_B = 1,
} GhosttyThingOption;
typedef enum GHOSTTY_ENUM_TYPED {
    GHOSTTY_COLOR_RED,
    GHOSTTY_COLOR_BLUE,
} GhosttyColor;
typedef struct { int x; } GhosttyPoint;
typedef void (*GhosttyCallback)(void* ud);
/** Makes a thing. */
GHOSTTY_API int ghostty_thing_new(int size);
GHOSTTY_API void ghostty_thing_free(void* t);
`;

const COMMENTS_A =
	"/** One comment. */\nGHOSTTY_API int ghostty_other(void);\n";

function sides(b: string, commentsB = COMMENTS_A) {
	return {
		from: headerSide({ "ghostty/a.h": HEADER_A, "ghostty/c.h": COMMENTS_A }),
		to: headerSide({ "ghostty/a.h": b, "ghostty/c.h": commentsB }),
	};
}

describe("header diff on made-up headers", () => {
	test("equal headers give an empty diff", () => {
		const s = sides(HEADER_A);
		expect(diffHeaders(s.from, s.to)).toEqual({
			added: [],
			removed: [],
			changed: [],
			files_added: [],
			files_removed: [],
			files_changed: [],
			comment_only_files: [],
		});
	});

	test("a changed signature is a changed function", () => {
		const s = sides(HEADER_A.replace("int size", "long size"));
		const d = diffHeaders(s.from, s.to);
		expect(d.changed).toEqual(["function:ghostty_thing_new"]);
		expect(d.files_changed).toEqual(["ghostty/a.h"]);
	});

	test("an added function, a removed one and an added option key are named", () => {
		const b = HEADER_A.replace(
			"GHOSTTY_API void ghostty_thing_free(void* t);",
			"GHOSTTY_API void ghostty_thing_reset(void* t);",
		).replace(
			"GHOSTTY_THING_OPT_B = 1,",
			"GHOSTTY_THING_OPT_B = 1,\n    GHOSTTY_THING_OPT_C = 2,",
		);
		const d = diffHeaders(sides(b).from, sides(b).to);
		expect(d.added).toEqual([
			"function:ghostty_thing_reset",
			"option:GHOSTTY_THING_OPT_C",
		]);
		expect(d.removed).toEqual(["function:ghostty_thing_free"]);
		expect(d.changed).toEqual(["type:GhosttyThingOption"]);
	});

	test("an implicit enum value that moves is a changed constant", () => {
		const b = HEADER_A.replace(
			"GHOSTTY_COLOR_RED,",
			"GHOSTTY_COLOR_GREEN,\n    GHOSTTY_COLOR_RED,",
		);
		const d = diffHeaders(sides(b).from, sides(b).to);
		expect(d.added).toEqual(["constant:GHOSTTY_COLOR_GREEN"]);
		expect(d.changed).toEqual([
			"constant:GHOSTTY_COLOR_BLUE",
			"constant:GHOSTTY_COLOR_RED",
			"type:GhosttyColor",
		]);
	});

	test("a struct field, a callback and a macro value are changes", () => {
		const b = HEADER_A.replace("int x;", "int x; int y;")
			.replace("void* ud", "void* ud, int n")
			.replace('"9.0.1"', '"9.0.2"');
		expect(diffHeaders(sides(b).from, sides(b).to).changed).toEqual([
			"callback:GhosttyCallback",
			"macro:GHOSTTY_VT_VERSION",
			"type:GhosttyPoint",
		]);
	});

	test("a comment change is a comment-only file, not a declaration change", () => {
		const s = sides(HEADER_A, COMMENTS_A.replace("One", "Another"));
		const d = diffHeaders(s.from, s.to);
		expect(d.changed).toEqual([]);
		expect(d.comment_only_files).toEqual(["ghostty/c.h"]);
	});

	test("a declaration that moves to another header unchanged is no declaration change", () => {
		const from = headerSide({
			"ghostty/a.h": HEADER_A,
			"ghostty/c.h": COMMENTS_A,
		});
		const to = headerSide({
			"ghostty/a.h": `${HEADER_A}GHOSTTY_API int ghostty_other(void);\n`,
			"ghostty/c.h": "/** One comment. */\n",
		});
		const diff = diffHeaders(from, to);
		expect([diff.added, diff.removed, diff.changed]).toEqual([[], [], []]);
		expect(diff.files_changed).toEqual(["ghostty/a.h", "ghostty/c.h"]);
	});

	test("an added and a removed header file are named", () => {
		const from = headerSide({
			"ghostty/a.h": HEADER_A,
			"ghostty/old.h": COMMENTS_A,
		});
		const to = headerSide({
			"ghostty/a.h": HEADER_A,
			"ghostty/new.h": COMMENTS_A,
		});
		const diff = diffHeaders(from, to);
		expect(diff.files_added).toEqual(["ghostty/new.h"]);
		expect(diff.files_removed).toEqual(["ghostty/old.h"]);
		expect(diff.files_changed).toEqual([]);
	});

	test("an enum constant reads its kind from the enum's name", () => {
		const kinds = declarations(HEADER_A, "a.h").map(
			(d) => `${d.kind}:${d.name}`,
		);
		expect(kinds).toContain("option:GHOSTTY_THING_OPT_A");
		expect(kinds).toContain("constant:GHOSTTY_COLOR_RED");
		expect(kinds).toContain("callback:GhosttyCallback");
	});
});

// ---- Made-up states ----------------------------------------------------------

function state(): State {
	return {
		size: [4, 2],
		cursor: [1, 1, 0, 1],
		screen: 0,
		scrollback: 0,
		kitty_keyboard: 0,
		mouse_tracking: 0,
		ground: 1,
		processing_error: 0,
		title: "",
		pwd: "",
		colors: [],
		palette_default_sha256: "p",
		palette: {},
		modes: { "25": 1 },
		kitty: null,
		rows: [
			{ f: [0, 0, 0], c: [[0, "a", 1, null, null, 0, 0, null]] },
			{ f: [0, 0, 0], c: [[0, "b", 1, null, null, 0, 0, null]] },
		],
		pen: null,
		replies: "",
		events: [],
	};
}

describe("state diff on made-up states", () => {
	test("equal states give no difference", () => {
		expect(versionDifferences("s", "whole", state(), state())).toEqual([]);
	});

	test("one cell's text is one cell-text difference at its position", () => {
		const b = state();
		(b.rows[1]?.c[0] as unknown[])[1] = "x";
		expect(versionDifferences("s", "byte", state(), b)).toEqual([
			{
				stream: "s",
				chunking: "byte",
				kind: "cell-text",
				where: "row 1 col 0",
			},
		]);
	});

	test("one mode and one reply byte are named by kind", () => {
		const b = state();
		b.modes["25"] = 0;
		b.replies = "1b";
		expect(
			versionDifferences("s", "whole", state(), b).map((d) => d.kind),
		).toEqual(["modes", "reply-extra"]);
	});
});

// ---- Test logs and package files ---------------------------------------------

const LOG = [
	"✔ Test alpha() passed after 0.1 seconds.",
	'✘ Test beta() recorded an issue at LibraryTests.swift:12:9: Caught error: host("headers are 9.0.1, the package pins 9.0.2")',
	"✘ Test beta() failed after 0.2 seconds with 1 issue.",
	"✘ Test gamma() recorded an issue at RenderTests.swift:40:5: Expectation failed: 1 == 2",
	"✘ Test gamma() failed after 0.2 seconds with 1 issue.",
	"✘ Test run with 4 tests in 2 suites failed after 1 seconds with 2 issues.",
].join("\n");

describe("test logs, causes and package files", () => {
	test("each declared test gets one result, and an unnamed one is not-run", () => {
		const r = suiteRun(LOG, 1, ["alpha", "beta", "gamma", "delta"]);
		expect(r.results).toEqual({
			alpha: "passed",
			beta: "failed",
			gamma: "failed",
			delta: "not-run",
		});
		expect(r.summary_total).toBe(4);
		expect(r.summary_passed).toBe(false);
	});

	test("only a failure whose issue matches a known cause is listed", () => {
		const listed = listFailures(suiteRun(LOG, 1, ["alpha", "beta", "gamma"]));
		expect(listed.map((l) => `${l.test}:${l.cause}`)).toEqual([
			"beta:second-pin",
		]);
	});

	test("a quoted pinned version is a second pin; an unquoted one is not", () => {
		expect(
			pinLiterals(
				{
					"yen-vt/A.swift": 'let pinned = "9.0.2"',
					"yen-vt/B.swift": "// release 9.0.2",
				},
				"9.0.2",
			),
		).toEqual(["yen-vt/A.swift"]);
	});

	test("changed files are every path whose digest differs or that one side lacks", () => {
		expect(
			changedFiles({ a: "1", b: "2", c: "3" }, { a: "1", b: "9", d: "4" }),
		).toEqual(["b", "c", "d"]);
	});
});

// ---- The rules of 77 --check on a fixture record -----------------------------

const PIN = {
	version: "9.0.2",
	sha256sums_sha256: "s2",
	minisign_public_key: "KEY",
	xcframework: { name: "ghostty-vt-9.0.2.xcframework.zip", sha256: "x2" },
};
const DECLARED = ["alpha", "beta"];
const TRACKED = {
	"yen-vt/Package.swift": "p",
	"yen-vt/Sources/YenVT/Library.swift": "lib-9.0.2",
	"yen-vt/vt-inputs.json": "in-9.0.2",
};

function passing(): SuiteRun {
	return {
		exit: 0,
		summary_total: 2,
		summary_passed: true,
		results: { alpha: "passed", beta: "passed" },
		issues: {},
	};
}

function verification(version: string, sums: string, xc: string) {
	return {
		release_dir: `https://example.invalid/${version}/`,
		sha256sums_sha256: sums,
		sums_digest_pinned: sums === PIN.sha256sums_sha256,
		minisign_public_key: "KEY",
		trusted_comment: "timestamp:1\tfile:SHA256SUMS\thashed",
		xcframework: `ghostty-vt-${version}.xcframework.zip`,
		xcframework_sha256: xc,
		listed_in_sums: true,
		header_version: version,
		slice_headers_equal: true,
	};
}

const REPLAY_SIDE = {
	build_info: {},
	digests: { s1: { whole: "d1", byte: "d1" } },
	exits: { s1: { whole: 0, byte: 0 } },
	keys: [["1b"]],
};

function fixture(): Rehearsal {
	const fromHeaders = headerSide({ "ghostty/a.h": HEADER_A });
	const toHeaders = headerSide({
		"ghostty/a.h": HEADER_A.replace('"9.0.1"', '"9.0.2"'),
	});
	const fromFiles = {
		...TRACKED,
		"yen-vt/Sources/YenVT/Library.swift": "lib-9.0.1",
		"yen-vt/vt-inputs.json": "in-9.0.1",
	};
	return {
		library: "libghostty-vt",
		releases_found: [
			{ version: "9.0.1", how: "probe" },
			{ version: "9.0.2", how: "probe" },
		],
		release_listing: "no listing",
		pair: { from: "9.0.1", to: "9.0.2", why: "the last step" },
		pinned_side: "to",
		tracked_package: TRACKED,
		declared_tests: DECLARED,
		header_diff: diffHeaders(fromHeaders, toHeaders),
		sides: {
			from: {
				version: "9.0.1",
				verification: verification("9.0.1", "s1", "x1"),
				headers: fromHeaders,
				attempts: [
					{
						label: "pin-only",
						edits: [],
						changed_files: ["yen-vt/vt-inputs.json"],
						files: { ...TRACKED, "yen-vt/vt-inputs.json": "in-9.0.1" },
						build_exit: 0,
						suite: {
							...passing(),
							exit: 1,
							summary_passed: false,
							results: { alpha: "passed", beta: "failed" },
							issues: { beta: "headers are 9.0.1, the package pins 9.0.2" },
						},
						listed_failures: [
							{ test: "beta", cause: "second-pin", reason: "the second pin" },
						],
					},
					{
						label: "pin-and-literals",
						edits: [
							{
								path: "yen-vt/Sources/YenVT/Library.swift",
								from: '"9.0.2"',
								to: '"9.0.1"',
							},
						],
						changed_files: [
							"yen-vt/Sources/YenVT/Library.swift",
							"yen-vt/vt-inputs.json",
						],
						files: fromFiles,
						build_exit: 0,
						suite: passing(),
						listed_failures: [],
					},
				],
				replay: structuredClone(REPLAY_SIDE),
			},
			to: {
				version: "9.0.2",
				verification: verification("9.0.2", "s2", "x2"),
				headers: toHeaders,
				attempts: [
					{
						label: "pin",
						edits: [],
						changed_files: [],
						files: { ...TRACKED },
						build_exit: 0,
						suite: passing(),
						listed_failures: [],
					},
				],
				replay: structuredClone(REPLAY_SIDE),
			},
		},
		replay: {
			driver_sha256: "d",
			streams: ["s1"],
			chunkings: ["whole", "byte"],
			differences: [],
			differing_states: {},
			key_cells: 1,
			key_differences: [],
			pinned_matches_committed_candidate: {
				compared: 2,
				equal: 2,
				unequal: [],
			},
		},
		known_differences: [],
		update_must_edit: [
			"yen-vt/Sources/YenVT/Library.swift",
			"yen-vt/vt-inputs.json",
		],
		regenerate: [...REGENERATE],
		evidence: "executed",
		swift: "Swift version 6",
		timing_claims: "none",
	};
}

/** The fixture broken one way must fail for the stated reason, and only that. */
function failsWith(edit: (r: Rehearsal) => void, reason: RegExp): void {
	const r = fixture();
	edit(r);
	const problems = rehearsalProblems(r, PIN);
	expect(problems.length).toBeGreaterThan(0);
	expect(problems.every((p) => reason.test(p))).toBe(true);
}

describe("77 --check rules on a fixture record", () => {
	test("the fixture itself passes", () => {
		expect(rehearsalProblems(fixture(), PIN)).toEqual([]);
	});

	test("a record of another pin fails", () => {
		const problems = rehearsalProblems(fixture(), {
			...PIN,
			sha256sums_sha256: "s9",
		});
		expect(problems).toEqual([
			"the pinned side's SHA256SUMS digest is not the one yen-vt/vt-inputs.json names; rerun the rehearsal",
		]);
	});

	test("an archive the signed list does not name fails", () => {
		failsWith((r) => {
			r.sides.from.verification.listed_in_sums = false;
		}, /from 9.0.1: the archive is not the one the signed list names/);
	});

	test("a list verified with no signature fails", () => {
		failsWith((r) => {
			r.sides.from.verification.trusted_comment = "";
		}, /from 9.0.1: no trusted comment/);
	});

	test("the pinned side's list that is not the pinned list fails", () => {
		failsWith((r) => {
			r.sides.to.verification.sums_digest_pinned = false;
		}, /to 9.0.2: the signed list is not the pinned one/);
	});

	test("a version whose final suite did not run fails", () => {
		failsWith((r) => {
			const a = r.sides.to.attempts[0];
			if (a) a.suite = null;
		}, /to 9.0.2 pin: the suite did not run/);
	});

	test("a declared test that did not run fails", () => {
		failsWith((r) => {
			const a = r.sides.to.attempts[0];
			if (a?.suite) a.suite.results.beta = "not-run";
		}, /to 9.0.2 pin: beta did not run/);
	});

	test("a failure the record does not list fails", () => {
		failsWith((r) => {
			const a = r.sides.from.attempts[0];
			if (a) a.listed_failures = [];
		}, /from 9.0.1 pin-only: beta failed and the record does not list it/);
	});

	test("a header change the record does not list fails", () => {
		failsWith((r) => {
			r.header_diff.changed = [];
		}, /header change not listed in changed: macro:GHOSTTY_VT_VERSION/);
	});

	test("a header change hidden by editing one side's surface fails", () => {
		failsWith((r) => {
			r.sides.to.headers.surface["function:ghostty_thing_new"] =
				"ghostty/a.h|ffff";
		}, /header change not listed in changed: function:ghostty_thing_new/);
	});

	test("a changed package file the record does not list fails", () => {
		failsWith((r) => {
			const a = r.sides.to.attempts[0];
			if (a) a.files["yen-vt/Package.swift"] = "edited";
		}, /to 9.0.2 pin: (the staged package changed yen-vt\/Package.swift, and the record lists nothing|yen-vt\/Package.swift changed with no edit that says why)|the update changes/);
	});

	test("an update that edits a file the record does not list fails", () => {
		failsWith((r) => {
			r.update_must_edit = ["yen-vt/vt-inputs.json"];
		}, /the update changes yen-vt\/Sources\/YenVT\/Library.swift, yen-vt\/vt-inputs.json, and the record lists yen-vt\/vt-inputs.json/);
	});

	test("a replay difference the record does not list fails", () => {
		failsWith((r) => {
			const d = r.sides.to.replay.digests.s1;
			if (d) d.byte = "d2";
		}, /s1\|byte: the versions differ and the record lists no difference/);
	});
});

describe("the rerun list of a pin update", () => {
	test("it names every script that reads the library pin", () => {
		const dir = join(ROOT, "scripts/rebuild");
		const readers = readdirSync(dir)
			.filter((n) => /^\d{2,3}-.*\.ts$/.test(n))
			.filter((n) =>
				/readInputs\(\)|INPUTS_FILE|vt-inputs\.json|libghostty_vt/.test(
					readFileSync(join(dir, n), "utf8"),
				),
			);
		expect(readers.length).toBeGreaterThan(3);
		const unnamed = readers.filter(
			(n) => !REGENERATE.some((entry) => entry.startsWith(n)),
		);
		expect(unnamed).toEqual([]);
	});

	test("a record that holds another list fails", () => {
		failsWith((r) => {
			r.regenerate = r.regenerate.slice(1);
		}, /rerun list/);
		failsWith((r) => {
			r.regenerate = [...r.regenerate, "00-other.ts"];
		}, /rerun list/);
	});
});

describe("suite rules", () => {
	test("a run with no summary line, with no passing test, or whose summary disagrees fails", () => {
		expect(
			suiteProblems("x", { ...passing(), summary_total: null }, []),
		).toEqual(["x: no test summary line"]);
		const allFailed: SuiteRun = {
			...passing(),
			summary_passed: false,
			results: { alpha: "failed", beta: "failed" },
		};
		const listed = ["alpha", "beta"].map((test) => ({
			test,
			cause: "second-pin",
			reason: "the second pin",
		}));
		expect(suiteProblems("x", allFailed, listed)).toEqual([
			"x: zero tests passed",
		]);
		expect(
			suiteProblems("x", { ...passing(), summary_passed: false }, []),
		).toEqual(["x: the summary and the results disagree"]);
	});

	test("a skipped test fails unless it is a gated control", () => {
		const skipped: SuiteRun = {
			...passing(),
			results: { alpha: "passed", beta: "skipped" },
		};
		expect(suiteProblems("x", skipped, [])).toEqual(["x: beta skipped"]);
		const gated = GATED_TESTS[0] as string;
		const control: SuiteRun = {
			...passing(),
			results: { alpha: "passed", [gated]: "skipped" },
		};
		expect(suiteProblems("x", control, [])).toEqual([]);
	});
});

describe("77 --check rules on a fixture record, each field", () => {
	test("another pinned version, archive name or key fails by its own name", () => {
		const reason = (name: string) =>
			`the pinned side's ${name} is not the one yen-vt/vt-inputs.json names; rerun the rehearsal`;
		expect(rehearsalProblems(fixture(), { ...PIN, version: "9.0.3" })).toEqual([
			reason("version"),
		]);
		expect(
			rehearsalProblems(fixture(), {
				...PIN,
				xcframework: { ...PIN.xcframework, name: "other.zip" },
			}),
		).toEqual([reason("XCFramework")]);
		expect(
			rehearsalProblems(fixture(), { ...PIN, minisign_public_key: "OTHER" }),
		).toEqual([
			reason("minisign key"),
			"from 9.0.1: SHA256SUMS was not verified with the pinned key",
			"to 9.0.2: SHA256SUMS was not verified with the pinned key",
		]);
	});

	test("the other side's list verified with another key fails", () => {
		failsWith((r) => {
			r.sides.from.verification.minisign_public_key = "OTHER";
		}, /^from 9\.0\.1: SHA256SUMS was not verified with the pinned key$/);
	});

	test("an archive of another version, headers of another version, and slices that differ fail", () => {
		failsWith((r) => {
			r.sides.from.verification.xcframework =
				"ghostty-vt-9.0.2.xcframework.zip";
		}, /^from 9\.0\.1: the archive name does not carry the version$/);
		failsWith((r) => {
			r.sides.from.verification.header_version = "9.0.2";
		}, /^from 9\.0\.1: the headers say 9\.0\.2$/);
		failsWith((r) => {
			r.sides.to.verification.slice_headers_equal = false;
		}, /^to 9\.0\.2: the slices' headers differ$/);
	});

	test("a staged change the attempt does not list, or lists with no edit, fails", () => {
		failsWith((r) => {
			const a = r.sides.from.attempts[0];
			if (a) a.changed_files = [];
		}, /^from 9\.0\.1 pin-only: the staged package changed yen-vt\/vt-inputs\.json, and the record lists nothing$/);
		failsWith((r) => {
			const a = r.sides.from.attempts[1];
			if (a) a.edits = [];
		}, /^from 9\.0\.1 pin-and-literals: yen-vt\/Sources\/YenVT\/Library\.swift changed with no edit that says why$/);
	});

	test("an earlier attempt whose build did not run, and a side with no attempt, fail", () => {
		failsWith((r) => {
			const a = r.sides.from.attempts[0];
			if (!a) return;
			a.build_exit = null;
			a.suite = null;
			a.listed_failures = [];
		}, /^from 9\.0\.1 pin-only: the build did not run$/);
		failsWith((r) => {
			r.sides.to.attempts = [];
		}, /^to 9\.0\.2: no staged build$/);
	});

	test("results that do not name every declared test fail", () => {
		failsWith((r) => {
			r.declared_tests = [...DECLARED, "gamma"];
		}, /^(from 9\.0\.1|to 9\.0\.2): the results do not name every declared test$/);
	});

	test("a listed header change the surfaces do not show fails", () => {
		failsWith((r) => {
			r.header_diff.changed.push("function:ghostty_never");
		}, /^header change listed in changed but not in the surfaces: function:ghostty_never$/);
	});

	test("a driver run that ends otherwise in one version only, and a difference listed where the versions are equal, fail", () => {
		failsWith((r) => {
			const e = r.sides.from.replay.exits.s1;
			if (e) e.byte = 133;
			const d = r.sides.from.replay.digests.s1;
			if (d) d.byte = null;
			r.sides.from.replay.crashes = { s1: { byte: "SIGTRAP: panic: x" } };
		}, /^s1\|byte: the versions differ and the record lists no difference$/);
		failsWith((r) => {
			r.replay.differences.push({
				stream: "s1",
				chunking: "byte",
				kind: "cell-text",
				where: "row 0 col 0",
			});
		}, /^s1\|byte: a difference is listed where the versions are equal$/);
	});

	test("a run that did not exit 0 and records no crash, or a missing run, fails", () => {
		failsWith((r) => {
			for (const side of [r.sides.from, r.sides.to]) {
				const e = side.replay.exits.s1;
				if (e) e.byte = 3;
				const d = side.replay.digests.s1;
				if (d) d.byte = null;
			}
		}, /^s1\|byte: a driver run that did not exit 0 records no crash$/);
		failsWith((r) => {
			r.sides.to.replay.exits.s1 = { whole: 0 };
		}, /^s1\|byte: a driver run is missing$/);
	});

	test("the same crash in both versions is a result, and its row names it", () => {
		const r = fixture();
		for (const side of [r.sides.from, r.sides.to]) {
			side.replay.exits.s1 = { whole: 133, byte: 133 };
			side.replay.digests.s1 = { whole: null, byte: null };
			side.replay.crashes = {
				s1: { whole: "SIGTRAP: panic: x", byte: "SIGTRAP: panic: x" },
			};
		}
		expect(rehearsalProblems(r, PIN)).toEqual([]);
		const replay = rehearsalRows(r).find((x) => x.id === "VUR-replay");
		expect(String(replay?.finding)).toContain(
			"2 runs crash the same way in both releases (s1: SIGTRAP: panic: x)",
		);
		expect(
			(replay?.facts as Record<string, unknown> | undefined)?.crashes_in_both,
		).toEqual(["s1|byte|SIGTRAP: panic: x", "s1|whole|SIGTRAP: panic: x"]);
	});

	test("a listed difference whose stored states recount to it passes after the record is written canonically", () => {
		const r = fixture();
		const to = state();
		(to.rows[1]?.c[0] as unknown[])[1] = "x";
		r.sides.to.replay.digests.s1 = { whole: "d2", byte: "d2" };
		r.replay.differences = [
			...versionDifferences("s1", "whole", state(), to),
			...versionDifferences("s1", "byte", state(), to),
		];
		r.replay.differing_states = { s1: { from: state(), to } };
		expect(rehearsalProblems(r, PIN)).toEqual([]);
		// The committed record has sorted keys; the recount must not depend on key order.
		const written = JSON.parse(canonicalJson(r)) as Rehearsal;
		expect(rehearsalProblems(written, PIN)).toEqual([]);
	});

	test("two crashes are the same result only with the same exit status and message", () => {
		const unlisted = ["whole", "byte"].map(
			(c) => `s1|${c}: the versions differ and the record lists no difference`,
		);
		for (const [exit, crash] of [
			[134, "SIGTRAP: panic: x"],
			[133, "SIGTRAP: panic: y"],
		] as const) {
			const r = fixture();
			for (const side of [r.sides.from, r.sides.to]) {
				const to = side === r.sides.to;
				const e = to ? exit : 133;
				const c = to ? crash : "SIGTRAP: panic: x";
				side.replay.exits.s1 = { whole: e, byte: e };
				side.replay.digests.s1 = { whole: null, byte: null };
				side.replay.crashes = { s1: { whole: c, byte: c } };
			}
			expect(rehearsalProblems(r, PIN)).toEqual(unlisted);
			const row = rehearsalRows(r).find((x) => x.id === "VUR-replay");
			expect(
				(row?.facts as Record<string, unknown> | undefined)?.crashes_in_both,
			).toEqual([]);
		}
	});

	test("a run that exits 0 with no state fails", () => {
		failsWith((r) => {
			for (const side of [r.sides.from, r.sides.to])
				side.replay.digests.s1 = { whole: "d1", byte: null };
		}, /^s1\|byte: a driver run that exited 0 has no state$/);
	});

	test("a listed difference of another kind or place than the states give fails", () => {
		for (const change of [{ kind: "title" }, { where: "elsewhere" }]) {
			const r = fixture();
			const to = state();
			(to.rows[1]?.c[0] as unknown[])[1] = "x";
			r.sides.to.replay.digests.s1 = { whole: "d2", byte: "d2" };
			r.replay.differences = ["whole", "byte"].flatMap((c) =>
				versionDifferences("s1", c, state(), to),
			);
			r.replay.differing_states = { s1: { from: state(), to } };
			expect(rehearsalProblems(r, PIN)).toEqual([]);
			Object.assign(r.replay.differences[0] ?? {}, change);
			expect(rehearsalProblems(r, PIN).length).toBe(1);
		}
	});

	test("a crash in one version only is an exit difference the record must list", () => {
		const r = fixture();
		r.sides.to.replay.exits.s1 = { whole: 133, byte: 133 };
		r.sides.to.replay.digests.s1 = { whole: null, byte: null };
		r.sides.to.replay.crashes = {
			s1: { whole: "SIGTRAP: panic: x", byte: "SIGTRAP: panic: x" },
		};
		expect(rehearsalProblems(r, PIN)).toEqual([
			"s1|whole: the versions differ and the record lists no difference",
			"s1|byte: the versions differ and the record lists no difference",
		]);
		r.replay.differences = ["whole", "byte"].map((chunking) => ({
			stream: "s1",
			chunking,
			kind: "exit",
			where: "driver",
		}));
		expect(rehearsalProblems(r, PIN)).toEqual([]);
	});

	test("stored differing states whose recount is not the listed differences fail", () => {
		failsWith((r) => {
			const to = state();
			(to.rows[1]?.c[0] as unknown[])[1] = "x";
			r.replay.differing_states = { s1: { from: state(), to } };
		}, /^s1\|whole: the listed differences are not the recount$/);
	});
});

// ---- The committed record ------------------------------------------------------

describe("the committed rehearsal", () => {
	const text = readFileSync(join(ROOT, RECORD_FILE), "utf8");
	const record = JSON.parse(text) as Rehearsal;

	test("passes every rule against the tree's pin", () => {
		expect(rehearsalProblems(record, readInputs(ROOT))).toEqual([]);
	});

	test("the committed record of another pin or with an unlisted failure fails", () => {
		const other = structuredClone(record);
		other.sides[other.pinned_side].verification.xcframework_sha256 = "0".repeat(
			64,
		);
		expect(rehearsalProblems(other, readInputs(ROOT))).toContain(
			"the pinned side's XCFramework digest is not the one yen-vt/vt-inputs.json names; rerun the rehearsal",
		);
		const unlisted = structuredClone(record);
		const first = unlisted.sides.from.attempts[0];
		if (first) first.listed_failures = first.listed_failures.slice(1);
		expect(
			rehearsalProblems(unlisted, readInputs(ROOT)).filter((p) =>
				p.includes("failed and the record does not list it"),
			),
		).toHaveLength(1);
	});

	test("the rows are the ones the record gives", () => {
		expect(readFileSync(join(ROOT, ROWS_FILE), "utf8")).toBe(
			canonicalJsonl(rehearsalRows(record)),
		);
	});

	test("every file digest carries its sha256: prefix", () => {
		const maps = [
			record.tracked_package,
			...(["from", "to"] as const).flatMap((n) => [
				record.sides[n].headers.files,
				record.sides[n].headers.code,
				...record.sides[n].attempts.map((a) => a.files),
			]),
		];
		const values = maps.flatMap((m) => Object.values(m));
		expect(values.length).toBeGreaterThan(0);
		expect(values.filter((v) => !/^sha256:[0-9a-f]{64}$/.test(v))).toEqual([]);
	});

	test("holds no local path, user name or host name", () => {
		expect(privacyFindings(text, RECORD_FILE, machinePrivacyContext())).toEqual(
			[],
		);
		expect(text).not.toMatch(/\/(Users|private|var\/folders|tmp)\//);
	});

	test("the check script passes offline", () => {
		const r = spawnSync(
			"bun",
			["scripts/rebuild/77-vt-update-rehearsal.ts", "--check"],
			{
				cwd: ROOT,
				encoding: "utf8",
				env: { ...process.env, NODE_ENV: "test" },
			},
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^RAN\|vt-update\|.*stale=0$/m);
	});
});
