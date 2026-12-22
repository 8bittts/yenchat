import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the shipped close question of a terminal window. While it waits for an
// answer, a second close of the same tab must not close it: that would kill the
// running process the question is about.

const source = readFileSync(
	join(
		process.cwd(),
		"yen-app/inherited/macos/Sources/Features/Terminal/BaseTerminalController.swift",
	),
	"utf8",
);
const root = mkdtempSync(join(tmpdir(), "yen-close-question-"));
const binary = join(root, "close");
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** One method of the controller, from its declaration to its closing brace. */
function method(name: string): string {
	const start = source.indexOf(`\n    func ${name}(`);
	const end = source.indexOf("\n    }\n", start);
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	return source.slice(start, end + 7);
}

beforeAll(() => {
	const main = join(root, "main.swift");
	writeFileSync(
		main,
		`
import AppKit

@MainActor
final class Controller {
    var alert: NSAlert?
    var window: NSWindow?
${method("confirmCloseAsync")}
${method("confirmClose")}
}

@MainActor
func closes(whileAsking: Bool) async -> Bool {
    let controller = Controller()
    if whileAsking { controller.alert = NSAlert() }
    var closed = false
    controller.confirmClose(messageText: "Close Tab?", informativeText: "") { closed = true }
    try? await Task.sleep(for: .milliseconds(200))
    return closed
}

print("second", await closes(whileAsking: true))
print("noWindow", await closes(whileAsking: false))
`,
	);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

test("a second close while the question is open does not close the tab", () => {
	const ran = spawnSync(binary, [], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		"second false",
		"noWindow true",
	]);
});
