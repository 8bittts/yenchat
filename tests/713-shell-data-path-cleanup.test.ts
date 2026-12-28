import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { payload, readPlan } from "./fixtures/engine-prep-tree";

// YEN puts its loader folder in XDG_DATA_DIRS so that Elvish and Nushell find the
// loader, and the loader takes it out again. The engine's loaders delete the text
// "<folder>:" wherever it occurs first, which misses the folder in last place and
// cuts the end off another entry that ends with the same path.

const DIR = "/App/yen/shell-integration";
const CASES = [
	[`${DIR}:/one:/two`, "/one:/two"],
	[`/one:/two:${DIR}`, "/one:/two"],
	[`/data${DIR}:/one:${DIR}`, `/data${DIR}:/one`],
	[`/one:${DIR}:/data${DIR}`, `/one:/data${DIR}`],
	["/two:/one", "/two:/one"],
] as const;
const SHELLS = [
	{
		edit: "elvish-data-path",
		target: "src/shell-integration/elvish/lib/ghostty-integration.elv",
		shell: "elvish",
		args: ["-norc"],
		script: (code: string) =>
			`use str\n${code}\nprint $E:XDG_DATA_DIRS"|"(to-string (has-env YEN_SHELL_INTEGRATION_XDG_DIR))`,
		gone: "|$false",
	},
	{
		edit: "nushell-data-path",
		target: "src/shell-integration/nushell/vendor/autoload/ghostty.nu",
		shell: "nu",
		args: ["--no-config-file"],
		script: (code: string) =>
			`${code}\nprint -n $"($env.XDG_DATA_DIRS)|('YEN_SHELL_INTEGRATION_XDG_DIR' in $env)"`,
		gone: "|false",
	},
];

describe("the loader folder leaves XDG_DATA_DIRS as one whole entry", () => {
	for (const { edit, target, shell, args, script, gone } of SHELLS) {
		test(`the plan patches the ${shell} loader`, () => {
			expect(readPlan()[edit]).toMatchObject({ target, edits: { [edit]: 1 } });
			expect(payload(edit, "old")).toContain(`YEN_SHELL_INTEGRATION_XDG_DIR`);
			expect(payload(edit, "new")).not.toMatch(/replace/);
		});

		// Needs the shell itself, so it runs only where that shell is installed.
		test.skipIf(!Bun.which(shell))(`${shell} keeps the other entries`, () => {
			const dir = mkdtempSync(join(tmpdir(), "yen-data-path-"));
			try {
				const file = join(dir, "cleanup");
				writeFileSync(file, script(payload(edit, "new")));
				for (const [before, after] of CASES) {
					const run = spawnSync(shell, [...args, file], {
						encoding: "utf8",
						env: {
							NODE_ENV: "test",
							HOME: dir,
							PATH: process.env.PATH,
							XDG_DATA_DIRS: before,
							YEN_SHELL_INTEGRATION_XDG_DIR: DIR,
						},
					});
					expect(run.stdout, run.stderr).toBe(after + gone);
				}
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});
	}
});
