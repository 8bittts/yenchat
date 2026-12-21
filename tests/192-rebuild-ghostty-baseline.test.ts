import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../scripts/lib/rebuild-data";
import {
	GHOSTTY_SET,
	MANIFEST,
	SOURCE_KEY_SOURCE,
	YEN_SET,
} from "../scripts/rebuild/20-baseline-capture";
import {
	backlogFindings,
	buildGapRows,
	coverageFindings,
	GAPS_SET,
	optOutFindings,
	readSides,
	SUMMARY,
	summary,
} from "../scripts/rebuild/22-baseline-compare";
import { JUDGMENTS } from "../scripts/rebuild/23-baseline-judgments";
import { withSourceKeys } from "../scripts/rebuild/38-baseline-source-keys";
import { withThemeJudgments } from "../scripts/rebuild/lib/theme-set";

// The rebuild plan (_docs/todos.md, Phase 1) requires the reference app to be
// compared with a pristine Ghostty build on config keys, keybind actions, menu
// and palette items, App Intents, AppleScript and CLI actions; every Ghostty
// item YEN lacks, hides or changes needs a comparison row and an open backlog
// decision, and removing a keybind action from the YEN list must be reported.
// Ghostty is the feature baseline (_docs/04-security.md), so a gap that slips
// through here is a feature the rebuild can lose silently.

const repoRoot = process.cwd();
const REQUIRED_SURFACES = [
	"config",
	"keybind-action",
	"default-keybind",
	"menu",
	"palette",
	"app-intent",
	"applescript",
	"cli",
];

function readRows(path: string): Row[] {
	return readFileSync(join(repoRoot, path), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

const { ghostty, yen } = readSides();
const gaps = readRows(GAPS_SET);
const todos = readFileSync(join(repoRoot, "_docs/todos.md"), "utf8");

function without(
	rows: Row[],
	predicate: (row: Row) => boolean,
): { rows: Row[]; removed: Row } {
	const removed = rows.find(predicate);
	if (!removed) throw new Error("fixture row not found");
	return { rows: rows.filter((row) => row !== removed), removed };
}

describe("Ghostty feature baseline capture", () => {
	test.each(REQUIRED_SURFACES)(
		"surface %s has items for both apps",
		(surface) => {
			expect(
				ghostty.filter((row) => row.surface === surface).length,
			).toBeGreaterThan(0);
			expect(
				yen.filter((row) => row.surface === surface).length,
			).toBeGreaterThan(0);
		},
	);

	test("every Ghostty item matches YEN or has exactly one comparison row", () => {
		expect(coverageFindings(ghostty, yen, gaps)).toEqual([]);
	});

	test("the committed comparison is what the generator writes from the committed rows", () => {
		const result = buildGapRows(ghostty, yen);
		expect(result.problems).toEqual([]);
		// The theme rows carry their judgment from 117-theme-set.ts (tests/325).
		expect(canonicalJsonl(withThemeJudgments(result.rows))).toBe(
			readFileSync(join(repoRoot, GAPS_SET), "utf8"),
		);
		expect(canonicalJson(summary(result))).toBe(
			readFileSync(join(repoRoot, SUMMARY), "utf8"),
		);
	});

	test("the capture record holds the digest, counts and listing sizes of each captured list", () => {
		const record = JSON.parse(readFileSync(join(repoRoot, MANIFEST), "utf8"));
		const sides = [
			["ghostty", GHOSTTY_SET, ghostty],
			["yen", YEN_SET, yen],
		] as const;
		for (const [side, path, rows] of sides) {
			expect(sha256(readFileSync(join(repoRoot, path)))).toBe(
				record.sets[path],
			);
			const count = (surface: string, evidence?: string) =>
				rows.filter(
					(r) =>
						r.surface === surface && (!evidence || r.evidence === evidence),
				).length;
			for (const [surface, n] of Object.entries(record[side].counts))
				expect(`${side} ${surface} ${count(surface)}`).toBe(
					`${side} ${surface} ${n}`,
				);
			// One row per line of the listing the built app printed.
			const listed = [
				["keybind-action", "+list-actions"],
				["theme", "+list-themes --plain"],
				["default-keybind", "+list-keybinds --default --plain"],
			] as const;
			for (const [surface, command] of listed)
				expect(`${side} ${surface} ${count(surface, "executed")}`).toBe(
					`${side} ${surface} ${record[side].receipts[command].lines}`,
				);
		}
	});

	// The docs dump prints no line for a key whose default formats to nothing,
	// such as quick-terminal-size, so the dump alone cannot be the key list.
	// The upstream surface list reads every field of Config.zig at the pin.
	test("every config key in upstream source at the pin has a row on both sides", () => {
		const sourceKeys = readRows("rebuild/rows/host-surface.jsonl")
			.filter((row) => row.kind === "config-key")
			.map((row) => String(row.name));
		// Floor against a short list: Config.zig declares over two hundred keys.
		expect(sourceKeys.length).toBeGreaterThan(200);
		const named = (rows: Row[]) =>
			new Set(
				rows.filter((r) => r.surface === "config").map((r) => String(r.name)),
			);
		const missing = (rows: Row[]) =>
			sourceKeys.filter((key) => !named(rows).has(key));
		expect({ ghostty: missing(ghostty), yen: missing(yen) }).toEqual({
			ghostty: [],
			yen: [],
		});
	});

	test("an open row recommends adopt or opt-out, and an opted-out row cites the baseline table", () => {
		expect(gaps.length).toBeGreaterThan(0);
		for (const row of gaps) {
			if (row.decision === "open")
				expect(["adopt", "opt-out"]).toContain(String(row.recommendation));
			if (row.decision === "opted-out")
				expect(String(row.reasoning)).toContain("04-security.md");
			expect(String(row.user_effect).length).toBeGreaterThan(0);
		}
	});
});

describe("Ghostty feature baseline opt-outs", () => {
	const security = readFileSync(join(repoRoot, "_docs/04-security.md"), "utf8");

	test("each opted-out judgment has its row in the baseline table", () => {
		expect(optOutFindings(security, JUDGMENTS)).toEqual([]);
	});

	test("an opt-out with no table row fails", () => {
		const row = security
			.split("\n")
			.find((l) => l.startsWith("| Encoded Shift + Return |"));
		expect(row).toBeDefined();
		expect(optOutFindings(security.replace(`${row}\n`, ""), JUDGMENTS)).toEqual(
			["opt-out Encoded Shift + Return has 0 rows in the baseline table"],
		);
	});

	test("a table row with another disposition does not record an opt-out", () => {
		const other = security.replace(
			"| Encoded Shift + Return | Opted out |",
			"| Encoded Shift + Return | Not applicable |",
		);
		expect(other).not.toBe(security);
		expect(optOutFindings(other, JUDGMENTS)).toEqual([
			"opt-out Encoded Shift + Return has 0 rows in the baseline table",
		]);
	});

	test("an opted-out judgment that names no table row fails", () => {
		const unnamed = JUDGMENTS.map((j) =>
			j.table === "Encoded Shift + Return" ? { ...j, table: "" } : j,
		);
		expect(optOutFindings(security, unnamed)).toEqual([
			"opt-out GFB-default-keybind.shift-enter.0a5829b5 names no table row",
		]);
	});
});

/** A row with a pending port, which the backlog names on a line of its own. */
const BELL = "GFB-config-value.bell-features-system.4a0c158c";

describe("Ghostty feature baseline backlog", () => {
	test("each undecided or pending row is named by one line with its decision", () => {
		expect(backlogFindings(todos, gaps)).toEqual([]);
	});

	test("a missing backlog line fails for the rows it named", () => {
		const line = todos
			.split("\n")
			.find((l) => l.includes(`\`${BELL}\``) && l.includes("Decision: adopt"));
		expect(line).toBeDefined();
		const findings = backlogFindings(todos.replace(`${line}\n`, ""), gaps);
		expect(findings).toContain(`adopt row ${BELL} is named by 0 backlog lines`);
	});

	test("a backlog line naming a row that does not exist fails", () => {
		const extra =
			"- [ ] Invented feature; recommend adopt. Decision: open. `GFB-config.not-a-real-key`";
		const findings = backlogFindings(
			todos.replace(`\`${BELL}\`\n`, `\`${BELL}\`\n${extra}\n`),
			gaps,
		);
		expect(findings).toContain(
			"backlog names GFB-config.not-a-real-key, which is not an open comparison row",
		);
	});
});

// `/update-yen` records the operator's answer in the backlog: it rewrites the
// item with `Decision: adopt`, or removes it and adds a baseline table row. The
// comparison row must carry the same answer, or the next run asks again about a
// decision already made.
describe("Ghostty feature baseline answers", () => {
	// The committed backlog with one row put back to `open`, as a new gap starts.
	const id = BELL;
	const adoptLine = todos;
	const line = String(
		todos
			.split("\n")
			.find((l) => l.includes(`\`${id}\``) && l.includes("Decision: adopt")),
	);
	const openLine = todos.replace(
		line,
		line.replace("Decision: adopt", "Decision: open"),
	);
	const noLine = todos.replace(`${line}\n`, "");
	const answered = (decision: string) =>
		gaps.map((row) => (row.id === id ? { ...row, decision } : row));
	const openRows = answered("open");

	test("the fixture line exists, and an open row with its open line stands", () => {
		expect(line).toContain("Decision: adopt");
		expect(openLine).not.toBe(todos);
		expect(noLine).not.toBe(todos);
		expect(backlogFindings(openLine, openRows)).toEqual([]);
	});

	test("an adopt answer written only in the backlog fails until the row says adopt", () => {
		expect(backlogFindings(adoptLine, openRows)).toEqual([
			`backlog names ${id}, which is not an adopt comparison row`,
			`open row ${id} is named by 0 backlog lines`,
		]);
		expect(backlogFindings(adoptLine, answered("adopt"))).toEqual([]);
	});

	test("an adopt row with no Decision: adopt line fails", () => {
		expect(backlogFindings(noLine, answered("adopt"))).toEqual([
			`adopt row ${id} is named by 0 backlog lines`,
		]);
	});

	test.each(["opted-out", "adopted"])(
		"an %s row needs no backlog line, and a line that still names it fails",
		(decision) => {
			expect(backlogFindings(noLine, answered(decision))).toEqual([]);
			expect(backlogFindings(openLine, answered(decision))).toEqual([
				`backlog names ${id}, which is not an open comparison row`,
			]);
		},
	);

	test("an opt-out written only in the backlog fails until the row says opted-out", () => {
		expect(backlogFindings(noLine, openRows)).toEqual([
			`open row ${id} is named by 0 backlog lines`,
		]);
	});
});

describe("Ghostty feature baseline negative controls", () => {
	test("removing one keybind action from the YEN list is reported", () => {
		const { rows, removed } = without(
			yen,
			(row) =>
				row.surface === "keybind-action" && row.name === "toggle_split_zoom",
		);
		const findings = coverageFindings(ghostty, rows, gaps);
		expect(
			findings.some((f) =>
				f.startsWith(`keybind-action ${removed.name}: YEN lacks it`),
			),
		).toBe(true);
	});

	test("removing one config key from the YEN list is reported", () => {
		const { rows, removed } = without(
			yen,
			(row) => row.surface === "config" && row.name === "font-size",
		);
		const findings = coverageFindings(ghostty, rows, gaps);
		expect(
			findings.some((f) =>
				f.startsWith(`config ${removed.name}: YEN lacks it`),
			),
		).toBe(true);
	});

	test("removing one comparison row is reported", () => {
		const { rows, removed } = without(
			gaps,
			(row) => row.id === "GFB-config.term",
		);
		const findings = coverageFindings(ghostty, yen, rows);
		expect(findings).toContain(
			`config term: YEN changes it and 0 comparison rows name ${removed.id}`,
		);
	});

	test("a new gap with no reviewed judgment fails the generator", () => {
		const { rows } = without(
			yen,
			(row) =>
				row.surface === "keybind-action" && row.name === "toggle_split_zoom",
		);
		const result = buildGapRows(ghostty, rows);
		expect(
			result.problems.some((p) =>
				p.includes("keybind-action toggle_split_zoom): lacks with no judgment"),
			),
		).toBe(true);
	});
});

// A key whose default formats to nothing gets its row from Config.zig. The
// fixture stands in for the upstream file: one dumped key, one key the dump
// lacks, and one the doc comment says cannot be set.
describe("config keys the docs dump cannot print", () => {
	const configZig = [
		"",
		"const Config = @This();",
		"",
		"/// The font size.",
		'@"font-size": f32 = 13,',
		"",
		"/// The size of the quick terminal.",
		'@"quick-terminal-size": QuickTerminalSize = .{},',
		"",
		"/// Links.",
		"///",
		"/// TODO: This can't currently be set!",
		"link: RepeatableLink = .{},",
		...Array.from({ length: 50 }, (_, i) => `pad${i}: u8 = 0,`),
		"",
	].join("\n");
	const dumped: Row[] = [
		{ id: "GHB-config.font-size", surface: "config", name: "font-size" },
		...Array.from({ length: 50 }, (_, i) => ({
			id: `GHB-config.pad${i}`,
			surface: "config",
			name: `pad${i}`,
		})),
	];
	const readers = (key: string) =>
		key === "quick-terminal-size" ? ["macos/Sources/Config.swift"] : [];

	test("the join adds each field the dump lacks, with its settable state from the doc comment", () => {
		const { added } = withSourceKeys(dumped, "ghostty", configZig, readers);
		expect(
			added.map((row) => [row.id, row.reachable, row.documented, row.source]),
		).toEqual([
			["GHB-config.quick-terminal-size", true, true, SOURCE_KEY_SOURCE],
			["GHB-config.link", false, true, SOURCE_KEY_SOURCE],
		]);
		expect(String(added[0]?.notes)).toContain(
			"read by macos/Sources/Config.swift",
		);
	});

	test("rerunning the join replaces its own rows rather than adding them twice", () => {
		const first = withSourceKeys(dumped, "ghostty", configZig, readers);
		const again = withSourceKeys(first.rows, "ghostty", configZig, readers);
		expect(canonicalJsonl(again.rows)).toBe(canonicalJsonl(first.rows));
	});

	test("a key the dump printed gets no source row", () => {
		const withSize = [
			...dumped,
			{
				id: "GHB-config.quick-terminal-size",
				surface: "config",
				name: "quick-terminal-size",
			},
		];
		const { added } = withSourceKeys(withSize, "ghostty", configZig, readers);
		expect(added.map((row) => row.name)).toEqual(["link"]);
	});
});
