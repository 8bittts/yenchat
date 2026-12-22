import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `browse` runs the bundled Yazi only with the bundled config: a config that
// the user keeps for their own Yazi can name plugins the bundle does not hold.

const WRAPPER = join(
	import.meta.dir,
	"../yen-terminal/customizations/bin/browse",
);

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the wrapper from a copy of the bundle's folder shape. */
function browse(withConfig: boolean, ...args: string[]) {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-browse-")));
	const resources = join(dir, "YEN.app/Contents/Resources");
	const mine = join(dir, "mine");
	for (const d of [join(resources, "bin"), mine])
		mkdirSync(d, { recursive: true });
	if (withConfig) mkdirSync(join(resources, "yazi-config"));
	copyFileSync(WRAPPER, join(resources, "bin/browse"));
	const standIn = (path: string, name: string) =>
		writeFileSync(
			path,
			`#!/bin/bash\nprintf '%s\\n' ${name} "$YAZI_CONFIG_HOME" "\${PATH%%:*}" "$@"\n`,
			{ mode: 0o755 },
		);
	standIn(join(resources, "bin/yazi"), "bundled");
	standIn(join(mine, "yazi"), "other");
	const r = spawnSync("/bin/bash", [join(resources, "bin/browse"), ...args], {
		encoding: "utf8",
		env: {
			NODE_ENV: "test",
			PATH: `${mine}:/usr/bin:/bin`,
			YAZI_CONFIG_HOME: mine,
		},
		timeout: 15_000,
	});
	return { resources, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("runs the bundled Yazi on the bundled config, whatever the user's shell sets", () => {
	const r = browse(true, "--cwd-file=/tmp/a b", "/tmp");
	expect([r.status, r.stderr]).toEqual([0, ""]);
	expect(r.stdout.split("\n")).toEqual([
		"bundled",
		join(r.resources, "yazi-config"),
		join(r.resources, "bin"),
		"--cwd-file=/tmp/a b",
		"/tmp",
		"",
	]);
});

test("stops with a message when the bundled config is missing", () => {
	const r = browse(false);
	expect([r.status, r.stdout]).toEqual([1, ""]);
	expect(r.stderr).toContain("yazi config not found at");
});
