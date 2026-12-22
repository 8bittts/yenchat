import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// A checkout with no generated tree (yen-terminal/ghostty and
// yen-terminal/customizations/vendor) must fail each gate that reads one,
// never pass or skip it silently, and the one opt-out
// (YEN_ALLOW_MISSING_VENDOR_TREE=1) must be printed. The runs below use scratch
// copies that have no generated tree at all.

const root = process.cwd();

const made: string[] = [];

function tmp(label: string): string {
	const dir = mkdtempSync(join(tmpdir(), `yen-203-${label}-`));
	made.push(dir);
	return dir;
}

afterAll(() => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const read = (file: string): string => readFileSync(join(root, file), "utf8");
// Built from parts so this file's own fixtures are not predicate sites.
const MIRROR = `yen-terminal${"/"}ghostty`;
/** A scratch folder holding only these repository paths: no generated tree. */
function scratchCopy(paths: string[]): string {
	const dir = tmp("copy");
	for (const path of paths)
		cpSync(join(root, path), join(dir, path), { recursive: true });
	return dir;
}

function runIn(dir: string, cmd: string, args: string[], optOut: boolean) {
	const { YEN_ALLOW_MISSING_VENDOR_TREE: _opt, ...env } = process.env;
	if (optOut) env.YEN_ALLOW_MISSING_VENDOR_TREE = "1";
	const r = spawnSync(cmd, args, {
		cwd: dir,
		env,
		encoding: "utf8",
		timeout: 60_000,
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const ZMX_TESTS: [string, string[], string | null][] = [
	[
		"tests/164-zmx-snapshot-unwrap.test.ts",
		["tests/fixtures/zmx-snapshot-wrap.py"],
		null,
	],
	[
		"tests/165-cli-sessions.test.ts",
		["yen-cli"],
		"the vendored zmx is present",
	],
	[
		"tests/173-cli-sessions-directory-mode.test.ts",
		["yen-cli"],
		"the vendored zmx is present",
	],
	[
		"tests/179-cli-sessions-inherited-zmx-session.test.ts",
		["yen-cli"],
		"the vendored zmx is present",
	],
	[
		"tests/181-zmx-daemon-shutdown.test.ts",
		["scripts/manual/36-zmx-shutdown-probe.py"],
		null,
	],
];

describe("scratch copies with no generated tree", () => {
	test("the opt-out helper fails without the variable and prints when it is set", () => {
		const absent = join(tmp("absent"), "zmx");
		const saved = process.env.YEN_ALLOW_MISSING_VENDOR_TREE;
		delete process.env.YEN_ALLOW_MISSING_VENDOR_TREE;
		try {
			expect(() =>
				requireGeneratedPath(absent, "the check", "restore it"),
			).toThrow(
				/is absent, so the check cannot run: restore it, or set YEN_ALLOW_MISSING_VENDOR_TREE=1/,
			);
			process.env.YEN_ALLOW_MISSING_VENDOR_TREE = "1";
			const warn = spyOn(console, "warn").mockImplementation(() => undefined);
			try {
				expect(requireGeneratedPath(absent, "the check", "restore it")).toBe(
					false,
				);
				expect(String(warn.mock.calls[0]?.[0])).toContain(
					"SKIP|generated-tree|the check|",
				);
			} finally {
				warn.mockRestore();
			}
		} finally {
			if (saved === undefined) delete process.env.YEN_ALLOW_MISSING_VENDOR_TREE;
			else process.env.YEN_ALLOW_MISSING_VENDOR_TREE = saved;
		}
	});

	for (const [file, extra, filter] of ZMX_TESTS) {
		test(`${file} fails without the opt-out and prints it with the opt-out`, () => {
			const dir = scratchCopy([
				file,
				"scripts/rebuild/lib/generated-tree.ts",
				...extra,
			]);
			const args = ["test", `./${file}`, ...(filter ? ["-t", filter] : [])];
			const closed = runIn(dir, process.execPath, args, false);
			expect(closed.status).not.toBe(0);
			expect(closed.out).toContain("is absent, so");
			const open = runIn(dir, process.execPath, args, true);
			expect(open.status, open.out).toBe(0);
			expect(open.out).toContain("SKIP|generated-tree|");
		}, 60_000);
	}

	test("02-sync-versions writes tracked files only and needs no generated tree", () => {
		const dir = scratchCopy([
			"scripts/02-sync-versions.sh",
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/version-utils.sh",
			"scripts/lib/python-utils.sh",
			"scripts/lib/json-utils.py",
			"scripts/lib/units/02-sync-versions.units",
			"public/stable/version.json",
			"package.json",
			"rebuild/tracked/project-model.json",
			"yen-app/YEN.xcodeproj/project.pbxproj",
		]);
		const run = runIn(dir, "bash", ["scripts/02-sync-versions.sh"], false);
		expect(run.status, run.out).toBe(0);
		expect(run.out).not.toContain("SKIP|generated-tree|");
	}, 60_000);

	test("04-verify-branding fails on each path the manifest requires", () => {
		const manifest = "scripts/lib/ghostty-paths.sh";
		const dir = scratchCopy([
			"scripts/04-verify-branding.sh",
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/upstream.sh",
			manifest,
			"scripts/lib/sparkle-runtime-floor.sh",
			"scripts/lib/sparkle-update-keys.sh",
			"scripts/lib/units/04-verify-branding.units",
		]);
		const required = [...read(manifest).matchAll(/^\s*"[fd]\|([^"]+)"$/gm)].map(
			(m) => m[1] as string,
		);
		expect(required.length).toBeGreaterThan(20);
		mkdirSync(join(dir, MIRROR), { recursive: true });
		const run = runIn(dir, "bash", ["scripts/04-verify-branding.sh"], false);
		expect(run.status).not.toBe(0);
		const reported = [
			...run.out.matchAll(/upstream path missing \(moved or removed\): (.+)/g),
		].map((m) => m[1] as string);
		expect(reported.sort()).toEqual(required.sort());
	}, 60_000);

	test("05-detect-failures fails on a built app without App Intents metadata", () => {
		const message = "App Intents metadata bundle missing";
		const dir = scratchCopy(["scripts", "public/stable/version.json"]);
		const work = join(dir, "work");
		const resources = join(
			work,
			"dd/Build/Products/ReleaseLocal/YEN.app/Contents/Resources",
		);
		mkdirSync(resources, { recursive: true });
		const gate = () =>
			runIn(
				dir,
				"env",
				[`YEN_HOST_WORK=${work}`, "bash", "scripts/05-detect-failures.sh"],
				false,
			);
		const absent = gate();
		expect(absent.status).not.toBe(0);
		expect(absent.out).toContain(message);
		// The stub app fails other checks too, so the control is the message.
		mkdirSync(join(resources, "Metadata.appintents"));
		const present = gate();
		expect(present.out).toContain("RECEIPT gate=05-detect-failures");
		expect(present.out).not.toContain(message);
	}, 120_000);
});
