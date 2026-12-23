import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";
import { repoRoot } from "./fixtures/sessions-remote-harness";

// zmx v1.0.1 freed the caller-owned socket path with its post-fork C
// allocator when a session daemon shut down. Under ReleaseSafe that buffer
// came from a different allocator, so every ended session aborted with
// SIGABRT and left a crash report. Upstream f5d604e fixed it in v1.0.2; this
// ends real sessions of the vendored binary, through `zmx kill`
// and through a command that exits, and requires each daemon to exit 0 while
// a counter session stays up with the same shell.

const probe = join(repoRoot, "scripts/manual/36-zmx-shutdown-probe.py");

describeWithZmx("zmx session daemon shutdown", (sessions, test) => {
	test("every ended session daemon exits 0 and a running session survives", () => {
		// A distinct copy name keeps any crash report it leaves attributable.
		const copy = join(sessions.root, "zmxshuttest");
		copyFileSync(zmx, copy);
		const result = spawnSync(
			"python3",
			["-I", probe, copy, sessions.directory, "2"],
			{ encoding: "utf8", env: sessions.environment() },
		);
		const out = `${result.stdout}${result.stderr}`;
		expect(out.trim().split("\n").at(-1)).toBe(
			"SUMMARY daemons=3 ended=3 clean=3 aborted=0 unknown=0 counter_survived=True",
		);
		expect(result.status, out).toBe(0);
	}, 180_000);
});
