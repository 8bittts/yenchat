import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// macOS can refuse to make YEN the default terminal. The refusal needs a real
// answer from the system, so no test can produce it; this reads the source. The
// system's reason goes to the terminal's toast stack, never to an alert.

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
	expect(body).toContain("LayoutStatusSeverity.error");
	expect(body).toContain("\\(error.localizedDescription)");
	expect(body).not.toMatch(/NSAlert|runModal|beginSheetModal/);
});
