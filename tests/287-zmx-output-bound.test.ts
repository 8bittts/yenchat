import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// Upstream zmx queues a session's output without a limit: the daemon appends
// every pty read to each client's queue and the attach client appends every
// message to its stdout queue, and each partial write moves the whole queue.
// A reader that stops or slows (a napping app, a slow remote attach) grows
// both queues by tens of MB a second and starves the machine.
// scripts/48-vendor-zmx.sh bounds both queues, so the program waits as it
// would on a plain terminal while the leader reads. A client that falls
// behind is redrawn from the visible session screen, with its modes reset
// first. A leader that takes nothing stops holding the pty after 1 s when
// another client reads, and after 30 s when it is alone; 4 MiB of what it
// misses wait for it, and past that it is redrawn too. This runs the real
// vendored binary in a PTY and fails if a zmx bump undoes it.

const repoRoot = join(import.meta.dir, "..");
const zmx = join(repoRoot, "yen-terminal/customizations/vendor/zmx/zmx");
const probe = join(import.meta.dir, "fixtures/zmx-output-bound.py");

type Mode =
	| "stopped"
	| "two"
	| "two-pause"
	| "leader-pause"
	| "lag"
	| "leader-stop"
	| "leader-full"
	| "leader-change"
	| "leaders-many"
	| "record"
	| "leader-gone"
	| "three"
	| "kill"
	| "modes"
	| "modes-alt"
	| "stall"
	| "end";

function runProbe(mode: Mode, pane: "open" | "closed" = "open"): string {
	// A short absolute directory: a Unix socket path caps at 104 bytes.
	const socketDir = mkdtempSync("/tmp/yzb-");
	try {
		const result = spawnSync("python3", ["-I", probe, zmx, socketDir, mode], {
			encoding: "utf8",
			env: { ...process.env, HOME: socketDir, PANE: pane },
			timeout: 150_000,
		});
		const out = `${result.stdout}${result.stderr}`;
		expect(result.status, out).toBe(0);
		return out;
	} finally {
		rmSync(socketDir, { recursive: true, force: true });
	}
}

function expectPass(mode: Mode, pane: "open" | "closed" = "open"): void {
	if (
		!requireGeneratedPath(
			zmx,
			"the zmx output bound check",
			"run scripts/48-vendor-zmx.sh",
		)
	)
		return;
	const out = runProbe(mode, pane);
	expect(out.trim().split("\n").at(-1), out).toBe("PASS");
}

describe("zmx output queues", () => {
	test("stay bounded while the only reader stops, then deliver every line in order", () => {
		expectPass("stopped");
	}, 180_000);

	test("let the leader read every line while a second client is stalled, with the stalled side bounded", () => {
		expectPass("two");
	}, 180_000);

	test("let a leader that pauses read every line while a second client is stalled", () => {
		expectPass("two-pause");
	}, 180_000);

	test("give a leader that paused while a second client read every line it missed", () => {
		expectPass("leader-pause");
	}, 180_000);

	test("redraw a lagging client with the screen only: no line twice, and the session screen at the end", () => {
		expectPass("lag");
	}, 180_000);

	test("keep a second client fed when the leader stops reading, and redraw the leader when it reads again", () => {
		expectPass("leader-stop");
	}, 180_000);

	test("keep 4 MiB for a leader that stops, redraw it after them, and give the memory back", () => {
		expectPass("leader-full");
	}, 180_000);

	test("give a leader every line it missed when a second client types while it is behind", () => {
		expectPass("leader-change");
	}, 180_000);

	test("bound the output kept for 6 clients that led in turn and stopped, then bring each up to date", () => {
		expectPass("leaders-many");
	}, 180_000);

	test("remove the terminal's record when its session ends", () => {
		expectPass("record");
	}, 180_000);

	test("let the program and a second client go on when the leader never reads again", () => {
		expectPass("leader-gone");
	}, 180_000);

	test("give a slow leader every line beside a slow client and one that never reads", () => {
		expectPass("three");
	}, 180_000);

	test("end the daemon within 3 s of zmx kill while the reader is stopped", () => {
		expectPass("kill");
	}, 180_000);

	test("end the client and the daemon within 3 s when the pane closes under a stopped reader", () => {
		expectPass("kill", "closed");
	}, 180_000);

	test("switch off in a redraw the modes and alternate screen the program left during the skipped output", () => {
		expectPass("modes");
	}, 180_000);

	test("redraw a lagging client into the alternate screen with the primary screen and cursor under it", () => {
		expectPass("modes-alt");
	}, 180_000);

	test("let the program run on when the only reader has taken nothing for 30 s, then redraw it", () => {
		expectPass("stall");
	}, 180_000);

	test("redraw a lagging client before a session that ends closes it", () => {
		expectPass("end");
	}, 180_000);
});
