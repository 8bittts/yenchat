// A zmx build stops at the first patch that does not apply. The patch step of
// `scripts/48-vendor-zmx.sh` runs here as the build runs it, with a `python3`
// function that fails at one call. A process per patch can exhaust the test timeout.

import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = readFileSync(
	join(import.meta.dir, "../scripts/48-vendor-zmx.sh"),
	"utf8",
);
const dir = mkdtempSync(join(tmpdir(), "yen-zmx-patch-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const functionText = (name: string) =>
	script.match(
		new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, "m"),
	)?.[0] ?? "";

/** The exit status of the build step, and the count of patches it tried. */
function patchesUntil(failing: number) {
	const calls = join(dir, "calls");
	writeFileSync(calls, "");
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			`set -e
patch_calls=0
call_file="$2"
python3() {
    printf '%s\\n' call >> "$call_file"
    patch_calls=$((patch_calls + 1))
    [ "$patch_calls" -ne ${failing} ]
}
${functionText("patch_anchor")}
${functionText("patch_zmx_source")}
build() { patch_zmx_source "$1" || return 1; echo built; }
built=$(build "$1") || exit 1
echo "$built"`,
			"_",
			dir,
			calls,
		],
		{ encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } },
	);
	const count = readFileSync(calls, "utf8").split("\n").length - 1;
	return { status: r.status, out: r.stdout, count };
}

test("a zmx build stops at the first patch that does not apply", () => {
	const whole = patchesUntil(0);
	expect(whole).toMatchObject({ status: 0, out: "built\n" });
	expect(whole.count).toBeGreaterThan(20);
	for (const failing of [1, 2, whole.count - 1, whole.count])
		expect(patchesUntil(failing)).toEqual({
			status: 1,
			out: "",
			count: failing,
		});
});
