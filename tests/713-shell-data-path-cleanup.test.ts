import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideShare } from "../scripts/rebuild/lib/app-share";
import share from "../yen-app/share.json";

// YEN puts its loader folder in XDG_DATA_DIRS so that Elvish and Nushell find the
// loader, and the loader takes it out again. The library's loaders delete the text
// "<folder>:" wherever it occurs first, which misses the folder in last place and
// cuts the end off another entry that ends with the same path.

function payload(edit: string, side: "old" | "new") {
	const paths = Object.keys(share.sources).filter((path) =>
		path.endsWith(`/${edit}.${side}`),
	);
	if (paths.length !== 1 || !paths[0])
		throw new Error(`Expected one source for ${edit}.${side}`);
	return readFileSync(join(import.meta.dir, "..", paths[0]), "utf8");
}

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
		file: "elvish/lib/yen-integration.elv",
		shell: "elvish",
		// The loader installs editor hooks that only exist in an interactive Elvish.
		command: "/usr/bin/script",
		args: ["-q", "/dev/null", "elvish", "-sock", "./socket", "-rc"],
		check: `print $E:XDG_DATA_DIRS"|"(to-string (has-env YEN_SHELL_INTEGRATION_XDG_DIR)) > result
exit 0`,
		gone: "|$false",
	},
	{
		edit: "nushell-data-path",
		file: "nushell/vendor/autoload/yen.nu",
		shell: "nu",
		command: "nu",
		args: ["--no-config-file"],
		check: `$"($env.XDG_DATA_DIRS)|('YEN_SHELL_INTEGRATION_XDG_DIR' in $env)" | save --raw result`,
		gone: "|false",
	},
];

function execute(
	loader: string,
	shell: (typeof SHELLS)[number],
	before: string,
) {
	const dir = mkdtempSync(join(tmpdir(), "yen-data-path-"));
	try {
		const file = join(dir, "cleanup");
		writeFileSync(file, `${loader}\n${shell.check}\n`);
		const run = spawnSync(shell.command, [...shell.args, file], {
			cwd: dir,
			encoding: "utf8",
			timeout: 5000,
			env: {
				NODE_ENV: "test",
				HOME: dir,
				PATH: process.env.PATH,
				TERM: "xterm",
				TERMINFO: "",
				XDG_DATA_DIRS: before,
				YEN_SHELL_FEATURES: "",
				YEN_SHELL_INTEGRATION_XDG_DIR: DIR,
			},
		});
		expect(run.status, run.stderr + run.stdout).toBe(0);
		return readFileSync(join(dir, "result"), "utf8");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("the loader folder leaves XDG_DATA_DIRS as one whole entry", () => {
	let root: string;
	beforeAll(async () => {
		root = join(await provideShare(), "yen/shell-integration");
	}, 120_000);
	for (const spec of SHELLS) {
		const { edit, file, shell, gone } = spec;
		const loader = () => readFileSync(join(root, file), "utf8");
		test(`the ${shell} loader of the app holds the edit`, () => {
			const source = loader();
			expect(source).toContain(payload(edit, "new"));
			expect(source).not.toContain(payload(edit, "old"));
			expect(payload(edit, "new")).not.toMatch(/replace/);
		});

		test.skipIf(!Bun.which(shell))(`${shell} keeps the other entries`, () => {
			const source = loader();
			for (const [before, after] of CASES)
				expect(execute(source, spec, before), before).toBe(after + gone);
		});
	}
});
