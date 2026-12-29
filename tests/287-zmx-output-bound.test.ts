import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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

type Sample = "normal" | "slow" | "missing";

function runProbe(
	mode: Mode,
	pane: "open" | "closed" = "open",
	sample: Sample = "normal",
	second: "ready" | "late" = "ready",
): string {
	// A short absolute directory: a Unix socket path caps at 104 bytes.
	const socketDir = mkdtempSync("/tmp/yzb-");
	try {
		const env = {
			...process.env,
			HOME: socketDir,
			PANE: pane,
			PATH: process.env.PATH,
			SECOND: second,
		};
		if (mode === "record") {
			writeFileSync(
				join(socketDir, "footprint"),
				`#!/bin/sh
echo "$4" >> "$HOME/measurements" || exit 1
exec /usr/bin/footprint "$@"
`,
				{ mode: 0o700 },
			);
			env.PATH = `${socketDir}:${process.env.PATH}`;
		} else if (sample !== "normal") {
			writeFileSync(
				join(socketDir, "footprint"),
				`#!/bin/sh
if mkdir "$HOME/sampling" 2>/dev/null; then
  touch "$HOME/sampled" || exit 2
  ${sample === "missing" ? "exit 1" : '/usr/bin/footprint "$@" || exit 1'}
  sleep 4
  exit $?
fi
exec /usr/bin/footprint "$@"
`,
				{ mode: 0o700 },
			);
			env.PATH = `${socketDir}:${process.env.PATH}`;
		}
		const result = spawnSync("python3", ["-I", probe, zmx, socketDir, mode], {
			encoding: "utf8",
			env,
			timeout: 150_000,
		});
		const out = `${result.stdout}${result.stderr}`;
		expect(result.status, out).toBe(sample === "missing" ? 2 : 0);
		if (sample !== "normal")
			expect(existsSync(join(socketDir, "sampled"))).toBe(true);
		if (mode === "record") {
			const pids = readFileSync(join(socketDir, "measurements"), "utf8")
				.trim()
				.split("\n");
			expect(new Set(pids).size, out).toBe(3);
		}
		return out;
	} finally {
		rmSync(socketDir, { recursive: true, force: true });
	}
}

function expectProbe(
	mode: Mode,
	pane: "open" | "closed" = "open",
	sample: Sample = "normal",
	second: "ready" | "late" = "ready",
): void {
	if (
		!requireGeneratedPath(
			zmx,
			"the zmx output bound check",
			"run scripts/48-vendor-zmx.sh",
		)
	)
		return;
	const out = runProbe(mode, pane, sample, second);
	if (sample === "missing") {
		expect(out).toContain("NO-FOOTPRINT");
		return;
	}
	expect(out.trim().split("\n").at(-1), out).toBe("PASS");
}

describe("zmx output queues", () => {
	test("stay bounded while the only reader stops, then deliver every line in order", () => {
		expectProbe("stopped");
	}, 180_000);

	test("let the leader read every line while a second client is stalled, with the stalled side bounded", () => {
		expectProbe("two");
	}, 180_000);

	test("let a leader that pauses read every line while a second client is stalled", () => {
		expectProbe("two-pause");
	}, 180_000);

	test("give a leader that paused while a second client read every line it missed", () => {
		expectProbe("leader-pause");
	}, 180_000);

	test("give both every line when the second client gets no processor time for 2 s", () => {
		expectProbe("leader-pause", "open", "normal", "late");
	}, 180_000);

	test("keep the second reader active during a slow memory sample", () => {
		expectProbe("leader-pause", "open", "slow");
	}, 180_000);

	test("reject a missing memory sample even if later readings succeed", () => {
		expectProbe("stopped", "open", "missing");
	}, 180_000);

	test("redraw a lagging client with the screen only: no line twice, and the session screen at the end", () => {
		expectProbe("lag");
	}, 180_000);

	test("keep a second client fed when the leader stops reading, and redraw the leader when it reads again", () => {
		expectProbe("leader-stop");
	}, 180_000);

	test("keep 4 MiB for a leader that stops, redraw it after them, and give the memory back", () => {
		expectProbe("leader-full");
	}, 180_000);

	test("give a leader every line it missed when a second client types while it is behind", () => {
		expectProbe("leader-change");
	}, 180_000);

	test("bound the output kept for 6 clients that led in turn and stopped, then bring each up to date", () => {
		expectProbe("leaders-many");
	}, 180_000);

	test("remove the terminal's record when its session ends", () => {
		expectProbe("record");
	}, 180_000);

	test("let the program and a second client go on when the leader never reads again", () => {
		expectProbe("leader-gone");
	}, 180_000);

	test("give a slow leader every line beside a slow client and one that never reads", () => {
		expectProbe("three");
	}, 180_000);

	test("end the daemon within 3 s of zmx kill while the reader is stopped", () => {
		expectProbe("kill");
	}, 180_000);

	test("end the client and the daemon within 3 s when the pane closes under a stopped reader", () => {
		expectProbe("kill", "closed");
	}, 180_000);

	test("switch off in a redraw the modes and alternate screen the program left during the skipped output", () => {
		expectProbe("modes");
	}, 180_000);

	test("redraw a lagging client into the alternate screen with the primary screen and cursor under it", () => {
		expectProbe("modes-alt");
	}, 180_000);

	test("let the program run on when the only reader has taken nothing for 30 s, then redraw it", () => {
		expectProbe("stall");
	}, 180_000);

	test("redraw a lagging client before a session that ends closes it", () => {
		expectProbe("end");
	}, 180_000);
});
