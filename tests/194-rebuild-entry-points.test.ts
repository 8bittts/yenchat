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
import {
	type Row,
	readRegistry,
	validateRow,
} from "../scripts/lib/rebuild-data";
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
	EXEMPTION_SET,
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

const tracked = gitTree(repoRoot);
const trackedRows = universeRows(tracked);

/** The tracked tree, with yen-cli/ served from a fixture copy that a test may edit. */
function cliFixtureTree(edit: (dir: string) => void): SourceTree {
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
		const texts = universeTexts(tracked);
		expect(texts.size).toBe(UNIVERSE_SETS.length);
		for (const [path, text] of texts) {
			expect(readFileSync(join(repoRoot, path), "utf8")).toBe(text);
		}
	});

	test("extraction reads tracked files only, never the generated engine mirror", () => {
		expect(tracked.list("yen-terminal/ghostty")).toEqual([]);
		expect(tracked.list("yen-cli/commands/core")).toContain(
			"yen-cli/commands/core/sessions",
		);
	});

	test("the universe holds the public commands of 2.000 and no other", () => {
		const commands = trackedRows
			.filter((row) => row.kind === "command")
			.map((row) => String(row.name));
		// 12-commands → Terminal Commands lists the public ones; `commands` is
		// an alias of help, `preferences`, `prefs` and `settings` are aliases of
		// config, and `suggest` is the not-found handler's.
		expect(commands.sort()).toEqual([
			"browse",
			"commands",
			"config",
			"help",
			"init",
			"pane",
			"preferences",
			"prefs",
			"reload",
			"sessions",
			"settings",
			"suggest",
			"usage",
			"version",
		]);
		const ids = new Set(trackedRows.map((r) => r.id));
		expect(ids.has("ECL-sessions.--porcelain")).toBe(true);
	});

	test("a subcommand that a command dispatches with an if-test is an item", () => {
		const tree = cliFixtureTree((dir) => {
			const path = join(dir, "yen-cli/commands/core/sessions");
			writeFileSync(
				path,
				`${readFileSync(path, "utf8")}\nif [[ "\${1:-}" == "prune" ]]; then usage; fi\n`,
			);
		});
		const ids = (rows: Row[]) => rows.map((r) => String(r.id));
		expect(ids(universeRows(tree))).toContain("ECL-sessions.prune");
		expect(ids(trackedRows)).not.toContain("ECL-sessions.prune");
	});
});

describe("entry-point acceptance coverage", () => {
	test("the committed matrix covers the committed universe with no finding", () => {
		const data = readEntryData(repoRoot);
		expect(problemsFor(data)).toEqual([]);
		expect(evidenceFindings(repoRoot, data.acceptance)).toEqual([]);
	});

	test("terminal identity has a row for each value of 2.000, citing the guest capture", () => {
		const identity = readEntryData(repoRoot).acceptance.filter((r) =>
			String(r.id).startsWith("EID-"),
		);
		const texts = identity.map((r) => `${r.contract} ${r.expected}`);
		const required = [
			"TERM ",
			"TERMINFO",
			"TERM_PROGRAM ",
			"TERM_PROGRAM_VERSION",
			"COLORTERM",
			"XTVERSION",
			"DA1",
			"DA2",
			"YEN_BIN_DIR",
			"YEN_RESOURCES_DIR",
			"YEN_SHELL_FEATURES",
			"YEN_SURFACE_ID",
			"YEN_VERSION",
		];
		expect(
			required.filter((word) => !texts.some((text) => text.includes(word))),
		).toEqual([]);
		for (const row of identity) {
			expect(String(row.notes)).not.toContain("Provisional");
			expect(row.candidate_evidence).toBe(
				"rebuild/captures/guest/candidate-runtime.json",
			);
		}
	});
});

test("dictation permission coverage distinguishes hotkey focus", () => {
	const row = readEntryData(repoRoot).acceptance.find(
		(entry) => entry.id === "EWS-dictation-permissions",
	);
	expect(row).toBeDefined();
	const contract = String(row?.contract);
	expect(contract).toMatch(/foreground[^.]*may (?:ask|prompt)/i);
	expect(contract).toMatch(/background[^.]*(?:never|no) prompt/i);
	expect(String(row?.fixture)).toMatch(/denied/i);
	expect(String(row?.expected)).toMatch(/toast/i);
	expect(String(row?.expected)).toMatch(/notification/i);
});

describe("entry-point coverage negative controls", () => {
	test("an exemption with the removed uncovered category fails the coverage check and the registry enum", () => {
		const data = readEntryData(repoRoot);
		const exemption = first(data.exemptions);
		const removed = { ...exemption, exemption: "uncovered" };
		expect(
			problemsFor({
				...data,
				exemptions: data.exemptions.map((row) =>
					row === exemption ? removed : row,
				),
			}),
		).toEqual([
			`${exemption.id}: exemption category uncovered is not no-contract`,
		]);
		const spec = readRegistry(repoRoot).sets.find(
			(set) => set.name === EXEMPTION_SET,
		);
		if (!spec) throw new Error("exemption set is not registered");
		const findings = validateRow(removed, spec, "fixture", repoRoot);
		expect(findings.map((f) => f.problem).join("\n")).toContain("uncovered");
		expect(validateRow(exemption, spec, "fixture", repoRoot)).toEqual([]);
	});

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

describe("entry rows of the bundled shell files", () => {
	// The entry-point rows describe 2.000 and nothing else: a feature that left
	// YEN leaves with its rows, and no row records what 1.313 had. The shell
	// items come from every zsh and bash file the bundle ships: YEN's two addenda
	// and the engine's own scripts.

	const shell = UNIVERSE_SETS.find((set) => set.name === "entry-shell");
	if (!shell) throw new Error("no shell set");
	const ids = (from: SourceTree) => shell.extract(from).map((row) => row.id);

	test("the shell items hold YEN's commands and every feature and wrapper of the engine's scripts", () => {
		expect(ids(tracked)).toEqual(
			expect.arrayContaining([
				"ESH-function.y",
				"ESH-function.browse",
				"ESH-function.ssh",
				"ESH-function.sudo",
				"ESH-feature.cursor",
				"ESH-feature.path",
				"ESH-feature.ssh-env",
				"ESH-feature.ssh-terminfo",
				"ESH-feature.sudo",
				"ESH-feature.title",
			]),
		);
		expect(ids(tracked).filter((id) => /ghostty/i.test(String(id)))).toEqual(
			[],
		);
	});

	test("an extraction without the engine's scripts fails", () => {
		const without: SourceTree = {
			...tracked,
			list: (dir) => (dir.includes("engine-shell") ? [] : tracked.list(dir)),
		};
		expect(() => ids(without)).toThrow("no engine shell file found");
	});
});
