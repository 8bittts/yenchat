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
	sourceConfigRows,
	YEN_SET,
} from "../scripts/rebuild/20-baseline-capture";
import {
	parseHiddenPaletteActions,
	sourceOnlyConfigKeys,
} from "../scripts/rebuild/21-baseline-parse";
import {
	BACKLOG_HEADING,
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
import { extractConfigKeys } from "../scripts/rebuild/lib/host-surface";

// Ghostty is the feature baseline (_docs/04-security.md): every item of a
// pristine Ghostty build that YEN lacks, hides or changes needs a comparison row
// with the operator's answer or a backlog line, and removing a keybind action
// from the YEN list must be reported. A gap that slips through here is a feature
// YEN can lose silently.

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
const committedTodos = readFileSync(join(repoRoot, "_docs/todos.md"), "utf8");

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
		expect(canonicalJsonl(result.rows)).toBe(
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

// Every committed row has its answer, so one row and its line are put back to
// `adopt`, as they stand between the operator's answer and the port.
const PORT = "GFB-cli.crash-report";
const PORT_LINE = `- [ ] List the crash report action. Decision: adopt. \`${PORT}\``;
const todos = committedTodos.replace(
	`${BACKLOG_HEADING}\n`,
	`${BACKLOG_HEADING}\n\n${PORT_LINE}\n`,
);
const answered = (decision: string) =>
	gaps.map((row) => (row.id === PORT ? { ...row, decision } : row));
const pendingPort = answered("adopt");

describe("Ghostty feature baseline backlog", () => {
	test("each undecided or pending row is named by one line with its decision", () => {
		expect(backlogFindings(committedTodos, gaps)).toEqual([]);
		expect(committedTodos).toContain(`\n${BACKLOG_HEADING}\n`);
		expect(backlogFindings(todos, pendingPort)).toEqual([]);
	});

	test("a missing backlog line fails for the rows it named", () => {
		expect(backlogFindings(committedTodos, pendingPort)).toEqual([
			`adopt row ${PORT} is named by 0 backlog lines`,
		]);
	});

	test("a backlog line naming a row that does not exist fails", () => {
		const extra =
			"- [ ] Invented feature; recommend adopt. Decision: open. `GFB-config.not-a-real-key`";
		expect(
			backlogFindings(
				todos.replace(PORT_LINE, `${PORT_LINE}\n${extra}`),
				pendingPort,
			),
		).toEqual([
			"backlog names GFB-config.not-a-real-key, which is not an open comparison row",
		]);
	});
});

// `/update-yen` records the operator's answer in the backlog: it rewrites the
// item with `Decision: adopt`, or removes it and adds a baseline table row. The
// comparison row must carry the same answer, or the next run asks again about a
// decision already made.
describe("Ghostty feature baseline answers", () => {
	const openLine = todos.replace(
		PORT_LINE,
		PORT_LINE.replace("Decision: adopt", "Decision: open"),
	);

	test("an open row with its open line stands", () => {
		expect(openLine).not.toBe(todos);
		expect(backlogFindings(openLine, answered("open"))).toEqual([]);
	});

	test("an adopt answer written only in the backlog fails until the row says adopt", () => {
		expect(backlogFindings(todos, answered("open"))).toEqual([
			`backlog names ${PORT}, which is not an adopt comparison row`,
			`open row ${PORT} is named by 0 backlog lines`,
		]);
	});

	test("an opted-out row needs no backlog line, and a line that still names it fails", () => {
		expect(backlogFindings(committedTodos, answered("opted-out"))).toEqual([]);
		expect(backlogFindings(openLine, answered("opted-out"))).toEqual([
			`backlog names ${PORT}, which is not an open comparison row`,
		]);
	});

	test("an opt-out written only in the backlog fails until the row says opted-out", () => {
		expect(backlogFindings(committedTodos, answered("open"))).toEqual([
			`open row ${PORT} is named by 0 backlog lines`,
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

	test("a finished port closes its row, and a judgment without a gap fails the generator", () => {
		const result = buildGapRows(
			ghostty,
			yen.map((row) =>
				row.name === "copy-on-select" ? { ...row, value: "primary" } : row,
			),
		);
		expect(result.rows.map((r) => r.id)).not.toContain(
			"GFB-config.copy-on-select",
		);
		expect(result.problems).toHaveLength(1);
		expect(result.problems[0]).toContain("matches no gap");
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
	const sourceRows = (rows: Row[]) =>
		sourceConfigRows(
			"ghostty",
			sourceOnlyConfigKeys(
				configZig,
				extractConfigKeys(configZig),
				new Set(rows.map((row) => String(row.name))),
			),
			readers,
		);

	test("the join adds each field the dump lacks, with its settable state from the doc comment", () => {
		const added = sourceRows(dumped);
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

	test("a key the dump printed gets no source row", () => {
		const withSize = [
			...dumped,
			{
				id: "GHB-config.quick-terminal-size",
				surface: "config",
				name: "quick-terminal-size",
			},
		];
		const added = sourceRows(withSize);
		expect(added.map((row) => row.name)).toEqual(["link"]);
	});
});

describe("palette rows an app hides on macOS", () => {
	const KEYS = `static let unsupportedActionKeys: [String] = [
		"show_gtk_inspector",
	]`;
	const ACTIONS = `static let unsupportedActions: [String] = [
		"open_config:new_window",
	]`;
	const KEY_TEST = "!Self.unsupportedActionKeys.contains(actionKey)";
	const ACTION_TEST = "!Self.unsupportedActions.contains(action)";
	const source = (body: string, ...lists: string[]) =>
		`var isSupported: Bool {\n\t${body}\n}\n${lists.join("\n")}\n`;

	test("a hidden key covers each of its actions, and a hidden action only itself", () => {
		const hides = parseHiddenPaletteActions(
			source(`${KEY_TEST} && ${ACTION_TEST}`, KEYS, ACTIONS),
		);
		expect(hides("show_gtk_inspector")).toBe("unsupportedActionKeys");
		expect(hides("show_gtk_inspector:x")).toBe("unsupportedActionKeys");
		expect(hides("open_config:new_window")).toBe("unsupportedActions");
		expect(hides("open_config:os_open")).toBeUndefined();
		expect(hides("open_config")).toBeUndefined();
	});

	test("Ghostty's own file, which has only the key list, is read", () => {
		const hides = parseHiddenPaletteActions(source(KEY_TEST, KEYS));
		expect(hides("show_gtk_inspector")).toBe("unsupportedActionKeys");
		expect(hides("open_config:new_window")).toBeUndefined();
	});

	test("this checkout hides the rows macOS cannot run", () => {
		const hides = parseHiddenPaletteActions(
			readFileSync(
				join(
					repoRoot,
					"yen-app/inherited/macos/Sources/YEN/Ghostty.Command.swift",
				),
				"utf8",
			),
		);
		expect(hides("show_on_screen_keyboard")).toBe("unsupportedActionKeys");
		expect(hides("open_config:new_window")).toBe("unsupportedActions");
		expect(hides("open_config:os_open")).toBeUndefined();
	});

	test.each([
		[
			"a third list in the file",
			source(
				KEY_TEST,
				KEYS,
				'static let hiddenTitles: [String] = [\n"Show"\n]',
			),
			"hiddenTitles",
		],
		[
			"a third list with an inferred type",
			source(KEY_TEST, KEYS, 'static let hiddenTitles = ["Show"]'),
			"hiddenTitles",
		],
		[
			"a third list as a set",
			source(KEY_TEST, KEYS, 'static let hidden: Set<String> = ["Show"]'),
			"hidden",
		],
		[
			"a list that isSupported does not read",
			source(KEY_TEST, KEYS, ACTIONS),
			"unsupportedActions",
		],
		[
			"a condition of another form",
			source(`${KEY_TEST} && !title.isEmpty`, KEYS),
			"!title.isEmpty",
		],
		[
			"a condition on a list the file does not hold",
			source(`${KEY_TEST} && ${ACTION_TEST}`, KEYS),
			"unsupportedActions",
		],
		["no isSupported", KEYS, "isSupported"],
	])("%s fails the parser", (_name, text, named) => {
		expect(() => parseHiddenPaletteActions(text)).toThrow(named);
	});
});
