// The loopback SSH peer (`_docs/09-quality.md` → Loopback SSH Peer) must run
// on a Mac without the Command Line Tools, as the guest base is: its pty probe
// uses the system perl and /usr/bin/script, never python3.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

describe("the private sshd", () => {
	/** What sshd makes of the config the script writes; `-T` opens no port. */
	test("gives the throwaway home and reads nothing in the user's ~/.ssh", () => {
		const base = mkdtempSync(join(tmpdir(), "yen-loopback-"));
		try {
			const text = readFileSync(SCRIPT, "utf8");
			const between = (from: string, to: string) => {
				const start = text.indexOf(from);
				const end = text.indexOf(to, start);
				expect(start).toBeGreaterThan(-1);
				expect(end).toBeGreaterThan(start);
				return text.slice(start, end + to.length);
			};
			const run = spawnSync(
				"/bin/bash",
				[
					"-c",
					`set -eu
base="$1"; home="$base/h"; port=22022
${between("ssh-keygen -q", '"$base/authorized_keys"')}
${between('cat > "$base/sshd_config"', "\nEOF\n")}
/usr/sbin/sshd -T -f "$base/sshd_config"`,
					"loopback",
					base,
				],
				{ encoding: "utf8", env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" } },
			);
			expect(run.stderr).toBe("");
			const options = run.stdout
				.split("\n")
				.map((line) => line.replace(/^\S+/, (name) => name.toLowerCase()));
			expect(options).toContain("listenaddress 127.0.0.1:22022");
			expect(options).toContain("permituserrc no");
			expect(options).toContain("permituserenvironment no");
			expect(options).toContain(`setenv HOME=${base}/h`);
			expect(readFileSync(join(base, "authorized_keys"), "utf8")).toMatch(
				/^ssh-ed25519 /,
			);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});
