import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";

// A persistent pane receives early output, such as the first prompt, inside
// zmx's attach snapshot, written at the pane's narrow startup width. Unless the
// snapshot sends soft-wrapped rows unwrapped, the pane gets hard line breaks
// and cannot reflow them when it grows. scripts/48-vendor-zmx.sh patches zmx
// to unwrap; this runs the real vendored binary in a PTY and fails if a zmx
// bump undoes it.

const probe = join(import.meta.dir, "fixtures/zmx-snapshot-wrap.py");

describeWithZmx("zmx attach snapshot", (sessions, test) => {
	test("sends a soft-wrapped line unwrapped so the pane can reflow it", () => {
		const result = spawnSync(
			"python3",
			["-I", probe, zmx, sessions.directory],
			{ encoding: "utf8", env: sessions.environment() },
		);
		const out = `${result.stdout}${result.stderr}`;
		expect(out.trim().split("\n").at(-1)).toBe("UNWRAPPED");
		expect(result.status, out).toBe(0);
	});
});
