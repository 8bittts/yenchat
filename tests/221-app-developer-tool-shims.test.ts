import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkAppProbed,
	installRequestsOf,
	triggersOf,
} from "../scripts/rebuild/28-guest-run";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	APP_PROBES,
	appHomeScript,
	appWatchScript,
	PROBES,
	SHIM_NAMES,
	TRIGGERS_PL,
	XCSELECT_PL,
} from "../scripts/rebuild/lib/guest-run";

// On a Mac without the Command Line Tools, /usr/bin/git is a shim that opens
// the system dialog offering to install them. The app probes launch the app
// in the guest and watch for that dialog; these tests check the harness
// logic offline with small fixtures.

const temp = mkdtempSync(join(tmpdir(), "yen-221-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function triggers(poll: string, t0: number, app: number): Map<string, string> {
	const file = join(temp, `poll-${Math.random().toString(36).slice(2)}.txt`);
	const script = join(temp, "triggers.pl");
	writeFileSync(file, poll);
	writeFileSync(script, TRIGGERS_PL);
	const run = spawnSync("perl", [script, file, String(t0), String(app)], {
		env: {
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			SHIMS: SHIM_NAMES.join(","),
		},
		encoding: "utf8",
	});
	expect(run.status).toBe(0);
	expect(run.stdout.trimEnd().endsWith("END")).toBe(true);
	return keyValues(run.stdout);
}

describe("app probe harness", () => {
	test("the git shim alone is a probe beside the python3 shim", () => {
		expect(PROBES.git).toBe("/usr/bin/git --version");
		expect(SHIM_NAMES).toContain("git");
	});

	test("the file-test probe runs the same tests as the app's availability check", () => {
		const swift = readFileSync(
			"yen-terminal/overlays/macos/Sources/Features/GitDrawer/GitDrawerSnapshotService.swift",
			"utf8",
		);
		const link = swift.match(/selectLinkPath = "([^"]+)"/)?.[1];
		const fallbacks = [
			...(
				swift.match(/fallbackDeveloperDirectories = \[([^\]]+)\]/)?.[1] ?? ""
			).matchAll(/"([^"]+)"/g),
		].map((m) => m[1]);
		expect(link).toBe("/var/db/xcode_select_link");
		expect(fallbacks.length).toBe(2);
		const command = PROBES["git-file-test"] ?? "";
		expect(command).toContain(`/bin/test -L ${link}`);
		for (const dir of fallbacks)
			expect(command).toContain(`/bin/test -x ${dir}/usr/bin/git`);
		// It never names a shim: only /bin/test runs.
		for (const part of command.split("||"))
			expect(part.trim().startsWith("/bin/test ")).toBe(true);
	});

	test("the trigger parser names a git shim the app started, with its ancestors", () => {
		const poll = [
			"@ 100.00",
			"  1     0 /sbin/launchd",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"@ 103.50",
			"  1     0 /sbin/launchd",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"510   500 /usr/bin/git",
			"@ 104.00",
			"600     1 /System/Library/CoreServices/Install Command Line Developer Tools.app/Contents/MacOS/Install Command Line Developer Tools",
			"",
		].join("\n");
		const kv = triggers(poll, 100, 500);
		expect(kv.get("poll_samples")).toBe("3");
		expect(triggersOf(kv)).toEqual([
			"3.5|git|yen|yes",
			"4.0|Install Command Line Developer Tools|none|no",
		]);
	});

	test("a shim under the pane's shell is not counted as the app's own child", () => {
		const poll = [
			"@ 10.0",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"520   500 /usr/bin/login",
			"530   520 -zsh",
			"540   530 /usr/bin/python3",
			"",
		].join("\n");
		expect(triggersOf(triggers(poll, 10, 500))).toEqual([
			"0.0|python3|zsh<login<yen|yes",
		]);
		// Negative control: a process that is not a shim is never reported.
		const quiet =
			"@ 10.0\n500 1 /Applications/YEN.app/Contents/MacOS/yen\n541 500 /bin/ls\n";
		expect(triggersOf(triggers(quiet, 10, 500))).toEqual([]);
	});

	test("the log parser attributes each install request to the app or to another parent", () => {
		const line = (time: string, name: string, pid: number, parent: number) =>
			`2026-01-02 03:04:${time}-0800  localhost ${name}[${pid}]: (libxcselect.dylib) [com.apple.dt.CommandLineTools.installondemand:trace] Command Line Tools installation request from '<private>' (PID ${pid}), parent process '<private>' (parent PID ${parent})`;
		const log = [
			"Timestamp                       (process)[PID]",
			line("09.500000", "git", 41, 500),
			"2026-01-02 03:04:10.000000-0800  localhost tccd[153]: unrelated",
			line("25.000000", "python3", 42, 530),
			"",
		].join("\n");
		const file = join(temp, "log.txt");
		const script = join(temp, "xcselect.pl");
		writeFileSync(file, log);
		writeFileSync(script, XCSELECT_PL);
		// 03:04:05 at -0800 is 11:04:05 UTC.
		const t0 = Date.UTC(2026, 0, 2, 11, 4, 5) / 1000;
		const run = spawnSync("perl", [script, file, String(t0), "500"], {
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			encoding: "utf8",
		});
		expect(run.status).toBe(0);
		const kv = keyValues(run.stdout);
		expect(installRequestsOf(kv)).toEqual([
			"4.5|git|app",
			"20.0|python3|other",
		]);
		expect(kv.get("xcselect_from_app")).toBe("1");
		// Negative control: a log with no request yields none, not a parse failure.
		writeFileSync(
			file,
			"2026-01-02 03:04:10.000000-0800  localhost tccd[153]: unrelated\n",
		);
		const quiet = spawnSync("perl", [script, file, String(t0), "500"], {
			encoding: "utf8",
		});
		expect(installRequestsOf(keyValues(quiet.stdout))).toEqual([]);
		expect(() => installRequestsOf(new Map())).toThrow(
			/no install request count/,
		);
	});

	test("an app probe result is refused when it cannot answer the question", () => {
		const good = new Map([
			["installer_before", "no"],
			["app_executable", "/Applications/YEN.app/Contents/MacOS/yen"],
			["app_alive_at_end", "yes"],
			["poll_samples", "800"],
			["prompt_folders", "repo,"],
			["cli_calls", "1"],
			["installer_seen", "no"],
		]);
		const spec = APP_PROBES["app-repo"];
		if (!spec) throw new Error("app-repo probe missing");
		expect(checkAppProbed(good, spec)).toBe("no");
		const broken: [string, string, RegExp][] = [
			["installer_before", "yes", /before the launch/],
			["app_alive_at_end", "no", /whole watch/],
			["poll_samples", "0", /no sample/],
			["prompt_folders", "home,", /not all in the repo folder/],
			["prompt_folders", "", /not all in the repo folder/],
			["cli_calls", "0", /checkout's CLI/],
			["installer_seen", "", /no installer result/],
			["app_executable", "/tmp/yen", /not the installed app/],
		];
		for (const [key, value, reason] of broken) {
			const kv = new Map(good);
			kv.set(key, value);
			expect(() => checkAppProbed(kv, spec)).toThrow(reason);
		}
	});

	test("the guest scripts parse, and only the sidebar probes write the sidebar preference", () => {
		for (const name of Object.keys(APP_PROBES)) {
			const script = appHomeScript(name);
			expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
			const persistent = APP_PROBES[name]?.sidebar === "persistent";
			expect(
				script.includes(
					"defaults write com.yenchat.yen com.yenchat.yen.tabSidebarPresentationMode -string persistent",
				),
			).toBe(persistent);
			expect(script.includes("/.git/objects")).toBe(
				APP_PROBES[name]?.folder === "repo",
			);
		}
		expect(
			spawnSync("/bin/sh", ["-n"], { input: appWatchScript() }).status,
		).toBe(0);
		expect(() => appHomeScript("app-nowhere")).toThrow(/unknown app probe/);
		expect(() => appWatchScript(5)).toThrow(/bad app watch/);
	});

	test("the pane's rc fragment is valid zsh and points the first prompt at the wrapper", () => {
		const script = appHomeScript("app-home");
		const rc = script.split("<<'YEN_RC'\n")[1]?.split("\nYEN_RC")[0] ?? "";
		expect(rc).toContain('export YEN_BIN_DIR="/Users/Shared/yen-run/clibin"');
		const zsh = spawnSync("/bin/zsh", ["-n"], { input: rc });
		expect(zsh.status).toBe(0);
	});
});

// The source rule: on a Mac without the Command Line Tools, the app must not
// start a /usr/bin developer-tools shim on its own (the tab sidebar's git
// status, the split labels' worktree names). Every process start whose
// executable is a shim path, a constant holding one, or a local copy of such
// a constant must follow, in the same function, a `developerToolsInstalled()`
// call. A shim reached by name counts too: an argument list that starts with
// a shim name (`/usr/bin/env git`), and a shell command string that does
// (`/bin/sh -c "git status"`). User-invoked features, where git is a stated requirement, are listed
// below with the reason.

const SOURCES = "yen-terminal/overlays/macos/Sources";
const GUARD = "developerToolsInstalled()";

/** Sites the user starts on purpose: `<file>#<function>` and why the dialog is acceptable there. */
const USER_INVOKED: Record<string, string> = {
	"Features/Review/PRReviewShellClient.swift#resolveRepositoryRoot":
		"The user opens desktop PR review, which needs git and gh.",
	"Features/Review/MergeConflictWorkspace.swift#resolveRepositoryRoot":
		"The user opens the merge-conflict workspace, which needs git.",
	"Features/Review/MergeConflictWorkspace.swift#loadSnapshot":
		"The user opens the merge-conflict workspace, which needs git.",
	"Features/Review/MergeConflictWorkspace.swift#markResolved":
		"The user marks a conflict resolved, which runs git add.",
};

/** The shim names the guest recorded in /usr/bin (a Mac without the tools). */
function recordedShims(): string[] {
	const record = JSON.parse(
		readFileSync("rebuild/guest/probes/gs-app-home.json", "utf8"),
	) as { steps: { name: string; markers: Record<string, string> }[] };
	const names =
		record.steps
			.find((s) => s.name === "system-tools")
			?.markers.shim_names?.split(",")
			.filter(Boolean) ?? [];
	if (!names.includes("git") || names.length < 20)
		throw new Error("the guest record lists no developer-tools shims");
	return names;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Violation {
	site: string;
	line: number;
}

function lineOf(text: string, index: number): number {
	return text.slice(0, index).split("\n").length;
}

function enclosingFunction(
	text: string,
	index: number,
): { name: string; start: number } {
	const before = text.slice(0, index);
	const matches = [...before.matchAll(/\bfunc\s+([A-Za-z_][A-Za-z0-9_]*)/g)];
	const last = matches.at(-1);
	return last
		? { name: last[1] ?? "?", start: last.index ?? 0 }
		: { name: "?", start: 0 };
}

const IDENT = "([A-Za-z_][A-Za-z0-9_]*)";
const QUALIFIER = "(?:(?:Self|self|[A-Z][A-Za-z0-9_]*)\\.)?";

/** Names declared `let|var <name> [: URL] = <value>` in `text`. */
function declaredAs(text: string, value: string): string[] {
	const pattern = new RegExp(
		`\\b(?:let|var)\\s+${IDENT}\\s*(?::\\s*URL)?\\s*=\\s*${value}`,
		"g",
	);
	return [...text.matchAll(pattern)].flatMap((m) => (m[1] ? [m[1]] : []));
}

/** The constants plus every local copy of one in `text`, followed transitively. */
function localNames(text: string, constants: Set<string>): Set<string> {
	const names = new Set(constants);
	let size = -1;
	while (names.size > 0 && names.size !== size) {
		size = names.size;
		const alt = [...names].map(esc).join("|");
		for (const name of declaredAs(text, `${QUALIFIER}(?:${alt})\\b`))
			names.add(name);
	}
	return names;
}

/** Every unguarded shim process start in `files` (relative path to source text). */
function unguardedShimStarts(
	files: Record<string, string>,
	shims: string[],
	userInvoked: Record<string, string>,
): Violation[] {
	const literal = `URL\\(fileURLWithPath:\\s*"/usr/bin/(?:${shims.map(esc).join("|")})"\\)`;
	// Constants that hold a shim URL, usable from any file.
	const constants = new Set(
		Object.values(files).flatMap((text) => declaredAs(text, literal)),
	);
	// A shim found through PATH: the first word of an argument list, or of a
	// shell command string after `-c` or `-lc`.
	const names = shims.map(esc).join("|");
	const byName = new RegExp(
		`(?:\\barguments:|\\.arguments\\s*=)\\s*\\[\\s*"(?:${names})"|"-l?c",\\s*"(?:${names})[ "]`,
		"g",
	);
	const out: Violation[] = [];
	for (const [path, text] of Object.entries(files)) {
		const alt = [...localNames(text, constants)].map(esc).join("|");
		const value = alt ? `(?:${literal}|${QUALIFIER}(?:${alt})\\b)` : literal;
		const start = new RegExp(
			`(?:\\bexecutableURL:|\\.executableURL\\s*=)\\s*${value}`,
			"g",
		);
		for (const m of [...text.matchAll(start), ...text.matchAll(byName)]) {
			const index = m.index ?? 0;
			const fn = enclosingFunction(text, index);
			const site = `${path}#${fn.name}`;
			const guarded = text.slice(fn.start, index).includes(GUARD);
			if (!userInvoked[site] && !guarded)
				out.push({ site, line: lineOf(text, index) });
		}
	}
	return out;
}

function swiftSources(dir: string, root = dir): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, swiftSources(full, root));
		else if (entry.name.endsWith(".swift"))
			out[full.slice(root.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

describe("the app starts no developer-tools shim on its own", () => {
	test("every automatic shim start in the overlay sources follows the availability check", () => {
		const files = swiftSources(SOURCES);
		expect(Object.keys(files).length).toBeGreaterThan(100);
		const violations = unguardedShimStarts(
			files,
			recordedShims(),
			USER_INVOKED,
		);
		expect(violations.map((v) => `${v.site}:${v.line}`)).toEqual([]);
	});

	test("each user-invoked exemption still names a shim start", () => {
		const files = swiftSources(SOURCES);
		const all = unguardedShimStarts(files, recordedShims(), {});
		for (const site of Object.keys(USER_INVOKED))
			expect(all.map((v) => v.site)).toContain(site);
	});

	test("negative controls: the scan reports an unguarded start and accepts a guarded one", () => {
		const shims = ["git", "python3"];
		const unguarded = `struct A {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/git"))
    }
}`;
		const guarded = `struct A {
    func load() {
        guard developerToolsInstalled() else { return }
        run(executableURL: URL(fileURLWithPath: "/usr/bin/git"))
    }
}`;
		const guardAfter = `struct A {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/git"))
        _ = developerToolsInstalled()
    }
}`;
		const viaConstant = `struct A {
    static let gitURL = URL(fileURLWithPath: "/usr/bin/git")
    var executable: URL = Self.gitURL
    func load() {
        run(executableURL: executable)
    }
}`;
		const otherFile = `struct B {
    func load() {
        let p = Process()
        p.executableURL = A.gitURL
    }
}`;
		const notAShim = `struct C {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/env"))
    }
}`;
		const scan = (
			files: Record<string, string>,
			allow: Record<string, string> = {},
		) =>
			unguardedShimStarts(files, shims, allow).map(
				(v) => `${v.site}:${v.line}`,
			);
		expect(scan({ "a.swift": unguarded })).toEqual(["a.swift#load:3"]);
		expect(scan({ "a.swift": guarded })).toEqual([]);
		expect(scan({ "a.swift": guardAfter })).toEqual(["a.swift#load:3"]);
		expect(scan({ "a.swift": viaConstant, "b.swift": otherFile })).toEqual([
			"a.swift#load:5",
			"b.swift#load:4",
		]);
		expect(scan({ "c.swift": notAShim })).toEqual([]);
		// A shim reached by name through env or a shell is a start too.
		const throughEnv = `struct D {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["git", "status"])
    }
}`;
		const assigned = `struct D {
    func load() {
        let p = Process()
        p.arguments = ["python3", "-c", "pass"]
    }
}`;
		const throughShell = `struct D {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/bin/sh"), arguments: ["-c", "git status"])
    }
}`;
		const otherTool = `struct D {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["gh", "pr", "view"])
        tags(["merge", "git"])
    }
}`;
		expect(scan({ "d.swift": throughEnv })).toEqual(["d.swift#load:3"]);
		expect(scan({ "d.swift": assigned })).toEqual(["d.swift#load:4"]);
		expect(scan({ "d.swift": throughShell })).toEqual(["d.swift#load:3"]);
		expect(scan({ "d.swift": otherTool })).toEqual([]);
		expect(
			scan({ "a.swift": unguarded }, { "a.swift#load": "user asked" }),
		).toEqual([]);
	});
});
