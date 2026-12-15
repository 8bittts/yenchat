import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedPid, pidIn } from "./fixtures/pid";
import {
	expectGone,
	type PidProbe,
	waitForFile,
} from "./fixtures/sessions-remote-harness";

// A fake writes its pid with `echo "$$" > file`, so the file exists empty for
// a moment. Read then, the pid was 0, and signaling pid 0 signals the reader's
// own process group: a stress run lost test workers to that SIGKILL. No case
// here signals a real process; the probe records what would have been sent.

const dir = mkdtempSync(join(tmpdir(), "yen-pid-guard-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function recordingProbe(): PidProbe & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		alive: (pid) => {
			calls.push(`alive ${pid}`);
			return true;
		},
		kill: (pid, signal) => {
			calls.push(`kill ${pid} ${signal}`);
		},
	};
}

describe("the remote harness reads and ends a fake's pid safely", () => {
	test("a pid file that stays empty is refused, not read as pid 0", async () => {
		const path = join(dir, "empty-pid");
		writeFileSync(path, "");
		await expect(waitForFile(path)).rejects.toThrow("no pid in");
	}, 15_000);

	test("a pid file that is filled after it appears gives the pid", async () => {
		const path = join(dir, "late-pid");
		writeFileSync(path, "");
		setTimeout(() => writeFileSync(path, "4242\n"), 300);
		expect(await waitForFile(path)).toBe(4242);
	}, 15_000);

	test.each([0, -1, 1, Number.NaN, 1.5])(
		"expectGone refuses pid %p before it looks at or signals anything",
		async (pid) => {
			const probe = recordingProbe();
			await expect(expectGone(pid, probe)).rejects.toThrow("not a pid");
			expect(probe.calls).toEqual([]);
		},
	);
});

describe("a pid read from a file or output", () => {
	test("is the number when the text is only digits above 1", () => {
		expect(pidIn(" 4242\n")).toBe(4242);
		expect(checkedPid(2)).toBe(2);
	});

	test.each(["", "\n", "0", "1", "-3", "12a", "1.5", "4242 4243"])(
		"is refused for %p",
		(text) => {
			expect(() => pidIn(text)).toThrow("not a pid");
		},
	);
});
