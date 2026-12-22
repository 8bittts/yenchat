import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The engine starts each pane from the app's process environment and wraps a
// pane in zmx when that environment marks it (`src/termio/yen_session.zig`).
// `PersistentSessions.prepare` can only remove a marker from the pane's own
// variables, so an app that was started with one would put a pane with an
// explicit command into the session it names, where it outlives the app. The
// app removes both variables before `main`, which is before `yen_init` takes
// its view of the environment.
//
// ZMX_SESSION_PREFIX goes with them: zmx puts it in front of every session
// name, and the app finds, ends and reaps a session by its pane's UUID alone.

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const STARTUP =
	"yen-terminal/overlays/macos/Sources/App/YENMinimumSystemVersion.m";
const MARKERS = ["YEN_PERSISTENT_SESSION", "YEN_PERSISTENT_SESSION_ZMX"];
const temp = mkdtempSync(join(tmpdir(), "yen-250-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** The environment names that `main` sees in a program with the app's startup file. */
function namesInMain(name: string, flags: string[]): string[] {
	const program = join(temp, name);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["clang", "-framework", "Foundation", ...flags, join(ROOT, STARTUP)],
			...["-x", "c", "-", "-o", program],
		],
		{
			encoding: "utf8",
			input:
				"#include <stdio.h>\nextern char **environ;\nint main(void) { for (char **e = environ; *e; e++) puts(*e); return 0; }\n",
		},
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(program, [], {
		encoding: "utf8",
		env: {
			NODE_ENV: "test",
			YEN_PERSISTENT_SESSION: "11111111-2222-4333-8444-555555555555",
			YEN_PERSISTENT_SESSION_ZMX: "/usr/bin/true",
			YEN_PERSISTENT_SESSION_OTHER: "stays",
			ZMX_DIR: "/stays",
			ZMX_SESSION_PREFIX: "work-",
		},
	});
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout
		.split("\n")
		.map((line) => line.split("=")[0] as string)
		.filter((n) => /^(?:YEN_|ZMX_)/.test(n))
		.sort();
}

describe("a session variable in the app's own environment", () => {
	test("is gone before main, and every other variable stays", () => {
		expect(namesInMain("app", [])).toEqual([
			"YEN_PERSISTENT_SESSION_OTHER",
			"ZMX_DIR",
		]);
	});

	test("is the pair of names that the app sets and the engine reads", () => {
		const startup = read(STARTUP);
		const app = read(
			"yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
		);
		const engine = read("yen-terminal/overlays/src/termio/yen_session.zig");
		const named = (text: string, key: string) =>
			new RegExp(`\\b${key}\\b[^"\\n]*= "([^"]+)"`).exec(text)?.[1];
		expect([
			named(app, "environmentKey"),
			named(app, "binaryEnvironmentKey"),
		]).toEqual(MARKERS);
		expect([named(engine, "env_key"), named(engine, "zmx_key")]).toEqual(
			MARKERS,
		);
		expect(
			[...startup.matchAll(/unsetenv\("([^"]+)"\)/g)].map((m) => m[1]),
		).toEqual([...MARKERS, "ZMX_SESSION_PREFIX"]);
	});

	test("is no business of the thumbnail helpers, which share the file", () => {
		expect(read("scripts/lib/build-thumb.sh")).toMatch(
			/xcrun clang [^\n]*-DYEN_HELPER=1 [^\n]*\\\n[^\n]*YENMinimumSystemVersion\.m/,
		);
		expect(namesInMain("helper", ["-DYEN_HELPER=1"])).toEqual([
			...MARKERS.slice(0, 1),
			"YEN_PERSISTENT_SESSION_OTHER",
			...MARKERS.slice(1),
			"ZMX_DIR",
			"ZMX_SESSION_PREFIX",
		]);
	});
});
