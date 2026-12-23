import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	ATTACH,
	DROPPED,
	expectGone,
	header,
	LIST,
	REFUSED,
	remoteHarness,
	sessionID,
	watchers,
} from "./fixtures/sessions-remote-harness";

// `yen sessions --host`, for what tests/172 leaves open: the rows and bytes a
// listing accepts, the reconnect backoff, and how a run stops on a signal
// (_docs/01-architecture.md -> Persistent sessions -> Remote attach).

const harness = remoteHarness();
const other = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";

describe("yen sessions list --host: rows", () => {
	test("keeps every state, a 12-digit start and a last row without a newline, and drops an empty directory or a 13-digit start", () => {
		harness.plan(["1 0"], {
			1: [
				header,
				`${sessionID}\tunreachable\t999999999999\t-`,
				`${other}\tdetached\t1\t`,
				`${other}\tdetached\t1000000000000\t/x`,
				`${other}\tattached\t1\t/Users/dev`,
			].join("\n"),
		});
		const result = harness.sessions(LIST);
		expect(result.stdout).toBe(
			[
				header,
				`${sessionID}\tunreachable\t999999999999\t-`,
				`${other}\tattached\t1\t/Users/dev`,
				"",
			].join("\n"),
		);
		expect(result.status).toBe(1);
	});

	test("replaces C1 control characters in a directory", () => {
		harness.plan(["1 0"], {
			1: `${header}\n${sessionID}\tdetached\t-\t/Users/dev/\u009b31mred\u0085x\n`,
		});
		const result = harness.sessions(LIST);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toBe(
			`${header}\n${sessionID}\tdetached\t-\t/Users/dev/?31mred?x\n`,
		);
	});
});

describe("yen sessions attach --host: statuses and backoff", () => {
	test("a remote status that no class covers is passed through", () => {
		harness.plan(["1 7"]);
		expect(harness.sessions(ATTACH).status).toBe(7);
		expect(harness.calls()).toHaveLength(1);
	});

	test("a dropped link is tried again with the same command, after 1 second and then twice as long each time up to 30, until it is back", () => {
		harness.plan([DROPPED, ...Array(6).fill(REFUSED), DROPPED, "1 0"]);
		// The harness sets a 0 cap; an empty value reads as unset, as the app runs it.
		const result = harness.sessions(
			ATTACH,
			harness.fakeSleep({ YEN_SSH_RETRY_MAX_DELAY: "" }),
		);
		expect(result.status, result.stderr).toBe(0);
		const delays = [1, 2, 4, 8, 16, 30, 30, 1];
		expect(harness.sleeps()).toEqual(delays);
		const told = result.stderr.matchAll(
			/lost the connection to mini; reconnecting in (\d+)s \(attempt (\d+),/g,
		);
		expect([...told].map((match) => match.slice(1).map(Number))).toEqual(
			delays.map((delay, i) => [delay, i < 7 ? i + 1 : 1]),
		);
		const [first, ...later] = harness.calls();
		for (const argv of later) expect(argv).toEqual(first ?? []);
	});

	test("a backoff cap that is no number is refused before ssh runs", () => {
		harness.plan(["1 0"]);
		const result = harness.sessions(ATTACH, { YEN_SSH_RETRY_MAX_DELAY: "x" });
		expect(result.status).toBe(2);
		expect(harness.calls()).toEqual([]);
	});

	test("an unusable temporary directory stops before ssh and leaves nothing behind", () => {
		const scratch = join(harness.root, "with space");
		mkdirSync(scratch);
		harness.plan(["1 0"], { 1: `${header}\n` });
		for (const args of [ATTACH, LIST]) {
			const result = harness.sessions(args, { TMPDIR: scratch });
			expect(result.status).toBe(1);
			expect(result.stderr).toContain("Unusable temporary directory");
		}
		expect(harness.calls()).toEqual([]);
		expect(readdirSync(scratch)).toEqual([]);
	});
});

describe("yen sessions --host: stopping on a signal", () => {
	test.each([
		["attach", "SIGINT", 130, ATTACH],
		["attach", "SIGHUP", 129, ATTACH],
		["attach", "SIGTERM", 143, ATTACH],
		// The app's deadline for a listing.
		["list", "SIGTERM", 143, LIST],
	] as const)(
		"%s on %s exits %d while ssh runs, ends ssh and its watcher, and removes the scratch directory",
		async (_, signal, code, args) => {
			harness.plan(["0 sleep60"]);
			const scratch = mkdtempSync(join(harness.root, "tmp-"));
			const cli = harness.start([...args], { TMPDIR: scratch });
			const ssh = await harness.pid("pid-1");
			cli.kill(signal);
			expect(await cli.exited).toBe(code);
			await expectGone(ssh);
			expect(watchers(scratch)).toBe(0);
			expect(readdirSync(scratch)).toEqual([]);
		},
	);

	test("SIGTERM ends the wait before a reconnect at once", async () => {
		harness.plan([DROPPED, "1 0"]);
		const cli = harness.start(
			ATTACH,
			harness.fakeSleep({
				YEN_SSH_RETRY_MAX_DELAY: "30",
				FAKE_SLEEP_HANG: "1",
			}),
		);
		const sleeper = await harness.pid("sleep-pid");
		const started = Date.now();
		cli.kill("SIGTERM");
		expect(await cli.exited).toBe(143);
		// The wait it cut short was 30 seconds.
		expect(Date.now() - started).toBeLessThan(20_000);
		await expectGone(sleeper);
		expect(harness.calls()).toHaveLength(1);
	});
});
