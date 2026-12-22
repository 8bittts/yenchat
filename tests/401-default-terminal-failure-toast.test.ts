import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// macOS can refuse to make YEN the default terminal. The refusal needs a real
// answer from the system, so no test can produce it; this reads the source. The
// reason goes to the terminal's toast stack and the log, never to an alert.

const source = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
	),
	"utf8",
);

test("a failed Make YEN the Default Terminal shows the system's reason in an error toast", () => {
	const body = swiftBlock(source, "@IBAction func setAsDefaultTerminal(");

	expect(body).toContain("AppDelegate.terminalToastHostWindowNumber()");
	expect(body).toContain(
		"Notification.Name.yenLayoutStatusSeverityKey: LayoutStatusSeverity.error.rawValue",
	);
	expect(body).toContain(
		'"YEN could not become the default terminal: \\(error.localizedDescription)"',
	);
	expect(body).toContain("AppDelegate.logger.error(");
	expect(body).not.toMatch(/NSAlert|runModal|beginSheetModal/);
});
