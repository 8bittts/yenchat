// The two controls that put back an executable as it was built
// (`_docs/16-rebuild.md` → Candidate root → Candidate gates). The fingerprints
// they expect are measured from the built file at run time by reading its
// symbol table's strings, not typed into source and not taken from the
// fingerprint scanner, so a rebuild with other counts still holds and a scanner
// that counts wrong still fails.
// Offline: a C fixture built with clang, no launch, no signing identity.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type ControlRun,
	controlFindings,
	tableFindings,
} from "../scripts/rebuild/lib/candidate-gates";
import {
	CONTROLS,
	type Control,
	unstrippedFingerprints,
} from "../scripts/rebuild/lib/candidate-gates-controls";
import { GATES } from "../scripts/rebuild/lib/candidate-gates-run";

const REPO_ROOT = join(import.meta.dir, "..");
const APP_FILE = "Contents/MacOS/yen";
const DOCK_FILE =
	"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin";
const NOT_EXACT = [
	"unstripped-app: the gates did not fail for exactly its reasons",
];

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
	const d = mkdtempSync(join(tmpdir(), "yen-274-"));
	dirs.push(d);
	return d;
}

function must(cmd: string, args: string[], input?: string, cwd?: string): void {
	// Compiled in its own folder, so the debug map names no path of this checkout.
	const r = spawnSync("xcrun", [cmd, ...args], {
		encoding: "utf8",
		input,
		cwd,
	});
	if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
}

/** A bundle holding one executable, linked with a debug map, at `rel`. */
function builtWith(rel: string, code: string): string {
	const dir = tempDir();
	const app = join(dir, "YEN.app");
	const object = join(dir, "main.o");
	mkdirSync(dirname(join(app, rel)), { recursive: true });
	must(
		"clang",
		["-g", "-arch", "arm64", "-c", "-x", "c", "-", "-o", object],
		code,
		dir,
	);
	must(
		"clang",
		["-g", "-arch", "arm64", object, "-o", join(app, rel)],
		undefined,
		dir,
	);
	return app;
}

const CODE = [
	"int ReleaseLocal_a(void) { return 1; }",
	"int Ghostty_b(void) { return ReleaseLocal_a(); }",
	"int ghostty_c(void) { return Ghostty_b(); }",
	"int main(void) { return ghostty_c(); }",
].join("\n");

/** What the release's own scanner rules report for one file. */
function scannerLines(app: string, rel: string): string[] {
	const r = spawnSync(
		"bash",
		[
			"-c",
			'source "$1/scripts/lib/build-paths.sh"; executable_findings "$2" "$1" ghostty "[Gg][Hh][Oo][Ss][Tt][Tt][Yy]" release_local ReleaseLocal',
			"_",
			REPO_ROOT,
			join(app, rel),
		],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(r.stderr);
	return r.stdout
		.trim()
		.split("\n")
		.filter((l) => !l.startsWith("build-path:home_folder"))
		.map((l) => l.replace("|count=", `|app:${rel}|count=`))
		.sort();
}

function withoutMeasure(c: Control): Control {
	const { measured: _measured, ...rest } = c;
	return rest;
}

const control = (id: string): Control => {
	const c = CONTROLS.find((x) => x.id === id);
	if (!c) throw new Error(`no control ${id}`);
	return c;
};

function runOf(id: string, failed: string[], expected?: string[]): ControlRun {
	const c = control(id);
	return {
		id,
		ran: GATES.filter((g) => g.subject === c.subject).map((g) => g.id),
		failed: { fingerprints: failed },
		restored: true,
		...(expected ? { expected: { fingerprints: expected } } : {}),
	};
}

const MEASURED = [
	`build-path:symbol_table|app:${APP_FILE}|count=1071`,
	`symbols:ghostty|app:${APP_FILE}|count=194`,
	`symbols:release_local|app:${APP_FILE}|count=537`,
];

describe.skipIf(process.platform !== "darwin")(
	"the measured fingerprints of a file as built",
	() => {
		test("agree with the scanner on a file with other counts than any typed constant", () => {
			const app = builtWith(APP_FILE, CODE);
			const measured = unstrippedFingerprints(app, APP_FILE);
			expect(measured).toEqual({ fingerprints: scannerLines(app, APP_FILE) });
			expect(measured.fingerprints).toHaveLength(3);
			for (const line of measured.fingerprints ?? [])
				expect(line).not.toMatch(/count=(1067|194|535|17|10)$/);
		});

		test("leave out a class the file does not hold", () => {
			const app = builtWith(DOCK_FILE, "int main(void) { return 0; }");
			const measured = unstrippedFingerprints(app, DOCK_FILE);
			expect(measured).toEqual({ fingerprints: scannerLines(app, DOCK_FILE) });
			expect(measured.fingerprints?.join("\n")).not.toMatch(/symbols:/);
		});

		test("refuse a file without a build path in its symbol table", () => {
			const app = builtWith(APP_FILE, CODE);
			const file = join(app, APP_FILE);
			must("strip", ["-S", file]);
			expect(() => unstrippedFingerprints(app, APP_FILE)).toThrow(
				/no build path/,
			);
		});

		test("refuse a file that is not a thin Mach-O file", () => {
			const app = builtWith(APP_FILE, CODE);
			writeFileSync(join(app, APP_FILE), "#!/bin/sh\n");
			expect(() => unstrippedFingerprints(app, APP_FILE)).toThrow(
				/not a thin 64-bit Mach-O file/,
			);
			const fat = builtWith(APP_FILE, CODE);
			const file = join(fat, APP_FILE);
			copyFileSync(file, `${file}.thin`);
			must("lipo", ["-create", `${file}.thin`, "-output", file]);
			expect(readFileSync(file).readUInt32BE(0)).toBe(0xcafebabe);
			expect(() => unstrippedFingerprints(fat, APP_FILE)).toThrow(
				/not a thin 64-bit Mach-O file/,
			);
		});

		test("refuse a missing file", () => {
			const app = builtWith(APP_FILE, CODE);
			expect(() =>
				unstrippedFingerprints(app, "Contents/MacOS/none"),
			).toThrow();
		});
	},
);

describe("a control whose reasons are measured", () => {
	test("the two unstripped controls measure their own file and type no count", () => {
		expect(control("unstripped-app").measured).toBe(APP_FILE);
		expect(control("unstripped-dock-tile").measured).toBe(DOCK_FILE);
		for (const c of CONTROLS.filter((x) => x.measured))
			expect(c.expect).toEqual({});
		const source = readFileSync(
			join(REPO_ROOT, "scripts/rebuild/lib/candidate-gates-controls.ts"),
			"utf8",
		);
		const block = source.slice(
			source.indexOf('id: "unstripped-app"'),
			source.indexOf('id: "debug-symbols"'),
		);
		expect(block).toContain('id: "unstripped-dock-tile"');
		expect(block).not.toMatch(/count=/);
	});

	test("the authored tables accept a measured control without typed reasons", () => {
		expect(tableFindings()).toEqual([]);
	});

	test("the authored tables refuse a measured control that also types reasons", () => {
		const typed = CONTROLS.map((c) =>
			c.id === "unstripped-app"
				? { ...c, expect: { fingerprints: MEASURED } }
				: c,
		);
		expect(tableFindings(undefined, typed)).toEqual([
			"unstripped-app: a measured control that also types its reasons",
		]);
		const unmeasured = CONTROLS.map((c) =>
			c.id === "unstripped-app" ? withoutMeasure(c) : c,
		);
		expect(tableFindings(undefined, unmeasured)).toEqual([
			"unstripped-app: a control that expects no failure",
		]);
	});

	test("holds when the scanner gave exactly the measured reasons", () => {
		expect(
			controlFindings(control("unstripped-app"), [
				runOf("unstripped-app", MEASURED, MEASURED),
			]),
		).toEqual([]);
	});

	test("fails when the scanner gave a wrong count", () => {
		const under = MEASURED.map((l) => l.replace("count=537", "count=536"));
		expect(
			controlFindings(control("unstripped-app"), [
				runOf("unstripped-app", under, MEASURED),
			]),
		).toEqual(NOT_EXACT);
	});

	test("fails when the scanner gave one more reason than measured", () => {
		const more = [
			...MEASURED,
			`symbols:zig_global_cache|app:${APP_FILE}|count=1`,
		];
		expect(
			controlFindings(control("unstripped-app"), [
				runOf("unstripped-app", more.sort(), MEASURED),
			]),
		).toEqual(NOT_EXACT);
	});

	test.each([
		["no measurement", undefined],
		[
			"a measurement of another file",
			MEASURED.map((l) => l.replace(APP_FILE, DOCK_FILE)),
		],
		[
			"a measurement of another class",
			[...MEASURED, `symbols:zig_global_cache|app:${APP_FILE}|count=1`].sort(),
		],
		["a measurement without the build path", MEASURED.slice(1)],
		[
			"a measurement with a zero count",
			[
				...MEASURED.slice(0, 2),
				`symbols:release_local|app:${APP_FILE}|count=0`,
			],
		],
		["an unsorted measurement", [...MEASURED].reverse()],
	] as const)("fails with %s in the run", (_name, expected) => {
		const lines = expected ? [...expected] : undefined;
		expect(
			controlFindings(control("unstripped-app"), [
				runOf("unstripped-app", lines ?? MEASURED, lines),
			]),
		).toEqual(NOT_EXACT);
	});

	test("fails when a typed control carries a measurement", () => {
		const c = control("name-in-text");
		const run: ControlRun = {
			id: c.id,
			ran: GATES.filter((g) => g.subject === c.subject).map((g) => g.id),
			failed: structuredClone(c.expect),
			restored: true,
		};
		expect(controlFindings(c, [run])).toEqual([]);
		expect(
			controlFindings(c, [{ ...run, expected: structuredClone(c.expect) }]),
		).toEqual(["name-in-text: the gates did not fail for exactly its reasons"]);
	});
});
