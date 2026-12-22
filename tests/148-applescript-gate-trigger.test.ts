import { describe, expect, setDefaultTimeout, test } from "bun:test";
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

/**
 * The AppleScript/workspace gate's trigger baseline.
 *
 * The gate decides whether to run scripts/manual/15-verify-applescript.sh. It
 * originally read only the working tree -- `git diff HEAD`, `git diff --cached`,
 * and untracked files -- so COMMITTING a change to a tripwire path disarmed the
 * tripwire meant to catch it. It then printed a checkmark and exited 0, and
 * because it emitted no receipt, the vendor VB-04 and release VF-01 evals scored
 * that skip as a pass.
 *
 * `zip-verify.md` mandates committing a vendor bump BEFORE starting /update-yen, so in
 * the documented order the gate could never fire for a vendor-introduced change.
 * Measured on 2c3a40580: the same TerminalViewContainer.swift edit triggered the
 * gate while dirty and reported "no changes detected" once committed.
 *
 * These tests drive the real script against a throwaway git repo, so they pin
 * the BEHAVIOR rather than the source text of the current implementation.
 */

const repoRoot = join(import.meta.dir, "..");
// Each case starts several shells; a loaded Mac needs more than 5 seconds.
setDefaultTimeout(60_000);
const TRIPWIRE =
	"yen-terminal/overlays/macos/Sources/Features/Terminal/TerminalViewContainer.swift";

/** Host files the dictionary and the scripting classes are built from. */
const HOST_TRIPWIRES = [
	"yen-app/inherited/macos/Sources/Features/AppleScript/AppDelegate+AppleScript.swift",
];

function git(cwd: string, ...args: string[]) {
	const r = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
}

/** A minimal repo carrying the gate, its library, its units, and the tripwire. */
function withFixture(run: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "yen-applescript-gate-"));
	try {
		for (const d of [
			"scripts/manual",
			"scripts/lib/units",
			join(TRIPWIRE, "..").replaceAll("\\", "/"),
			"yen-terminal",
		]) {
			mkdirSync(join(dir, d), { recursive: true });
		}

		for (const f of [
			"scripts/manual/16-verify-applescript-if-needed.sh",
			"scripts/lib/gate-receipt.sh",
			"scripts/lib/units/16-verify-applescript-if-needed.units",
		]) {
			writeFileSync(join(dir, f), readFileSync(join(repoRoot, f), "utf8"));
		}

		// Stub the real verifier: it launches an app bundle, which no test may do.
		const stub = join(dir, "scripts/manual/15-verify-applescript.sh");
		writeFileSync(stub, "#!/bin/bash\necho 'STUB_VERIFIER_RAN'\nexit 0\n");
		spawnSync("chmod", ["+x", stub]);

		// The other declared tripwire paths must exist and be tracked, or the
		// gate's own path list is a dead letter.
		for (const p of [
			"yen-terminal/overlays/macos/YEN.sdef",
			"yen-terminal/overlays/macos/Sources/Features/Settings/KeybindRegistry.swift",
			"scripts/04-verify-branding.sh",
			"yen-app/YEN.xcodeproj/project.pbxproj",
			"yen-app/inherited/macos/YEN-Info.plist",
			...HOST_TRIPWIRES,
		]) {
			mkdirSync(join(dir, p, ".."), { recursive: true });
			writeFileSync(join(dir, p), "placeholder\n");
		}
		writeFileSync(join(dir, TRIPWIRE), "let original = 1\n");

		git(dir, "init", "-q");
		git(dir, "config", "user.email", "t@example.com");
		git(dir, "config", "user.name", "t");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "base");

		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function runGate(dir: string) {
	return spawnSync(
		"bash",
		[join(dir, "scripts/manual/16-verify-applescript-if-needed.sh")],
		{ cwd: dir, encoding: "utf8" },
	);
}

function stamp(dir: string, sha: string) {
	writeFileSync(
		join(dir, "yen-terminal/.applescript-verified"),
		`verified_commit=${sha}\n`,
	);
}

describe("AppleScript gate trigger baseline", () => {
	test.each(HOST_TRIPWIRES)(
		"a changed scripting source of the host triggers verification: %s",
		(path) => {
			withFixture((dir) => {
				stamp(dir, git(dir, "rev-parse", "HEAD"));
				writeFileSync(join(dir, path), "// changed\n");
				const result = runGate(dir);
				expect(result.stdout).toContain("STUB_VERIFIER_RAN");
				expect(result.status).toBe(0);
			});
		},
	);

	test("a COMMITTED change to a tripwire path still triggers the verifier", () => {
		withFixture((dir) => {
			const base = git(dir, "rev-parse", "HEAD");
			stamp(dir, base);

			// Edit and COMMIT -- the exact move that used to disarm the gate.
			writeFileSync(join(dir, TRIPWIRE), "let changed = 2\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "change tripwire");

			const r = runGate(dir);
			expect(r.stdout).toContain("STUB_VERIFIER_RAN");
			expect(r.stdout).toContain(TRIPWIRE);
			expect(r.status).toBe(0);
		});
	});

	test("a missing verified stamp runs the verifier instead of reporting clean", () => {
		withFixture((dir) => {
			// No stamp is written: the committed range cannot be examined at all.
			// An unexamined gate is not a clean one.
			const r = runGate(dir);
			expect(r.stdout).toContain("STUB_VERIFIER_RAN");
			expect(r.status).toBe(0);
		});
	});

	test("a stamp naming an unresolvable commit fails closed", () => {
		withFixture((dir) => {
			stamp(dir, "0".repeat(40));
			const r = runGate(dir);
			expect(r.stdout).toContain("STUB_VERIFIER_RAN");
			expect(r.status).toBe(0);
		});
	});

	test("a genuinely unchanged tree skips, and SAYS it skipped in the receipt", () => {
		withFixture((dir) => {
			stamp(dir, git(dir, "rev-parse", "HEAD"));
			const r = runGate(dir);

			expect(r.stdout).not.toContain("STUB_VERIFIER_RAN");
			// The whole point: a skip must be distinguishable from a pass by a
			// POSITIVE field, not by the absence of an error.
			expect(r.stdout).toContain("SKIP|verifier|");
			expect(r.stdout).toMatch(
				/RECEIPT gate=16-verify-applescript-if-needed ran=1 skipped=1 declared=2 result=PASS/,
			);
			expect(r.status).toBe(0);
		});
	});

	test("a passing run on a clean tree advances the stamp to HEAD", () => {
		withFixture((dir) => {
			const base = git(dir, "rev-parse", "HEAD");
			stamp(dir, base);
			writeFileSync(join(dir, TRIPWIRE), "let changed = 4\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "change tripwire");
			const head = git(dir, "rev-parse", "HEAD");

			expect(runGate(dir).stdout).toContain("STUB_VERIFIER_RAN");
			const written = readFileSync(
				join(dir, "yen-terminal/.applescript-verified"),
				"utf8",
			);
			expect(written).toContain(`verified_commit=${head}`);

			// Re-running now skips, because the range it covers is empty.
			expect(runGate(dir).stdout).toContain("SKIP|verifier|");
		});
	});

	test("a dirty verification does NOT advance the stamp", () => {
		withFixture((dir) => {
			const base = git(dir, "rev-parse", "HEAD");
			stamp(dir, base);
			writeFileSync(join(dir, TRIPWIRE), "let dirty = 5\n");

			const r = runGate(dir);
			expect(r.stdout).toContain("STUB_VERIFIER_RAN");
			expect(r.stdout).toContain("Stamp not advanced");
			// Stamping HEAD here would claim coverage for content no commit holds.
			expect(
				readFileSync(join(dir, "yen-terminal/.applescript-verified"), "utf8"),
			).toContain(`verified_commit=${base}`);
		});
	});

	test("a failing verifier fails the gate", () => {
		withFixture((dir) => {
			stamp(dir, git(dir, "rev-parse", "HEAD"));
			writeFileSync(
				join(dir, "scripts/manual/15-verify-applescript.sh"),
				"#!/bin/bash\necho 'STUB_VERIFIER_RAN'\nexit 3\n",
			);
			writeFileSync(join(dir, TRIPWIRE), "let dirty = 6\n");

			const r = runGate(dir);
			expect(r.status).toBe(3);
			expect(r.stdout).toContain("result=FAIL");
		});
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
	const VERIFIER = "scripts/manual/15-verify-applescript.sh";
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
