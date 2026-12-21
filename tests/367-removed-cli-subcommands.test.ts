import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

// YEN 2.000 removes the bundled tools and their `yen` subcommands, the native
// browser's `yen web`, the `yen update` version probe and the `files` and
// `fm` names of `yen browse` (the 2.000 trim list). 2.000 is a reset: a
// removed subcommand is an unknown command, with no retirement stub. It exits
// 1, names itself and points to help, and no program runs, not one of that
// name on PATH and not the bundled file browser.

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
	"file browser alias": {
		names: ["files", "fm"],
		args: ["folder"],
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
			app.bundled("browse");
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

describe("the CLI library", () => {
	test("defines no helper that nothing in the repository calls", () => {
		const lib = "yen-cli/lib/common.sh";
		const names = [
			...readFileSync(join(ROOT, lib), "utf8").matchAll(/^([a-z_]+)\(\) \{/gm),
		].map((m) => m[1] as string);
		expect(names.length).toBeGreaterThan(5);
		const uncalled = names.filter((name) => {
			const uses = execFileSync("git", ["grep", "-n", "-w", "-e", name], {
				cwd: ROOT,
				encoding: "utf8",
			})
				.split("\n")
				.filter((l) => l !== "" && !l.startsWith(`${lib}:`));
			const inLib = readFileSync(join(ROOT, lib), "utf8")
				.split("\n")
				.filter((l) => new RegExp(`\\b${name}\\b`).test(l));
			return uses.length === 0 && inLib.length === 1;
		});
		expect(uncalled).toEqual([]);
	});
});

describe("a command name", () => {
	// Stand-ins in each place a name could resolve to: the bundle's bin, a
	// command file, and a command file below a folder of its own.
	const plant = () => {
		app.bundled("zmx");
		app.bundled("probe");
		app.stub(join(app.resources, "commands/core/zz-probe"), "core zz-probe");
		app.stub(join(app.resources, "commands/extra/deep"), "nested deep");
	};
	const HOSTILE = [
		"../../bin/zmx",
		"../bin/zmx",
		"../core/usage",
		"core/zz-probe",
		"./zz-probe",
		"/bin/echo",
		"zz-probe/",
		".zz-probe",
		"zz.probe",
		"*",
		"h*",
		"z*",
		"s*s",
		"zz-prob?",
		"[z]z-probe",
		"-zz-probe",
		"--zz-probe",
		"Zz-probe",
		"zz probe",
		"",
	];

	test("that is not a plain word is unknown and resolves to no file", () => {
		plant();
		const results = HOSTILE.map((name) => {
			const r = app.run([name, "list"]);
			return {
				name,
				status: r.status,
				stdout: plain(r.stdout),
				stderr: r.stderr,
			};
		});
		expect(results).toEqual(
			HOSTILE.map((name) => ({
				name,
				status: 1,
				stdout: `\nUnknown command: ${name}\n\nRun yen help to see available commands.\n\n`,
				stderr: "",
			})),
		);
		expect(app.calls()).toEqual([]);
	}, 60_000);

	test("that is not a plain word gets no help from a file", () => {
		plant();
		for (const name of HOSTILE.filter((n) => n !== "")) {
			const r = app.run(["help", name]);
			expect([name, r.status, plain(r.stdout)]).toEqual([
				name,
				0,
				`Unknown command: ${name}\nRun: yen help\n`,
			]);
		}
		expect(app.calls()).toEqual([]);
	}, 60_000);

	test("of a program in the bundle's bin, or of a nested file, runs nothing", () => {
		plant();
		for (const name of ["zmx", "probe", "deep"]) {
			const r = app.run([name, "list"]);
			expect([name, r.status, plain(r.stdout)]).toEqual([
				name,
				1,
				`\nUnknown command: ${name}\n\nRun yen help to see available commands.\n\n`,
			]);
		}
		expect(app.calls()).toEqual([]);
	}, 60_000);

	test("of a command file still runs it", () => {
		plant();
		expect(app.run(["zz-probe", "a b"]).status).toBe(0);
		expect(app.calls()).toEqual([["core zz-probe", "a b"]]);
	});
});

describe("yen browse", () => {
	test("runs the bundled browse with the arguments and returns its status", () => {
		app.bundled("browse", "exit 3");
		const r = app.run(["browse", "a folder", "-x"]);
		expect([r.status, r.stdout, r.stderr]).toEqual([3, "", ""]);
		expect(app.calls()).toEqual([["bundled browse", "a folder", "-x"]]);
	});

	test("is unknown when the bundle has no browse", () => {
		const r = app.run(["browse", "folder"]);
		expect([r.status, plain(r.stdout)]).toEqual([
			1,
			"\nUnknown command: browse\n\nRun yen help to see available commands.\n\n",
		]);
		expect(app.calls()).toEqual([]);
	});
});
