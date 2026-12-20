// The runtime capture in a guest clone (`_docs/16-rebuild.md` → Captures):
// the fixture's guest mode, the pane relay that carries the copy's own
// dictionary from its first pane, the guest record's place and marker, and
// the runner's steps, which send no Apple event over SSH and run no python3.

import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import {
	captureSteps,
	GUEST_TOOL_PATHS,
	type GuestMode,
	runIdOf,
} from "../scripts/rebuild/102-guest-runtime-capture";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";
import {
	GUEST_CAPTURE_DIR,
	guestArgsRefusal,
	guestCaptureBlock,
	guestCapturePath,
	parseRelayAnswer,
	RELAY_ANSWER,
	RELAY_REQUEST,
	withoutWebFacts,
} from "../scripts/rebuild/lib/guest-capture";

const FAKE_YEN = `#!/bin/sh
printf 'TERM_PROGRAM=%s %s\\n' "$TERM_PROGRAM" "$*" >> "$P1_YEN_LOG"
exit 0
`;

const SETSID_ZSH = [
	"/usr/bin/perl",
	"-MPOSIX",
	"-e",
	"POSIX::setsid(); exec @ARGV",
	"/bin/zsh",
	"-i",
];

function waitForFile(path: string, ms: number): boolean {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (existsSync(path)) return true;
		Bun.sleepSync(100);
	}
	return existsSync(path);
}

/** Run the fixture's zsh probe against a fake yen; return what the fake saw. */
function runProbe(
	guest: boolean,
	beforeGo?: (out: string) => void,
): { calls: string[]; shell: string } {
	const fixture = makeFixture({ guest });
	const bin = mkdtempSync(join(tmpdir(), "p289-bin-"));
	const log = join(bin, "calls.log");
	writeFileSync(join(bin, "yen"), FAKE_YEN);
	chmodSync(join(bin, "yen"), 0o755);
	writeFileSync(log, "");
	writeFileSync(join(fixture.out, "web-target"), "/fake/yenverify\n");
	writeFileSync(join(fixture.out, "tree-snapshot"), "");
	// setsid drops the controlling terminal, so the probe's /dev/tty queries
	// fail at once instead of writing to the terminal that runs the tests.
	const child = Bun.spawn(SETSID_ZSH, {
		env: {
			HOME: fixture.home,
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			ZDOTDIR: fixture.zdotdir,
			P1_OUT: fixture.out,
			P1_YEN_LOG: log,
			YEN_BIN_DIR: bin,
			TERM_PROGRAM: "yen",
		},
		stdin: "ignore",
		stdout: "ignore",
		stderr: "ignore",
	});
	try {
		beforeGo?.(fixture.out);
		writeFileSync(join(fixture.out, "probe-go"), "probe\n");
		expect(waitForFile(join(fixture.out, "done"), 30000)).toBe(true);
		return {
			calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
			shell: readFileSync(join(fixture.out, "shell.txt"), "utf8"),
		};
	} finally {
		child.kill();
		rmSync(fixture.home, { recursive: true, force: true });
		rmSync(bin, { recursive: true, force: true });
	}
}

describe("guest fixture", () => {
	test("guest mode keeps the configured first window and writes the guest flag", () => {
		const guest = makeFixture({ guest: true });
		const host = makeFixture();
		try {
			const config = (home: string) =>
				readFileSync(
					join(home, "Library/Application Support/com.yenchat.yen/config.yen"),
					"utf8",
				);
			expect(config(guest.home)).not.toContain("initial-window = false");
			expect(existsSync(join(guest.out, "guest"))).toBe(true);
			expect(readFileSync(join(guest.out, "relay"), "utf8")).toContain(
				'/usr/bin/osascript "$P1_OUT/relay-req"',
			);
			expect(existsSync(join(host.out, "relay"))).toBe(false);
			expect(config(host.home)).toContain("initial-window = false");
			expect(existsSync(join(host.out, "guest"))).toBe(false);
		} finally {
			rmSync(guest.home, { recursive: true, force: true });
			rmSync(host.home, { recursive: true, force: true });
		}
	});

	test("the guest probe sends no web command and runs yen reload from the pane", () => {
		const { calls, shell } = runProbe(true);
		expect(calls.filter((c) => / web /.test(` ${c} `))).toEqual([]);
		expect(calls).toContain("TERM_PROGRAM=other reload");
		expect(calls).toContain("TERM_PROGRAM=yen reload");
		expect(calls.some((c) => c.startsWith("TERM_PROGRAM=yen pane cwd "))).toBe(
			true,
		);
		expect(shell).toContain("yen_reload_own_exit=0");
	}, 60000);

	test("the host probe keeps its web sequence and never signals with yen reload", () => {
		const { calls, shell } = runProbe(false);
		expect(calls.some((c) => / web /.test(` ${c} `))).toBe(true);
		expect(calls).toContain("TERM_PROGRAM=other reload");
		expect(calls).not.toContain("TERM_PROGRAM=yen reload");
		expect(shell).not.toContain("yen_reload_own_exit=");
	}, 60000);

	test("the pane relay answers a request before the go, only in guest mode", () => {
		let answer = "";
		runProbe(true, (out) => {
			writeFileSync(join(out, `${RELAY_REQUEST}.part`), "return 7\n");
			renameSync(join(out, `${RELAY_REQUEST}.part`), join(out, RELAY_REQUEST));
			expect(waitForFile(join(out, RELAY_ANSWER), 20000)).toBe(true);
			answer = readFileSync(join(out, RELAY_ANSWER), "utf8");
		});
		expect(parseRelayAnswer(answer)).toEqual({ status: 0, stdout: "7" });
		let hostAnswered = true;
		runProbe(false, (out) => {
			writeFileSync(join(out, RELAY_REQUEST), "return 7\n");
			hostAnswered = waitForFile(join(out, RELAY_ANSWER), 3000);
		});
		expect(hostAnswered).toBe(false);
	}, 120000);
});

describe("guest capture helpers", () => {
	test("a guest record lives apart from the host records", () => {
		expect(GUEST_CAPTURE_DIR).toBe("rebuild/captures/guest");
		expect(guestCapturePath("reference", false, "zsh")).toBe(
			"rebuild/captures/guest/reference-runtime.json",
		);
		expect(guestCapturePath("candidate", false, "zsh")).toBe(
			"rebuild/captures/guest/candidate-runtime.json",
		);
		expect(guestCapturePath("candidate", true, "zsh")).toBe(
			"rebuild/captures/guest/candidate-runtime-sessions-on.json",
		);
		expect(guestCapturePath("candidate", false, "bash")).toBe(
			"rebuild/captures/guest/candidate-runtime-bash.json",
		);
		expect(() => guestCapturePath("reference", true, "zsh")).toThrow();
	});

	test("the guest capture block says guest and stays provisional while a run problem stands", () => {
		const clean = guestCaptureBlock([], "candidate");
		expect(clean.host).toBe("guest");
		expect(clean.provisional).toBe(false);
		expect(String(clean.isolation_proof)).toContain(
			"rebuild/guest/isolation/candidate.json",
		);
		const failed = guestCaptureBlock(["the probe did not finish"], "reference");
		expect(failed.provisional).toBe(true);
		expect(failed.run_problems).toEqual(["the probe did not finish"]);
	});

	test("web and link facts never reach a guest record", () => {
		expect(
			withoutWebFacts({
				yen_web_status: {},
				yen_web_open_exit: 0,
				yen_terminal_link_defaults_off: true,
				yen_reload_other_exit: 1,
				yen_pane_cwd_exit: 0,
			}),
		).toEqual({ yen_reload_other_exit: 1, yen_pane_cwd_exit: 0 });
	});

	test("a relay answer without its exit line is unread", () => {
		expect(parseRelayAnswer("1\nrelay_exit=0\n")).toEqual({
			status: 0,
			stdout: "1",
		});
		expect(parseRelayAnswer("execution error\nrelay_exit=1\n")).toEqual({
			status: 1,
			stdout: "execution error",
		});
		expect(parseRelayAnswer("1\n").status).toBeNull();
	});

	test("--guest takes a pushed copy and refuses every host source and mode", () => {
		const base = ["--guest", "--role", "candidate", "--copy", "/x/Y.app"];
		expect(guestArgsRefusal(base)).toBeNull();
		expect(guestArgsRefusal(["--work", "/w"])).toBeNull();
		expect(guestArgsRefusal(["--guest", "--role", "candidate"])).toContain(
			"--copy",
		);
		expect(guestArgsRefusal(["--guest", "--copy", "/x/Y.app"])).toContain(
			"--role",
		);
		const extras: [string, string][] = [
			["--tar", "/t"],
			["--app", "/a"],
			["--dmg", "/d"],
			["--diagnose", "P1"],
			["--control", "5"],
		];
		for (const [flag, value] of extras)
			expect(guestArgsRefusal([...base, flag, value])).toContain(flag);
		expect(guestArgsRefusal(["--copy", "/x/Y.app"])).toContain("--guest");
	});
});

describe("guest runtime capture runner", () => {
	const modes: [GuestMode, string][] = [
		[{ role: "reference", sessionsOn: false, entryShell: "zsh" }, "rc-ref"],
		[{ role: "candidate", sessionsOn: false, entryShell: "zsh" }, "rc-off"],
		[{ role: "candidate", sessionsOn: true, entryShell: "zsh" }, "rc-on"],
		[{ role: "candidate", sessionsOn: false, entryShell: "bash" }, "rc-bash"],
	];

	test("the pushed sources hold every module the guest harness imports", () => {
		const root = resolve(import.meta.dir, "..");
		const seen = new Set<string>();
		const stack = [join(root, "scripts/rebuild/04-capture-runtime.ts")];
		while (stack.length > 0) {
			const file = stack.pop() as string;
			if (seen.has(file)) continue;
			seen.add(file);
			const text = readFileSync(file, "utf8");
			for (const m of text.matchAll(/from\s+"(\.[^"]+)"/g)) {
				const base = resolve(dirname(file), m[1] as string);
				const found = [base, `${base}.ts`].find(
					(p) => existsSync(p) && p.endsWith(".ts"),
				);
				if (found) stack.push(found);
			}
		}
		const outside = [...seen]
			.map((f) => relative(root, f))
			.filter(
				(f) => !GUEST_TOOL_PATHS.some((p) => f === p || f.startsWith(`${p}/`)),
			);
		expect(outside).toEqual([]);
	});

	test("each of the four runs has its own clone id", () => {
		for (const [mode, id] of modes) expect(runIdOf(mode)).toBe(id);
	});

	test("no step sends an Apple event or runs python3, and the capture runs 04 in guest mode", () => {
		for (const [mode] of modes) {
			const steps = captureSteps("0".repeat(64), "1".repeat(64), mode);
			for (const s of steps) {
				expect(s.script).not.toContain("osascript");
				expect(s.script).not.toContain("python3");
			}
			const capture = steps.find((s) => s.name === "rc-capture")?.script ?? "";
			expect(capture).toContain("04-capture-runtime.ts --guest");
			expect(capture).toContain(`--role ${mode.role}`);
			expect(capture.includes("--sessions on")).toBe(mode.sessionsOn);
			expect(capture.includes("--entry-shell bash")).toBe(
				mode.entryShell === "bash",
			);
		}
	});

	test("the release domain is read before the launch and after the run", () => {
		const steps = captureSteps("0".repeat(64), "1".repeat(64), {
			role: "candidate",
			sessionsOn: false,
			entryShell: "zsh",
		});
		const tools = steps.find((s) => s.name === "rc-tools")?.script ?? "";
		const logs = steps.find((s) => s.name === "rc-logs")?.script ?? "";
		for (const [script, when] of [
			[tools, "before"],
			[logs, "after"],
		] as const) {
			expect(script).toContain(`domain_state ${when}`);
		}
		const capture = steps.find((s) => s.name === "rc-capture")?.script ?? "";
		expect(tools.indexOf("domain_state before")).toBeGreaterThan(-1);
		expect(capture).not.toContain("domain_state");
	});

	test("the log step keeps the Accessibility requests and the reload signal lines", () => {
		const logs =
			captureSteps("0".repeat(64), "1".repeat(64), {
				role: "candidate",
				sessionsOn: false,
				entryShell: "zsh",
			}).find((s) => s.name === "rc-logs")?.script ?? "";
		expect(logs).toContain("kTCCServiceAccessibility");
		expect(logs).toContain("com.yenchat.yenverify");
		expect(logs).toContain("reloading configuration in response to SIGUSR2");
		expect(logs).toContain("Install Command Line Developer Tools");
	});
});
