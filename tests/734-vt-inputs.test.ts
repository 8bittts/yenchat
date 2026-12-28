import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparisonHolds } from "../scripts/rebuild/132-vt-replay";
import {
	assertCopy,
	fixtureDigest,
	frameworkFiles,
	paneFiles,
	verifyInput,
} from "../scripts/rebuild/lib/vt-inputs";

function scratch(run: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "vt-guard-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
test("a restored copy cannot write through a linked directory or file", () =>
	scratch((dir) => {
		const copy = join(dir, "copy");
		const target = join(dir, "target");
		mkdirSync(copy);
		mkdirSync(target);
		writeFileSync(join(target, "main.zig"), "original");
		expect(() => assertCopy(copy)).not.toThrow();
		symlinkSync(target, join(copy, "build"));
		expect(() => assertCopy(copy)).toThrow(/link/);
		rmSync(join(copy, "build"));
		symlinkSync(join(target, "main.zig"), join(copy, "main.zig"));
		expect(() => assertCopy(copy)).toThrow(/link/);
	}));
test("recheck retained key input against the digest of the reviewed bytes", () =>
	scratch((dir) => {
		const file = join(dir, "keys");
		writeFileSync(file, "abc");
		const digest =
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
		expect(() => verifyInput(file, digest)).not.toThrow();
		writeFileSync(file, "def");
		expect(() => verifyInput(file, digest)).toThrow();
	}));
test("fixture pin binds each stream and chunking to the exact bytes regardless of run order", () => {
	const a = { name: "a/whole", input: "0".repeat(64) };
	const b = { name: "b/byte", input: "1".repeat(64) };
	const original = fixtureDigest([a, b]);
	expect(fixtureDigest([b, a])).toEqual(original);
	expect(
		fixtureDigest([
			{ ...a, input: b.input },
			{ ...b, input: a.input },
		]),
	).not.toEqual(original);
	expect(fixtureDigest([a, { ...b, name: "b/whole" }])).not.toEqual(original);
});

test("pane inputs identify changed, extra and missing source files across hosts", () =>
	scratch((dir) => {
		function fixture(name: string) {
			const root = join(dir, name);
			mkdirSync(root);
			writeFileSync(join(root, "Package.swift"), "manifest");
			for (const part of ["Tests", "Sources", "Debug"]) {
				mkdirSync(join(root, part, "Module"), { recursive: true });
				writeFileSync(join(root, part, "Module", "input.swift"), part);
			}
			return root;
		}
		const saved = paneFiles(fixture("original"));
		const copy = fixture("other");
		expect(paneFiles(copy)).toEqual(saved);
		expect(Object.keys(saved)).toHaveLength(4);
		const file = join(copy, "Tests/Module/input.swift");
		writeFileSync(file, "changed");
		expect(paneFiles(copy)).not.toEqual(saved);
		writeFileSync(file, "Tests");
		writeFileSync(join(copy, "Sources/extra.c"), "another file");
		expect(paneFiles(copy)).not.toEqual(saved);
		rmSync(join(copy, "Sources/extra.c"));
		rmSync(file);
		expect(() => paneFiles(copy)).toThrow();
		symlinkSync(join(copy, "Package.swift"), file);
		expect(() => paneFiles(copy)).toThrow();
	}));

test("compiled inventory detects a changed library or header inside the framework", () =>
	scratch((dir) => {
		const root = join(dir, "GhosttyVt.xcframework");
		mkdirSync(root);
		const lib = join(root, "libghostty-vt.a");
		const header = join(root, "vt.h");
		writeFileSync(lib, "pinned");
		writeFileSync(header, "header");
		const saved = frameworkFiles(root);
		expect(Object.keys(saved).length).toBe(2);
		writeFileSync(lib, "changed");
		expect(frameworkFiles(root)).not.toEqual(saved);
		writeFileSync(lib, "pinned");
		rmSync(header);
		expect(frameworkFiles(root)).not.toEqual(saved);
	}));

test("replay rejects empty or substituted outcomes before checking local inputs", () =>
	scratch((dir) => {
		const receipt = join(dir, "verified.json");
		const row = {
			name: "alternate-screen/whole",
			input: "41314228d435c287e1df822bdd4c649762401ef5bcaa86b9bc65d2550f9d8616",
			reference: {
				exit: 0,
				state:
					"5dd8f30e9f03fe78b8fa6316abc47e8b6cd82ff11f813a517e09bb27fcdc6019",
			},
			candidate: {
				exit: 0,
				state:
					"5dd8f30e9f03fe78b8fa6316abc47e8b6cd82ff11f813a517e09bb27fcdc6019",
			},
		};
		for (const [cases, reflow] of [
			[Array(390).fill(null), Array(20).fill(null)],
			[Array(390).fill(row), Array(20).fill(row)],
			[{ length: 390 }, { length: 20 }],
		]) {
			writeFileSync(
				receipt,
				JSON.stringify({ cases, reflow, inputs: { mirror: ["build.zig"] } }),
			);
			expect(() => comparisonHolds(receipt, dir)).toThrow(
				/comparison receipt/i,
			);
		}
	}));
