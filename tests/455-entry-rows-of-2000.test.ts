import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readRegistry } from "../scripts/lib/rebuild-data";
import {
	gitTree,
	type SourceTree,
	UNIVERSE_SETS,
} from "../scripts/rebuild/40-entry-universe";
import {
	ACCEPTANCE_SETS,
	EXEMPTION_SET,
} from "../scripts/rebuild/41-entry-coverage";
import { REMOVED } from "./fixtures/removed-names";

// The entry-point rows describe 2.000 and nothing else: a feature that left
// YEN leaves with its rows, and no row records what 1.313 had. The shell
// items come from every zsh and bash file the bundle ships: YEN's two addenda
// and the engine's own scripts.

const root = join(import.meta.dir, "..");
const registry = readRegistry(root).sets;

/** Text a row may hold although it matches a removed name, with its reason. */
const ALLOWED = new Map([
	[
		"WallpaperRetiredYouTubeTests",
		"the native suite that proves a saved 1.313 wallpaper of the removed source loads as none",
	],
	["Cannot locate YEN resources", "the CLI's error, not a command"],
	["bundle's yen resources folder", "a folder of the bundle, not a command"],
	[
		"YEN_VERSION, YEN_WELCOME_SHOWN, not",
		"what the earlier candidate's capture shows; the next signed capture ends it",
	],
]);

function rowsOf(name: string): Record<string, unknown>[] {
	const spec = registry.find((set) => set.name === name);
	if (!spec) throw new Error(`set ${name} is not registered`);
	return readFileSync(join(root, "rebuild", spec.file), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

const ENTRY_SETS = [
	...UNIVERSE_SETS.map((set) => set.name),
	...ACCEPTANCE_SETS,
	EXEMPTION_SET,
];

/** The removed names a row's text holds, outside the allowed texts. */
function removedNames(row: Record<string, unknown>): string[] {
	let text = JSON.stringify(row);
	for (const allowed of ALLOWED.keys()) text = text.replaceAll(allowed, "");
	return REMOVED.filter(([, pattern]) => text.match(pattern) !== null).map(
		([name]) => name,
	);
}

describe("the entry-point rows", () => {
	test("no retired row, no decision table and no set of the removed yen ide flags", () => {
		expect(existsSync(join(root, "rebuild/decisions.json"))).toBe(false);
		expect(existsSync(join(root, "scripts/lib/rebuild-decisions.ts"))).toBe(
			false,
		);
		expect(registry.map((set) => set.name)).not.toContain("entry-ide-flags");
		for (const set of registry)
			for (const row of rowsOf(set.name))
				expect(`${row.id} ${row.retirement ?? "live"}`).toBe(`${row.id} live`);
	});

	test("no row names a feature 2.000 does not have", () => {
		const found = ENTRY_SETS.flatMap((name) =>
			rowsOf(name).flatMap((row) =>
				removedNames(row).map((removed) => `${row.id}: ${removed}`),
			),
		);
		expect(found).toEqual([]);
	});

	test("the scan finds a removed name in a row", () => {
		expect(removedNames({ id: "ECL-btop" })).toEqual(["btop"]);
		expect(
			removedNames({ id: "ENS-WallpaperRetiredYouTubeTests", file: "x" }),
		).toEqual([]);
	});
});

describe("the shell items", () => {
	const shell = UNIVERSE_SETS.find((set) => set.name === "entry-shell");
	if (!shell) throw new Error("no shell set");
	const tree = gitTree(root);
	const ids = (from: SourceTree) => shell.extract(from).map((row) => row.id);

	test("hold YEN's commands and every feature and wrapper of the engine's scripts", () => {
		expect(ids(tree)).toEqual(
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
		expect(ids(tree).filter((id) => /ghostty/i.test(String(id)))).toEqual([]);
	});

	test("an extraction without the engine's scripts fails", () => {
		const without: SourceTree = {
			...tree,
			list: (dir) => (dir.includes("engine-shell") ? [] : tree.list(dir)),
		};
		expect(() => ids(without)).toThrow("no engine shell file found");
	});
});
