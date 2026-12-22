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
			"products/YEN.app",
		])
			mkdirSync(join(dir, d), { recursive: true });
		copyFileSync(script, join(dir, "scripts/rebuild/lib/tracked-bundle.sh"));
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
	const declared = [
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
