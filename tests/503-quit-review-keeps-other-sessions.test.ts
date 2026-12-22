import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the shipped "Review Windows" step of a quit. A quit keeps the sessions
// of open panes, while closing a window ends them, so the review must leave
// every window open: the question names only the process a quit would kill.

const source = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
	),
	"utf8",
);
const start = source.indexOf("\n    private func reviewWindows(");
const end = source.indexOf("\n    }\n", start);
const root = mkdtempSync(join(tmpdir(), "yen-quit-review-"));
const binary = join(root, "review");
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeAll(() => {
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	const main = join(root, "main.swift");
	writeFileSync(
		main,
		`
import AppKit

@MainActor
final class FakeWindow {
    var isOpen = true
    func close() { isOpen = false }
}

@MainActor
final class BaseTerminalController {
    let window: FakeWindow? = FakeWindow()
    let answer: NSApplication.ModalResponse
    var asked = false
    init(_ answer: NSApplication.ModalResponse) { self.answer = answer }
    func confirmCloseAsync(
        messageText: String, informativeText: String, confirmButtonTitle: String
    ) async -> NSApplication.ModalResponse? {
        asked = true
        return answer
    }
}

@MainActor
final class FakeApp {
    var replies: [Bool] = []
    func reply(toApplicationShouldTerminate answer: Bool) { replies.append(answer) }
}
let NSApp = FakeApp()

@MainActor
final class AppDelegate {
    func review(_ controllers: [BaseTerminalController]) { reviewWindows(controllers) }
${source.slice(start, end + 7)}
}

let answers = CommandLine.arguments.dropFirst()
let controllers = answers.map { BaseTerminalController($0 == "yes" ? .alertFirstButtonReturn : .alertSecondButtonReturn) }
AppDelegate().review(controllers)
try? await Task.sleep(for: .milliseconds(200))
print("asked", controllers.filter(\\.asked).count)
print("open", controllers.filter { $0.window!.isOpen }.count)
print("quit", NSApp.replies)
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

function review(...answers: string[]): string[] {
	const ran = spawnSync(binary, answers, { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim().split("\n");
}

describe("reviewing windows before a quit", () => {
	test("quits with every window still open when each answer is yes", () => {
		expect(review("yes", "yes")).toEqual(["asked 2", "open 2", "quit [true]"]);
	});

	test("changes nothing when a later answer is Cancel", () => {
		expect(review("yes", "no", "yes")).toEqual([
			"asked 2",
			"open 3",
			"quit [false]",
		]);
	});
});
