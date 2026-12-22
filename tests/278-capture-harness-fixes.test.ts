import { describe, expect, test } from "bun:test";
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
import {
	assertVerifyCopy,
	guardedOpen,
	VERIFY_IDENTIFIER,
} from "../scripts/rebuild/lib/capture-input";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";
import { requireUnchangedSince } from "../scripts/rebuild/lib/pre-quiet";
import { appCommandScript } from "../scripts/rebuild/lib/run-guard-script";
import { RUNTIME_CAPTURE_EVIDENCE } from "../scripts/rebuild/lib/runtime-capture-judges";
import { sudoCalls } from "../scripts/rebuild/lib/sudo-stub";
import { timedWait } from "../scripts/rebuild/lib/timed-wait";

const root = join(import.meta.dir, "..");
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

describe("the runtime capture reads the shell of an app that has no browser", () => {
	test("the capture runs only in a guest clone: without --guest it refuses and touches nothing", () => {
		const work = mkdtempSync(join(tmpdir(), "t278-guest-"));
		const r = spawnSync(
			"bun",
			[join(root, "scripts/rebuild/04-capture-runtime.ts"), "--work", work],
			{ encoding: "utf8", timeout: 20000 },
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("a capture runs only in a guest clone");
		expect(readdirSync(work)).toEqual([]);
	}, 30000);

	test("every judged row reads a guest record", () => {
		expect(Object.keys(RUNTIME_CAPTURE_EVIDENCE).length).toBeGreaterThan(0);
		for (const path of Object.values(RUNTIME_CAPTURE_EVIDENCE))
			expect(path).toStartWith("rebuild/captures/guest/");
	});
});

describe("the probe sends no global command and the tree is read before zsh is replaced", () => {
	function runWait(ack: boolean): { ms: number; status: number | null } {
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		if (ack) writeFileSync(join(out, "tree-snapshot"), "");
		const fn = zshFunction(zshrc(), "_p1_wait_snapshot");
		const started = Date.now();
		// The kill bound keeps a wait that lost its own bound from hanging the suite.
		const r = spawnSync(
			"/bin/zsh",
			["-f", "-c", `${fn}\n_p1_wait_snapshot\nprint ok`],
			{
				env: {
					NODE_ENV: "test",
					P1_OUT: out,
					P1_SNAPSHOT_WAIT_TENTHS: "20",
					PATH: "/usr/bin:/bin",
				},
				encoding: "utf8",
				timeout: 10000,
			},
		);
		rmSync(out, { recursive: true, force: true });
		expect(r.stdout.trim()).toBe("ok");
		return { ms: Date.now() - started, status: r.status };
	}

	// The bound is 2 s here; zsh starts in well under that even on a loaded host.
	test("the shell goes on at once when the snapshot was acknowledged", () => {
		expect(runWait(true).ms).toBeLessThan(1500);
	});

	test("the shell goes on after its bound when no acknowledgement comes", () => {
		const { ms, status } = runWait(false);
		expect(status).toBe(0);
		expect(ms).toBeGreaterThanOrEqual(2000);
		expect(ms).toBeLessThan(8000);
	}, 15000);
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
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		try {
			const r = spawnSync(
				"/bin/zsh",
				["-f", "-c", `PS1=${ps1}\nP1_OUT=${out}\n${ps1Line()}`],
				{ env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" }, encoding: "utf8" },
			);
			expect(r.status).toBe(0);
			return readFileSync(join(out, "shell.txt"), "utf8").trim();
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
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

describe("exactly one probe window, and the probe waits for the harness's go", () => {
	test("the window count asks the copy's own path for its terminal windows", () => {
		const target = { bundle: "/tmp/w/YENVerify.app", pid: 42 } as never;
		expect(appCommandScript(target, "count windows")).toBe(
			'tell application "/tmp/w/YENVerify.app" to if it is running then count windows',
		);
	});

	function waitGo(go: boolean): number | null {
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		try {
			if (go) writeFileSync(join(out, "probe-go"), "probe\n");
			return spawnSync(
				"/bin/zsh",
				[
					"-f",
					"-c",
					`${zshFunction(zshrc(), "_p1_relay")}\n${zshFunction(zshrc(), "_p1_wait_go")}\n_p1_wait_go && exit 7\nexit 8`,
				],
				{
					env: {
						NODE_ENV: "test",
						P1_OUT: out,
						P1_GO_WAIT_TENTHS: "10",
						PATH: "/usr/bin:/bin",
					},
					timeout: 10000,
				},
			).status;
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	}

	test("the shell goes on with the harness's go, and not without it", () => {
		expect(waitGo(true)).toBe(7);
		expect(waitGo(false)).toBe(8);
	});
});

describe("the operator snapshot is covered up to the launch", () => {
	test("the pre-quiet check refuses with each changed path, and passes when nothing changed", () => {
		const before = new Map([
			["Library/Preferences/com.yenchat.yen.plist", "file:1:a"],
			[".zshrc", "file:2:b"],
		]);
		expect(() =>
			requireUnchangedSince(before, () => new Map(before)),
		).not.toThrow();
		const after = new Map(before);
		after.set("Library/Preferences/com.yenchat.yen.plist", "file:1:c");
		expect(() => requireUnchangedSince(before, () => after)).toThrow(
			"QUIET-REFUSAL: operator roots changed while the copy was prepared, before the quiet window: Library/Preferences/com.yenchat.yen.plist; nothing launched",
		);
	});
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

describe("the app the capture may open", () => {
	function fixtureApp(
		dir: string,
		identifier: string,
		executable: string,
		commit = "abc1234",
	): string {
		const app = join(dir, "YEN.app");
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		writeFileSync(join(app, "Contents/MacOS", executable), "#!/bin/sh\n");
		writeFileSync(
			join(app, "Contents/Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${identifier}</string>
<key>CFBundleExecutable</key><string>${executable}</string>
<key>YENCommit</key><string>${commit}</string>
</dict></plist>
`,
		);
		return app;
	}

	function scratch(): string {
		return mkdtempSync(join(tmpdir(), "t278-app-"));
	}

	describe("the capture launches only a verify copy", () => {
		test("a bundle with the release identifier is refused", () => {
			const app = fixtureApp(scratch(), "com.yenchat.yen", "yen");
			expect(() => assertVerifyCopy(app)).toThrow("com.yenchat.yen");
		});

		test("a verify identifier without the renamed executable is refused", () => {
			const app = fixtureApp(scratch(), VERIFY_IDENTIFIER, "yen");
			expect(() => assertVerifyCopy(app)).toThrow("yenverify");
		});

		test("a verify copy passes", () => {
			const app = fixtureApp(scratch(), VERIFY_IDENTIFIER, "yenverify");
			expect(() => assertVerifyCopy(app)).not.toThrow();
		});

		test("a release-identifier bundle is refused before any open runs", () => {
			const app = fixtureApp(scratch(), "com.yenchat.yen", "yen");
			const calls: string[][] = [];
			expect(() =>
				guardedOpen(app, ["/usr/bin/open", "-g", "-n", "-a", app], (argv) =>
					calls.push(argv),
				),
			).toThrow();
			expect(calls).toEqual([]);
		});

		test("open runs once for a verify copy, and only when -a names that copy", () => {
			const app = fixtureApp(scratch(), VERIFY_IDENTIFIER, "yenverify");
			const other = fixtureApp(scratch(), "com.yenchat.yen", "yen");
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

	describe("runtime capture fixture probe", () => {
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
});
