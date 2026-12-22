// A reference root takes reference inputs (`_docs/16-rebuild.md` → Clean-root
// builds and maps): `24-declared-inputs.ts --vendor <dir>` names the vendored
// folder the root uses, and each pinned binary in it must carry its pin from
// rebuild/reference.json. Without --vendor the live vendor folder is used.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

const repoRoot = join(import.meta.dir, "..");
const LIVE = join(repoRoot, "yen-terminal/customizations/vendor");
const scratch: string[] = [];
const tmp = () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-root-vendor-"));
	scratch.push(dir);
	return dir;
};
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const manifestCheck = (extra: string[]) => {
	const r = spawnSync(
		process.execPath,
		["scripts/rebuild/24-declared-inputs.ts", "--check", ...extra],
		{ cwd: repoRoot, encoding: "utf8" },
	);
	return { status: r.status, output: `${r.stdout}${r.stderr}` };
};

/** An APFS clone of the live vendor folder, so a test can change one file. */
function cloneLive(): string {
	const dir = join(tmp(), "vendor");
	const r = spawnSync("/bin/cp", ["-cRp", LIVE, dir]);
	if (r.status !== 0) throw new Error("could not clone the vendor folder");
	return dir;
}

describe("the clean root's vendored folder", () => {
	const present = () =>
		requireGeneratedPath(
			join(LIVE, "btop/btop"),
			"the clean-root vendor check",
			"run scripts/14-vendor.sh",
		);

	test("a named folder that does not exist fails before anything else", () => {
		const r = manifestCheck(["--vendor", join(tmp(), "absent")]);
		expect(r.status).not.toBe(0);
		expect(r.output).toContain("is not a folder");
	});

	test("an empty named folder fails on the first pinned binary", () => {
		const r = manifestCheck(["--vendor", tmp()]);
		expect(r.status).not.toBe(0);
		expect(r.output).toContain(
			"vendored btop/btop does not carry its pinned digest",
		);
	});

	test("one changed byte in a named folder's binary fails on that binary", () => {
		if (!present()) return;
		const dir = cloneLive();
		const path = join(dir, "btop/btop");
		const bytes = readFileSync(path);
		const last = bytes.length - 1;
		bytes[last] = (bytes[last] ?? 0) ^ 0xff;
		rmSync(path);
		writeFileSync(path, bytes);
		const r = manifestCheck(["--vendor", dir]);
		expect(r.status).not.toBe(0);
		expect(r.output).toContain(
			"vendored btop/btop does not carry its pinned digest",
		);
	});

	test("without --vendor the manifest reads the live vendor folder", () => {
		if (!present()) return;
		const live = manifestCheck([]);
		const named = manifestCheck(["--vendor", LIVE]);
		expect(named).toEqual(live);
	});
});
