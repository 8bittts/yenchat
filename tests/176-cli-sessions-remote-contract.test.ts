import { describe, expect, test } from "bun:test";
import {
	ATTACH,
	DROPPED,
	EXIT,
	header,
	LIST,
	option,
	remoteHarness,
	sessionID,
} from "./fixtures/sessions-remote-harness";

// The remote attach contract in _docs/01-architecture.md -> Persistent sessions
// -> Remote attach and _docs/04-security.md -> Remote Attach Threat Model: the
// targets the CLI refuses, the exact ssh options on both connections, the bytes
// it replays, what it hands ssh on stdin, and the remote command on the peer.

const harness = remoteHarness();

/// Every option the contract fixes for every connection, with its value.
const fixedOptions: Record<string, string> = {
	RemoteCommand: "none",
	ConnectTimeout: "10",
	ServerAliveInterval: "10",
	ServerAliveCountMax: "3",
	ControlMaster: "no",
	ControlPath: "none",
	ForwardAgent: "no",
	ForwardX11: "no",
	ClearAllForwardings: "yes",
};

/// What OpenSSH prints first and last for a known host whose key no longer matches.
const changedHostKey =
	"@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.\n";

describe("yen sessions --host: every connection's ssh options", () => {
	test.each([
		["list", LIST],
		["attach", ATTACH],
	])(
		"%s passes the fixed options with their values and no host key override",
		(_, args) => {
			harness.plan(["1 0"], { 1: `${header}\n` });
			const result = harness.sessions(args);
			expect(result.status, result.stderr).toBe(0);
			const argv = harness.firstCall();
			for (const [name, value] of Object.entries(fixedOptions)) {
				expect(option(argv, name), name).toBe(value);
			}
			for (const weakened of [
				"StrictHostKeyChecking",
				"UserKnownHostsFile",
				"GlobalKnownHostsFile",
				"UpdateHostKeys",
				"CheckHostIP",
			]) {
				expect(option(argv, weakened), weakened).toBeUndefined();
			}
			// Nothing follows the fixed remote command.
			const dashes = argv.indexOf("--");
			expect(argv).toHaveLength(dashes + 3);
			expect(argv[dashes + 1]).toBe("mini");
		},
	);

	test("a listing hands ssh no stdin, and an attach hands it the terminal's", () => {
		harness.plan(["1 0"], { 1: `${header}\n` });
		expect(
			harness.sessions(LIST, { FAKE_SSH_CAPTURE_STDIN: "1" }, "typed\n").status,
		).toBe(0);
		expect(harness.stdinOf(1)).toBe("");

		harness.next();
		harness.plan(["1 0"]);
		expect(
			harness.sessions(ATTACH, { FAKE_SSH_CAPTURE_STDIN: "1" }, "typed\n")
				.status,
		).toBe(0);
		expect(harness.stdinOf(1)).toBe("typed\n");
	});
});

describe("yen sessions --host: ssh failure text", () => {
	test("a changed host key is 15, not a key to accept", () => {
		harness.plan(["0 255"], {}, { 1: changedHostKey });
		const result = harness.sessions(LIST);
		expect(result.status).toBe(EXIT.hostKeyChanged);
		expect(result.stderr).not.toContain("accept the key");
	});

	test("a reconnect that meets a changed key stops with 15", () => {
		harness.plan([DROPPED, "0 255", "1 0"], {}, { 2: changedHostKey });
		const result = harness.sessions(ATTACH);
		expect(result.status).toBe(EXIT.hostKeyChanged);
		expect(harness.calls()).toHaveLength(2);
	});

	test("a peer that lists in another format version says so", () => {
		harness.plan(["1 0"], { 1: "yen-sessions\t2\n" });
		const result = harness.sessions(LIST);
		expect(result.status).toBe(EXIT.tooOld);
		expect(result.stderr).toContain(
			"YEN on mini lists sessions in another format version; update YEN on both Macs",
		);
	});

	test.each([
		["list", LIST],
		["attach", ATTACH],
	])("%s replays ssh's stderr without control characters", (_, args) => {
		const hostile =
			"ssh: connect to host mini: \u001b]0;pwned\u0007 \u009b31mred\r\n";
		harness.plan(["0 255"], {}, { 1: hostile });
		const result = harness.sessions(args);
		expect(result.status).toBe(EXIT.unreachable);
		expect(result.stderr).toContain(
			"ssh: connect to host mini: ?]0;pwned? ?31mred\n",
		);
		for (const byte of ["\u001b", "\u0007", "\u009b", "\r"]) {
			expect(result.stderr.includes(byte), JSON.stringify(byte)).toBe(false);
		}
	});

	test("a peer's stderr before its header is replayed without control characters", () => {
		harness.plan(["1 1"], {}, { 1: "zsh: \u001b[2Jcleared \u009d8;;x\n" });
		const result = harness.sessions(LIST);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("zsh: ?[2Jcleared ?8;;x");
		expect(result.stderr.includes("\u001b")).toBe(false);
		expect(result.stderr.includes("\u009d")).toBe(false);
	});
});

describe("yen sessions --host: the remote command on the peer", () => {
	test.each(["/bin/zsh", "/bin/bash", "/bin/sh"])(
		"the login shell %s runs the peer's YEN with only YEN's own words",
		(shell) => {
			for (const [args, words, output] of [
				[LIST, "list --porcelain", `${header}\n`],
				[ATTACH, `attach ${sessionID}`, "attached\n"],
			] as const) {
				harness.next();
				harness.plan(["1 exec"]);
				const result = harness.sessions([...args], {
					YEN_REMOTE_APP: harness.peerApp(
						`[[ "$*" == "sessions ${words}" ]] || exit 9\nprintf '%s' '${output}'`,
					),
					FAKE_SSH_LOGIN_SHELL: shell,
				});
				expect(result.status, result.stderr).toBe(0);
				expect(result.stdout).toBe(output);
			}
		},
	);

	test("variables the peer's startup files export never reach its YEN", () => {
		const app = harness.peerApp(
			[
				"for name in YEN_LIB YEN_RESOURCES YEN_CMD_DIR ZMX_SESSION; do",
				'  [[ -z "${!name:-}" ]] || { echo "$name leaked" >&2; exit 8; }',
				"done",
				"printf 'yen-sessions\\t1\\n'",
			].join("\n"),
		);
		harness.plan(["1 exec"]);
		const result = harness.sessions(LIST, {
			YEN_REMOTE_APP: app,
			FAKE_SSH_LOGIN_SHELL: "/bin/bash",
			FAKE_SSH_REMOTE_EXPORTS: [
				"YEN_LIB=/Users/dev/stale/lib",
				"YEN_RESOURCES=/Users/dev/stale/Resources",
				"YEN_CMD_DIR=/Users/dev/stale/commands",
				`ZMX_SESSION=${sessionID}`,
			].join("\n"),
		});
		expect(result.stderr).not.toContain("leaked");
		expect(result.status, result.stderr).toBe(0);
	});

	test.each(["relative/YEN.app", "/Users/dev/YEN copy.app", "/x;id/YEN.app"])(
		"YEN_REMOTE_APP %j is refused before ssh runs",
		(app) => {
			harness.plan(["1 0"], { 1: `${header}\n` });
			for (const args of [LIST, ATTACH]) {
				const result = harness.sessions(args, { YEN_REMOTE_APP: app });
				expect(result.status).toBe(EXIT.usage);
				expect(result.stderr).toContain(
					"YEN_REMOTE_APP must be an absolute path",
				);
			}
			expect(harness.calls()).toEqual([]);
		},
	);
});

describe("yen sessions --host: targets the app also refuses", () => {
	const usable = (target: string, env: Record<string, string> = {}) => {
		harness.next();
		harness.plan(["1 0"], { 1: `${header}\n` });
		const args = ["list", "--porcelain", "--host", target];
		const { status } = harness.sessions(args, env);
		const calls = harness.calls();
		if (status === 0) return calls[0]?.at(-2) === target;
		expect(status, target).toBe(EXIT.usage);
		expect(calls, target).toEqual([]);
		return false;
	};

	test.each([
		"",
		"-oProxyCommand=sh",
		"-user@mini",
		"user@-oProxyCommand=sh",
		"@mini",
		"mini other",
		"mini\nother",
		"mini;id",
		"$(id)",
		"`id`",
		"mini_host",
		"mini-",
		"mini.",
		"mini..ts.net",
		"mini:22",
		"fd7a:115c:a1e0::1;id",
		"fd7a:115c:a1e0:0:0:0:0:0:1",
		`fd7a:115c:a1e0:${"0:".repeat(12)}:1`,
		`${"u".repeat(65)}@mini`,
		`${"a".repeat(64)}.example.ts.net`,
		`${"a.".repeat(126)}aa`,
	])("refuses %j before running ssh", (target) => {
		expect(usable(target)).toBe(false);
	});

	test("refuses letters outside ASCII under a UTF-8 locale", () => {
		const targets = [
			"m\u00efni",
			"\uff4d\uff49",
			"mini\u202etxt",
			"d\u00e9v@mini",
		];
		const LC_ALL = "en_US.UTF-8";
		expect(targets.filter((target) => usable(target, { LC_ALL }))).toEqual([]);
	});

	test("refuses a bad target for attach too", () => {
		harness.plan(["1 0"]);
		const target = "-oProxyCommand=sh";
		const result = harness.sessions(["attach", "--host", target, sessionID]);
		expect(result.status).toBe(EXIT.usage);
		expect(result.stderr).toContain("is not a host name or address");
		expect(harness.calls()).toEqual([]);
	});

	test("accepts names, addresses and users, up to their longest form", () => {
		const targets = [
			"mini",
			"dev.name@mini-2.example.ts.net",
			"100.64.0.1",
			"fd7a:115c:a1e0::1",
			"fd7a:115c:a1e0:0:0:0:0:1",
			`${"u".repeat(64)}@mini`,
			`${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`,
		];
		expect(targets.filter((target) => !usable(target))).toEqual([]);
	});
});
