import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

// YEN 2.000 removes the bundled tools and their `yen` subcommands, the native
// browser's `yen web` and the `yen update` version probe (the 2.000 trim
// list). 2.000 is a reset: a removed subcommand is an unknown command, with no
// retirement stub. It exits 1, names itself and points to help, and no
// program of that name runs, even when one is on PATH.

const ROOT = join(import.meta.dir, "..");
const YEN = join(ROOT, "yen-cli/bin/yen");

/** Each removed family, the names that routed to it, and a typical call. */
const FAMILIES: Record<string, { names: string[]; args: string[] }> = {
	tools: {
		names: [
			"bios",
			"btop",
			"monitor",
			"resources",
			"fastfetch",
			"fetch",
			"fast",
			"yengit",
			"lazygit",
			"gitlazy",
			"gityen",
		],
		args: ["--version"],
	},
	browser: {
		names: ["web"],
		args: ["open", "--split", "http://localhost:3000"],
	},
	updates: {
		names: ["update"],
		args: ["--check"],
	},
};
const ALL = Object.values(FAMILIES).flatMap((f) => f.names);

let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
});
afterEach(() => app.remove());

for (const [family, { names, args }] of Object.entries(FAMILIES))
	describe(`the removed ${family} subcommands`, () => {
		test("are unknown commands that run nothing, even with the tool on PATH", () => {
			for (const name of names) app.onPath(name);
			for (const name of names)
				for (const given of [[], args]) {
					const r = app.run([name, ...given]);
					expect({
						call: [name, ...given].join(" "),
						status: r.status,
						stdout: plain(r.stdout),
						stderr: r.stderr,
					}).toEqual({
						call: [name, ...given].join(" "),
						status: 1,
						stdout: `\nUnknown command: ${name}\n\nRun yen help to see available commands.\n\n`,
						stderr: "",
					});
				}
			expect(app.calls()).toEqual([]);
		}, 60_000);

		test("have no command file in the bundle", () => {
			const present = names.filter((name) =>
				existsSync(join(app.resources, "commands/core", name)),
			);
			expect(present).toEqual([]);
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
	const words = (text: string) => new Set(plain(text).split(/[^a-z]+/));

	for (const args of [[], ["help"], ["commands"]])
		test(`yen ${args.join(" ") || "(no arguments)"} names no removed command`, () => {
			const r = run(args);
			expect(r.status).toBe(0);
			const said = words(r.stdout);
			expect(said.has("sessions")).toBe(true);
			expect(ALL.filter((name) => said.has(name))).toEqual([]);
		});

	test("the help command names no removed command", () => {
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
		const said = words(r.stdout);
		expect(said.has("sessions")).toBe(true);
		expect(ALL.filter((name) => said.has(name))).toEqual([]);
	});

	test("help for a removed command calls it unknown", () => {
		for (const name of ALL) {
			const r = app.run(["help", name]);
			expect([name, r.status, plain(r.stdout)]).toEqual([
				name,
				0,
				`Unknown command: ${name}\nRun: yen help\n`,
			]);
		}
	}, 60_000);

	test("a mistyped command is never answered with a removed one", () => {
		const offered = ALL.flatMap((name) =>
			[name.slice(0, 3), name.slice(1), name].map(
				(typo) => run(["suggest", typo]).stdout.trim() || "-",
			),
		).filter((answer) => ALL.includes(answer));
		expect(offered).toEqual([]);
		expect(run(["suggest", "sess"]).stdout.trim()).toBe("sessions");
	}, 60_000);
});
