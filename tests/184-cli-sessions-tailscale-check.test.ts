import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	ATTACH,
	alive,
	CLEAR,
	EXIT,
	expectGone,
	LIST,
	MARK,
	REFUSED,
	remoteHarness,
	reports,
	transitions,
	watchers,
} from "./fixtures/sessions-remote-harness";

// A Tailscale SSH `check` rule whose approval is due holds sign-in and sends
// the control server's text, with a per-connection link, as an auth banner
// (ssh/tailssh/tailssh.go, clientAuth). The fake ssh's check-* steps stand in
// for it. A listing must stop at once with its own exit code and never show
// the link; an attach must show the link in its pane while it waits. A step
// that holds for 60 seconds outlasts the harness's limit for a run, so a run
// that waits for it fails.

const harness = remoteHarness();
const link = "login.tailscale.com/a/0123456789ab";
const advice =
	"run 'ssh mini' once in a terminal and approve it in the browser";
const linksShown = (stderr: string) => stderr.split(link).length - 1;

/// A TMPDIR for one run, so that its temporary files and its watcher show.
function scratch() {
	const tmp = join(harness.sshDir, "tmp");
	mkdirSync(tmp);
	return tmp;
}

/// No trace of a run is left: its ssh, its watcher, its temporary directory.
async function expectNoTrace(tmp: string) {
	await expectGone(await harness.pid("pid-1"));
	expect(watchers(tmp)).toBe(0);
	expect(readdirSync(tmp)).toEqual([]);
}

describe("yen sessions list --host: a pending Tailscale SSH check", () => {
	test("stops at once with 17 and the step, without the link", async () => {
		const TMPDIR = scratch();
		harness.plan(["0 check-hold60"]);
		const result = harness.sessions(LIST, { TMPDIR });
		expect(result.status, result.stderr).toBe(EXIT.checkRequired);
		expect(result.stderr).toContain(
			"yen sessions: mini asks for a Tailscale SSH check;",
		);
		expect(result.stderr).toContain(advice);
		expect(linksShown(result.stderr)).toBe(0);
		expect(result.stdout).toBe("");
		await expectNoTrace(TMPDIR);
	});

	test("a denied or expired check is 17, not a key sign-in problem", () => {
		harness.plan(["0 check-deny"]);
		const result = harness.sessions(LIST);
		expect(result.status, result.stderr).toBe(EXIT.checkRequired);
		expect(result.stderr).toContain(advice);
		expect(linksShown(result.stderr)).toBe(0);
	});
});

describe("yen sessions attach --host: a pending Tailscale SSH check", () => {
	test("the pane shows the link while ssh waits for the approval", async () => {
		const TMPDIR = scratch();
		harness.plan(["0 check-hold60"]);
		const cli = harness.start(ATTACH, { TMPDIR });
		const decoder = new TextDecoder();
		let shown = "";
		for await (const chunk of cli.stderr) {
			shown += decoder.decode(chunk);
			if (shown.includes(link)) break;
		}
		expect(shown).toContain(`To authenticate, visit: https://${link}`);
		expect(alive(await harness.pid("pid-1"))).toBe(true);
		expect(watchers(TMPDIR)).toBe(1);
		cli.kill("SIGTERM");
		expect(await cli.exited).toBe(143);
		await expectNoTrace(TMPDIR);
	});

	// OpenSSH gives up on a held sign-in after ServerAliveInterval x
	// ServerAliveCountMax, 30 seconds with YEN's options, long before the
	// check's 30 minutes. The pane must keep waiting for the approval.
	test("a check that outlasts ssh's sign-in timeout goes on after the approval, and only a newly due check shows a link again", () => {
		harness.plan(["1 check-timeout1", "1 check-drop1", "1 check-pass1"]);
		const result = harness.sessions(ATTACH);
		expect(result.status, result.stderr).toBe(0);
		expect(harness.calls()).toHaveLength(3);
		expect(linksShown(result.stderr)).toBe(2);
		expect(result.stderr).toContain("lost the connection to mini");
		expect(result.stderr).not.toContain("timed out");
		expect(result.stderr).not.toContain(advice);
	});

	test("an approval that lets the next connection in at once still shows the link once", () => {
		harness.plan(["1 check-timeout1", "1 check-pass0"]);
		const result = harness.sessions(ATTACH);
		expect(result.status, result.stderr).toBe(0);
		expect(harness.calls()).toHaveLength(2);
		expect(linksShown(result.stderr)).toBe(1);
	});

	test("a check that is due after the wait limit of an approved one gets a wait of its own", () => {
		harness.plan(["1 check-drop0", REFUSED, REFUSED, "1 check-pass1"]);
		// The reconnect waits of 1, 2 and 3 seconds outlast the limit.
		const result = harness.sessions(ATTACH, {
			YEN_SSH_CHECK_WAIT: "5",
			YEN_SSH_RETRY_MAX_DELAY: "3",
		});
		expect(result.status, result.stderr).toBe(0);
		expect(linksShown(result.stderr)).toBe(2);
	});

	test("a check denied after ssh's sign-in timeout ends the attach with 17", () => {
		harness.plan(["1 check-timeout1", "1 check-deny"]);
		const result = harness.sessions(ATTACH);
		expect(result.status, result.stderr).toBe(EXIT.checkRequired);
		expect(result.stderr).toContain(advice);
		expect(harness.calls()).toHaveLength(2);
	});

	test.each([
		["while ssh waits", ["0 check-hold60"], "1"],
		["across ssh's own timeouts", Array(20).fill("1 check-timeout1"), "2"],
	])(
		"a check still pending past the wait limit ends the attach with 17 (%s)",
		(_, plan, seconds) => {
			harness.plan(plan);
			const result = harness.sessions(ATTACH, { YEN_SSH_CHECK_WAIT: seconds });
			expect(result.status, result.stderr).toBe(EXIT.checkRequired);
			expect(result.stderr).toContain(advice);
			expect(linksShown(result.stderr)).toBe(1);
		},
	);
});

describe("yen sessions attach --host: a pending check and the reconnecting mark", () => {
	const flag = { YEN_REMOTE_RECONNECT_MARK: "1" };

	test("a check during a reconnect keeps the mark up past the engine's 15 seconds, then clears it on sign-in", () => {
		// The watcher counts the lines ssh wrote on every look after the banner;
		// a slow `wc` stands for a busy Mac, where each look takes longer.
		const bin = join(harness.sshDir, "slow-bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "wc"),
			'#!/bin/bash\n/bin/sleep 0.3\nexec /usr/bin/wc "$@"\n',
			{ mode: 0o755 },
		);
		// The approval comes after 14 seconds, past the 10-second renewal.
		harness.plan(["1 255", "1 check-pass14"]);
		const result = harness.sessions(ATTACH, {
			...flag,
			PATH: `${bin}:${process.env.PATH}`,
		});
		expect(result.status, result.stderr).toBe(0);
		expect(harness.calls()).toHaveLength(2);
		expect(linksShown(result.stderr)).toBe(1);
		expect(transitions(result.stdout)).toEqual([CLEAR, MARK, CLEAR]);
		// Two from the backoff wait, and at least one while the check held.
		expect(
			reports(result.stdout).filter((state) => state === MARK).length,
		).toBeGreaterThanOrEqual(3);
	});

	test("a denied check after a drop clears the mark and exits 17", () => {
		harness.plan(["1 255", "1 check-deny"]);
		const result = harness.sessions(ATTACH, flag);
		expect(result.status, result.stderr).toBe(EXIT.checkRequired);
		expect(transitions(result.stdout)).toEqual([CLEAR, MARK, CLEAR]);
	});

	test("a check on the first attempt is not a reconnect and writes no mark", () => {
		// Held past the 10-second renewal, so a renewal would show.
		harness.plan(["1 check-pass11"]);
		const result = harness.sessions(ATTACH, flag);
		expect(result.status, result.stderr).toBe(0);
		expect(harness.calls()).toHaveLength(1);
		expect(linksShown(result.stderr)).toBe(1);
		expect(reports(result.stdout)).not.toContain(MARK);
	});

	test("the watcher ends at sign-in while ssh stays", async () => {
		const TMPDIR = scratch();
		harness.plan(["1 sleep60"]);
		const cli = harness.start(ATTACH, { ...flag, TMPDIR });
		try {
			const ssh = await harness.pid("pid-1");
			const end = Date.now() + 20_000;
			while (watchers(TMPDIR) > 0 && Date.now() < end) await Bun.sleep(100);
			expect(watchers(TMPDIR)).toBe(0);
			expect(alive(ssh)).toBe(true);
		} finally {
			cli.kill("SIGTERM");
			await cli.exited;
		}
	});
});
