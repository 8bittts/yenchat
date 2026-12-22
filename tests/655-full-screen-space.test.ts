import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Full screen that hides the menu bar itself must leave the menu bar alone on
// a full-screen Space, where macOS already hides it. The shipped file runs here
// against a stand-in for the window server that reports each kind of Space.

setDefaultTimeout(120_000);

const shipped = "yen-app/inherited/macos/Sources/Helpers/Private/CGS.swift";
const root = mkdtempSync(join(tmpdir(), "yen-space-type-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const windowServer = `
#include <stdint.h>
#include <stddef.h>
int CGSMainConnectionID(void) { return 1; }
size_t CGSGetActiveSpace(int connection) { return 0; }
/* Each Space here has its own type as its number. */
uint32_t CGSSpaceGetType(int connection, size_t space) { return (uint32_t)space; }
const void *CGSCopySpacesForWindows(int connection, uint32_t mask, const void *windows) { return NULL; }
`;

const main = `
for space in 0...5 {
    let type = CGSSpace(rawValue: space).type
    print(space, type == .fullscreen ? "full screen" : type == .system ? "system" : type == .user ? "desktop" : "unknown")
}
`;

function compile(command: string[]) {
	const built = spawnSync("/usr/bin/xcrun", command, { encoding: "utf8" });
	expect(built.status, built.stderr).toBe(0);
}

test.each(["-Onone", "-O"])(
	"a Space has the type that macOS reports for it (%s)",
	(level) => {
		const file = (name: string) => join(root, `${level}-${name}`);
		writeFileSync(file("server.c"), windowServer);
		writeFileSync(join(root, "main.swift"), main);
		compile(["clang", "-c", file("server.c"), "-o", file("server.o")]);
		compile([
			"swiftc",
			"-swift-version",
			"5",
			"-suppress-warnings",
			level,
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			file("run"),
			join(process.cwd(), shipped),
			join(root, "main.swift"),
			file("server.o"),
		]);
		const ran = spawnSync(file("run"), [], { encoding: "utf8" });
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout.trim().split("\n")).toEqual([
			"0 desktop",
			"1 unknown",
			"2 system",
			"3 unknown",
			"4 full screen",
			"5 unknown",
		]);
	},
);
