import { describe, expect, test } from "bun:test";
import {
	ATTACH,
	CLEAR,
	DROPPED,
	EXIT,
	expectGone,
	MARK,
	REFUSED,
	remoteHarness,
	reports,
	transitions,
} from "./fixtures/sessions-remote-harness";

// The reconnecting mark a remote pane's CLI writes to its own terminal
// (_docs/01-architecture.md -> Persistent sessions -> Remote attach ->
// Reconnecting mark): OSC 9;4;4;0 while it waits to reconnect, OSC 9;4;0 once
// the connection is back and on every way out, and nothing unless the app
// asked for it.

const harness = remoteHarness();
const flag = { YEN_REMOTE_RECONNECT_MARK: "1" };

describe("yen sessions attach --host: the reconnecting mark", () => {
	test("a drop marks the pane until the connection is back, and no wait runs past 10 seconds without a fresh mark", () => {
		harness.plan([DROPPED, ...Array(5).fill(REFUSED), "1 0"]);
		const result = harness.sessions(
			ATTACH,
			harness.fakeSleep({ ...flag, YEN_SSH_RETRY_MAX_DELAY: "30" }),
		);
		expect(result.status, result.stderr).toBe(0);
		// The engine drops a report after 15 seconds, so the waits of 16 and 30
		// seconds are cut into steps. Each step, and each retry, has its mark.
		const steps = [1, 2, 4, 8, 10, 6, 10, 10, 10];
		expect(harness.sleeps()).toEqual(steps);
		const states = reports(result.stdout);
		expect(states.filter((state) => state === MARK)).toHaveLength(
			steps.length + 6,
		);
		// Signed in, dropped, signed in again.
		expect(transitions(result.stdout)).toEqual([CLEAR, MARK, CLEAR]);
	});

	test("--retry-unreachable marks the wait for a peer that never answered yet", () => {
		harness.plan([REFUSED, REFUSED, "1 0"]);
		const args = [...ATTACH, "--retry-unreachable"];
		const result = harness.sessions(args, flag);
		expect(result.status, result.stderr).toBe(0);
		expect(
			result.stderr.match(/cannot reach mini yet; retrying/g),
		).toHaveLength(2);
		expect(transitions(result.stdout)).toEqual([MARK, CLEAR]);
	});

	test.each([
		["a sign-in that fails", "0 255 Permission denied", EXIT.keyRequired],
		["an ended session", "1 1", EXIT.noSession],
	])("a stop on %s after a drop leaves no mark", (_name, failure, code) => {
		harness.plan([DROPPED, failure]);
		const result = harness.sessions(ATTACH, flag);
		expect(result.status, result.stderr).toBe(code);
		expect(transitions(result.stdout)).toEqual([CLEAR, MARK, CLEAR]);
	});

	test("without the app's flag nothing is written, whatever happens", () => {
		harness.plan([REFUSED, "1 255", REFUSED, "1 0"]);
		const result = harness.sessions([...ATTACH, "--retry-unreachable"]);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toBe("");
	});

	test.each([
		["SIGINT", 130],
		["SIGHUP", 129],
		["SIGTERM", 143],
	] as const)(
		"%s during the wait exits %d, ends the wait and clears the mark",
		async (signal, code) => {
			harness.plan([DROPPED, "1 0"]);
			const cli = harness.start(
				ATTACH,
				harness.fakeSleep({
					...flag,
					YEN_SSH_RETRY_MAX_DELAY: "30",
					FAKE_SLEEP_HANG: "1",
				}),
			);
			const sleeper = await harness.pid("sleep-pid");
			cli.kill(signal);
			expect(await cli.exited).toBe(code);
			await expectGone(sleeper);
			const stdout = await new Response(cli.stdout).text();
			expect(transitions(stdout)).toEqual([CLEAR, MARK, CLEAR]);
		},
	);
});
