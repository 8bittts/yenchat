import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

// The names of the CLI. Help lists exactly the commands that exist, `yen help
// <name>` answers for each, and `--help` prints usage and does nothing else.
// Any other word is an unknown command that runs nothing: it exits 1, names
// itself and points to help, also when a file or a program has that name. A
// folder name is data: it never becomes another folder or a terminal command.

setDefaultTimeout(60_000);

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const SURFACE = "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
	app.infoPlist({ CFBundleExecutable: "yen" });
	app.stub(join(app.contents, "MacOS/yen"), "app");
});
afterEach(() => app.remove());

/** The names of the listing: each command and its aliases. */
function listed(): string[] {
	const names: string[] = [];
	for (const line of plain(app.run(["help"]).stdout).split("\n")) {
		const m = /^ {2}([a-z]+)(?: \(([a-z, ]+)\))? {2}\S/.exec(line);
		if (m?.[1]) names.push(m[1], ...(m[2]?.split(", ") ?? []));
	}
	return [...new Set(names)];
}

describe("help", () => {
	test("yen help <name> answers for every listed name and alias", () => {
		const names = listed();
		expect(names).toEqual([
			"help",
			"commands",
			"version",
			"init",
			"pane",
			"sessions",
			"usage",
			"browse",
			"config",
			"settings",
			"prefs",
			"preferences",
			"reload",
		]);
		for (const name of names) {
			const r = app.run(["help", name]);
			expect([name, r.status, r.stderr]).toEqual([name, 0, ""]);
			expect([name, r.stdout.includes("Unknown command")]).toEqual([
				name,
				false,
			]);
			expect([name, r.stdout.includes("yen ")]).toEqual([name, true]);
		}
	});

	test("reload --help and help reload print usage and look for no process", () => {
		app.onPath("ps");
		for (const args of [
			["reload", "--help"],
			["reload", "-h"],
			["help", "reload"],
		]) {
			const r = app.run(args, { env: { TERM_PROGRAM: "yen" } });
			expect([args, r.status]).toEqual([args, 0]);
			expect(r.stdout).toContain("Usage:");
			expect(r.stdout).toContain("yen reload");
		}
		expect(app.calls()).toEqual([]);
	});

	test("config reset --help asks nothing and keeps the file", () => {
		const dir = join(app.home, "Library/Application Support/com.yenchat.yen");
		const file = join(dir, "config.yen");
		mkdirSync(dir, { recursive: true });
		writeFileSync(file, "font-size = 13\n");
		for (const flag of ["--help", "-h"]) {
			const r = app.run(["config", "reset", flag], { input: "y" });
			expect([flag, r.status, existsSync(file)]).toEqual([flag, 0, true]);
			expect(r.stdout).toContain("yen config reset");
		}
		const typo = app.run(["config", "reset", "now"], { input: "y" });
		expect([typo.status, existsSync(file)]).toEqual([1, true]);
	});

	test("init --help names the 3 shells", () => {
		const r = app.run(["init", "--help"]);
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(r.stdout).toBe("Usage: yen init [zsh|bash|fish]\n");
	});

	test("yen, yen help and yen commands print the same listing", () => {
		const listing = app.run(["help"]);
		for (const args of [[], ["commands"]]) {
			const r = app.run(args);
			expect([args, r.status, r.stdout]).toEqual([args, 0, listing.stdout]);
		}
	});

	test("the bundle holds a command file for each routed command and no other", () => {
		expect(readdirSync(join(app.resources, "commands/core")).sort()).toEqual([
			"config",
			"pane",
			"reload",
			"sessions",
			"usage",
		]);
	});
});

describe("folder names", () => {
	const cwd = (args: string[], over: Parameters<CliBundle["run"]>[1] = {}) =>
		app.run(["pane", "cwd", ...args, "--dry-run"], {
			...over,
			env: { YEN_SURFACE_ID: SURFACE, ...over?.env },
		});

	test("pane cwd refuses an empty folder name", () => {
		const r = cwd([""]);
		expect([r.status, r.stdout]).toEqual([1, ""]);
		expect(r.stderr).toContain("not a directory");
	});

	test("pane cwd reports one folder while CDPATH is exported", () => {
		mkdirSync(join(app.home, "sub"));
		const r = cwd(["sub"], { env: { CDPATH: app.home } });
		expect(r.status).toBe(0);
		expect(JSON.parse(r.stdout).directory).toBe(join(app.home, "sub"));
	});

	test("usage prints control characters of a folder name as question marks", () => {
		const name = `a${ESC}]52;c;SGk=${BEL}b\u009bc`;
		const folder = join(app.home, name);
		mkdirSync(folder);
		const report = join(app.root, "report.json");
		writeFileSync(
			report,
			JSON.stringify({
				day: new Date().toISOString().slice(0, 10),
				folders: [{ path: folder, tokens: 7 }],
				sources: 1,
				tools: [{ limits: [], name: "Tool", tokens: 7 }],
				total: 7,
				updatedAt: new Date().toISOString(),
			}),
		);
		const env = { TZ: "UTC", YEN_TOKEN_USAGE_REPORT: report };
		const shown = "~/a?]52;c;SGk=?b?c";
		const here = app.run(["usage", "--here"], { cwd: folder, env });
		expect(here.stdout).toBe(`7 tokens today in ${shown}\n`);
		const all = app.run(["usage"], { env });
		expect(all.stdout).toContain(`7  ${shown}\n`);
		const json = app.run(["usage", "--json"], { env });
		expect(json.stdout).toBe(readFileSync(report, "utf8"));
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
