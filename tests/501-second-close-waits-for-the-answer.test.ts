import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SwiftProgram } from "./fixtures/swift-program";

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

/** One method of the controller, from its declaration to its closing brace. */
function method(name: string): string {
	const start = source.indexOf(`\n    func ${name}(`);
	const end = source.indexOf("\n    }\n", start);
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	return source.slice(start, end + 7);
}

const program = new SwiftProgram(
	[],
	() => `
import AppKit

@MainActor
final class Controller {
    var alert: NSAlert?
    var window: NSWindow?
${method("confirmCloseAsync")}
${method("confirmClose")}
}

let asking = Controller(), windowless = Controller()
asking.alert = NSAlert()
var closed = false
asking.confirmClose(messageText: "Close Tab?", informativeText: "") { closed = true }
// A window that is gone cannot ask, so its close goes on. It started second, so
// the first close has its result by then.
await withCheckedContinuation { done in
    windowless.confirmClose(messageText: "Close Tab?", informativeText: "") { done.resume() }
}
print(closed)
`,
);

test("a second close while the question is open does not close the tab", () => {
	expect(program.run([])).toBe("false\n");
}, 60_000);
