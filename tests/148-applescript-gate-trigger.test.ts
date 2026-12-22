import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The gate runs scripts/manual/15-verify-applescript.sh when a file that the
// scripting support is built from changed since the last verified commit. A
// commit of such a file must not hide the change. The real gate runs here in a
// repository of its own, with a stand-in for the verifier, which opens an app.

const repoRoot = join(import.meta.dir, "..");
// Each case starts several shells; a loaded Mac needs more than 5 seconds.
setDefaultTimeout(60_000);
const GATE = "scripts/manual/16-verify-applescript-if-needed.sh";
const VERIFIER = "scripts/manual/15-verify-applescript.sh";
const CONTAINER =
	"yen-terminal/overlays/macos/Sources/Features/Terminal/TerminalViewContainer.swift";
const SCRIPTING =
	"yen-app/inherited/macos/Sources/Features/AppleScript/AppDelegate+AppleScript.swift";
/** Of this file, only a line about scripting counts. */
const PLIST = "yen-app/inherited/macos/YEN-Info.plist";

test("each path that the gate watches is a tracked file or folder", () => {
	const paths = [
		...readFileSync(join(repoRoot, GATE), "utf8").matchAll(
			/^ {4}"([\w./ +-]+)"$/gm,
		),
	].map((m) => m[1] ?? "");
	expect(paths).toContain(PLIST);
	expect(paths.length).toBeGreaterThan(5);
	const tracked = (path: string) =>
		spawnSync("git", ["ls-files", "--", path], { cwd: repoRoot }).stdout.length;
	expect(paths.filter((path) => tracked(path) === 0)).toEqual([]);
});

describe("the gate of the AppleScript verifier", () => {
	let dir = "";
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const put = (path: string, text: string) => {
		mkdirSync(join(dir, path, ".."), { recursive: true });
		writeFileSync(join(dir, path), text);
	};
	const git = (...args: string[]) => {
		const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
		if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
		return r.stdout.trim();
	};
	const commit = () => {
		git("add", "-A");
		git("commit", "-qm", "fixture");
		return git("rev-parse", "HEAD");
	};
	const stamp = (sha: string) =>
		put("yen-terminal/.applescript-verified", `verified_commit=${sha}\n`);
	const stamped = () =>
		/verified_commit=(\w+)/.exec(
			readFileSync(join(dir, "yen-terminal/.applescript-verified"), "utf8"),
		)?.[1];
	const gate = () => {
		const r = spawnSync("/bin/bash", [join(dir, GATE)], {
			cwd: dir,
			encoding: "utf8",
		});
		return { out: r.stdout, status: r.status };
	};

	/** A repository with the gate and what it watches; the result is its commit. */
	function fixture(verifierExit = 0) {
		dir = mkdtempSync(join(tmpdir(), "yen-applescript-gate-"));
		for (const path of [
			GATE,
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/units/16-verify-applescript-if-needed.units",
		])
			put(path, readFileSync(join(repoRoot, path), "utf8"));
		put(VERIFIER, `echo VERIFIER_RAN\nexit ${verifierExit}\n`);
		chmodSync(join(dir, VERIFIER), 0o755);
		for (const path of [CONTAINER, SCRIPTING, PLIST]) put(path, "original\n");
		git("init", "-q");
		git("config", "user.email", "t@example.com");
		git("config", "user.name", "t");
		return commit();
	}

	test("a committed change is verified once", () => {
		stamp(fixture());
		put(CONTAINER, "changed\n");
		const head = commit();
		const first = gate();
		expect(first.out).toContain("VERIFIER_RAN");
		expect(first.out).toContain(CONTAINER);
		expect(first.status).toBe(0);
		expect(stamped()).toBe(head);

		const second = gate();
		expect(second.out).not.toContain("VERIFIER_RAN");
		expect(second.out).toContain("SKIP|verifier|");
		expect(second.out).toContain(
			"RECEIPT gate=16-verify-applescript-if-needed ran=1 skipped=1 declared=2 result=PASS",
		);
		expect(second.status).toBe(0);
	});

	test("a change that no commit holds is verified, and stays unstamped", () => {
		const base = fixture();
		stamp(base);
		put(SCRIPTING, "changed\n");
		const { out, status } = gate();
		expect(out).toContain("VERIFIER_RAN");
		expect(out).toContain("Stamp not advanced");
		expect(status).toBe(0);
		expect(stamped()).toBe(base);
	});

	test("in a file with other content, only a line about scripting counts", () => {
		stamp(fixture());
		put(PLIST, "original\n<key>SUFeedURL</key>\n");
		commit();
		expect(gate().out).toContain("SKIP|verifier|");
		put(PLIST, "original\n<key>OSAScriptingDefinition</key> YEN.sdef\n");
		commit();
		expect(gate().out).toContain("VERIFIER_RAN");
	});

	test("without a stamp of a known commit it verifies", () => {
		fixture();
		expect(gate().out).toContain("VERIFIER_RAN");
		stamp("0".repeat(40));
		expect(gate().out).toContain("VERIFIER_RAN");
	});

	test("a failed verification fails the gate and stamps nothing", () => {
		const base = fixture(3);
		stamp(base);
		put(CONTAINER, "changed\n");
		commit();
		const { out, status } = gate();
		expect(out).toContain("result=FAIL");
		expect(status).toBe(3);
		expect(stamped()).toBe(base);
	});
});

/**
 * The verifier pins AppleScript on by writing over the settings of the app it
 * checks, and puts them back at the end. However the run ends, each file must
 * hold what it held before, and a file that was absent must be absent again.
 * It never starts on the settings of the user's own YEN.
 *
 * The real script runs on a copy with a stand-in for osascript, a home folder
 * of its own and an app whose executable name no running process has.
 */
describe("the AppleScript verifier leaves the user's settings as they were", () => {
	const EXECUTABLE = `yen-stand-in-${process.pid}`;
	const COPY = "com.yenchat.yenverify";
	/** The 2 files of the user's YEN, then the one of a verify copy. */
	const FILES = [
		".config/yen/config.yen",
		"Library/Application Support/com.yenchat.yen/config.yen",
		`Library/Application Support/${COPY}/config.yen`,
	];

	function verify(
		settings: (string | null)[],
		osascript: string,
		prepare?: (home: string, app: string) => void,
		identifier = COPY,
	) {
		const dir = mkdtempSync(join(tmpdir(), "yen-applescript-settings-"));
		try {
			const home = join(dir, "home");
			const app = join(dir, "Stand-in.app");
			const stub = join(dir, "osascript");
			for (const d of [
				"scripts/manual",
				"scripts/lib",
				"home",
				"tmp",
				"Stand-in.app/Contents",
			])
				mkdirSync(join(dir, d), { recursive: true });
			const text = readFileSync(join(repoRoot, VERIFIER), "utf8");
			expect(text).toContain("/usr/bin/osascript");
			writeFileSync(
				join(dir, VERIFIER),
				text.replaceAll("/usr/bin/osascript", stub),
			);
			writeFileSync(
				join(dir, "scripts/lib/host-app.sh"),
				readFileSync(join(repoRoot, "scripts/lib/host-app.sh"), "utf8"),
			);
			writeFileSync(
				join(app, "Contents/Info.plist"),
				`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>${EXECUTABLE}</string><key>CFBundleIdentifier</key><string>${identifier}</string></dict></plist>`,
			);
			writeFileSync(
				stub,
				`#!/bin/bash\necho "$*" >> "${dir}/calls"\n${osascript}\n`,
				{ mode: 0o755 },
			);
			for (const [i, file] of FILES.entries()) {
				const body = settings[i];
				if (body === null || body === undefined) continue;
				mkdirSync(join(home, file, ".."), { recursive: true });
				writeFileSync(join(home, file), body);
			}
			prepare?.(home, app);
			const r = spawnSync("/bin/bash", [join(dir, VERIFIER), "--app", app], {
				cwd: dir,
				encoding: "utf8",
				env: {
					HOME: home,
					NODE_ENV: "test",
					PATH: "/usr/bin:/bin",
					TMPDIR: join(dir, "tmp"),
				},
			});
			return {
				status: r.status,
				output: `${r.stdout}${r.stderr}`,
				calls: existsSync(join(dir, "calls"))
					? readFileSync(join(dir, "calls"), "utf8")
					: "",
				settings: FILES.map((file) => {
					const path = join(home, file);
					if (!existsSync(path)) return null;
					chmodSync(path, 0o644);
					return readFileSync(path, "utf8");
				}),
				scratch: readdirSync(join(dir, "tmp")),
			};
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	const USER = ["font-size = 14\n", "theme = YEN\n"];
	const ALL = [...USER, "cursor-style = bar\n"];

	test.each([
		["INT", 130],
		["TERM", 143],
		["HUP", 129],
	])("stopped by SIG%s", (signal, status) => {
		for (const [before, identifier] of [
			[ALL, COPY],
			[[...USER, null], COPY],
			[[null, null, null], "com.yenchat.yen"],
		] as const) {
			const r = verify(
				[...before],
				`kill -${signal} $PPID`,
				undefined,
				identifier,
			);
			expect(r.settings).toEqual([...before]);
			expect(r.status).toBe(status);
			expect(r.calls).toContain("to activate");
			expect(r.scratch).toEqual([]);
		}
	});

	test("ended by an app that never answers", () => {
		const r = verify(ALL, "exit 1");
		expect(r.settings).toEqual(ALL);
		expect(r.status).toBe(1);
		expect(r.calls).toContain("to activate");
	});

	test("when the file cannot be copied first, it is not written over", () => {
		const r = verify(ALL, "exit 0", (home) =>
			chmodSync(join(home, FILES[2] as string), 0o000),
		);
		expect(r.settings).toEqual(ALL);
		expect(r.status).not.toBe(0);
		expect(r.calls).toBe("");
	});

	test("the app under test finds AppleScript on in its own file only", () => {
		const r = verify(
			ALL,
			FILES.map(
				(file) => `echo "$(head -1 "$HOME/${file}")" >> "$TMPDIR/../calls"`,
			)
				.concat("exit 1")
				.join("\n"),
		);
		expect(r.calls.split("\n").slice(1, 4)).toEqual([
			"font-size = 14",
			"theme = YEN",
			"macos-applescript = true",
		]);
		expect(r.settings).toEqual(ALL);
	});

	test("refuses the user's own YEN while one of its settings files exists", () => {
		for (const before of [
			[USER[0] as string, null, null],
			[null, USER[1] as string, null],
		]) {
			const r = verify(before, "exit 0", undefined, "com.yenchat.yen");
			expect(r.output).toContain("scripts/manual/18-make-verify-copy.sh");
			expect(r.status).toBe(1);
			expect(r.calls).toBe("");
			expect(r.settings).toEqual(before);
		}
	});

	test("refuses while the app it checks is already running", () => {
		let running: ReturnType<typeof spawn> | undefined;
		try {
			const r = verify(ALL, "exit 1", (_home, app) => {
				const program = join(app, "Contents/MacOS", EXECUTABLE);
				mkdirSync(join(program, ".."));
				writeFileSync(program, "read -r _\n");
				running = spawn("/bin/bash", [program]);
			});
			expect(r.output).toContain(`PID ${running?.pid} `);
			expect(r.status).toBe(1);
			expect(r.calls).toBe("");
			expect(r.settings).toEqual(ALL);
		} finally {
			running?.kill();
		}
	});
});
