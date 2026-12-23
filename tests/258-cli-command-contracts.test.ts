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
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BUNDLE_ID_CASES, CliBundle, plain } from "./fixtures/cli-bundle";

// The public contracts of the plain `yen` commands (_docs/12-commands.md, the
// ECA rows of rebuild/rows/entry-shell-cli.jsonl): what a user sees, the exit
// status, and which program runs. The CLI runs from a folder with the app's
// shape, so a command finds its bundled tools as it does in the app.

const root = join(import.meta.dir, "..");
// Each case starts the CLI, often more than once; the host load swings widely.
setDefaultTimeout(60_000);

let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
});
afterEach(() => app.remove());

const out = (r: { stdout: string; stderr: string }) =>
	plain(`${r.stdout}${r.stderr}`);

describe("version, help and unknown commands", () => {
	test("version, --version and -v print the version of the bundled version.json", () => {
		const file = join(app.resources, "yen/version.json");
		writeFileSync(file, '{\n  "version": "9.876",\n  "build": "9876"\n}\n');
		for (const form of ["version", "--version", "-v"]) {
			const r = app.run([form]);
			expect([form, r.status, r.stdout.split("\n")[0]]).toEqual([
				form,
				0,
				"yen 9.876",
			]);
		}
	});

	test("help <command> prints that command's own usage, and names an unknown one", () => {
		const sessions = app.run(["help", "sessions"]);
		expect(sessions.status).toBe(0);
		expect(sessions.stdout).toContain("yen sessions attach <id>");
		expect(sessions.stdout).not.toContain("yen usage");
		const usage = app.run(["help", "usage"]);
		expect(usage.status).toBe(0);
		expect(usage.stdout).toContain("yen usage");
		expect(usage.stdout).not.toContain("yen sessions");
		expect(out(app.run(["help", "nope"]))).toContain("Unknown command: nope");
	});

	test("an entry script that finds no resources fails with three solutions", () => {
		rmSync(join(app.resources, "lib"), { recursive: true });
		const r = app.run(["version"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Error: Cannot locate YEN resources");
		expect(r.stderr.match(/^ {2}[123]\. /gm)).toHaveLength(3);
		expect(r.stdout).toBe("");
	});
});

describe("yen init", () => {
	test("fish gets a PATH line and no wrapper, and another shell is refused", () => {
		const fish = app.run(["init", "fish"]);
		expect(fish.status).toBe(0);
		const code = fish.stdout.split("\n").filter((l) => l && !l.startsWith("#"));
		expect(code).toHaveLength(1);
		expect(code[0]).toMatch(
			/^fish_add_path \/.*YEN\.app\/Contents\/Resources\/bin$/,
		);
		const tcsh = app.run(["init", "tcsh"]);
		expect(tcsh.status).toBe(1);
		expect(out(tcsh)).toBe("Unknown shell: tcsh\nSupported: zsh, bash, fish\n");
	});

	for (const shell of ["zsh", "bash"] as const)
		test(`for ${shell} defines only yen, browse and the not-found handler`, () => {
			const r = app.run(["init", shell]);
			expect(r.status).toBe(0);
			const defined = [...r.stdout.matchAll(/^([A-Za-z_][\w-]*)\(\) \{/gm)].map(
				(m) => m[1],
			);
			expect(defined).toEqual([
				"yen",
				"browse",
				shell === "zsh"
					? "command_not_found_handler"
					: "command_not_found_handle",
			]);
			expect(r.stdout).not.toMatch(/^alias /m);
		});
});

describe("yen suggest", () => {
	test("completes the start or a part of a command name and nothing else", () => {
		const said = (word: string) => {
			const r = app.run(["suggest", word]);
			expect([word, r.status, r.stderr]).toEqual([word, 0, ""]);
			return r.stdout;
		};
		expect(said("sessi")).toBe("sessions\n");
		expect(said("SESSI")).toBe("sessions\n");
		// A misspelled name is neither the start nor a part of one.
		expect(said("sesions")).toBe("");
		for (const word of ["-x", "a/b", "/sessi", "s".repeat(40)])
			expect([word, said(word)]).toEqual([word, ""]);
		expect(said(`session${"s".repeat(40)}`)).toBe("");
	});

	test("is not in the help", () => {
		expect(app.run(["help"]).stdout).not.toContain("suggest");
	});

	test("knows every builtin of the release surface baseline", () => {
		const baseline = readFileSync(
			join(root, "scripts/lib/privileged-action-surface-baseline.txt"),
			"utf8",
		);
		const line = /^cli-builtins:(commands\+=\(.*\))$/m.exec(baseline)?.[1];
		expect(line).toBeDefined();
		const inScript = readFileSync(join(app.resources, "bin/yen"), "utf8")
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l.startsWith("commands+=(help"));
		expect(inScript).toEqual([line as string]);
	});
});

describe("yen config", () => {
	const aliases = ["config", "settings", "prefs", "preferences"];
	const file = () =>
		join(app.home, "Library/Application Support/com.yenchat.yen/config.yen");
	const writeConfig = () => {
		mkdirSync(join(file(), ".."), { recursive: true });
		writeFileSync(file(), "font-size = 13\n");
	};

	test("and its aliases print the Settings shortcut and the file", () => {
		for (const name of aliases) {
			const r = app.run([name]);
			expect([name, r.status]).toEqual([name, 0]);
			expect(out(r)).toContain("Cmd+,");
			expect(out(r)).toContain(file());
		}
		const bad = app.run(["config", "bogus"]);
		expect(bad.status).toBe(1);
		expect(out(bad)).toContain("Usage: yen config [reset]");
	});

	test("reset keeps the file on any answer but yes", () => {
		for (const answer of ["n", "x", "\n"]) {
			writeConfig();
			const r = app.run(["config", "reset"], { input: answer });
			expect([answer, r.status]).toEqual([answer, 0]);
			expect(out(r)).toContain("Reset cancelled.");
			expect(readFileSync(file(), "utf8")).toBe("font-size = 13\n");
		}
		expect(app.calls()).toEqual([]);
	});

	test("reset on yes removes that file only, reloads, and touches no preference", () => {
		writeConfig();
		const beside = join(file(), "../themes.yen");
		writeFileSync(beside, "x");
		const plist = join(app.home, "Library/Preferences/com.yenchat.yen.plist");
		mkdirSync(join(plist, ".."), { recursive: true });
		writeFileSync(plist, "keys");
		app.onPath("yen");
		app.stub(join(app.resources, "commands/core/reload"), "own reload");
		app.onPath("defaults");
		const r = app.run(["config", "reset"], { input: "y" });
		expect(r.status).toBe(0);
		expect(existsSync(file())).toBe(false);
		expect(readFileSync(beside, "utf8")).toBe("x");
		expect(readFileSync(plist, "utf8")).toBe("keys");
		expect(app.calls()).toEqual([["own reload"]]);
	});

	test("a copy's reset and guidance use its own bundle's folder, never the release folder or YEN_CONFIG_PATH", () => {
		const copy = new CliBundle(undefined, "YEN Debug.app");
		try {
			copy.infoPlist({ CFBundleIdentifier: "com.yenchat.yen.debug" });
			const support = join(copy.home, "Library/Application Support");
			const own = join(support, "com.yenchat.yen.debug/config.yen");
			const release = join(support, "com.yenchat.yen/config.yen");
			const named = join(copy.root, "named/config.yen");
			for (const path of [own, release, named]) {
				mkdirSync(join(path, ".."), { recursive: true });
				writeFileSync(path, "font-size = 13\n");
			}
			const env = { YEN_CONFIG_PATH: named };
			const guide = copy.run(["config"], { env });
			expect(guide.status).toBe(0);
			expect(out(guide)).toContain(own);
			expect(out(guide)).not.toContain(release);
			copy.onPath("yen");
			const r = copy.run(["config", "reset"], { env, input: "y" });
			expect(r.status).toBe(0);
			expect(out(r)).toContain(own);
			expect([existsSync(own), existsSync(release), existsSync(named)]).toEqual(
				[false, true, true],
			);
		} finally {
			copy.remove();
		}
	});

	// The engine applies the same rule (`usableBundleId` in the
	// app-support-main-bundle patch), so both name the same folder.
	test("an identifier that is not a plain bundle identifier names the release folder", () => {
		const copy = new CliBundle(undefined, "YEN Odd.app");
		try {
			const support = join(copy.home, "Library/Application Support");
			const release = join(support, "com.yenchat.yen/config.yen");
			for (const id of BUNDLE_ID_CASES.fallback) {
				copy.infoPlist({ CFBundleIdentifier: id });
				const r = copy.run(["config"]);
				expect([id, r.status]).toEqual([id, 0]);
				expect([id, out(r).includes(release)]).toEqual([id, true]);
			}
			writeFileSync(
				join(copy.contents, "Info.plist"),
				'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><dict><key>a</key><string>b</string></dict></dict></plist>\n',
			);
			expect(out(copy.run(["config"]))).toContain(release);
			for (const id of BUNDLE_ID_CASES.own) {
				copy.infoPlist({ CFBundleIdentifier: id });
				expect([
					id,
					out(copy.run(["config"])).includes(join(support, id, "config.yen")),
				]).toEqual([id, true]);
			}
		} finally {
			copy.remove();
		}
	});

	test("reset with no file says that the defaults are in use", () => {
		const r = app.run(["config", "reset"], { input: "y" });
		expect(r.status).toBe(0);
		expect(out(r)).toContain("Using YEN defaults");
		expect(app.calls()).toEqual([]);
	});
});

describe("yen usage", () => {
	const report = () => join(app.root, "report.json");
	// The CLI compares the report's day with its own; both use UTC here.
	const env = () => ({ TZ: "UTC", YEN_TOKEN_USAGE_REPORT: report() });
	const write = (over: object = {}) => {
		const now = new Date().toISOString();
		const data = {
			day: now.slice(0, 10),
			folders: [
				{ path: join(app.home, "work"), tokens: 1200 },
				{ path: join(app.home, "work/inner"), tokens: 34 },
				{ path: join(app.home, "workshop"), tokens: 5_000_000 },
			],
			sources: 2,
			tools: [
				{
					limits: [{ label: "5-hour", percent: 41.6 }],
					name: "Tool One",
					tokens: 5_001_000,
				},
				{ limits: [], name: "Tool Two", tokens: 234 },
			],
			total: 5_001_234,
			updatedAt: now,
			...over,
		};
		writeFileSync(report(), `${JSON.stringify(data, null, 3)}\n\n`);
	};

	test("prints each tool's tokens, its plan reading and the top folders", () => {
		write();
		const r = app.run(["usage"], { env: env() });
		expect(r.status).toBe(0);
		const text = r.stdout;
		expect(text.split("\n")[0]).toBe("Today: 5,001,234 tokens");
		expect(text).toMatch(/Tool One +5,001,000 +5-hour 42%/);
		expect(text).toMatch(/Tool Two +234\n/);
		expect(text).toMatch(/5,000,000 +~\/workshop/);
		expect(text).toMatch(/1,200 +~\/work\n/);
	});

	test("--json prints the report byte for byte", () => {
		write();
		const r = app.run(["usage", "--json"], { env: env() });
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(readFileSync(report(), "utf8"));
	});

	test("--here counts the current folder and the folders inside it, not a name that starts the same", () => {
		write();
		const cwd = join(app.home, "work");
		mkdirSync(cwd);
		expect(realpathSync(cwd)).toBe(cwd);
		const r = app.run(["usage", "--here"], { cwd, env: env() });
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("1,234 tokens today in ~/work\n");
	});

	test("says when the report is of an earlier day, and prints no control character of a folder's name", () => {
		const path = join(app.home, "a\u001b]0;title\u0007b");
		write({ day: "2020-01-02", folders: [{ path, tokens: 5 }] });
		const r = app.run(["usage"], { env: env() });
		expect(r.status).toBe(0);
		expect(r.stdout.split("\n").slice(0, 2)).toEqual([
			"Report from 2020-01-02; YEN has not read today yet.",
			expect.stringMatching(/^2020-01-02: [\d,]+ tokens/),
		]);
		expect(app.run(["usage", "--here"], { env: env() }).stdout).toContain(
			" tokens on 2020-01-02 in ",
		);
		expect(r.stdout).toContain(" ~/a?]0;title?b\n");
		expect(r.stdout).not.toContain("\u001b");
	});

	test("without a report names the switch and fails, and a bad option is a usage error", () => {
		const none = app.run(["usage"], { env: env() });
		expect(none.status).toBe(1);
		expect(none.stderr).toContain("Show Token Usage");
		write();
		const bad = app.run(["usage", "--bogus"], { env: env() });
		expect(bad.status).toBe(2);
		expect(bad.stdout).toBe("");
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
