import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	directoryTree,
	gitTree,
	type SourceTree,
	UNIVERSE_SETS,
	universeTexts,
} from "../scripts/rebuild/40-entry-universe";
import {
	coverageFindings,
	type EntryData,
	evidenceFindings,
	readEntryData,
} from "../scripts/rebuild/41-entry-coverage";

// Phase 1 of the rebuild plan (_docs/todos.md, "Build YEN directly on
// libghostty") enumerates every public and supported entry point, and
// _docs/16-rebuild.md → Entry points owns the rules: every universe item is
// cited by an acceptance row or carries an exemption with a reason, every
// citation names an item that exists, and the generated sets equal what the
// tracked sources produce. Each negative control below must fail for its own
// reason, so a check that passes everything cannot hide here.

const repoRoot = process.cwd();
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function parseRows(text: string): Row[] {
	return text
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

function universeRows(tree: SourceTree): Row[] {
	return [...universeTexts(tree).values()].flatMap(parseRows);
}

/** The tracked tree, with yen-cli/ served from a fixture copy that a test may edit. */
function cliFixtureTree(edit: (dir: string) => void): SourceTree {
	const tracked = gitTree(repoRoot);
	const dir = mkdtempSync(join(tmpdir(), "yen-entry-cli-"));
	temps.push(dir);
	for (const path of tracked.list("yen-cli")) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), tracked.read(path));
	}
	edit(dir);
	const copy = directoryTree(dir);
	const inCli = (path: string) =>
		path === "yen-cli" || path.startsWith("yen-cli/");
	return {
		list: (path) => (inCli(path) ? copy.list(path) : tracked.list(path)),
		read: (path) => (inCli(path) ? copy.read(path) : tracked.read(path)),
		exists: (path) => (inCli(path) ? copy.exists(path) : tracked.exists(path)),
	};
}

function first<T>(list: T[]): T {
	const [item] = list;
	if (item === undefined) throw new Error("empty list");
	return item;
}

function problemsFor(data: EntryData): string[] {
	return coverageFindings(data).map((f) => `${f.where}: ${f.problem}`);
}

describe("entry-point universe", () => {
	test("each generated set equals what the tracked sources produce", () => {
		const texts = universeTexts(gitTree(repoRoot));
		expect(texts.size).toBe(UNIVERSE_SETS.length);
		for (const [path, text] of texts) {
			expect(readFileSync(join(repoRoot, path), "utf8")).toBe(text);
		}
	});

	test("extraction reads tracked files only, never the generated engine mirror", () => {
		const tree = gitTree(repoRoot);
		expect(tree.list("yen-terminal/ghostty")).toEqual([]);
		expect(tree.list("yen-cli/commands/core")).toContain(
			"yen-cli/commands/core/sessions",
		);
	});

	test("the universe names the documented public commands and the capture's variables", () => {
		const ids = new Set(universeRows(gitTree(repoRoot)).map((r) => r.id));
		// 12-commands → Terminal Commands lists these public commands.
		for (const command of [
			"help",
			"version",
			"init",
			"web",
			"ide",
			"agents",
			"pane",
			"usage",
			"sessions",
			"browse",
			"btop",
			"fastfetch",
			"bios",
			"yengit",
			"config",
			"reload",
			"update",
		]) {
			expect(ids.has(`ECL-${command}`)).toBe(true);
		}
		expect(ids.has("ECL-sessions.--porcelain")).toBe(true);
		expect(ids.has("ESH-function.y")).toBe(true);
		expect(ids.has("ESH-variable.YEN.WELCOME.SHOWN")).toBe(true);
	});
});

describe("entry-point acceptance coverage", () => {
	test("the committed matrix covers the committed universe with no finding", () => {
		const data = readEntryData(repoRoot);
		expect(problemsFor(data)).toEqual([]);
		expect(evidenceFindings(repoRoot, data.acceptance)).toEqual([]);
	});

	test("every Phase 5 area has rows of its own", () => {
		const data = readEntryData(repoRoot);
		for (const prefix of ["ESS-", "EWS-", "ECA-", "EPV-", "EID-"]) {
			const rows = data.acceptance.filter((r) =>
				String(r.id).startsWith(prefix),
			);
			expect(rows.length).toBeGreaterThan(0);
		}
	});

	test("terminal identity has a provisional row for each captured value", () => {
		const capture = JSON.parse(
			readFileSync(
				join(repoRoot, "rebuild/captures/reference-runtime.json"),
				"utf8",
			),
		) as { shell: { yen_variables: Record<string, string> } };
		const identity = readEntryData(repoRoot).acceptance.filter((r) =>
			String(r.id).startsWith("EID-"),
		);
		const text = (r: Row) => `${r.contract} ${r.expected}`;
		const named = (word: string) =>
			identity.filter((r) => text(r).includes(word));
		const required = [
			"TERM ",
			"TERMINFO",
			"TERM_PROGRAM ",
			"TERM_PROGRAM_VERSION",
			"COLORTERM",
			"XTVERSION",
			"DA1",
			"DA2",
			...Object.keys(capture.shell.yen_variables),
		];
		for (const word of required) {
			expect(named(word).length).toBeGreaterThan(0);
		}
		for (const row of identity) {
			expect(String(row.notes)).toContain("Provisional");
			expect(row.reference_evidence).toBe(
				"rebuild/captures/reference-runtime.json",
			);
		}
	});
});

describe("entry-point coverage negative controls", () => {
	test("a subcommand added to a fixture copy of the command table is a stale set and an uncovered item", () => {
		const committed = readEntryData(repoRoot);
		const tree = cliFixtureTree((dir) => {
			const path = join(dir, "yen-cli/commands/core/sessions");
			const text = readFileSync(path, "utf8");
			const arm = "\n    kill)\n";
			expect(text).toContain(arm);
			writeFileSync(
				path,
				text.replace(
					arm,
					"\n    prune)\n        usage\n        ;;\n    kill)\n",
				),
			);
		});
		const stale = [...universeTexts(tree)]
			.filter(
				([path, text]) => readFileSync(join(repoRoot, path), "utf8") !== text,
			)
			.map(([path]) => path);
		expect(stale).toEqual(["rebuild/rows/entry-cli.jsonl"]);
		const problems = problemsFor({
			...committed,
			universe: universeRows(tree),
		});
		expect(problems).toEqual([
			"ECL-sessions.prune: uncovered item: no row cites it and no exemption names it",
		]);
	});

	test("a deleted acceptance row leaves the items only it cited uncovered", () => {
		const data = readEntryData(repoRoot);
		const citers = new Map<string, number>();
		for (const row of data.acceptance)
			for (const item of row.cites as string[])
				citers.set(item, (citers.get(item) ?? 0) + 1);
		const victim = data.acceptance.find((row) =>
			(row.cites as string[]).some((item) => citers.get(item) === 1),
		);
		if (!victim)
			throw new Error("no acceptance row is the only citer of an item");
		const orphans = (victim.cites as string[])
			.filter((item) => citers.get(item) === 1)
			.sort();
		const problems = problemsFor({
			...data,
			acceptance: data.acceptance.filter((row) => row !== victim),
		}).sort();
		expect(problems).toEqual(
			orphans.map(
				(item) =>
					`${item}: uncovered item: no row cites it and no exemption names it`,
			),
		);
	});

	test("a cited heading that does not exist is reported against its row", () => {
		const data = readEntryData(repoRoot);
		const [row, ...rest] = data.acceptance;
		if (!row) throw new Error("no acceptance rows");
		const missing = "EDH-13-desktop-features.no-such-heading";
		const edited = {
			...row,
			cites: [...(row.cites as string[]), missing],
		};
		expect(problemsFor({ ...data, acceptance: [edited, ...rest] })).toEqual([
			`${row.id}: cites unknown item ${missing}`,
		]);
	});

	test("an exemption for a cited item, a stale exemption and an empty reason each fail", () => {
		const data = readEntryData(repoRoot);
		const cited = first(first(data.acceptance).cites as string[]);
		const exemptions: Row[] = [
			...data.exemptions,
			{
				id: `EXM-${cited}`,
				item: cited,
				exemption: "no-contract",
				reason: "a reason long enough to count",
			},
			{
				id: "EXM-ECL-gone",
				item: "ECL-gone",
				exemption: "no-contract",
				reason: "a reason long enough to count",
			},
		];
		const withEmpty = exemptions.map((row, index) =>
			index === 0 ? { ...row, reason: "" } : row,
		);
		const problems = problemsFor({ ...data, exemptions: withEmpty });
		expect(problems).toContain(`EXM-${cited}: exempts cited item ${cited}`);
		expect(problems).toContain("EXM-ECL-gone: exempts unknown item ECL-gone");
		expect(problems).toContain(
			`${first(data.exemptions).id}: exemption without a reason`,
		);
		expect(problems.length).toBe(3);
	});

	test("an empty universe or matrix fails closed", () => {
		const data = readEntryData(repoRoot);
		expect(problemsFor({ ...data, universe: [] })).toContain(
			"universe: no universe items",
		);
		expect(problemsFor({ ...data, acceptance: [] })).toContain(
			"matrix: no acceptance rows",
		);
	});

	test("reference evidence that does not exist is reported", () => {
		const row = { ...first(readEntryData(repoRoot).acceptance) };
		row.reference_evidence = "tests/no-such-file.test.ts";
		expect(evidenceFindings(repoRoot, [row])).toEqual([
			{
				where: String(row.id),
				problem: "reference evidence tests/no-such-file.test.ts does not exist",
			},
		]);
	});
});
