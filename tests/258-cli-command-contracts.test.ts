import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	copyFileSync,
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
		expect(sessions.stdout).not.toContain("yen web");
		const web = app.run(["help", "web"]);
		expect(web.status).toBe(0);
		expect(web.stdout).toContain("yen web open");
		expect(web.stdout).not.toContain("yen sessions");
		expect(out(app.run(["help", "nope"]))).toContain("Unknown command: nope");
	});

	test("an unknown command fails and points to help", () => {
		const r = app.run(["frobnicate"]);
		expect(r.status).toBe(1);
		expect(out(r)).toContain("Unknown command: frobnicate");
		expect(out(r)).toContain("Run yen help to see available commands.");
	});

	test("below the supported macOS nothing but the requirement is printed", () => {
		app.onPath("sw_vers", "echo 26.0");
		const old = app.run(["version"]);
		expect(old.status).toBe(1);
		expect(out(old)).toBe("YEN requires macOS 27.0 or later.\n");
		app.onPath("sw_vers", "echo 27.0");
		expect(app.run(["version"]).status).toBe(0);
	});

	test("an entry script that finds no resources fails with three solutions", () => {
		// The script looks in /Applications by name, so a copy of it looks in this folder instead.
		const alone = join(app.root, "alone/yen");
		const source = readFileSync(join(app.resources, "bin/yen"), "utf8");
		app.script(alone, "");
		writeFileSync(
			alone,
			source.replaceAll("/Applications/YEN.app", `${app.root}/none/YEN.app`),
		);
		app.onPath("mdfind");
		rmSync(join(app.resources, "bin/yen"));
		copyFileSync(alone, join(app.resources, "bin/yen"));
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
		app.onPath("defaults");
		const r = app.run(["config", "reset"], { input: "y" });
		expect(r.status).toBe(0);
		expect(existsSync(file())).toBe(false);
		expect(readFileSync(beside, "utf8")).toBe("x");
		expect(readFileSync(plist, "utf8")).toBe("keys");
		expect(app.calls()).toEqual([["yen", "reload"]]);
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

describe("yen bios", () => {
	const argv = (args: string[]): string[] => {
		app.forget();
		expect(app.run(args).status).toBe(0);
		const calls = app.calls();
		expect(calls.map((c) => c[0])).toEqual(["bundled fastfetch"]);
		return (calls[0] as string[]).slice(1);
	};
	const stdin = () => join(app.root, "stdin");
	beforeEach(() => {
		app.bundled("fastfetch", `cat > '${stdin()}'`);
	});

	test("passes the 7-line logo with two blank rows on each side and YEN's layout", () => {
		const args = argv(["bios"]);
		const logo = args[args.indexOf("--logo") + 1] as string;
		expect(args[args.indexOf("--logo-type") + 1]).toBe("data-raw");
		const rows = logo.split("\n");
		expect(rows.slice(0, 2)).toEqual(["", ""]);
		const drawn = rows.slice(2).filter((r) => r !== "");
		expect(drawn).toHaveLength(7);
		for (const row of drawn) expect(row).toMatch(/^.\[38;2;\d+;\d+;\d+m.*█/u);
		expect(args[args.indexOf("--config") + 1]).toBe("-");
		expect(JSON.parse(readFileSync(stdin(), "utf8")).modules).toContain(
			"title",
		);
	});

	test("with a config or structure flag keeps the logo and drops the layout", () => {
		for (const flag of [
			["-c", "mine.jsonc"],
			["--config", "mine.jsonc"],
			["--config=mine.jsonc"],
			["-s", "os:cpu"],
			["--structure", "os:cpu"],
			["--structure=os:cpu"],
		]) {
			const args = argv(["bios", ...flag]);
			expect(args.slice(-flag.length)).toEqual(flag);
			expect(args).toContain("--logo");
			expect(args.filter((a) => a === "-")).toEqual([]);
			expect(readFileSync(stdin(), "utf8")).toBe("");
		}
	});

	test("with a logo source of the user's passes exactly the user's arguments", () => {
		for (const flag of [
			"--logo",
			"--logo-type",
			"--file",
			"--file-raw",
			"--data",
			"--data-raw",
			"--raw",
			"--sixel",
			"--kitty",
			"--kitty-direct",
			"--kitty-icat",
			"--iterm",
			"--chafa",
		])
			for (const given of [[flag, "x"], [`${flag}=x`]])
				expect(argv(["bios", "--pipe", ...given])).toEqual([
					"--pipe",
					...given,
				]);
	});
});

describe("the bundled tools", () => {
	const TOOLS = [
		["fastfetch", "fastfetch"],
		["btop", "btop"],
		["yengit", "lazygit"],
	] as const;

	test("run from the app with the user's arguments, never from PATH", () => {
		for (const [command, tool] of TOOLS) {
			app.forget();
			app.bundled(tool);
			app.onPath(tool);
			expect(app.run([command, "--version"]).status).toBe(0);
			const run = app.calls().at(-1) as string[];
			expect([command, run[0], run.at(-1)]).toEqual([
				command,
				`bundled ${tool}`,
				"--version",
			]);
			expect(app.calls().map((c) => c[0])).not.toContain(tool);
		}
	});

	test("with no bundled copy a PATH copy runs only with the fallback set to 1", () => {
		for (const [command, tool] of TOOLS) {
			app.forget();
			app.onPath(tool);
			const refused = app.run([command, "--version"]);
			expect([command, refused.status]).toEqual([command, 1]);
			expect(out(refused)).toContain(`${tool} is not available.`);
			const other = { YEN_ALLOW_SYSTEM_BIN_FALLBACK: "yes" };
			expect(app.run([command, "--version"], { env: other }).status).toBe(1);
			expect(app.calls()).toEqual([]);
			const allowed = { YEN_ALLOW_SYSTEM_BIN_FALLBACK: "1" };
			expect(app.run([command, "--version"], { env: allowed }).status).toBe(0);
			expect(app.calls().at(-1)).toEqual([tool, "--version"]);
		}
	});
});

describe("yen usage", () => {
	const report = () => join(app.root, "report.json");
	// The CLI compares the report's day with its own; both use UTC here.
	const env = () => ({ TZ: "UTC", YEN_TOKEN_USAGE_REPORT: report() });
	const day = new Date().toISOString().slice(0, 10);
	const write = (over: object = {}) => {
		const data = {
			day,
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
			updatedAt: new Date().toISOString(),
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

describe("yen web", () => {
	const ACTIONS = ["open", "back", "forward", "reload", "close"];

	test("sends nothing and fails when YEN does not run", () => {
		app.infoPlist({ CFBundleExecutable: "yen" });
		app.script(join(app.contents, "MacOS/yen"), "exit 0");
		app.onPath("ps", "exit 0");
		app.onPath("pgrep", "exit 1");
		app.onPath("osascript");
		for (const action of ACTIONS) {
			const r = app.run(["web", action]);
			expect([action, r.status]).toEqual([action, 1]);
			expect(r.stderr).toContain("YEN.app is not running");
		}
		const script = app.run(["web", "open", "javascript:alert(1)"]);
		expect(script.status).toBe(1);
		expect(app.calls().filter((c) => c[0] === "osascript")).toEqual([]);
	});

	test("refuses bad input before it looks for YEN or sends anything", () => {
		app.onPath("pgrep", "exit 0");
		app.onPath("osascript");
		for (const args of [
			["back", "--target", "bogus"],
			["open", "--target", "focused"],
			["open", "--bogus"],
			["open", "https://a.example", "https://b.example"],
			["reload", "https://a.example"],
			["browse"],
		]) {
			const r = app.run(["web", ...args]);
			expect([args.join(" "), r.status]).toEqual([args.join(" "), 2]);
		}
		expect(app.calls()).toEqual([]);
		const help = app.run(["web", "--help"]);
		expect(help.status).toBe(0);
		expect(help.stdout).toContain("yen web open");
	});

	test("is never reached through a file browser name", () => {
		app.bundled("browse");
		app.onPath("osascript");
		for (const name of ["browse", "files", "fm"]) {
			app.forget();
			expect(app.run([name, "folder"]).status).toBe(0);
			expect(app.calls()).toEqual([["bundled browse", "folder"]]);
		}
	});
});
