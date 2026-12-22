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
import { isRetiredRow, readDecisions } from "../scripts/lib/rebuild-decisions";
import {
	directoryTree,
	gitTree,
	type SourceTree,
	universeTexts,
} from "../scripts/rebuild/40-entry-universe";
import {
	coverageFindings,
	evidenceFindings,
	readEntryData,
} from "../scripts/rebuild/41-entry-coverage";

// The IDE removal (`rebuild/decisions.json` → ide-removal) deleted the
// `yen ide` and `yen agents` families, their shell hooks and the review
// workspaces. Their entry-point rows stay, retired, so an id is never reused
// (`_docs/16-rebuild.md` → Retired rows): the generator keeps a vanished item
// a decision lists, fails when the tree brings such an item back, and the
// coverage check neither asks a retired item for a row nor lets a live row
// cite one.

const repoRoot = process.cwd();
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function rows(text: string): Row[] {
	return text
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

function committed(file: string): Row[] {
	return rows(readFileSync(join(repoRoot, "rebuild/rows", file), "utf8"));
}

/** The tracked tree with yen-cli/ from an editable copy. */
function cliTree(edit: (dir: string) => void): SourceTree {
	const tracked = gitTree(repoRoot);
	const dir = mkdtempSync(join(tmpdir(), "yen-retired-entry-"));
	temps.push(dir);
	for (const path of tracked.list("yen-cli")) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), tracked.read(path));
	}
	edit(dir);
	const copy = directoryTree(dir);
	const inCli = (path: string) => path.startsWith("yen-cli");
	return {
		exists: (path) => (inCli(path) ? copy.exists(path) : tracked.exists(path)),
		list: (path) => (inCli(path) ? copy.list(path) : tracked.list(path)),
		read: (path) => (inCli(path) ? copy.read(path) : tracked.read(path)),
	};
}

describe("retired entry-point rows", () => {
	test("the removed command families keep their rows, retired by ide-removal", () => {
		const cli = committed("entry-cli.jsonl");
		const removed = cli.filter((row) =>
			/^ECL-(ide|agents)(\.|$)/.test(String(row.id)),
		);
		expect(removed.length).toBeGreaterThan(400);
		for (const row of removed) {
			expect(isRetiredRow(row)).toBe(true);
			expect(row.retirement).toBe("ide-removal");
		}
		const live = cli.filter((row) => !isRetiredRow(row));
		expect(live.map((row) => row.id)).toContain("ECL-sessions");
		expect(live.map((row) => row.id)).toContain("ECL-browse");
	});

	test("the removed shell hooks, IDE variables and review suites are retired", () => {
		const shell = committed("entry-shell.jsonl");
		for (const id of [
			"ESH-alias.x3f3f",
			"ESH-hook.chpwd.functions-.yen.ide.refresh.context",
			"ESH-variable.YEN.IDE.LAST.STATUS",
			"ESH-variable.YEN.PROJECT.ROOT",
		]) {
			expect(isRetiredRow(shell.find((row) => row.id === id) ?? {})).toBe(true);
		}
		// The retirement stubs stay live items: they print the retirement line.
		expect(
			isRetiredRow(shell.find((row) => row.id === "ESH-function.yenide") ?? {}),
		).toBe(false);
		const suites = committed("entry-native-suites.jsonl");
		const runner = suites.find(
			(row) => row.id === "ENS-IDEBlockingProcessRunnerTests",
		);
		expect(runner && isRetiredRow(runner)).toBe(true);
		const moved = suites.find(
			(row) => row.id === "ENS-BlockingProcessRunnerTests",
		);
		expect(moved && !isRetiredRow(moved)).toBe(true);
	});

	test("a tree that brings a retired command back fails the extraction", () => {
		const tree = cliTree((dir) => {
			const path = join(dir, "yen-cli/commands/core/ide");
			writeFileSync(path, '#!/bin/bash\ncase "$1" in\n  detect) ;;\nesac\n');
		});
		expect(() => universeTexts(tree)).toThrow(
			"the tree still has ECL-ide, whose surface decision ide-removal removed",
		);
	});

	test("the generator writes the committed sets with the retired rows kept", () => {
		const texts = universeTexts(gitTree(repoRoot));
		for (const [path, text] of texts) {
			expect(readFileSync(join(repoRoot, path), "utf8")).toBe(text);
		}
		expect(readDecisions(repoRoot).map((d) => d.id)).toContain("ide-removal");
	});
});

// 2.000 has no native browser. Its entry rows are deleted, not retired: no
// later record reads them. The inventory group stays as a retire group,
// because the 1.313 files it classifies stay in the fact sets.
describe("the rows of the removed browser", () => {
	const BROWSER =
		/^(ECL-web(\.|$)|ECA-(web-|terminal-links$)|EPV-browser-|ENS-(WebPreview|BrowserSplit)|EDH-15-browser|EXM-EDH-15-browser|EDH-manual\.(browser-preview|preview-a-page)|EPR-(control\.(links|open-links-in-yen|open-the-browser-in-a-split)|defaults\.com\.yenchat\.yen\.browser\.|ipc\.com\.yenchat\.yen\.webCommand))/;

	test("no entry set holds, cites or exempts one", () => {
		const data = readEntryData(repoRoot);
		const named = [...data.universe, ...data.acceptance, ...data.exemptions]
			.flatMap((row) => [row.id, row.item, ...((row.cites as []) ?? [])])
			.map(String)
			.filter((id) => BROWSER.test(id));
		expect(data.universe.length).toBeGreaterThan(500);
		expect(named).toEqual([]);
	});

	test("the inventory group is retired by the browser-removal decision", () => {
		const group = committed("inventory-groups.jsonl").find(
			(row) => row.id === "INV-macos-browser",
		);
		expect(group).toMatchObject({
			acceptance: [],
			disposition: "retire",
			retire_reason: "product-decision",
			retirement: "browser-removal",
		});
	});
});

describe("coverage of retired items", () => {
	test("the committed matrix covers every live item and cites no retired one", () => {
		expect(coverageFindings(readEntryData(repoRoot))).toEqual([]);
	});

	test("a live row that cites a retired item is a finding", () => {
		const data = readEntryData(repoRoot);
		const row =
			data.acceptance.find((r) => r.id === "ECA-sessions-list") ??
			data.acceptance.find((r) => !isRetiredRow(r));
		if (!row) throw new Error("no live acceptance row");
		const edited = {
			...row,
			cites: [...(row.cites as string[]), "ECL-ide.detect"],
		};
		const findings = coverageFindings({
			...data,
			acceptance: data.acceptance.map((r) => (r.id === row.id ? edited : r)),
		});
		expect(findings.map((f) => `${f.where}: ${f.problem}`)).toEqual([
			`${String(row.id)}: cites retired item ECL-ide.detect`,
		]);
	});

	test("a retired item needs no row, and a retired row's deleted test is no finding", () => {
		const data = readEntryData(repoRoot);
		const retiredRows = data.acceptance.filter(isRetiredRow);
		expect(retiredRows.length).toBeGreaterThan(100);
		expect(
			retiredRows.some((r) =>
				String(r.reference_evidence ?? "").startsWith("tests/78-ide"),
			),
		).toBe(true);
		expect(evidenceFindings(repoRoot, data.acceptance)).toEqual([]);
		const withoutRetiredRows = {
			...data,
			acceptance: data.acceptance.filter((r) => !isRetiredRow(r)),
		};
		expect(coverageFindings(withoutRetiredRows)).toEqual([]);
	});
});
