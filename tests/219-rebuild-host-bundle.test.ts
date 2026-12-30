// The host's bundle phase script (`_docs/16-rebuild.md` → Tracked host →
// Bundle) fails on each mistake it exists to catch: an undeclared entry, an
// input outside the view, a nested entry, or a PATH without the system tools.
// Offline: a stand-in driver runs, and no bundle is read.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "yen-219-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("bundle phase script", () => {
	const script = join(root, "scripts/rebuild/lib/tracked-bundle.sh");

	/** A stand-in repository whose driver records what it saw. */
	function repo(name: string): string {
		const dir = join(scratch, name);
		for (const d of [
			"yen-app",
			"scripts/rebuild/lib",
			"yen-terminal/customizations",
			"data",
			"products/YEN.app/Contents/Resources/bin",
		])
			mkdirSync(join(dir, d), { recursive: true });
		copyFileSync(script, join(dir, "scripts/rebuild/lib/tracked-bundle.sh"));
		writeFileSync(join(dir, "yen-zstd"), "fixture", { mode: 0o755 });
		writeFileSync(join(dir, "data/a.txt"), "a\n");
		writeFileSync(
			join(dir, "yen-terminal/customizations/bundle-yen-resources.sh"),
			'set -e\nprintf "%s|%s|%s\\n" "${SRCROOT:-cleared}" "$(cat "$(dirname "$0")/../../data/a.txt")" "$PATH" > "$1/driver-ran"\n',
		);
		return dir;
	}

	function run(
		dir: string,
		args: string[],
		inputs: string[],
		path = "/usr/bin:/bin",
	) {
		const env: NodeJS.ProcessEnv = {
			NODE_ENV: "test",
			YEN_HISTORY_DECODER: join(dir, "yen-zstd"),
			PATH: path,
			SRCROOT: join(dir, "yen-app"),
			DERIVED_FILE_DIR: join(dir, "derived"),
			TARGET_BUILD_DIR: join(dir, "products"),
			WRAPPER_NAME: "YEN.app",
			DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer",
			SCRIPT_INPUT_FILE_COUNT: String(inputs.length),
		};
		inputs.forEach((p, i) => {
			env[`SCRIPT_INPUT_FILE_${i}`] = p.startsWith("$T/")
				? join(dir, "products", p.slice(3))
				: join(dir, p);
		});
		return spawnSync(
			"/bin/bash",
			[join(dir, "scripts/rebuild/lib/tracked-bundle.sh"), ...args],
			{
				encoding: "utf8",
				env,
			},
		);
	}
	test("the host declares the external decoder and the embedded Sparkle to the bundle phase", () => {
		const result = spawnSync(
			"/usr/bin/plutil",
			[
				"-convert",
				"json",
				"-o",
				"-",
				join(root, "yen-app/YEN.xcodeproj/project.pbxproj"),
			],
			{ encoding: "utf8" },
		);
		expect(result.status, result.stderr).toBe(0);
		const objects: Record<
			string,
			{ name?: string; inputPaths?: string[]; alwaysOutOfDate?: string }
		> = JSON.parse(result.stdout).objects;
		const bundle = Object.values(objects).find(
			(o) => o.name === "Bundle YEN resources",
		);
		expect(bundle?.inputPaths).toContain("$(YEN_HISTORY_DECODER)");
		// Xcode copies the framework and signs the copy. The driver changes and
		// signs it again, so the phase runs in every build and waits for both.
		expect(bundle?.alwaysOutOfDate).toBe("1");
		expect(bundle?.inputPaths).toContain(
			"$(TARGET_BUILD_DIR)/$(FRAMEWORKS_FOLDER_PATH)/Sparkle.framework/Versions/B/_CodeSignature",
		);
	});
	const declared = [
		"yen-zstd",
		"scripts/rebuild/lib/tracked-bundle.sh",
		"yen-terminal/customizations",
		"data/a.txt",
		"$T/YEN.app/Contents/Info.plist",
	];
	const view = [
		"yen-terminal/customizations=yen-terminal/customizations",
		"data/a.txt=data/a.txt",
	];

	test("the driver runs through the view with a cleared environment and leaves a receipt", () => {
		const dir = repo("ok");
		const xcode = "/Applications/Xcode.app/Contents/Developer/usr/bin";
		const r = run(dir, view, declared, `${xcode}:/usr/bin:/bin`);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"RAN|tracked-bundle|view=3 inputs=3 app=YEN.app",
		);
		expect(readFileSync(join(dir, "products/YEN.app/driver-ran"), "utf8")).toBe(
			"cleared|a|/usr/bin:/bin\n",
		);
		expect(existsSync(join(dir, "derived/tracked-bundle.receipt"))).toBe(true);
	});

	test("a decoder outside the declared inputs cannot produce a receipt", () => {
		const dir = repo("undeclared-decoder");
		const result = run(
			dir,
			view,
			declared.filter((p) => p !== "yen-zstd"),
		);
		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain("history decoder");
		expect(existsSync(join(dir, "derived/tracked-bundle.receipt"))).toBe(false);
	});

	test("the decoder must be present, executable and nonempty before a receipt", () => {
		const dir = repo("decoder");
		const helper = join(dir, "yen-zstd");
		expect(run(dir, view, declared).status).toBe(0);
		expect(
			readFileSync(
				join(dir, "products/YEN.app/Contents/Resources/bin/yen-zstd"),
				"utf8",
			),
		).toBe("fixture");
		for (const [data, mode] of [
			["", 0o755],
			["fixture", 0o644],
			[null, 0],
		] as const) {
			rmSync(helper);
			if (data !== null) writeFileSync(helper, data, { mode });
			const result = run(dir, view, declared);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain("history decoder");
			expect(existsSync(join(dir, "derived/tracked-bundle.receipt"))).toBe(
				false,
			);
		}
	});

	test("an undeclared entry, an unviewed input, a nested entry or a PATH without /usr/bin fails", () => {
		let n = 0;
		const fails = (
			args: string[],
			inputs: string[],
			text: string,
			path?: string,
		) => {
			n += 1;
			const r = run(repo(`fail-${n}`), args, inputs, path);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(text);
		};
		fails(
			view,
			declared.filter((p) => p !== "data/a.txt"),
			"view entry data/a.txt is not a declared input",
		);
		fails(
			view.slice(0, 1),
			declared,
			"declared input data/a.txt is not in the view",
		);
		fails(
			[...view, "yen-terminal/customizations/x=data/a.txt"],
			declared,
			"view entry yen-terminal/customizations/x lies under another entry's link",
		);
		fails(view, declared, "the phase PATH holds no /usr/bin", "/bin");
		fails(["../x=data/a.txt"], declared, "view entry leaves the repository");
	});
});
