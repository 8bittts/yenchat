import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";
import { scratch, underScript } from "./fixtures/scripted-pane";

// The CLI runs from the bundle it is in and from no other: a link to it on
// PATH, a relative PATH entry with an exported CDPATH, or a YEN_LIB that
// another YEN left in the environment never loads another copy's scripts, and
// `yen init` and `yen config reset` name and reload that same bundle.

setDefaultTimeout(60_000);

const VERSION = "9.876";
let app: CliBundle;
beforeEach(() => {
	app = new CliBundle(undefined, "YEN Copy.app");
	writeFileSync(
		join(app.resources, "yen/version.json"),
		`{\n  "version": "${VERSION}"\n}\n`,
	);
});
afterEach(() => app.remove());

/** Runs `file` as a user's shell would, with this environment added. */
const run = (
	file: string,
	args: string[],
	over: { cwd?: string; env?: Record<string, string> } = {},
) =>
	spawnSync(file, args, {
		cwd: over.cwd ?? app.home,
		encoding: "utf8",
		env: {
			HOME: app.home,
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			...over.env,
		},
		timeout: 30_000,
	});
const own = { status: 0, first: `yen ${VERSION}`, stderr: "" };
const seen = (r: ReturnType<typeof run>) => ({
	status: r.status,
	first: r.stdout.split("\n")[0],
	stderr: r.stderr,
});

describe("the CLI finds its own bundle", () => {
	test("through an absolute link, and through a chain of relative links", () => {
		const bin = join(app.root, "prefix/bin");
		mkdirSync(bin, { recursive: true });
		// A package manager's prefix has a `lib` folder beside its `bin`.
		mkdirSync(join(app.root, "prefix/lib"));
		symlinkSync(join(app.resources, "bin/yen"), join(bin, "yen"));
		symlinkSync("../YEN Copy.app/Contents/Resources", join(app.root, "home/r"));
		symlinkSync("../../home/r/bin/yen", join(bin, "yen2"));
		symlinkSync("yen2", join(bin, "yen3"));
		for (const name of ["yen", "yen2", "yen3"])
			expect([name, seen(run(join(bin, name), ["version"]))]).toEqual([
				name,
				own,
			]);
	});

	test("from a relative PATH entry while CDPATH is exported", () => {
		const r = run("/bin/bash", ["-c", "yen version"], {
			cwd: app.resources,
			env: { CDPATH: app.resources, PATH: "bin:/usr/bin:/bin" },
		});
		expect(seen(r)).toEqual(own);
	});

	test("while another YEN's folders are in the environment", () => {
		const r = run(join(app.resources, "bin/yen"), ["version"], {
			env: {
				YEN_CMD_DIR: "/Users/dev/old/commands",
				YEN_LIB: "/Users/dev/old/lib",
				YEN_RESOURCES: "/Users/dev/old",
			},
		});
		expect(seen(r)).toEqual(own);
	});
});

describe("yen init", () => {
	/** The folders that `line`, run by bash, hands to `fish_add_path`. */
	const words = (line: string) =>
		run("/bin/bash", [
			"-c",
			`fish_add_path() { printf '%s\\n' "$#" "$@"; }; ${line}`,
		]).stdout;

	test("names the bundle it runs from, as one word, in each shell", () => {
		const bin = join(app.resources, "bin");
		const yen = join(bin, "yen");
		for (const shell of ["zsh", "bash"]) {
			const out = run(yen, ["init", shell]).stdout;
			const line = out.split("\n").find((l) => l.startsWith("export PATH="));
			expect([shell, line]).toEqual([shell, `export PATH="${bin}:$PATH"`]);
		}
		const fish = run(yen, ["init", "fish"]).stdout.split("\n");
		const add = fish.find((l) => l.startsWith("fish_add_path ")) ?? "";
		expect(words(add)).toBe(`1\n${bin}\n`);
	});

	test("prints a folder name with shell characters as text", () => {
		const odd = new CliBundle(undefined, 'Y "$(id)" `id` \\ $HOME.app');
		try {
			const bin = join(odd.resources, "bin");
			for (const shell of ["zsh", "bash"]) {
				const out = run(join(bin, "yen"), ["init", shell]).stdout;
				const line = out.split("\n").find((l) => l.startsWith("export PATH="));
				const r = run("/bin/bash", ["-c", `PATH=/end; ${line}; echo "$PATH"`]);
				expect([shell, r.stdout]).toEqual([shell, `${bin}:/end\n`]);
			}
		} finally {
			odd.remove();
		}
	});
});

// The printed yen() function hid the CLI from the handler, so it never suggested.
test("a mistyped command in a zsh that evaluates yen init gets the suggestion", () => {
	const { dir, env } = scratch("yen-init-suggest-");
	try {
		const bin = join(app.resources, "bin");
		const init = run(join(bin, "yen"), ["init", "zsh"]).stdout;
		writeFileSync(join(dir, "z/.zshrc"), init);
		const pane = underScript(dir, env, "/bin/zsh -d -i", [
			"sessio",
			"nosuchname",
			"exit 0",
		]);
		expect(pane.status).toBe(0);
		expect(pane.tty).toContain("Did you mean: yen sessions");
		expect(pane.tty).toContain("zsh: command not found: nosuchname");
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
});

test("yen config reset reloads through its own bundle, not the yen on PATH", () => {
	const dir = join(app.home, "Library/Application Support/com.yenchat.yen");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "config.yen"), "font-size = 13\n");
	app.onPath("yen");
	app.stub(join(app.resources, "commands/core/reload"), "own reload");
	const r = app.run(["config", "reset"], { input: "y" });
	expect(r.status).toBe(0);
	expect(plain(r.stdout)).toContain("Configuration reloaded");
	expect(app.calls()).toEqual([["own reload"]]);
});
