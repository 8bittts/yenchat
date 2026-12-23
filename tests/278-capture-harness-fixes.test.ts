import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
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
import { factsDigest } from "../scripts/rebuild/lib/capture-digest";
import { guardedOpen } from "../scripts/rebuild/lib/capture-input";
import { VERIFY_DOMAIN } from "../scripts/rebuild/lib/capture-safety";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";
import { appCommandScript } from "../scripts/rebuild/lib/run-guard-script";
import { sudoCalls } from "../scripts/rebuild/lib/sudo-stub";
import { timedWait } from "../scripts/rebuild/lib/timed-wait";

const root = join(import.meta.dir, "..");
const scratchRoot = mkdtempSync(join(tmpdir(), "t278-"));
afterAll(() => rmSync(scratchRoot, { recursive: true, force: true }));
const scratch = () => mkdtempSync(join(scratchRoot, "case-"));

function zshrc(): string {
	const fixture = makeFixture();
	try {
		return readFileSync(join(fixture.zdotdir, ".zshrc"), "utf8");
	} finally {
		rmSync(fixture.home, { recursive: true, force: true });
	}
}

/** The text of one zsh function of the fixture .zshrc. */
function zshFunction(text: string, name: string): string {
	const start = text.indexOf(`${name}() {`);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = text.indexOf("\n}\n", start);
	return text.slice(start, end + 3);
}

test("the capture runs only in a guest clone: without --guest it refuses and touches nothing", () => {
	const work = scratch();
	const r = spawnSync(
		"bun",
		[join(root, "scripts/rebuild/04-capture-runtime.ts"), "--work", work],
		{ encoding: "utf8", timeout: 60000 },
	);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain("a capture runs only in a guest clone");
	expect(readdirSync(work)).toEqual([]);
}, 90000);

describe("the probe shell's 2 waits for the harness", () => {
	/**
	 * The lines of one wait: each sleep's argument, then whether it was met. A
	 * function takes the place of /bin/sleep, so no case reads a clock.
	 */
	function waitLines(functions: string[], answer: string | null): string[] {
		const out = scratch();
		if (answer) writeFileSync(join(out, answer), "");
		const startup = zshrc();
		const r = spawnSync(
			"/bin/zsh",
			[
				"-f",
				"-c",
				[
					"function /bin/sleep() { print -r -- $1; }",
					...functions.map((name) => zshFunction(startup, name)),
					`${functions.at(-1)} && print met || print unmet`,
				].join("\n"),
			],
			{
				env: {
					NODE_ENV: "test",
					P1_OUT: out,
					P1_SNAPSHOT_WAIT_TENTHS: "3",
					P1_GO_WAIT_TENTHS: "2",
					PATH: "/usr/bin:/bin",
				},
				encoding: "utf8",
				timeout: 60000,
			},
		);
		expect(r.stderr).toBe("");
		return r.stdout.trim().split("\n");
	}

	test("the shell goes on at the tree snapshot, or after its bound without one", () => {
		const wait = ["_p1_wait_snapshot"];
		expect(waitLines(wait, "tree-snapshot")).toEqual(["met"]);
		expect(waitLines(wait, null)).toEqual(["0.1", "0.1", "0.1", "met"]);
	});

	test("the shell probes on the harness's go, and not without it", () => {
		const wait = ["_p1_relay", "_p1_wait_go"];
		expect(waitLines(wait, "probe-go")).toEqual(["met"]);
		expect(waitLines(wait, null)).toEqual(["0.1", "0.1", "unmet"]);
	});
});

describe("the sudo stub logs one line per invocation", () => {
	test("each call is one line with its arguments kept apart", () => {
		const fixture = makeFixture();
		try {
			const stub = join(fixture.out, "stub-bin/sudo");
			for (const args of [
				["--preserve-env=TERMINFO", "ls"],
				["-e", "f g"],
				[],
				["", "a\nb"],
			]) {
				const r = spawnSync(stub, args, {
					env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
				});
				expect(r.status).toBe(0);
			}
			const log = join(fixture.out, "sudo-stub.log");
			expect(existsSync(log)).toBe(true);
			expect(sudoCalls(readFileSync(log, "utf8"))).toEqual([
				["--preserve-env=TERMINFO", "ls"],
				["-e", "f g"],
				[],
				["", "a\nb"],
			]);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});
});

describe("the OSC 133 A mark is read from PS1 after precmd", () => {
	function ps1Line(): string {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const line = probe.split("\n").find((l) => l.includes("yen_ps1_osc133_a="));
		expect(line).toBeDefined();
		return line as string;
	}

	function runLine(ps1: string): string {
		const out = scratch();
		const r = spawnSync(
			"/bin/zsh",
			["-f", "-c", `PS1=${ps1}\nP1_OUT=${out}\n${ps1Line()}`],
			{ env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" }, encoding: "utf8" },
		);
		expect(r.status).toBe(0);
		return readFileSync(join(out, "shell.txt"), "utf8").trim();
	}

	test("a PS1 holding the product's A mark reads 1, one without reads 0", () => {
		expect(runLine("$'%{\\e]133;A;cl=line\\a%}%# '")).toBe(
			"yen_ps1_osc133_a=1",
		);
		expect(runLine("'%# '")).toBe("yen_ps1_osc133_a=0");
	});
});

describe("the facts digest", () => {
	test("the digest covers every fact but itself and changes with any fact", () => {
		const record = { a: 1, b: { c: [1, 2] } };
		const digest = factsDigest(record);
		expect(factsDigest({ ...record, facts_sha256: "x" })).toBe(digest);
		expect(factsDigest({ b: { c: [1, 2] }, a: 1 })).toBe(digest);
		expect(factsDigest({ ...record, a: 2 })).not.toBe(digest);
	});
});

test("the window count asks the copy's own path for its terminal windows", () => {
	const target = { bundle: "/tmp/w/YENVerify.app", pid: 42 } as never;
	expect(appCommandScript(target, "count windows")).toBe(
		'tell application "/tmp/w/YENVerify.app" to if it is running then count windows',
	);
});

describe("each timed wait is logged with its limit", () => {
	test("a met wait reports its elapsed time and limit", () => {
		let t = 1000;
		let calls = 0;
		const r = timedWait(
			"front",
			() => ++calls >= 3,
			5000,
			() => {
				t += 250;
			},
			() => t,
		);
		expect(r.met).toBe(true);
		expect(r.line).toBe(
			"RAN|runtime-wait|label=front limit_ms=5000 elapsed_ms=500 met=true",
		);
	});

	test("a wait that passes its limit reports met=false after one last check", () => {
		let t = 0;
		let calls = 0;
		const r = timedWait(
			"probe",
			() => {
				calls += 1;
				return false;
			},
			1000,
			() => {
				t += 400;
			},
			() => t,
		);
		expect(r.met).toBe(false);
		expect(r.elapsedMs).toBeGreaterThanOrEqual(1000);
		expect(r.line).toContain("label=probe limit_ms=1000");
		expect(r.line.endsWith("met=false")).toBe(true);
		expect(calls).toBe(4);
	});
});

describe("the capture opens only a verify copy", () => {
	function fixtureApp(identifier: string, executable: string): string {
		const app = join(scratch(), "YEN.app");
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		writeFileSync(join(app, "Contents/MacOS", executable), "#!/bin/sh\n");
		writeFileSync(
			join(app, "Contents/Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${identifier}</string>
<key>CFBundleExecutable</key><string>${executable}</string>
</dict></plist>
`,
		);
		return app;
	}

	test.each([
		["the release identifier", "com.yenchat.yen", "yen", "com.yenchat.yen"],
		["the release executable's name", VERIFY_DOMAIN, "yen", "yenverify"],
	])(
		"a bundle with %s is refused before any open runs",
		(_what, identifier, executable, message) => {
			const app = fixtureApp(identifier, executable);
			const calls: string[][] = [];
			expect(() =>
				guardedOpen(app, ["/usr/bin/open", "-g", "-n", "-a", app], (argv) =>
					calls.push(argv),
				),
			).toThrow(message);
			expect(calls).toEqual([]);
		},
	);

	test("open runs once for a verify copy, and only when -a names that copy", () => {
		const app = fixtureApp(VERIFY_DOMAIN, "yenverify");
		const other = fixtureApp("com.yenchat.yen", "yen");
		const calls: string[][] = [];
		const argv = ["/usr/bin/open", "-g", "-n", "-a", app, "--env", "A=1"];
		guardedOpen(app, argv, (a) => calls.push(a));
		expect(calls).toEqual([argv]);
		expect(() =>
			guardedOpen(app, ["/usr/bin/open", "-g", "-a", other], (a) =>
				calls.push(a),
			),
		).toThrow("-a");
		expect(calls.length).toBe(1);
	});
});

describe("the fixture shell's probe", () => {
	const ADDENDUM = join(
		import.meta.dir,
		"../yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
	);

	/** The text from the line `start` to the first later line `end`, both included. */
	function block(text: string, start: string, end: string): string {
		const lines = text.split("\n");
		const from = lines.indexOf(start);
		const to = lines.indexOf(end, from);
		expect(from).toBeGreaterThanOrEqual(0);
		expect(to).toBeGreaterThan(from);
		return lines.slice(from, to + 1).join("\n");
	}

	test("the probe's y runs the stub, never the app's own file browser", () => {
		const fixture = makeFixture();
		try {
			const zshrc = readFileSync(join(fixture.zdotdir, ".zshrc"), "utf8");
			const addendum = readFileSync(ADDENDUM, "utf8");
			const app = join(fixture.home, "app/Contents/Resources");
			const opened = join(fixture.home, "file-browser-opened");
			mkdirSync(join(app, "bin"), { recursive: true });
			writeFileSync(join(app, "bin/browse"), `#!/bin/sh\n: > "${opened}"\n`, {
				mode: 0o755,
			});
			const script = [
				block(addendum, "_yen_bundled() {", "}"),
				block(addendum, "function y() {", "}"),
				block(zshrc, "  if (( ${+functions[y]} )); then", "  fi"),
			].join("\n");
			const r = spawnSync("/bin/zsh", ["-f", "-c", script], {
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					PATH: "/usr/bin:/bin",
					TMPDIR: fixture.home,
					P1_OUT: fixture.out,
					YEN_BIN_DIR: join(app, "bin"),
					YEN_RESOURCES_DIR: join(app, "yen"),
				},
			});
			expect(r.stderr).toBe("");
			expect(existsSync(opened)).toBe(false);
			expect(readFileSync(join(fixture.out, "shell.txt"), "utf8")).toBe(
				`yen_y_cd_pwd=${join(fixture.out, "tree/a/b")}\n`,
			);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});

	test("the shell features come from the engine: no fixture file sets them", () => {
		const fixture = makeFixture();
		try {
			const files = readdirSync(fixture.home, {
				recursive: true,
				withFileTypes: true,
			}).filter((e) => e.isFile());
			expect(files.length).toBeGreaterThan(0);
			for (const file of files)
				expect(
					readFileSync(join(file.parentPath, file.name), "utf8"),
				).not.toMatch(/YEN_SHELL_FEATURES=/);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});
});
