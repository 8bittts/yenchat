import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { factsDigest } from "../scripts/rebuild/lib/capture-digest";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";
import { requireUnchangedSince } from "../scripts/rebuild/lib/pre-quiet";
import { appWindowCountScript } from "../scripts/rebuild/lib/run-guard-script";
import { RUNTIME_CAPTURE_EVIDENCE } from "../scripts/rebuild/lib/runtime-capture-judges";
import { sudoCalls } from "../scripts/rebuild/lib/sudo-stub";
import { timedWait } from "../scripts/rebuild/lib/timed-wait";

const root = join(import.meta.dir, "..");
const source = readFileSync(
	join(root, "scripts/rebuild/04-capture-runtime.ts"),
	"utf8",
);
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
	const names = [
		"scripts/rebuild/04-capture-runtime.ts",
		"scripts/rebuild/13-runtime-capture-rows.ts",
		"scripts/rebuild/102-guest-runtime-capture.ts",
		"scripts/rebuild/lib/capture-cleanup.ts",
		"scripts/rebuild/lib/capture-safety.ts",
		"scripts/rebuild/lib/fixture-shell.ts",
		"scripts/rebuild/lib/guest-capture.ts",
		"scripts/rebuild/lib/runtime-capture-judges.ts",
	];

	test("no file of the capture names yen web, a link click, a diagnostic launch or the welcome banner", () => {
		const removed =
			/yen[ _]web|\bweb\b|terminal.?link|link phase|hand-?off|diagnos|welcome/gi;
		for (const name of names) {
			const found = readFileSync(join(root, name), "utf8").match(removed);
			expect(`${name}: ${[...new Set(found ?? [])].join(", ")}`).toBe(
				`${name}: `,
			);
		}
	});

	test("the capture runs only in a guest clone: without --guest it refuses and touches nothing", () => {
		const work = mkdtempSync(join(tmpdir(), "t278-guest-"));
		const r = spawnSync(
			"bun",
			[join(root, "scripts/rebuild/04-capture-runtime.ts"), "--work", work],
			{ encoding: "utf8", timeout: 20000 },
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("--guest");
		expect(readdirSync(work)).toEqual([]);
	}, 30000);

	test("every judged row reads a guest record", () => {
		expect(Object.keys(RUNTIME_CAPTURE_EVIDENCE).length).toBeGreaterThan(0);
		for (const path of Object.values(RUNTIME_CAPTURE_EVIDENCE))
			expect(path).toStartWith("rebuild/captures/guest/");
	});
});

describe("the probe sends no global command and the tree is read before zsh is replaced", () => {
	test("the fixture shell sends no System Events command and never names the copy by identifier", () => {
		// An activation request from a background process is not honored on
		// macOS 27 (guest records: `activate window` done, frontmost false),
		// and the harness may address only the copy's own path.
		const text = zshrc();
		expect(text).not.toContain("System Events");
		expect(text).not.toContain("application id");
		expect(text).not.toContain("osascript");
	});

	test("the harness acknowledges its tree snapshot", () => {
		const wait = source.slice(
			source.indexOf("function waitForProbe("),
			source.indexOf("function waitFor("),
		);
		const snap = wait.indexOf("tree = descendants(rootPid)");
		const ack = wait.indexOf("SNAPSHOT_ACK");
		expect(snap).toBeGreaterThanOrEqual(0);
		expect(ack).toBeGreaterThan(snap);
	});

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

	test("the probe always replaces zsh with sleep after the bounded wait", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const wait = probe.indexOf("_p1_wait_snapshot");
		const done = probe.lastIndexOf(': > "$P1_OUT/done"');
		const exec = probe.lastIndexOf("exec /bin/sleep 600");
		expect(probe.indexOf(': > "$P1_OUT/probe-env"')).toBeLessThan(wait);
		expect(wait).toBeLessThan(done);
		expect(done).toBeLessThan(exec);
		expect(probe.slice(wait, exec)).not.toContain("return");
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

	test("the probe runs the three calls through the stub on PATH", () => {
		const text = zshrc();
		expect(text).not.toContain('stub-bin/sudo"');
		expect(text).toContain('PATH="$P1_OUT/stub-bin:$PATH"');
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

	test("the line runs after the replay's last precmd call", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const replayEnd = probe.indexOf("_yen_fd=$_p1_osc_fd_saved");
		expect(replayEnd).toBeGreaterThanOrEqual(0);
		expect(probe.indexOf("yen_ps1_osc133_a=")).toBeGreaterThan(replayEnd);
	});

	test("the harness records the PS1 fact and not the replay fact that could never hold", () => {
		expect(source).toContain(
			'yen_osc133_ps1_has_a: shell.yen_ps1_osc133_a === "1"',
		);
		expect(source).not.toContain("yen_osc133_has_a:");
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

	test("the generator writes the digest into the record it commits", () => {
		const write = source.slice(source.indexOf("function writeCapture("));
		expect(write.replace(/\s+/g, "")).toContain(
			"consttext=canonicalJson(withFactsDigest({",
		);
	});
});

describe("exactly one probe window, and the probe waits for the harness's go", () => {
	function configText(): string {
		const fixture = makeFixture();
		try {
			return readFileSync(
				join(
					fixture.home,
					"Library/Application Support/com.yenchat.yen/config.yen",
				),
				"utf8",
			);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	}

	test("the fixture config leaves the app its first window", () => {
		expect(configText()).not.toContain("initial-window");
	});

	test("the window count asks the copy's own path for its terminal windows", () => {
		const target = { bundle: "/tmp/w/YENVerify.app", pid: 42 } as never;
		expect(appWindowCountScript(target)).toBe(
			'tell application "/tmp/w/YENVerify.app" to if it is running then count windows',
		);
	});

	test("operate counts windows after the launch and gives the go only for exactly one", () => {
		const operate = source.slice(
			source.indexOf("function operate("),
			source.indexOf("function descendantNames("),
		);
		const count = operate.indexOf("state.windowCount = copyWindowCount(state)");
		const refuse = operate.indexOf("if (state.windowCount !== 1)");
		const go = operate.indexOf("giveProbeGo(state)");
		expect(count).toBeGreaterThanOrEqual(0);
		expect(refuse).toBeGreaterThan(count);
		expect(go).toBeGreaterThan(refuse);
		expect(operate.slice(refuse, go)).toContain("throw new Error(");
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

	test("the probe runs nothing without a go", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const wait = probe.indexOf("_p1_wait_go || {");
		expect(wait).toBeGreaterThanOrEqual(0);
		expect(probe.indexOf("zsh_version=")).toBeGreaterThan(wait);
		expect(probe.slice(wait, probe.indexOf("\n", wait))).toContain(
			"exec /bin/sleep 600",
		);
	});

	test("the bash probe also waits for the go", () => {
		const fixture = makeFixture({ entryShell: "bash" });
		try {
			const rc = readFileSync(join(fixture.home, ".bashrc"), "utf8");
			expect(rc).toContain("_p1_bash_wait_go");
			const gate = rc.indexOf("_p1_bash_wait_go ||");
			expect(gate).toBeGreaterThanOrEqual(0);
			expect(gate).toBeLessThan(rc.indexOf('echo "bash_version='));
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});
});

describe("the operator snapshot is covered up to the launch", () => {
	test("a change between the before snapshot and the quiet window refuses before anything launches", () => {
		const capture = source.slice(
			source.indexOf("function captureRun("),
			source.indexOf("function main()"),
		);
		const before = capture.indexOf("const before = snapshotOperatorState();");
		const check = capture.indexOf("requireUnchangedSince(before);");
		const guard = capture.indexOf("session = beforeRun(");
		expect(before).toBeGreaterThanOrEqual(0);
		expect(check).toBeGreaterThan(before);
		expect(guard).toBeGreaterThan(check);
		expect(capture.slice(check, guard)).not.toContain("launch");
		expect(source).toContain(
			'import { requireUnchangedSince } from "./lib/pre-quiet";',
		);
	});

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

	test("the harness logs every waitFor, the probe wait and the window count", () => {
		const wait = source.slice(
			source.indexOf("function waitFor("),
			source.indexOf("function verifyPids("),
		);
		expect(wait).toContain("timedWait(label, check, ms, () => sleep(250))");
		expect(wait).toContain("console.log(result.line)");
		const probe = source.slice(
			source.indexOf("function waitForProbe("),
			source.indexOf("function waitFor("),
		);
		expect(probe).toContain(
			"RAN|runtime-wait|label=probe-completion limit_ms=${timeoutMs}",
		);
		for (const label of ["launch-pid", "relay-answer", "terminate"])
			expect(source).toContain(`"${label}"`);
		expect(source).toContain("RAN|runtime-wait|label=window-count");
	});
});
