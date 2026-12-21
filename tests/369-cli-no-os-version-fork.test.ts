import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";

// YEN 2.000 runs only on a supported macOS, so the CLI no longer asks the
// system for its version on every call (the 2.000 trim list). No `yen` command
// starts sw_vers, and what sw_vers would report does not change the result.
// Only the build and release scripts read the minimum from macos-version.sh.

const root = join(import.meta.dir, "..");

let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
	app.onPath("sw_vers", "echo 26.0");
});
afterEach(() => app.remove());

const COMMANDS = [
	["version"],
	["--version"],
	["help"],
	["help", "sessions"],
	["init", "zsh"],
	["init", "bash"],
	["init", "fish"],
	["no-such-command"],
];

describe("a yen command", () => {
	for (const args of COMMANDS)
		test(`yen ${args.join(" ")} starts no sw_vers and keeps its result`, () => {
			const r = app.run(args);
			expect(r.stderr).not.toContain("requires macOS");
			expect(r.status).toBe(args[0] === "no-such-command" ? 1 : 0);
			expect(app.calls().filter((c) => c[0] === "sw_vers")).toEqual([]);
		});
});

describe("the CLI source", () => {
	test("names no sw_vers and no macOS check", () => {
		const cli = join(root, "yen-cli");
		const files: string[] = [];
		const walk = (dir: string) => {
			for (const name of readdirSync(dir)) {
				const path = join(dir, name);
				if (statSync(path).isDirectory()) walk(path);
				else files.push(path);
			}
		};
		for (const dir of ["bin", "commands", "lib"]) walk(join(cli, dir));
		const callers = files
			.filter((f) => !f.endsWith("lib/macos-version.sh"))
			.filter((f) =>
				/\bsw_vers\b|\brequire_yen_macos\b|macos-version\.sh/.test(
					readFileSync(f, "utf8"),
				),
			)
			.map((f) => relative(root, f));
		expect(callers).toEqual([]);
	});
});
