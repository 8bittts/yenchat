// The patch lock that pinned every input of the old app-generation pipeline is
// gone (`_docs/16-rebuild.md` → Tracked host).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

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
