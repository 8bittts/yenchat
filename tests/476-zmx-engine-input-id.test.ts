import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { inputFiles } from "../scripts/rebuild/lib/zmx-trace";
import {
	DRIVER,
	engineTree,
	MIRROR,
	PREP,
	put,
	REPO,
} from "./fixtures/engine-prep-tree";

// The bundled zmx is built from the prepared engine, so its id must change
// with every tracked file that can change that engine, and with nothing else.

const RECIPE = "scripts/48-vendor-zmx.sh";
const roots: string[] = [];
afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(): string {
	const root = engineTree();
	roots.push(root);
	for (const rel of ["scripts/lib", RECIPE, "yen-terminal/.ghostty-baseline"])
		cpSync(join(REPO, rel), join(root, rel), { recursive: true });
	put(root, join(MIRROR, "src/lib_vt.zig"), "// vt\n");
	return root;
}

function id(root: string): string {
	const r = spawnSync("/bin/bash", [join(root, RECIPE), "--print-input-id"], {
		encoding: "utf8",
	});
	expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
	const out = r.stdout.trim();
	expect(out).toMatch(/^engine-[0-9a-f]{12}-[0-9a-f]{16}$/);
	return out;
}

const filesUnder = (dir: string) =>
	(readdirSync(join(REPO, dir), { recursive: true }) as string[])
		.map((rel) => join(dir, rel))
		.filter((rel) => statSync(join(REPO, rel)).isFile())
		.filter((rel) => !/__pycache__|\.DS_Store$/.test(rel));

describe("the zmx engine input id", () => {
	test("covers the driver, its folder, the Zig overlays and the recipe", () => {
		const expected = [
			...filesUnder(PREP),
			...filesUnder("yen-terminal/overlays/src"),
			"yen-terminal/overlays/build.zig",
			DRIVER,
			RECIPE,
		].sort();
		expect(expected.length).toBeGreaterThan(100);
		expect(inputFiles(REPO)).toEqual(expected);
	});

	test("changes with each kind of input", () => {
		const root = tree();
		const seen = new Set([id(root)]);
		for (const rel of [
			DRIVER,
			join(PREP, "patch-plan.json"),
			join(PREP, "patch-plan.py"),
			join(PREP, "brand-urls.sed"),
			join(PREP, "patches/yen-bin-dir.new"),
			"yen-terminal/overlays/build.zig",
			"yen-terminal/overlays/src/build/LibtoolStep.zig",
			RECIPE,
		]) {
			appendFileSync(join(root, rel), "\n");
			seen.add(id(root));
		}
		expect(seen.size).toBe(9);
	});

	test("ignores the mirror, the macOS overlays and Python's cache", () => {
		const root = tree();
		const before = id(root);
		put(root, join(MIRROR, "src/extra.zig"), "// extra\n");
		put(root, "yen-terminal/overlays/macos/Sources/New.swift", "// new\n");
		put(root, join(PREP, "__pycache__/patch-plan.pyc"), "x");
		expect(id(root)).toBe(before);
	});

	test("fails when the preparation folder is gone", () => {
		const root = tree();
		rmSync(join(root, PREP), { recursive: true });
		const r = spawnSync("/bin/bash", [join(root, RECIPE), "--print-input-id"], {
			encoding: "utf8",
		});
		expect(r.status).not.toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain("engine input missing");
	});
});
