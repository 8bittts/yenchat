import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	ATTACH,
	EXIT,
	header,
	LIST,
	option,
	remoteHarness,
	sessionID,
} from "./fixtures/sessions-remote-harness";

// `yen sessions --host` against a fake ssh (tests/fixtures/fake-ssh.sh): the argv
// it builds, how it maps each failure class to an exit code, how it reads a
// listing, and which first attempts it retries (_docs/01-architecture.md ->
// Persistent sessions -> Remote attach).

const harness = remoteHarness();
const other = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";

describe("yen sessions --host: the ssh command", () => {
	test("list runs a fixed remote command and never asks a question", () => {
		harness.plan(["1 0"], { 1: `${header}\n` });
		const result = harness.sessions(LIST);
		expect(result.status, result.stderr).toBe(0);
		const argv = harness.firstCall();
		const remote = argv.at(-1) ?? "";
		expect(remote).toStartWith("exec /bin/sh -c '");
		expect(remote).toEndWith("' yen-remote list --porcelain");
		expect(remote).toContain(
			'for a in /Applications/YEN.app "$HOME/Applications/YEN.app"; do',
		);
		expect(option(argv, "BatchMode")).toBe("yes");
		expect(argv).toContain("-T");
	});

	test("attach asks for a tty, may ask a question, and leaves no file behind", () => {
		const scratch = mkdtempSync(join(harness.root, "tmp-"));
		harness.plan(["1 0"]);
		const result = harness.sessions(ATTACH, { TMPDIR: scratch });
		expect(result.status, result.stderr).toBe(0);
		const argv = harness.firstCall();
		expect(argv.at(-1)).toEndWith(` yen-remote attach ${sessionID}`);
		expect(argv).toContain("-t");
		expect(option(argv, "BatchMode")).toBeUndefined();
		expect(option(argv, "PermitLocalCommand")).toBe("yes");
		expect(option(argv, "LocalCommand")).toMatch(
			/^\/usr\/bin\/touch \/[A-Za-z0-9._/-]+$/,
		);
		expect(readdirSync(scratch)).toEqual([]);
	});

	test.each([
		"scratch",
		`../${sessionID}`,
		`${sessionID};id`,
		sessionID.replaceAll("-", " "),
		"-oProxyCommand=sh",
	])("refuses the session id %j before running ssh", (id) => {
		harness.plan(["1 0"]);
		const result = harness.sessions(["attach", "--host", "mini", "--", id]);
		expect(result.status).toBe(EXIT.usage);
		expect(harness.calls()).toEqual([]);
	});

	test("kill takes no --host", () => {
		harness.plan(["1 0"]);
		const result = harness.sessions(["kill", "--host", "mini", sessionID]);
		expect(result.status).toBe(EXIT.usage);
		expect(harness.calls()).toEqual([]);
	});

	test("the help names --retry-unreachable and every exit code", () => {
		const { stdout } = harness.sessions(["--help"]);
		expect(stdout).toContain("--retry-unreachable");
		const codes = [...stdout.matchAll(/(?:^| ) (1\d) [A-Za-z]/gm)];
		expect(codes.map((match) => Number(match[1]))).toEqual(
			Object.values(EXIT).filter((code) => code !== EXIT.usage),
		);
	});
});

const trustKey = "run 'ssh mini' once and accept the key";
const addKey = "run 'ssh-copy-id mini' once";
const unreachable = "yen sessions: cannot reach mini";

describe("yen sessions --host: failure classes", () => {
	test.each([
		["Host key verification failed.", EXIT.firstConnection, trustKey],
		// Measured against a loopback sshd with PubkeyAuthentication no: an
		// unknown host key fails first, a trusted one then asks for a password.
		["dev@mini: Permission denied (password).", EXIT.keyRequired, addKey],
		[
			"Received disconnect from 100.64.0.2 port 22:2: Too many authentication failures",
			EXIT.keyRequired,
			addKey,
		],
		[
			"dev@mini: No more authentication methods to try.",
			EXIT.keyRequired,
			addKey,
		],
		[
			"ssh: connect to host mini port 22: Connection refused",
			EXIT.unreachable,
			unreachable,
		],
		[
			"ssh: Could not resolve hostname mini: nodename nor servname provided, or not known",
			EXIT.unreachable,
			unreachable,
		],
		[
			"Host key for mini has changed and you have requested strict checking.",
			EXIT.hostKeyChanged,
			"YEN will not connect until known_hosts is fixed",
		],
	])("ssh failing with %j exits %d", (message, code, advice) => {
		for (const args of [LIST, ATTACH]) {
			harness.next();
			harness.plan([`0 255 ${message}`]);
			const result = harness.sessions(args);
			expect(result.status).toBe(code);
			expect(result.stderr).toContain(message);
			expect(result.stderr).toContain(advice);
			// A first attach is reported once, not retried.
			expect(harness.calls()).toHaveLength(1);
		}
	});

	test("a peer without YEN exits 12", () => {
		harness.plan(["1 127"]);
		const listed = harness.sessions(LIST);
		expect(listed.status).toBe(EXIT.notInstalled);
		expect(listed.stderr).toContain("YEN is not installed on mini");
	});

	test("a peer whose YEN predates yen sessions exits 13", () => {
		harness.plan(["1 1"], {
			1: "\u001b[38;2;234;179;8mUnknown command:\u001b[0m \u001b[1msessions\u001b[0m\n",
		});
		expect(harness.sessions(LIST).status).toBe(EXIT.tooOld);
	});

	test("attaching to a session the peer does not have exits 14", () => {
		harness.plan(["1 1"]);
		const result = harness.sessions(ATTACH);
		expect(result.status).toBe(EXIT.noSession);
		expect(result.stderr).toContain(
			`could not attach session ${sessionID} on mini`,
		);
	});
});

describe("yen sessions --host: listing", () => {
	test("passes well-formed rows through and drops the rest", () => {
		harness.plan(["1 0"], {
			1: [
				"Welcome to my shell",
				header,
				`${sessionID}\tdetached\t1795380150\t/Users/dev/project`,
				`${other}\tattached\t-\t/Users/dev/\u001b]0;pwned\u0007x\tfuture-field`,
				"not-a-uuid\tdetached\t1\t/x",
				`${sessionID}\trunning\t1\t/x`,
				`${sessionID}\tdetached\tsoon\t/x`,
				"",
			].join("\n"),
		});
		const result = harness.sessions(LIST);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("mini reported a listing error");
		expect(result.stdout).toBe(
			[
				header,
				`${sessionID}\tdetached\t1795380150\t/Users/dev/project`,
				`${other}\tattached\t-\t/Users/dev/?]0;pwned?x`,
				"",
			].join("\n"),
		);
	});

	test("the table keeps the peer's paths absolute", () => {
		const directory = join(harness.sshDir, "project");
		harness.plan(["1 0"], {
			1: `${header}\n${sessionID}\tdetached\t-\t${directory}\n`,
		});
		const result = harness.sessions(["list", "--host", "mini"]);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout.trim().split("\n").at(-1)?.split(/\s+/)).toEqual([
			sessionID,
			"detached",
			"-",
			directory,
		]);
	});

	test("the table of an empty peer says that there are no sessions", () => {
		harness.plan(["1 0"], { 1: `${header}\n` });
		const result = harness.sessions(["list", "--host", "mini"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toBe("No persistent sessions.\n");
	});
});

describe("yen sessions attach --host --retry-unreachable", () => {
	test.each([
		["0 255 dev@mini: Permission denied (publickey).", EXIT.keyRequired],
		["0 255 Host key verification failed.", EXIT.firstConnection],
		["1 127", EXIT.notInstalled],
	])("a first attempt that fails with %j still stops at once", (line, code) => {
		harness.plan([line, "1 0"]);
		const result = harness.sessions([...ATTACH, "--retry-unreachable"]);
		expect(result.status, result.stderr).toBe(code);
		expect(harness.calls()).toHaveLength(1);
	});

	test("belongs to attach --host only", () => {
		harness.plan(["1 0"]);
		for (const args of [["attach", sessionID], LIST]) {
			const result = harness.sessions([...args, "--retry-unreachable"]);
			expect(result.status).toBe(EXIT.usage);
			expect(result.stderr).toContain("--retry-unreachable");
		}
		expect(harness.calls()).toEqual([]);
	});
});
