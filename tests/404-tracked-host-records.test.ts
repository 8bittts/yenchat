// Two records of the old app-generation pipeline stop binding the tracked
// host (`_docs/16-rebuild.md` → Tracked host): the `via` field of
// `host-inherited` is recorded text that no check resolves against a file,
// and the patch lock that pinned every pipeline input is gone.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadPlan } from "../scripts/rebuild/53-tracked-host";
import { gitBlobId } from "../scripts/rebuild/lib/tracked-diff";
import {
	agreementFindings,
	hostPlan,
	INHERITED_DIR,
} from "../scripts/rebuild/lib/tracked-host";

const root = join(import.meta.dir, "..");

describe("the via field is recorded text", () => {
	test("a via that names a file and line that do not exist passes the check", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-404-"));
		try {
			const path = "macos/Sources/A.swift";
			const text = "let a = 1\n";
			mkdirSync(dirname(join(dir, INHERITED_DIR, path)), { recursive: true });
			writeFileSync(join(dir, INHERITED_DIR, path), text);
			const via = ["step:scripts/lib/overlay-phases/99-gone.sh:4242"];
			const plan = hostPlan({
				admission: [
					{ id: "ADM-1", order: 1, files: [path], tests: [], resources: [] },
				],
				sources: new Map([
					[
						path,
						{
							path,
							origin: "inherited",
							mechanisms: [],
							targets: ["YEN"],
							link: false,
						},
					],
				]),
				inherited: new Map([
					[
						path,
						{
							path,
							use: "unchanged",
							upstream_blob: gitBlobId(Buffer.from(text)),
							upstream_path: path,
							via,
						},
					],
				]),
				retired: [],
				blobAt: (p) =>
					existsSync(join(dir, p))
						? gitBlobId(readFileSync(join(dir, p)))
						: null,
			});
			expect(plan.map((f) => f.via)).toEqual([via]);
			expect(
				agreementFindings({ root: dir, plan, retired: [], tree: null }),
			).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the plan carries each committed via unchanged", () => {
		const rows = new Map(
			readFileSync(join(root, "rebuild/rows/host-inherited.jsonl"), "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as { path: string; via: string[] })
				.map((r) => [r.path, r.via]),
		);
		const inherited = loadPlan(root).plan.filter((f) =>
			f.cls.startsWith("inherited"),
		);
		expect(inherited.length).toBeGreaterThan(200);
		for (const f of inherited)
			expect(`${f.path} ${JSON.stringify(f.via)}`).toBe(
				`${f.path} ${JSON.stringify(rows.get(f.path))}`,
			);
	});
});

describe("the patch lock is retired", () => {
	test("the lock file and every reader and writer of it are gone", () => {
		expect(existsSync(join(root, "rebuild/duties/patch-lock.json"))).toBe(
			false,
		);
		const r = spawnSync(
			"git",
			[
				"grep",
				"-n",
				"-e",
				"patch-lock",
				"-e",
				"PATCH_LOCK",
				"-e",
				"lockBody",
				"-e",
				"48-two-pipelines.ts --lock",
				"--",
				"scripts",
				"tests",
				":!tests/404-tracked-host-records.test.ts",
			],
			{ cwd: root, encoding: "utf8" },
		);
		expect(`${r.status} ${r.stdout}`).toBe("1 ");
	});
});
