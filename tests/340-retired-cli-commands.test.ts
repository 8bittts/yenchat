import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

// YEN 2.000 ships without the IDE command family and the agents board
// (_docs/todos.md, IDE removal). `yen ide` and `yen agents` stay retired names:
// with any arguments each prints one line on standard error, nothing on
// standard output, exits 127, and starts no other process. A 1.313 shell that
// a persistent session keeps alive still runs `yen ide detect` on `cd`, so the
// stub must end before anything else runs. The text follows the retired
// companion commands (chat, mail, calendar) in the shell integration.

const ROOT = join(import.meta.dir, "..");
const YEN = join(ROOT, "yen-cli/bin/yen");
const retired = (name: string) =>
	`${name}: retired YEN command; use the dedicated app or current workflow instead\n`;

// A process that tries to start another one gets EPERM from fork(2), and bash
// prints the error, so a stub that starts nothing is the only clean run.
const NO_FORK = "(version 1)(allow default)(deny process-fork)";
const noFork = (args: string[]) =>
	spawnSync("/usr/bin/sandbox-exec", ["-p", NO_FORK, YEN, ...args], {
		cwd: ROOT,
		encoding: "utf8",
		env: { HOME: "/Users/dev", NODE_ENV: "test", PATH: "/usr/bin:/bin" },
		timeout: 30_000,
	});

const CALLS: [string, string[]][] = [
	["ide", []],
	["ide", ["detect", "--cached", "--format", "env"]],
	["ide", ["env", "load", "/Users/dev/project"]],
	["ide", ["history", "add", "ls -la"]],
	["ide", ["explain", "--last"]],
	["ide", ["--help"]],
	["agents", []],
	["agents", ["list", "--format", "json"]],
	["agents", ["timeline", "--tail", "5"]],
];

describe("yen ide and yen agents are retired", () => {
	for (const [name, args] of CALLS) {
		test(`yen ${[name, ...args].join(" ")} prints the retirement line and exits 127 without starting a process`, () => {
			const r = noFork([name, ...args]);
			expect(r.error).toBeUndefined();
			expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
				status: 127,
				stdout: "",
				stderr: retired(name),
			});
		});
	}

	test("the same sandbox stops a command that starts a process", () => {
		const r = noFork(["version"]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("fork: Operation not permitted");
	});
});

describe("the bundled CLI", () => {
	let app: CliBundle | undefined;
	afterEach(() => app?.remove());

	test("retires both commands in the app's folder shape", () => {
		app = new CliBundle();
		for (const name of ["ide", "agents"]) {
			const r = app.run([name, "status"]);
			expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
				status: 127,
				stdout: "",
				stderr: retired(name),
			});
		}
	});

	test("holds no IDE library, command or fixture", () => {
		app = new CliBundle();
		const resources = app.resources;
		expect(existsSync(join(resources, "lib/ide"))).toBe(false);
		expect(existsSync(join(resources, "commands/core/ide"))).toBe(false);
		expect(existsSync(join(resources, "commands/core/agents"))).toBe(false);
		expect(existsSync(join(resources, "fixtures"))).toBe(false);
		expect(readdirSync(join(resources, "commands/core")).sort()).toEqual([
			"config",
			"help",
			"pane",
			"reload",
			"sessions",
			"update",
			"usage",
			"web",
		]);
	});
});

describe("help and suggestions", () => {
	const run = (args: string[]) =>
		spawnSync(YEN, args, {
			cwd: ROOT,
			encoding: "utf8",
			env: { HOME: "/Users/dev", NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			timeout: 30_000,
		});
	/** The command names a help listing offers, one per indented line. */
	const listed = (text: string) =>
		plain(text)
			.split("\n")
			.map((line) => /^\s+([a-z][a-z-]*)\b/.exec(line)?.[1])
			.filter((name): name is string => name !== undefined);

	for (const args of [[], ["help"], ["commands"]]) {
		test(`yen ${args.join(" ") || "(no arguments)"} lists neither command`, () => {
			const r = run(args);
			expect(r.status).toBe(0);
			const names = listed(r.stdout);
			expect(names).toContain("web");
			expect(names).toContain("sessions");
			expect(names).not.toContain("ide");
			expect(names).not.toContain("agents");
		});
	}

	test("the help command lists neither command", () => {
		const r = spawnSync(join(ROOT, "yen-cli/commands/core/help"), [], {
			cwd: ROOT,
			encoding: "utf8",
			env: {
				HOME: "/Users/dev",
				NODE_ENV: "test",
				PATH: "/usr/bin:/bin",
				YEN_LIB: join(ROOT, "yen-cli/lib"),
			},
			timeout: 30_000,
		});
		expect(r.status).toBe(0);
		const names = listed(r.stdout);
		expect(names).toContain("web");
		expect(names).not.toContain("ide");
		expect(names).not.toContain("agents");
	});

	test("a mistyped command is never answered with a retired one", () => {
		for (const typo of ["id", "ide", "idee", "agent", "agen", "agents"]) {
			const r = run(["suggest", typo]);
			expect(r.status).toBe(0);
			expect(["ide", "agents"]).not.toContain(r.stdout.trim());
		}
		expect(run(["suggest", "sess"]).stdout.trim()).toBe("sessions");
	});
});
