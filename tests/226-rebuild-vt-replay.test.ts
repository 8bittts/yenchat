// The VT core replay (`_docs/16-rebuild.md` → VT core replay): the negative
// controls of the comparison, the chunker, the cause table and the committed
// record. Offline: no build, no driver, no network; every fixture is a small
// state written here.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import {
	CHUNKINGS,
	chunkOps,
	cutCounts,
	lexStates,
} from "../scripts/rebuild/lib/replay-chunk";
import {
	compareStates,
	describe as describeDifference,
	type State,
} from "../scripts/rebuild/lib/replay-compare";
import {
	CONFIGS,
	EVENTS,
	optionFlipChanges,
} from "../scripts/rebuild/lib/replay-keys";
import {
	analyze,
	type CoreRun,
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
				source: "none",
				explanation: "planted",
			},
		]);
		expect(stale.problems).toContain(
			"cause planted matches no observed difference",
		);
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
