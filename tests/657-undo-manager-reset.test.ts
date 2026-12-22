import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Native suites reset the app's undo manager in a debug build, where Swift
// ends the process when one property is changed twice at once.

const helpers = "yen-app/inherited/macos/Sources/Helpers";
const root = mkdtempSync(join(tmpdir(), "yen-undo-reset-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const main = `
import Foundation

final class Window {}
let undo = ExpiringUndoManager(), first = Window(), second = Window()
var undone = 0
func register() {
    for window in [first, second, first] {
        undo.registerUndo(withTarget: window, expiresAfter: .seconds(60)) { _ in undone += 1 }
    }
    RunLoop.main.run(until: Date().addingTimeInterval(0.05))
}
register()
print("registered", undo.canUndo)
undo.removeAllActions()
print("reset", undo.canUndo)
register()
undo.undo()
print("undone", undone)
`;

test.each(["-Onone", "-O"])(
	"the undo manager drops every action and takes new ones (%s)",
	(level) => {
		const files = [
			[
				"undo.swift",
				`import Foundation\n${readFileSync(join(helpers, "ExpiringUndoManager.swift"), "utf8")}`,
			],
			[
				"duration.swift",
				readFileSync(
					join(helpers, "Extensions/Duration+Extension.swift"),
					"utf8",
				),
			],
			["main.swift", main],
		].map(([name, text]) => {
			const path = join(root, name as string);
			writeFileSync(path, text as string);
			return path;
		});
		const binary = join(root, `run${level}`);
		const built = spawnSync(
			"/usr/bin/xcrun",
			[
				"swiftc",
				"-swift-version",
				"5",
				"-suppress-warnings",
				level,
				"-module-cache-path",
				join(root, "modules"),
				"-o",
				binary,
				...files,
			],
			{ encoding: "utf8" },
		);
		expect(built.status, built.stderr).toBe(0);
		const ran = spawnSync(binary, [], { encoding: "utf8" });
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout.trim().split("\n")).toEqual([
			"registered true",
			"reset false",
			"undone 3",
		]);
	},
	300_000,
);
