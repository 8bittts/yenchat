import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
} from "../scripts/lib/rebuild-data";
import {
	backlogFindings,
	buildGapRows,
	coverageFindings,
	GAPS_SET,
	readSides,
	SUMMARY,
	summary,
} from "../scripts/rebuild/22-baseline-compare";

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
		expect(canonicalJsonl(result.rows)).toBe(
			readFileSync(join(repoRoot, GAPS_SET), "utf8"),
		);
		expect(canonicalJson(summary(result))).toBe(
			readFileSync(join(repoRoot, SUMMARY), "utf8"),
		);
	});

	test("an open row recommends adopt or opt-out, and an opted-out row cites the baseline table", () => {
		for (const row of gaps) {
			if (row.decision === "open")
				expect(["adopt", "opt-out"]).toContain(String(row.recommendation));
			if (row.decision === "opted-out")
				expect(String(row.reasoning)).toContain("04-security.md");
			expect(String(row.user_effect).length).toBeGreaterThan(0);
		}
	});
});

describe("Ghostty feature baseline backlog", () => {
	test("each open row is named by one Decision: open line and each named row is open", () => {
		expect(backlogFindings(todos, gaps)).toEqual([]);
	});

	test("a missing backlog line fails for the rows it named", () => {
		const line = todos
			.split("\n")
			.find(
				(l) => l.includes("`GFB-config.term`") && l.includes("Decision: open"),
			);
		expect(line).toBeDefined();
		const findings = backlogFindings(todos.replace(`${line}\n`, ""), gaps);
		expect(findings).toContain(
			"open row GFB-config.term is named by 0 backlog lines",
		);
	});

	test("a backlog line naming a row that does not exist fails", () => {
		const extra =
			"- [ ] Invented feature; recommend adopt. Decision: open. `GFB-config.not-a-real-key`";
		const findings = backlogFindings(
			todos.replace("`GFB-config.term`\n", `\`GFB-config.term\`\n${extra}\n`),
			gaps,
		);
		expect(findings).toContain(
			"backlog names GFB-config.not-a-real-key, which is not an open comparison row",
		);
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
