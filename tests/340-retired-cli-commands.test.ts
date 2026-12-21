import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

// YEN 2.000 ships without the IDE command family and the agents board
// (_docs/todos.md, IDE removal). 2.000 is a reset: `yen ide` and `yen agents`
// are unknown commands with no retirement stub. With any arguments each exits
// 1, names itself and points to help on standard output, and runs no program
// of that name. A 1.313 shell that a persistent session keeps alive still runs
// `yen ide detect` on `cd`; tests/370 proves that it evaluates none of that
// output.

const ROOT = join(import.meta.dir, "..");
const YEN = join(ROOT, "yen-cli/bin/yen");
const unknown = (name: string) =>
	`\nUnknown command: ${name}\n\nRun yen help to see available commands.\n\n`;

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

describe("the bundled CLI", () => {
	let app: CliBundle | undefined;
	afterEach(() => app?.remove());

	test("treats yen ide and yen agents as unknown commands that run nothing", () => {
		app = new CliBundle();
		app.onPath("ide");
		app.onPath("agents");
		for (const [name, args] of CALLS) {
			const r = app.run([name, ...args]);
			expect({
				call: [name, ...args].join(" "),
				status: r.status,
				stdout: plain(r.stdout),
				stderr: r.stderr,
			}).toEqual({
				call: [name, ...args].join(" "),
				status: 1,
				stdout: unknown(name),
				stderr: "",
			});
		}
		expect(app.calls()).toEqual([]);
	}, 60_000);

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
			"usage",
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
			expect(names).toContain("pane");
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
		expect(names).toContain("pane");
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
