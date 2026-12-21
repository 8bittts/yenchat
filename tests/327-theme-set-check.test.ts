import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The two theme generators as the lead runs them (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest, the `117-theme-set.ts` paragraph): 117's `--check` reads committed records only and passes
// while the guest records are awaited; 116's `--check` fails closed without
// the engine mirror, naming why.

const ROOT = join(import.meta.dir, "..");
const run = (args: string[]) =>
	spawnSync("bun", args, { cwd: ROOT, encoding: "utf8" });

describe("the theme generators' checks", () => {
	test("117 --check judges the committed records and writes nothing", () => {
		const before = spawnSync("git", ["status", "--porcelain", "rebuild"], {
			cwd: ROOT,
			encoding: "utf8",
		}).stdout;
		const r = run(["scripts/rebuild/117-theme-set.ts", "--check"]);
		expect({ status: r.status, err: r.stderr }).toEqual({ status: 0, err: "" });
		expect(r.stdout).toMatch(
			/^RAN\|theme-set\|records=\d of 2 rows=1228 pass=\d+ offline=1226\/1226 live=\d+\/\d+ findings=0$/m,
		);
		const after = spawnSync("git", ["status", "--porcelain", "rebuild"], {
			cwd: ROOT,
			encoding: "utf8",
		}).stdout;
		expect(after).toBe(before);
	}, 60_000);

	test("116 --check without the mirror fails and names the reason", () => {
		const absent = join(mkdtempSync(join(tmpdir(), "yen-327-")), "mirror");
		const r = run([
			"scripts/rebuild/116-upstream-themes.ts",
			"--mirror",
			absent,
			"--check",
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"FAIL cannot read the upstream themes: no engine mirror",
		);
		expect(r.stderr).toMatch(
			/^FAIL\|upstream-themes\|files=1243 .* findings=1$/m,
		);
	}, 60_000);
});
