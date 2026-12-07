// The VT core replay (`_docs/16-rebuild.md` → VT core replay): the negative
// controls of the comparison, the chunker, the cause table and the committed
// record. Offline: no build, no driver, no network; every fixture is a small
// state written here.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
	type Row,
} from "../scripts/lib/rebuild-data";
import { currentBindings } from "../scripts/rebuild/lib/replay-bindings";
import {
	CAUSES,
	type Cause,
	causeSourceProblems,
} from "../scripts/rebuild/lib/replay-causes";
import {
	CHUNKINGS,
	chunkOps,
	cutCounts,
	lexStates,
} from "../scripts/rebuild/lib/replay-chunk";
import {
	type Cell,
	compareStates,
	describe as describeDifference,
	type State,
	type Row as StateRow,
} from "../scripts/rebuild/lib/replay-compare";
import {
	CONFIGS,
	EVENTS,
	optionFlipChanges,
} from "../scripts/rebuild/lib/replay-keys";
import {
	analyze,
	type CoreRun,
	FIELD_PROBES,
	OPEN_ROWS_FILE,
	ROWS_FILE,
	RUN_RECORD,
	type RunRecord,
	withinCore,
} from "../scripts/rebuild/lib/replay-record";
import { STREAMS, streamBytes } from "../scripts/rebuild/lib/replay-streams";

const ROOT = join(import.meta.dir, "..");
const record = (): RunRecord =>
	JSON.parse(readFileSync(join(ROOT, RUN_RECORD), "utf8")) as RunRecord;

const STYLE_RED = "fg=p1 bg=null ul=null flags=0";
const STYLE_BOLD = "fg=null bg=null ul=null flags=1";

/** A two-row screen with one row of scrollback above it and one reply. */
function fixture(): State {
	return {
		size: [4, 2],
		cursor: [1, 2, 0, 1],
		screen: 0,
		scrollback: 1,
		kitty_keyboard: 0,
		mouse_tracking: 0,
		ground: 1,
		processing_error: 0,
		title: "",
		pwd: "",
		colors: ["r-4", "r-4", "r-4"],
		palette_default_sha256: "0".repeat(64),
		palette: {},
		modes: { "?25": 1 },
		kitty: { images: [], placements: [] },
		rows: [
			{ f: [0, 0, 0], c: [[0, "1", 0, null, null, 0, 0, null]] },
			{ f: [0, 0, 0], c: [[0, "a", 0, STYLE_RED, null, 0, 0, null]] },
			{ f: [0, 0, 0], c: [[0, "b", 0, null, null, 0, 0, null]] },
		],
		pen: null,
		replies: Buffer.from("\x1b[?62;22;52c").toString("hex"),
		events: ["query:da1"],
	};
}

function mutate(edit: (s: State) => void): State {
	const s = structuredClone(fixture());
	edit(s);
	return s;
}

function lines(stream: string, b: State): string[] {
	return compareStates(
		{ exit: 0, state: fixture() },
		{ exit: 0, state: b },
	).map((d) => describeDifference(stream, "whole", d));
}

describe("negative controls", () => {
	test("the fixture equals itself", () => {
		expect(lines("fixture", fixture())).toEqual([]);
	});

	test("one changed cell text fails at its row and column", () => {
		const b = mutate((s) => {
			(s.rows[1]?.c[0] as unknown[])[1] = "x";
		});
		expect(lines("cell", b)).toEqual(["cell|whole|cell-text|row 1 col 0"]);
	});

	test("one changed cell style fails as a style difference only", () => {
		const b = mutate((s) => {
			(s.rows[1]?.c[0] as unknown[])[3] = STYLE_BOLD;
		});
		expect(lines("style", b)).toEqual(["style|whole|cell-style|row 1 col 0"]);
	});

	test("one missing reply fails at the byte it starts", () => {
		const b = mutate((s) => {
			s.replies = "";
		});
		expect(lines("reply", b)).toEqual([
			"reply|whole|reply-missing|reply byte 0",
		]);
		const half = mutate((s) => {
			s.replies = s.replies.slice(0, 8);
		});
		expect(lines("reply", half)).toEqual([
			"reply|whole|reply-missing|reply byte 4",
		]);
	});

	test("one extra reply byte fails at its position", () => {
		const a = fixture();
		const b = mutate((s) => {
			s.replies += "00";
		});
		expect(lines("extra", b)).toEqual([
			`extra|whole|reply-extra|reply byte ${a.replies.length / 2}`,
		]);
	});

	test("one dropped scrollback line fails on the count and the rows", () => {
		const b = mutate((s) => {
			s.scrollback = 0;
			s.rows.shift();
		});
		const out = lines("scrollback", b);
		expect(out).toContain("scrollback|whole|scrollback|scrollback");
		expect(out).toContain("scrollback|whole|row-count|rows");
		expect(out).toContain("scrollback|whole|cell-text|row 0 col 0");
	});

	test("a chunking that differs inside one core fails naming core, stream, chunking, kind and position", () => {
		const whole = fixture();
		const split = mutate((s) => {
			(s.rows[2]?.c[0] as unknown[])[1] = "c";
		});
		const run: CoreRun = {
			state: whole,
			exits: Object.fromEntries(CHUNKINGS.map((c) => [c.name, 0])),
			digests: Object.fromEntries(
				CHUNKINGS.map((c) => [c.name, c.name === "random-2" ? "b" : "a"]),
			),
			differing: { "random-2": split },
		};
		expect(withinCore("cursor", "candidate", run)).toEqual([
			"candidate|cursor|random-2|cell-text|row 2 col 0",
		]);
		const agreeing: CoreRun = {
			...run,
			digests: { ...run.digests, "random-2": "a" },
			differing: {},
		};
		expect(withinCore("cursor", "candidate", agreeing)).toEqual([]);
	});

	test("a driver that does not exit 0 fails by exit status", () => {
		expect(
			compareStates(
				{ exit: 0, state: fixture() },
				{ exit: 3, state: null },
			).map((d) => describeDifference("exit", "whole", d)),
		).toEqual(["exit|whole|exit|driver"]);
	});
});

describe("chunker", () => {
	test("every chunking of every stream concatenates back to the stream", () => {
		for (const s of STREAMS) {
			const whole = Buffer.from(streamBytes(s)).toString("hex");
			for (const c of CHUNKINGS) {
				const ops = chunkOps(s, c);
				const joined = Buffer.concat(
					ops.flatMap((op) => ("write" in op ? [op.write] : [])),
				).toString("hex");
				expect(`${s.name}|${c.name}|${joined}`).toBe(
					`${s.name}|${c.name}|${whole}`,
				);
			}
		}
	});

	test("whole makes no cut, and the other chunkings cut inside escape and UTF-8 sequences", () => {
		const sum = (name: string, key: "cuts" | "inside_escape" | "inside_utf8") =>
			STREAMS.reduce(
				(n, s) =>
					n +
					cutCounts(s, CHUNKINGS.find((c) => c.name === name) as never)[key],
				0,
			);
		expect(sum("whole", "cuts")).toBe(0);
		for (const c of CHUNKINGS.filter((x) => x.name !== "whole")) {
			expect(`${c.name}:${sum(c.name, "inside_escape") > 0}`).toBe(
				`${c.name}:true`,
			);
		}
		for (const name of ["byte", "fixed-3", "random-1"])
			expect(`${name}:${sum(name, "inside_utf8") > 0}`).toBe(`${name}:true`);
	});

	test("the lexer marks the inside of a CSI, an OSC and a UTF-8 sequence", () => {
		const bytes = new TextEncoder().encode("\x1b[1m\x1b]0;t\x07é");
		const flags = lexStates(bytes).map(
			(s) => `${s.escape ? "e" : "-"}${s.utf8 ? "u" : "-"}`,
		);
		expect(flags).toEqual([
			"e-",
			"e-",
			"e-",
			"--",
			"e-",
			"e-",
			"e-",
			"e-",
			"e-",
			"--",
			"-u",
			"--",
		]);
	});
});

describe("option-as-alt control", () => {
	test("flipping option-as-alt must change the legacy bytes of every left Alt key", () => {
		const altEvents = EVENTS.map((e, i) => [e, i] as const).filter(
			([e]) => e.name.startsWith("alt-") && !e.name.includes("right"),
		);
		const table = CONFIGS.map((c) =>
			EVENTS.map((_, ei) =>
				altEvents.some(([, i]) => i === ei) && c.optionAsAlt === 1
					? "1b62"
					: "62",
			),
		);
		const flip = optionFlipChanges(table);
		expect(flip.unchanged).toEqual([]);
		expect(flip.changed).toBe(flip.pairs * altEvents.length);
		const ignored = optionFlipChanges(
			CONFIGS.map(() => EVENTS.map(() => "62")),
		);
		expect(ignored.changed).toBe(0);
		expect(ignored.unchanged.length).toBe(ignored.pairs * altEvents.length);
	});
});

describe("committed record", () => {
	test("the record matches the streams, chunkings and key matrix and every difference has a cause", () => {
		const result = analyze(record());
		expect(result.problems).toEqual([]);
		expect(result.summary.unexplained).toBe(0);
		expect(result.summary.withinFailures).toBe(0);
		expect(result.summary.keyDifferences).toBe(0);
		expect(result.summary.differing).toBeGreaterThan(0);
	});

	test("without the cause table every difference is unexplained, and a stale cause fails", () => {
		const bare = analyze(record(), []);
		expect(bare.summary.unexplained).toBe(bare.summary.differences);
		const stale = analyze(record(), [
			{
				id: "planted",
				streams: ["tabs"],
				kinds: ["cell-text"],
				differences: 1,
				source: "none",
				explanation: "planted",
			},
		]);
		expect(stale.problems).toContain(
			"cause planted matches no observed difference",
		);
	});

	test("each cause names streams of the list and upstream rows that exist", () => {
		const upstream = new Set(
			readFileSync(join(ROOT, "rebuild/rows/upstream-vt.jsonl"), "utf8")
				.trim()
				.split("\n")
				.map((l) => (JSON.parse(l) as { id: string }).id),
		);
		const streams = new Set(STREAMS.map((s) => s.name));
		expect(CAUSES.length).toBeGreaterThan(0);
		for (const c of CAUSES) {
			const cited = c.source.match(/VTC-[0-9a-f]{12}/g) ?? [];
			expect(cited.length).toBeGreaterThan(0);
			for (const id of cited) expect(upstream.has(id)).toBe(true);
			for (const name of c.streams) expect(streams.has(name)).toBe(true);
		}
	});

	describe("the upstream rows the causes name", () => {
		const upstream = readFileSync(
			join(ROOT, "rebuild/rows/upstream-vt.jsonl"),
			"utf8",
		)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Row);
		const id = "VTC-9f5ca91112c9";
		const withRow = (change: Row) =>
			upstream.map((r) => (r.id === id ? { ...r, ...change } : r));

		test("the committed causes and rows agree", () => {
			expect(causeSourceProblems(CAUSES, upstream)).toEqual([]);
		});

		test("a row that is missing, passes or does not apply contradicts its cause", () => {
			expect(
				causeSourceProblems(
					CAUSES,
					upstream.filter((r) => r.id !== "VTC-b3210e27a30e"),
				),
			).toEqual([
				"cause clear-while-command-runs names VTC-b3210e27a30e, which the upstream-vt set does not hold",
			]);
			for (const status of ["pass", "not-applicable"])
				expect(
					causeSourceProblems(
						CAUSES,
						upstream.map((r) =>
							r.id === "VTC-b3210e27a30e" ? { ...r, status } : r,
						),
					),
				).toEqual([
					`cause clear-while-command-runs shows a difference, and VTC-b3210e27a30e says ${status}`,
				]);
		});

		test("the row of a crash is a fail that cites the stream on both sides", () => {
			const problem = [
				`cause reflow-moved-row-capacity is a crash, and ${id} is not a fail that cites stream reflow-grapheme-pages on both sides`,
			];
			for (const change of [
				{ status: "pending" },
				{ candidate_evidence: null },
				{ reference_evidence: null },
			])
				expect(causeSourceProblems(CAUSES, withRow(change))).toEqual(problem);
		});

		test("a crash whose cause names another row is refused", () => {
			const moved = CAUSES.map((c) =>
				c.crash ? { ...c, source: "VTC-c83edf15b4db" } : c,
			);
			expect(causeSourceProblems(moved, upstream)).toEqual([
				"cause reflow-moved-row-capacity is a crash, and VTC-c83edf15b4db is not a fail that cites stream reflow-grapheme-pages on both sides",
			]);
		});
	});

	test("a changed stream makes the record stale", () => {
		const rec = record();
		const first = rec.streams[0];
		if (!first) throw new Error("empty record");
		first.descriptor_sha256 = "0".repeat(64);
		expect(analyze(rec).problems).toContain(
			`${first.name}: the stream changed since the run; rerun --run`,
		);
	});

	test("the generator's --check passes on the committed rows", () => {
		const r = spawnSync("bun", ["scripts/rebuild/76-vt-replay.ts", "--check"], {
			cwd: ROOT,
			encoding: "utf8",
			env: {
				PATH: process.env.PATH ?? "",
				HOME: process.env.HOME ?? "",
				NODE_ENV: "test",
			},
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^RAN\|vt-replay\|streams=\d+ .*stale=0$/m);
	});

	test("the committed files are private", () => {
		const ctx = machinePrivacyContext();
		const findings = [RUN_RECORD, ROWS_FILE, OPEN_ROWS_FILE].flatMap((path) =>
			privacyFindings(readFileSync(join(ROOT, path), "latin1"), path, ctx),
		);
		expect(findings).toEqual([]);
	});
});

const firstCell = (s: State) => (s.rows[1] as StateRow).c[0] as Cell;

describe("every compared field", () => {
	const cases: [string, (s: State) => void, string][] = [
		[
			"size",
			(s) => {
				s.size = [5, 2];
			},
			"size|size",
		],
		[
			"cursor position",
			(s) => {
				s.cursor[0] = 2;
			},
			"cursor|cursor",
		],
		[
			"pending wrap",
			(s) => {
				s.cursor[2] = 1;
			},
			"cursor|cursor",
		],
		[
			"cursor visibility",
			(s) => {
				s.cursor[3] = 0;
			},
			"cursor|cursor",
		],
		[
			"active screen",
			(s) => {
				s.screen = 1;
			},
			"screen|screen",
		],
		[
			"scrollback count",
			(s) => {
				s.scrollback = 2;
			},
			"scrollback|scrollback",
		],
		[
			"Kitty keyboard flag",
			(s) => {
				s.kitty_keyboard = 5;
			},
			"flags|kitty_keyboard",
		],
		[
			"mouse tracking",
			(s) => {
				s.mouse_tracking = 1;
			},
			"flags|mouse_tracking",
		],
		[
			"parser state",
			(s) => {
				s.ground = 0;
			},
			"flags|ground",
		],
		[
			"processing error",
			(s) => {
				s.processing_error = 1;
			},
			"flags|processing_error",
		],
		[
			"title",
			(s) => {
				s.title = "t";
			},
			"title|title",
		],
		[
			"working directory",
			(s) => {
				s.pwd = "p";
			},
			"pwd|pwd",
		],
		[
			"dynamic color",
			(s) => {
				s.colors[1] = "#010203";
			},
			"colors|colors",
		],
		[
			"default palette",
			(s) => {
				s.palette_default_sha256 = "1".repeat(64);
			},
			"palette|palette_default_sha256",
		],
		[
			"palette entry",
			(s) => {
				s.palette["1"] = "#102030";
			},
			"palette|palette",
		],
		[
			"Kitty image",
			(s) => {
				s.kitty = { images: [{ id: 1 }], placements: [] };
			},
			"kitty|kitty",
		],
		[
			"pen",
			(s) => {
				s.pen = STYLE_BOLD;
			},
			"pen|pen",
		],
		[
			"mode",
			(s) => {
				s.modes["?25"] = 0;
			},
			"modes|mode ?25",
		],
		[
			"mode one side lacks",
			(s) => {
				s.modes["?2004"] = 1;
			},
			"modes|mode ?2004",
		],
		[
			"event",
			(s) => {
				s.events[0] = "query:da2";
			},
			"events|event 0",
		],
		["extra event", (s) => void s.events.push("bell"), "events|event 1"],
		[
			"row flag",
			(s) => {
				(s.rows[1] as StateRow).f[0] = 1;
			},
			"row-flags|row 1",
		],
		[
			"cell width",
			(s) => {
				firstCell(s)[2] = 1;
			},
			"cell-width|row 1 col 0",
		],
		[
			"cell background",
			(s) => {
				firstCell(s)[7] = "p4";
			},
			"cell-style|row 1 col 0",
		],
		[
			"cell link",
			(s) => {
				firstCell(s)[4] = "https://example.com";
			},
			"cell-link|row 1 col 0",
		],
		[
			"protected cell",
			(s) => {
				firstCell(s)[5] = 1;
			},
			"cell-attributes|row 1 col 0",
		],
		[
			"cell semantic content",
			(s) => {
				firstCell(s)[6] = 2;
			},
			"cell-attributes|row 1 col 0",
		],
		[
			"cell one side lacks",
			(s) =>
				void (s.rows[2] as StateRow).c.push([
					3,
					"z",
					0,
					null,
					null,
					0,
					0,
					null,
				]),
			"cell-missing|row 2 col 3",
		],
		[
			"reply byte of the same length",
			(s) => {
				s.replies = Buffer.from("\x1b[?62;22;53c").toString("hex");
			},
			"reply-changed|reply byte 10",
		],
	];
	for (const [name, edit, expected] of cases)
		test(`a changed ${name} is the one difference ${expected}`, () => {
			expect(lines("s", mutate(edit))).toEqual([`s|whole|${expected}`]);
		});

	test("two drivers that printed a state and exited differently differ by exit status", () => {
		expect(
			compareStates(
				{ exit: 0, state: fixture() },
				{ exit: 3, state: fixture() },
			).map((d) => describeDifference("s", "whole", d)),
		).toEqual(["s|whole|exit|driver"]);
	});
});

describe("record rules", () => {
	const problems = (edit: (r: RunRecord) => void) => {
		const rec = record();
		edit(rec);
		return analyze(rec, undefined, currentBindings(ROOT)).problems;
	};
	const state = (
		r: RunRecord,
		core: "reference" | "candidate",
		stream: string,
	) => {
		const s = r.cores[core][stream]?.state;
		if (!s) throw new Error(`${core} has no state for ${stream}`);
		return s;
	};

	test("the committed record is of this tree's driver, release and reference commits", () => {
		expect(
			analyze(record(), undefined, currentBindings(ROOT)).problems,
		).toEqual([]);
	});

	const foreign: [string, (r: RunRecord) => void][] = [
		[
			"driver source",
			(r) => {
				r.driver_sha256 = "0".repeat(64);
			},
		],
		[
			"release archive",
			(r) => {
				r.candidate.xcframework_sha256 = "0".repeat(64);
			},
		],
		[
			"release SHA256SUMS",
			(r) => {
				r.candidate.sha256sums_sha256 = "0".repeat(64);
			},
		],
		[
			"release version",
			(r) => {
				r.candidate.header_version = "9.9.9";
			},
		],
		[
			"engine commit",
			(r) => {
				r.reference.engine_commit = "0".repeat(40);
			},
		],
		[
			"app commit",
			(r) => {
				r.reference.app_commit = "0".repeat(40);
			},
		],
	];
	for (const [name, edit] of foreign)
		test(`a record of another ${name} is stale`, () => {
			expect(problems(edit)).toEqual([
				`the record's ${name} is not this tree's; rerun --run`,
			]);
		});

	test("a driver that defines the other library's functions fails", () => {
		expect(
			problems((r) => {
				r.reference.driver_defined = { ghostty: 209, yen: 0 };
			}),
		).toEqual([
			"the reference driver does not define only the reference library's functions",
		]);
		expect(
			problems((r) => {
				r.candidate.driver_defined = { ghostty: 209, yen: 3 };
			}),
		).toEqual([
			"the candidate driver does not define only the release library's functions",
		]);
	});

	test("reference inputs outside the app engine fail", () => {
		expect(
			problems((r) => {
				r.reference.inputs_in_app_engine = 0;
			}),
		).toEqual([
			"the reference inputs are not files of the app engine plus library-only files",
		]);
		expect(
			problems((r) => {
				(r.reference.library_only_inputs as string[]).push(
					"src/terminal/Screen.zig",
				);
				r.reference.inputs = Number(r.reference.inputs) + 1;
			}),
		).toEqual([
			"src/terminal/Screen.zig: a terminal source the app engine did not compile",
		]);
	});

	test("the same core on both sides fails, because no cause is observed", () => {
		const found = problems((r) => {
			r.cores.reference = r.cores.candidate;
		});
		expect(found.length).toBeGreaterThan(0);
		// The candidate's crash, now on both sides, is no longer a difference a cause judges.
		for (const p of found)
			expect(p).toMatch(
				/^cause .* matches no observed difference$|^VRO-exit-status-library: .* is not a crash a cause judges$/,
			);
	});

	test("a difference with no cause fails, and so does each crash it leaves unjudged", () => {
		const bare = analyze(record(), []);
		expect(bare.summary.unexplained).toBeGreaterThan(0);
		const noCause = bare.problems.filter((p) => p.startsWith("no cause for "));
		expect(noCause.length).toBe(bare.summary.unexplained);
		const crashes = bare.problems.filter((p) => !p.startsWith("no cause for "));
		expect(crashes.length).toBe(CHUNKINGS.length);
		for (const p of crashes)
			expect(p).toMatch(
				/^VRO-exit-status-library: candidate\|reflow-grapheme-pages\|[a-z0-9-]+\|133 is not a crash a cause judges$/,
			);
	});

	test("one more difference in a stream that has a cause fails on the count", () => {
		const found = problems((r) => {
			const ref = state(r, "reference", "clear-at-prompt");
			const cand = state(r, "candidate", "clear-at-prompt");
			const last = cand.size[0] - 1;
			const y = cand.rows.findIndex(
				(row, i) =>
					!row.c.some((c) => c[0] === last) &&
					ref.rows[i] !== undefined &&
					!(ref.rows[i] as StateRow).c.some((c) => c[0] === last),
			);
			(cand.rows[y] as StateRow).c.push([last, "Z", 0, null, null, 0, 0, null]);
		});
		expect(found).toEqual([
			"cause clear-while-command-runs explains 45 differences, and its entry says 44",
		]);
	});

	test("a key cell that differs fails the key matrix row", () => {
		const found = problems((r) => {
			(r.keys.candidate[0] as string[])[0] = "00";
		});
		expect(found.length).toBe(1);
		expect(found[0]).toMatch(/^VRO-key-matrix-library: \d+ cells, 1 differing/);
	});

	test("a difference of a kind its stream's cause does not list has no cause", () => {
		expect(
			problems((r) => {
				state(r, "candidate", "kitty-storage-limit").title = "other";
			}),
		).toEqual(["no cause for kitty-storage-limit|whole|title|title"]);
	});

	test("key tables in which option-as-alt leaves one setting unchanged fail the key matrix row", () => {
		const found = problems((r) => {
			const first = CONFIGS.findIndex(
				(c) => c.optionAsAlt === 0 && c.kittyFlags === 0,
			);
			CONFIGS.forEach((c, base) => {
				if (base !== first) return;
				const flipped = CONFIGS.findIndex(
					(d) =>
						d.optionAsAlt === 1 &&
						d.kittyFlags === 0 &&
						d.cursorApplication === c.cursorApplication,
				);
				for (const table of [r.keys.reference, r.keys.candidate])
					table[flipped] = [...(table[base] as string[])];
			});
		});
		expect(found.length).toBe(1);
		expect(found[0]).toMatch(
			/^VRO-key-matrix-library: \d+ cells, 0 differing; option-as-alt flip changes [1-9]\d* of /,
		);
	});

	test("cores that report the hold in another order, or not at all, fail the synchronized-output row", () => {
		const reordered = problems((r) => {
			state(r, "candidate", "synchronized-output").events.reverse();
		});
		expect(reordered).toContain(
			"VRO-synchronized-output-library: the two cores report different event sequences",
		);
		const silent = problems((r) => {
			for (const core of ["reference", "candidate"] as const) {
				const s = state(r, core, "synchronized-output");
				s.events = s.events.filter((e) => !e.startsWith("render-hold:"));
			}
		});
		expect(silent).toContain(
			"VRO-synchronized-output-library: reference lacks render-hold:on; reference lacks render-hold:off; candidate lacks render-hold:on; candidate lacks render-hold:off",
		);
	});

	test("a record whose chunkings cut inside no escape or UTF-8 sequence fails", () => {
		const found = problems((r) => {
			for (const s of r.streams)
				for (const c of Object.values(s.cuts)) {
					c.inside_escape = 0;
					c.inside_utf8 = 0;
				}
		});
		expect(found).toContain("no chunking cuts inside an escape sequence");
		expect(found).toContain("no chunking cuts inside a UTF-8 sequence");
	});

	test("key settings of another list make the record stale", () => {
		expect(
			problems((r) => {
				r.keys.configs[0] = "other";
			}),
		).toEqual([
			"the key matrix events or settings are not lib/replay-keys.ts's; rerun --run",
		]);
	});

	test("a core that reports no hold fails the synchronized-output row", () => {
		const found = problems((r) => {
			const s = state(r, "candidate", "synchronized-output");
			s.events = s.events.filter((e) => !e.startsWith("render-hold:"));
		});
		expect(found).toContain(
			"VRO-synchronized-output-library: candidate lacks render-hold:on; candidate lacks render-hold:off",
		);
	});

	test("a driver run that does not exit 0 fails within the core and the exit row", () => {
		const found = problems((r) => {
			(r.cores.candidate.tabs as CoreRun).exits.byte = 3;
		});
		expect(found).toContain("within one core: candidate|tabs|byte|exit|3");
		expect(found.some((p) => p.startsWith("VRO-exit-status-library: "))).toBe(
			true,
		);
	});

	test("each probe of a compared field reads its own field", () => {
		const blank = (): State => ({
			size: [4, 2],
			cursor: [0, 0, 0, 1],
			screen: 0,
			scrollback: 0,
			kitty_keyboard: 0,
			mouse_tracking: 0,
			ground: 1,
			processing_error: 0,
			title: "",
			pwd: "",
			colors: ["r-4", "r-4", "r-4"],
			palette_default_sha256: "0".repeat(64),
			palette: {},
			modes: {},
			kitty: { images: [], placements: [] },
			rows: [{ f: [0, 0, 0], c: [[0, "", 0, null, null, 0, 0, null]] }],
			pen: null,
			replies: "",
			events: [],
		});
		const cell = (s: State) => (s.rows[0] as StateRow).c[0] as Cell;
		const row = (s: State) => s.rows[0] as StateRow;
		const set: Record<string, (s: State) => void> = {
			"cell text": (s) => {
				cell(s)[1] = "a";
			},
			"cell width": (s) => {
				cell(s)[2] = 1;
			},
			"cell style": (s) => {
				cell(s)[3] = STYLE_RED;
			},
			"cell link": (s) => {
				cell(s)[4] = "https://example.com";
			},
			"a protected cell": (s) => {
				cell(s)[5] = 1;
			},
			"cell semantic content": (s) => {
				cell(s)[6] = 1;
			},
			"a cell background": (s) => {
				cell(s)[7] = "p1";
			},
			"a wrapped row": (s) => {
				row(s).f[0] = 1;
			},
			"a wrap continuation row": (s) => {
				row(s).f[1] = 1;
			},
			"a semantic prompt row": (s) => {
				row(s).f[2] = 1;
			},
			"a pending wrap": (s) => {
				s.cursor[2] = 1;
			},
			"a hidden cursor": (s) => {
				s.cursor[3] = 0;
			},
			"the alternate screen": (s) => {
				s.screen = 1;
			},
			scrollback: (s) => {
				s.scrollback = 1;
			},
			"Kitty keyboard flags": (s) => {
				s.kitty_keyboard = 1;
			},
			"mouse tracking": (s) => {
				s.mouse_tracking = 1;
			},
			"the parser outside ground": (s) => {
				s.ground = 0;
			},
			"a title": (s) => {
				s.title = "t";
			},
			"a working directory": (s) => {
				s.pwd = "p";
			},
			"a dynamic color": (s) => {
				s.colors[2] = "#000000";
			},
			"a palette entry": (s) => {
				s.palette["1"] = "#000000";
			},
			"a Kitty image": (s) => {
				s.kitty = { images: [{ id: 1 }], placements: [] };
			},
			"a pen": (s) => {
				s.pen = STYLE_BOLD;
			},
			"a reply": (s) => {
				s.replies = "00";
			},
			"an event": (s) => {
				s.events = ["bell"];
			},
		};
		expect(Object.keys(set).sort()).toEqual(
			FIELD_PROBES.map(([name]) => name).sort(),
		);
		for (const [name, edit] of Object.entries(set)) {
			const s = blank();
			edit(s);
			expect(
				FIELD_PROBES.filter(([, probe]) => probe(s)).map(([n]) => n),
			).toEqual([name]);
		}
	});

	test("every compared field is left set by a stream in each core, and a field no stream sets fails", () => {
		const blank: [string, (s: State) => void][] = [
			[
				"a pending wrap",
				(s) => {
					s.cursor[2] = 0;
				},
			],
			[
				"Kitty keyboard flags",
				(s) => {
					s.kitty_keyboard = 0;
				},
			],
			[
				"the parser outside ground",
				(s) => {
					s.ground = 1;
				},
			],
			[
				"a pen",
				(s) => {
					s.pen = null;
				},
			],
			[
				"a palette entry",
				(s) => {
					s.palette = {};
				},
			],
			[
				"a protected cell",
				(s) => {
					for (const row of s.rows) for (const c of row.c) c[5] = 0;
				},
			],
		];
		expect(FIELD_PROBES.length).toBe(25);
		for (const [name, edit] of blank)
			expect(
				problems((r) => edit(state(r, "candidate", "final-state"))),
			).toContain(`candidate: no stream leaves ${name}`);
		expect(
			problems((r) => {
				state(r, "reference", "modes-left-set").modes["?2004"] = 0;
			}),
		).toContain("reference: mode ?2004 has one value in every stream");
	});
});

describe("a core that crashes on a stream", () => {
	/** A record in which the candidate crashes on `stream` at every chunking, as a panic in the library does. */
	const crashed = (
		stream: string,
		chunkings = CHUNKINGS.map((c) => c.name),
	) => {
		const rec = record();
		const run = rec.cores.candidate[stream] as CoreRun;
		for (const c of chunkings) {
			run.exits[c] = 133;
			run.digests[c] = null;
			run.crashes = { ...run.crashes, [c]: "SIGTRAP: panic: planted failure" };
			delete run.differing[c];
		}
		if (chunkings.includes("whole")) run.state = null;
		return rec;
	};
	const planted = {
		id: "planted-crash",
		streams: ["tabs"],
		kinds: ["exit" as const],
		differences: 1,
		source: "VTC-9f5ca91112c9",
		explanation: "planted",
		crash: {
			core: "candidate" as const,
			exit: 133,
			message: "SIGTRAP: panic: planted failure",
		},
	};
	const everywhere = <T>(value: T): Record<string, T> =>
		Object.fromEntries(CHUNKINGS.map((c) => [c.name, value]));
	const refused = (rec: RunRecord, cause: Cause) => {
		const found = analyze(
			rec,
			[...CAUSES, cause],
			currentBindings(ROOT),
		).problems;
		expect(found).toContain("no cause for tabs|whole|exit|driver");
		expect(found).toContain(
			"cause planted-crash matches no observed difference",
		);
	};

	test("a cause explains only the crash it names: another message, exit status or no message is refused", () => {
		const message = crashed("tabs");
		(message.cores.candidate.tabs as CoreRun).crashes = everywhere(
			"SIGTRAP: panic: another failure",
		);
		refused(message, planted);
		const exit = crashed("tabs");
		(exit.cores.candidate.tabs as CoreRun).exits = everywhere(139);
		refused(exit, planted);
		const silent = crashed("tabs");
		(silent.cores.candidate.tabs as CoreRun).crashes = {};
		refused(silent, planted);
	});

	test("a cause of a candidate crash does not explain a reference crash", () => {
		const rec = crashed("tabs");
		const run = rec.cores.candidate.tabs as CoreRun;
		rec.cores.candidate.tabs = rec.cores.reference.tabs as CoreRun;
		rec.cores.reference.tabs = run;
		refused(rec, planted);
	});

	test("a cause that names its crash does not explain one where the other core fails too", () => {
		const rec = crashed("tabs");
		const ref = rec.cores.reference.tabs as CoreRun;
		ref.exits = everywhere(1);
		ref.digests = everywhere(null);
		ref.crashes = everywhere("exit 1");
		ref.state = null;
		refused(rec, planted);
	});

	test("a cause that names no crash explains no exit difference", () => {
		const { crash: _, ...bare } = planted;
		refused(crashed("tabs"), bare);
	});

	test("the run records the signal and the panic line of each chunking and goes on to the next stream", async () => {
		const { replayCore } = await import("../scripts/rebuild/lib/replay-run");
		const dir = mkdtempSync(join(tmpdir(), "yen-replay-crash-"));
		try {
			const state = {
				...fixture(),
				rows: [{ f: [0, 0, 0], c: [[0, "a", 0, 0, -1, 0, 0, null]] }],
				palette_default: "",
				pen: 0,
				styles: [],
				links: [],
				replies: "",
				events: "",
			};
			const driver = join(dir, "driver");
			writeFileSync(
				driver,
				`#!/bin/sh\ncase "$2" in *-boom-*) echo 'panic: planted failure' >&2; kill -TRAP $$ ;; esac\ncat <<'JSON'\n${JSON.stringify(state)}\nJSON\n`,
			);
			chmodSync(driver, 0o755);
			const streams = [
				{ name: "boom", covers: [], cols: 4, rows: 2, ops: [] },
				{ name: "after", covers: [], cols: 4, rows: 2, ops: [] },
			];
			const out = replayCore(driver, dir, "candidate", streams);
			const boom = out.boom as CoreRun;
			for (const c of CHUNKINGS) {
				expect(boom.exits[c.name]).toBe(133);
				expect(boom.digests[c.name]).toBeNull();
				expect(boom.crashes?.[c.name]).toBe("SIGTRAP: panic: planted failure");
			}
			expect(boom.state).toBeNull();
			const after = out.after as CoreRun;
			expect(Object.values(after.exits)).toEqual(CHUNKINGS.map(() => 0));
			expect(after.crashes ?? {}).toEqual({});
			expect(after.state?.rows[0]?.c[0]?.[1]).toBe("a");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a driver that times out or exits with a status says so", async () => {
		const { driverOutcome } = await import("../scripts/rebuild/lib/replay-run");
		expect(
			driverOutcome({
				status: null,
				signal: "SIGTERM",
				stderr: "",
				timedOut: true,
			}),
		).toEqual({ exit: 143, crash: "timed out after 600 s" });
		expect(driverOutcome({ status: 3, signal: null, stderr: "" })).toEqual({
			exit: 3,
			crash: "exit 3",
		});
	});

	test("a crash at every chunking that a cause names is a judged result, and the exit row fails", () => {
		const rec = crashed("tabs");
		const result = analyze(rec, [...CAUSES, planted], currentBindings(ROOT));
		expect(result.problems).toEqual([]);
		const row = result.rows.find((r) => r.id === "VRP-tabs");
		expect(row?.cross_core).toBe("differs");
		expect(row?.differences).toEqual(["tabs|whole|exit|driver"]);
		expect(row?.causes).toEqual(["planted-crash"]);
		expect(row?.crashes).toEqual([
			`candidate: SIGTRAP: panic: planted failure at ${CHUNKINGS.length} of ${CHUNKINGS.length} chunkings`,
		]);
		const exit = result.openRows.find(
			(r) => r.id === "VRO-exit-status-library",
		);
		expect(exit?.status).toBe("fail");
		expect(String(exit?.result)).toContain("candidate|tabs|whole|133");
	});

	test("a crash no cause names is refused", () => {
		const found = analyze(
			crashed("tabs"),
			CAUSES,
			currentBindings(ROOT),
		).problems;
		expect(found).toContain("no cause for tabs|whole|exit|driver");
		expect(found).toContain(
			"VRO-exit-status-library: candidate|tabs|whole|133 is not a crash a cause judges",
		);
	});

	test("a crash at some chunkings only differs inside the core", () => {
		const found = analyze(
			crashed("tabs", ["byte", "random-1"]),
			[...CAUSES, planted],
			currentBindings(ROOT),
		).problems;
		expect(found).toContain("within one core: candidate|tabs|byte|exit|133");
		expect(found).toContain(
			"within one core: candidate|tabs|random-1|exit|133",
		);
	});

	test("two chunkings that crash with another message differ inside the core", () => {
		const rec = crashed("tabs");
		(rec.cores.candidate.tabs as CoreRun).crashes = {
			...(rec.cores.candidate.tabs as CoreRun).crashes,
			"fixed-7": "SIGABRT: panic: another failure",
		};
		const found = analyze(
			rec,
			[...CAUSES, planted],
			currentBindings(ROOT),
		).problems;
		expect(found).toContain(
			"within one core: candidate|tabs|fixed-7|crash|SIGABRT: panic: another failure",
		);
	});
});

describe("the two upstream fixtures in the committed record", () => {
	test("reflow-grapheme-pages: the release panics where reflow moves the joined row, and the reference keeps every cluster and the link", () => {
		const rec = record();
		const cand = rec.cores.candidate["reflow-grapheme-pages"] as CoreRun;
		const ref = rec.cores.reference["reflow-grapheme-pages"] as CoreRun;
		// moveLastRowToNewPage's own panic message, at every chunking.
		expect(Object.values(cand.crashes ?? {})).toEqual(
			CHUNKINGS.map(() => "SIGTRAP: panic: unexpected copy row failure"),
		);
		expect(Object.values(ref.exits)).toEqual(CHUNKINGS.map(() => 0));
		const cells = (ref.state?.rows ?? []).flatMap((r) => r.c);
		const count = (text: string) => cells.filter((c) => c[1] === text).length;
		expect(ref.state?.size).toEqual([400, 10]);
		expect(count(`a${"́".repeat(16)}`)).toBe(160);
		expect(count("\u{1F468}‍\u{1F469}‍\u{1F467}")).toBe(10);
		// The assertion of upstream's test: the cell after the joined clusters keeps its link.
		expect(cells.filter((c) => c[1] === "b").map((c) => c[4])).toEqual(["v"]);
	});

	test("kitty-drag-source: neither core replies or changes the screen beyond its text", () => {
		const rec = record();
		for (const core of ["reference", "candidate"] as const) {
			const s = rec.cores[core]["kitty-drag-source"]?.state;
			expect(s?.replies).toBe("");
			expect(s?.events).toEqual([]);
			expect(s?.rows[0]?.c.map((c) => c[1]).join("")).toBe("before  after");
		}
	});
});
