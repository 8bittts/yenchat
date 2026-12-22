// The branding gate gives the reason of a refused Sparkle version, also when
// another line comes before it in the error output. It runs on a tree of links
// to this checkout in which only the version check is a stand-in.

import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, "..");
const LIBRARY = "scripts/lib/sparkle-runtime-floor.sh";
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

function gateWith(library: string) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "yen-branding-")));
	roots.push(root);
	const real = ["yen-terminal", "scripts", dirname(LIBRARY)];
	const mirror = (folder: string) => {
		mkdirSync(join(root, folder), { recursive: true });
		for (const name of readdirSync(join(repoRoot, folder))) {
			const path = join(folder, name);
			if (real.includes(path)) mirror(path);
			else if (path !== LIBRARY)
				symlinkSync(join(repoRoot, path), join(root, path));
		}
	};
	mirror(".");
	writeFileSync(join(root, LIBRARY), library);
	const r = spawnSync(
		"/bin/bash",
		[join(root, "scripts/04-verify-branding.sh")],
		{ encoding: "utf8" },
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test("names the reason after another line of the error output", () => {
	const r = gateWith(`SPARKLE_RUNTIME_FLOOR=1.0
assert_sparkle_runtime_floor() {
	echo "warning: a busy system" >&2
	echo "    ERROR: Sparkle 1.0 is below the floor" >&2
	return 1
}
`);
	expect(r.out).toContain("    X Sparkle 1.0 is below the floor\n");
	expect(r.status).toBe(1);
});

test("shows the output of a check that failed without a reason", () => {
	const r = gateWith(`SPARKLE_RUNTIME_FLOOR=1.0
assert_sparkle_runtime_floor() {
	echo "sed: resource temporarily unavailable" >&2
	return 1
}
`);
	expect(r.out).toContain(
		"    X Sparkle version check failed: sed: resource temporarily unavailable\n",
	);
	expect(r.status).toBe(1);
});
