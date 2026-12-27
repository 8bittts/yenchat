import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// The engine inside zmx answers a version query with upstream's name when a
// caller gives it a way to reply. zmx gives it none: an attached terminal
// answers for itself, and a session without one answers DA1 and DA2 alone.

const zmx = join(
	import.meta.dir,
	"../yen-terminal/customizations/vendor/zmx/zmx",
);

test("a session without a terminal answers DA1, and does not name its engine", () => {
	if (
		!requireGeneratedPath(
			zmx,
			"the zmx terminal name check",
			"run scripts/48-vendor-zmx.sh",
		)
	)
		return;
	// A short absolute directory: a Unix socket path caps at 104 bytes.
	const dir = mkdtempSync("/tmp/yzn-");
	const env = {
		NODE_ENV: "test" as const,
		PATH: "/usr/bin:/bin",
		HOME: dir,
		ZMX_DIR: dir,
	};
	const run = (...args: string[]) =>
		spawnSync(zmx, args, { encoding: "utf8", env, timeout: 60_000 });
	const answer = (query: string) => {
		const out = join(dir, "answer");
		// The read ends 2 s after the last byte, and `mv` marks the end.
		const ask = `stty raw -echo min 0 time 20; printf '${query}'; cat > ${out}.part; mv ${out}.part ${out}`;
		const started = run("run", "s", "-d", "/bin/sh", "-c", ask);
		expect(started.status, started.stderr).toBe(0);
		for (let i = 0; i < 300; i++) {
			const read = spawnSync("/bin/cat", [out], { encoding: "latin1" });
			if (read.status === 0) {
				rmSync(out);
				run("kill", "s");
				return read.stdout;
			}
			Bun.sleepSync(100);
		}
		throw new Error(`no answer file; ${readFileSync(`${out}.part`, "latin1")}`);
	};
	try {
		expect(answer("\\033[>q\\033[>0q\\033[c")).toBe("\x1b[?62;22c");
	} finally {
		run("kill", "s");
		rmSync(dir, { recursive: true, force: true });
	}
}, 120_000);
