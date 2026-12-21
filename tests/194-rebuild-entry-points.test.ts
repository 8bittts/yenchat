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
	coverageCounts,
	coverageFindings,
	type EntryData,
	EXEMPTION_SET,
	evidenceFindings,
	readEntryData,
	referenceLiteralFindings,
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

	test("a subcommand that a command dispatches with an if-test is an item, as yengit's review is", () => {
		const ids = universeRows(gitTree(repoRoot)).map((r) => String(r.id));
		expect(ids).toContain("ECL-yengit.review");
		const review = readEntryData(repoRoot).acceptance.find(
			(r) => r.id === "ECA-yengit-review",
		);
		expect(review?.cites).toContain("ECL-yengit.review");
		// The same command with the test gone has no review item.
		const tree = cliFixtureTree((dir) => {
			const path = join(dir, "yen-cli/commands/core/yengit");
			const text = readFileSync(path, "utf8");
			const test = 'if [[ "${1:-}" == "review" ]]; then';
			expect(text).toContain(test);
			writeFileSync(path, text.replace(test, "if false; then"));
		});
		expect(universeRows(tree).map((r) => String(r.id))).not.toContain(
			"ECL-yengit.review",
		);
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

	test("terminal identity has a row for each captured value, citing the guest 1.313 record", () => {
		const capture = JSON.parse(
			readFileSync(
				join(repoRoot, "rebuild/captures/guest/reference-runtime.json"),
				"utf8",
			),
		) as {
			capture: { provisional: boolean };
			shell: { yen_variables: Record<string, string> };
		};
		expect(capture.capture.provisional).toBe(false);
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
			expect(String(row.notes)).not.toContain("Provisional");
			expect(row.reference_evidence).toBe(
				"rebuild/captures/guest/reference-runtime.json",
			);
		}
	});
});

describe("yen ide flag and word coverage", () => {
	// The fifth Phase 1 checkbox enumerates every public entry point, and the
	// `yen ide` flags and enum words are entry points: each needs an acceptance
	// row, and a row's reference test must really name what it cites.
	const ideItems = (data: EntryData) =>
		data.universe.filter(
			(row) =>
				String(row.id).startsWith("ECL-ide.") &&
				(row.kind === "flag" || row.kind === "word"),
		);

	test("no universe item is left uncovered and no exemption uses a removed category", () => {
		const data = readEntryData(repoRoot);
		expect(data.exemptions.length).toBeGreaterThan(0);
		expect(coverageCounts(data).uncovered).toBe(0);
		expect(
			data.exemptions.filter((row) => row.exemption !== "no-contract"),
		).toEqual([]);
	});

	test("every yen ide flag and word is cited by an EIF row or a reviewed acceptance row", () => {
		const data = readEntryData(repoRoot);
		const items = ideItems(data);
		expect(items.length).toBeGreaterThan(0);
		const cited = new Set(
			data.acceptance.flatMap((row) => (row.cites as string[]).map(String)),
		);
		const exempt = new Set(data.exemptions.map((row) => String(row.item)));
		const missing = items
			.map((row) => String(row.id))
			.filter((id) => !cited.has(id) || exempt.has(id));
		expect(missing).toEqual([]);
	});

	test("every EIF row's reference test names each item it cites", () => {
		const data = readEntryData(repoRoot);
		const rows = data.acceptance.filter((row) =>
			String(row.id).startsWith("EIF-"),
		);
		expect(rows.length).toBeGreaterThan(0);
		const tested = rows.filter((row) => row.reference_evidence !== null);
		expect(tested.length).toBeGreaterThan(0);
		for (const row of tested) {
			expect(String(row.reference_evidence)).toMatch(/^tests\//);
		}
		for (const row of rows.filter((r) => r.reference_evidence === null)) {
			expect(String(row.notes ?? "").length).toBeGreaterThan(20);
		}
		expect(referenceLiteralFindings(repoRoot, data)).toEqual([]);
	});
});

/** A checkout root holding one test file, for the literal check. */
function literalRoot(text: string): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-entry-literal-"));
	temps.push(dir);
	mkdirSync(join(dir, "tests"));
	writeFileSync(join(dir, "tests/fake.test.ts"), text);
	return dir;
}

function literalData(names: string[]): EntryData {
	return {
		universe: names.map((name) => ({
			id: `ECL-ide.${name}`,
			kind: "flag",
			name,
		})),
		acceptance: [
			{
				id: "EIF-fake",
				cites: names.map((name) => `ECL-ide.${name}`),
				reference_evidence: "tests/fake.test.ts",
			},
		],
		exemptions: [],
	};
}

describe("entry-point coverage negative controls", () => {
	test("a yen ide flag added to a fixture copy of the source with no row is a stale set and an uncovered item", () => {
		const committed = readEntryData(repoRoot);
		const tree = cliFixtureTree((dir) => {
			const path = join(dir, "yen-cli/lib/ide/benchmark.sh");
			const text = readFileSync(path, "utf8");
			const arm = "\n            --samples)\n";
			expect(text).toContain(arm);
			writeFileSync(
				path,
				text.replace(
					arm,
					`\n            --warmup-runs)\n                ;;${arm}`,
				),
			);
		});
		const stale = [...universeTexts(tree)]
			.filter(
				([path, text]) => readFileSync(join(repoRoot, path), "utf8") !== text,
			)
			.map(([path]) => path);
		expect(stale).toEqual(["rebuild/rows/entry-cli.jsonl"]);
		expect(problemsFor({ ...committed, universe: universeRows(tree) })).toEqual(
			[
				"ECL-ide.--warmup-runs: uncovered item: no row cites it and no exemption names it",
			],
		);
	});

	test("an EIF row citing a flag its test file never names is a finding", () => {
		const data = readEntryData(repoRoot);
		const row = data.acceptance.find(
			(r) => String(r.id).startsWith("EIF-") && r.reference_evidence !== null,
		);
		if (!row) throw new Error("no EIF row names a reference test");
		const added = "ECL-ide.--no-such-flag-for-this-test";
		const edited = { ...row, cites: [...(row.cites as string[]), added] };
		const findings = referenceLiteralFindings(repoRoot, {
			...data,
			universe: [
				...data.universe,
				{ id: added, kind: "flag", name: "--no-such-flag-for-this-test" },
			],
			acceptance: [edited],
		});
		expect(findings).toEqual([
			{
				where: String(row.id),
				problem: `cites ${added} but ${row.reference_evidence} never names --no-such-flag-for-this-test`,
			},
		]);
	});

	test("a cited word in a comment, a test title, a regular expression, a path or an escape does not count", () => {
		const root = literalRoot(
			[
				"// --in-comment",
				'test("--in-title", () => {',
				"\texpect(out).toMatch(/--in-regex/);",
				'\texpect(out).toContain("src/a.ts");',
				"\tconst script = \"printf '%s\\\\n' x\";",
				'\trun(["ide", "ports", "--passed"]);',
				'\texpect(out).toContain("usage: --asserted <path>");',
				"});",
			].join("\n"),
		);
		const names = [
			"--in-comment",
			"--in-title",
			"--in-regex",
			"a",
			"n",
			"--passed",
			"--asserted",
		];
		const problems = referenceLiteralFindings(root, literalData(names)).map(
			(f) => f.problem,
		);
		expect(problems).toEqual(
			["--in-comment", "--in-title", "--in-regex", "a", "n"].map(
				(name) =>
					`cites ECL-ide.${name} but tests/fake.test.ts never names ${name}`,
			),
		);
	});

	test("an EIF row with no reference test and no reason, or a reference outside tests/, is a finding", () => {
		const root = literalRoot('run(["--flag"]);\n');
		const data = literalData(["--flag"]);
		const [row] = data.acceptance;
		if (!row) throw new Error("no fixture row");
		expect(
			referenceLiteralFindings(root, {
				...data,
				acceptance: [{ ...row, reference_evidence: null }],
			}),
		).toEqual([
			{
				where: "EIF-fake",
				problem: "names no reference test and gives no reason in notes",
			},
		]);
		writeFileSync(join(root, "fake.ts"), 'run(["--flag"]);\n');
		expect(
			referenceLiteralFindings(root, {
				...data,
				acceptance: [{ ...row, reference_evidence: "fake.ts" }],
			}),
		).toEqual([
			{
				where: "EIF-fake",
				problem: "reference evidence fake.ts is not under tests/",
			},
		]);
	});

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
