import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import { isRetiredRow } from "../scripts/lib/rebuild-decisions";
import { matrixSets } from "../scripts/rebuild/58-host-exit";
import {
	memberships,
	readInventoryData,
} from "../scripts/rebuild/70-inventory-coverage";

// The IDE removal deleted the IDE CLI, its fixtures and the command
// palette's file, content, diagnostics, history and symbol search. The
// inventory of the 1.313 reference keeps those facts, but no kept group may
// claim them: they belong to INV-ide-surfaces, a retire group of the
// ide-removal decision (`_docs/16-rebuild.md` → Retired rows). The palette's
// action search stays, so its row keeps its case without the removed parts.

const root = join(import.meta.dir, "..");
const data = readInventoryData(root);
const claims = memberships(data);
const groups = new Map(data.groups.map((g) => [String(g.id), g]));

/** The checkout path of a fact row of the reference, or null for one the checkout cannot hold. */
function checkoutPath(set: string, row: Row): string | null {
	if (set === "source-files" && row.root === "mirror")
		return `yen-terminal/overlays/${String(row.path)}`;
	if (set === "change-inputs") {
		const key = String(row.key);
		if (key.startsWith("cli:")) return key.slice(4);
		if (key.startsWith("overlay:"))
			return `yen-terminal/overlays/${key.slice(8)}`;
	}
	if (set === "bundle-paths") {
		const path = String(row.path);
		if (path.startsWith("Contents/Resources/"))
			return `yen-cli/${path.slice("Contents/Resources/".length)}`;
	}
	return null;
}

const IDE_PATHS =
	/^(yen-cli\/(lib\/ide(\/|$)|commands\/core\/(ide|agents)$|fixtures(\/ide-benchmark)?(\/|$))|yen-terminal\/overlays\/macos\/(Sources\/Features\/(Command Palette\/TerminalCommandPalette(ContentResults|DiagnosticsResults|FileResults|FileSearch|HistoryResults|ProjectContextResolver|SearchCache|SearchIndex|SymbolResults|Trust)\.swift|GitDrawer\/|Review\/)|Tests\/(Review|GitDrawer)\/))/;

/** Files the removal moved, not deleted: their behavior stays with a kept group. */
const MOVED = new Set([
	"yen-cli/lib/ide/editor-handoff.sh",
	"yen-terminal/overlays/macos/Sources/Features/Review/IDEBlockingProcessRunner.swift",
	"yen-terminal/overlays/macos/Tests/Review/IDEBlockingProcessRunnerTests.swift",
]);

describe("reference facts of the removed IDE surfaces", () => {
	const removed: { id: string; path: string; groups: string[] }[] = [];
	for (const [set, rows] of data.facts)
		for (const row of rows) {
			if (row.origin === "removed") continue;
			const path = checkoutPath(set, row);
			if (!path || !IDE_PATHS.test(path) || existsSync(join(root, path)))
				continue;
			if (MOVED.has(path)) continue;
			removed.push({
				id: `${set}:${String(row.id)}`,
				path,
				groups: claims.get(`${set}:${String(row.id)}`) ?? [],
			});
		}

	test("are many, and each belongs to one group that retires it by the decision", () => {
		expect(removed.length).toBeGreaterThan(100);
		const kept = removed.filter(
			(r) =>
				r.groups.length !== 1 ||
				groups.get(r.groups[0] as string)?.retirement !== "ide-removal",
		);
		expect(kept.map((r) => `${r.path} ${r.groups.join(",")}`)).toEqual([]);
	});

	test("INV-ide-surfaces is a retire group of the decision with a drop", () => {
		expect(groups.get("INV-ide-surfaces")).toMatchObject({
			acceptance: [],
			disposition: "retire",
			retire_reason: "product-decision",
			retirement: "ide-removal",
		});
		expect(String(groups.get("INV-ide-surfaces")?.drop)).toContain(
			"ide-removal",
		);
	});

	test("the moved helpers stay with the groups that keep them", () => {
		const of = (set: string, field: string, value: string) =>
			(data.facts.get(set) ?? [])
				.filter((r) => r[field] === value)
				.flatMap((r) => claims.get(`${set}:${String(r.id)}`) ?? []);
		expect(
			of("change-inputs", "key", "cli:yen-cli/lib/ide/editor-handoff.sh"),
		).toEqual(["INV-yen-cli"]);
		expect(
			of(
				"change-inputs",
				"key",
				"overlay:macos/Tests/Review/IDEBlockingProcessRunnerTests.swift",
			),
		).toEqual(["INV-native-tests"]);
		expect(
			of(
				"source-files",
				"path",
				"macos/Sources/Features/Review/IDEBlockingProcessRunner.swift",
			),
		).toEqual(["INV-macos-sidebar-git"]);
	});
});

describe("the command palette rows", () => {
	const rows = new Map(
		readFileSync(join(root, "rebuild/rows/entry-workspace.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Row)
			.map((r) => [String(r.id), r]),
	);

	test("retire the text-read limits of the removed file search", () => {
		expect(rows.get("EWS-palette-cache-limits")).toMatchObject({
			retirement: "ide-removal",
			status: "not-applicable",
		});
	});

	test("keep the action search with its focus and Escape case, and no file search", () => {
		const row = rows.get("EWS-palette-open-search");
		expect(row?.status).toBe("pending");
		expect(String(row?.contract)).toContain("Cmd + Shift + P");
		expect(String(row?.expected)).toContain("Escape dismisses");
		for (const gone of ["files", "content", "diagnostics", "history"])
			expect(String(row?.contract)).not.toContain(gone);
	});
});

describe("the host exit's matrix count", () => {
	test("leaves out the rows a decision retired, which have no test to run", () => {
		const sets = matrixSets(root);
		const retired = [...sets.values()]
			.flat()
			.filter((r) => isRetiredRow(r as unknown as Row));
		expect(retired.map((r) => r.id)).toEqual([]);
		expect(sets.get("entry-ide-flags")).toEqual([]);
	});
});
