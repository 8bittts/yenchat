// The loopback SSH peer (`_docs/09-quality.md` → Loopback SSH Peer) must run
// on a Mac without the Command Line Tools, as the guest base is: its pty probe
// uses the system perl and /usr/bin/script, never python3.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts/manual/35-verify-remote-attach-loopback.sh");
const PROBE = join(ROOT, "scripts/manual/35-remote-attach-probe.pl");
const OLD_PROBE = join(ROOT, "scripts/manual/35-remote-attach-probe.py");

describe("loopback pty probe", () => {
	test("the loopback script runs the perl probe and no python", () => {
		const text = readFileSync(SCRIPT, "utf8");
		expect(text).not.toMatch(/python/);
		expect(text).toContain(
			'probe="$repo/scripts/manual/35-remote-attach-probe.pl"',
		);
		expect(text).toMatch(/\/usr\/bin\/perl "\$probe"/);
		expect(existsSync(OLD_PROBE)).toBe(false);
	});

	test("the probe gets its terminal from /usr/bin/script and parses", () => {
		const text = readFileSync(PROBE, "utf8");
		expect(text).toContain("'/usr/bin/script', '-q', '-F', '/dev/null'");
		expect(text).not.toMatch(/python|IO::Pty|IO::Tty/);
		const parsed = spawnSync("/usr/bin/perl", ["-c", PROBE], {
			encoding: "utf8",
		});
		expect(parsed.status).toBe(0);
	});

	test("the probe refuses a cut it does not know", () => {
		const run = spawnSync(
			"/usr/bin/perl",
			[PROBE, "/usr/bin/false", "id", "1", "sideways", "/dev/null"],
			{ encoding: "utf8" },
		);
		expect(run.status).not.toBe(0);
		expect(run.stderr).toContain("usage:");
	});
});
