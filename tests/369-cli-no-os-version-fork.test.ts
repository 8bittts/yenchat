import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";

// YEN 2.000 runs only on a supported macOS, so the CLI no longer asks the
// system for its version on every call (the 2.000 trim list). No `yen` command
// starts sw_vers, and what sw_vers would report does not change the result.
// The same holds for the bundled launchers behind `y`, `browse`, Quick Look
// and the file browser's edit key, and for the shell integrations. Only the
// build and release scripts read the minimum from macos-version.sh.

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

const CHECK = /\bsw_vers\b|\brequire_yen_macos\b|macos-version\.sh/;

function filesUnder(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? filesUnder(path) : [path];
	});
}

describe("the bundled launchers and shell integrations", () => {
	test("name no sw_vers and no macOS check", () => {
		const custom = join(root, "yen-terminal/customizations");
		const files = [
			...["browse", "yen-quicklook", "yen-yazi-edit"].map((name) =>
				join(custom, "bin", name),
			),
			...filesUnder(join(custom, "shell-integration")),
		];
		const callers = files
			.filter((f) => CHECK.test(readFileSync(f, "utf8")))
			.map((f) => relative(root, f));
		expect(callers).toEqual([]);
	});
});

describe("the bundled launchers", () => {
	test("assign no variable that nothing reads", () => {
		const custom = join(root, "yen-terminal/customizations/bin");
		const unread = ["browse", "yen-quicklook", "yen-yazi-edit"].flatMap(
			(name) => {
				const text = readFileSync(join(custom, name), "utf8");
				const assigned = new Set(
					[...text.matchAll(/^\s*(?:local\s+)?([A-Za-z_]\w*)=/gm)].map(
						(m) => m[1] as string,
					),
				);
				return [...assigned]
					.filter(
						(v) =>
							!new RegExp(`\\$\\{?${v}\\b|^\\s*export\\s+${v}\\b`, "m").test(
								text,
							),
					)
					.map((v) => `${name}: ${v}`);
			},
		);
		expect(unread).toEqual([]);
	});
});

describe("the CLI source", () => {
	test("names no sw_vers and no macOS check", () => {
		const cli = join(root, "yen-cli");
		const files = ["bin", "commands", "lib"].flatMap((dir) =>
			filesUnder(join(cli, dir)),
		);
		const callers = files
			.filter((f) => !f.endsWith("lib/macos-version.sh"))
			.filter((f) => CHECK.test(readFileSync(f, "utf8")))
			.map((f) => relative(root, f));
		expect(callers).toEqual([]);
	});
});
