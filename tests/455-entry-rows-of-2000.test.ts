import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	gitTree,
	type SourceTree,
	UNIVERSE_SETS,
} from "../scripts/rebuild/40-entry-universe";

// The entry-point rows describe 2.000 and nothing else: a feature that left
// YEN leaves with its rows, and no row records what 1.313 had. The shell
// items come from every zsh and bash file the bundle ships: YEN's two addenda
// and the engine's own scripts.

const root = join(import.meta.dir, "..");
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
