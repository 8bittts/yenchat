import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// One view per task: a failed YEN > Make YEN the Default Terminal reports
// through the terminal toast stack, as other command results do, and opens no
// app-modal alert. This contract reads the overlay source, because nothing
// compiles here.

const source = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
	),
	"utf8",
);

/** The text of one Swift declaration, from its first line to its closing brace. */
function declaration(opening: string): string {
	const lines = source.split("\n");
	const start = lines.findIndex((line) => line.trim().startsWith(opening));
	expect(start, opening).toBeGreaterThanOrEqual(0);
	const indent = /^\s*/.exec(lines[start] ?? "")?.[0] ?? "";
	const end = lines.findIndex((line, i) => i > start && line === `${indent}}`);
	expect(end, opening).toBeGreaterThan(start);
	return lines.slice(start, end + 1).join("\n");
}

describe("a failed Make YEN the Default Terminal", () => {
	const body = declaration("@IBAction func setAsDefaultTerminal(");

	test("opens no alert", () => {
		expect(body).not.toContain("NSAlert");
		expect(body).not.toContain("runModal");
		expect(body).not.toContain("beginSheetModal");
	});

	test("shows an error toast with the system's reason in a visible terminal window", () => {
		expect(body).toContain("AppDelegate.terminalToastHostWindowNumber()");
		expect(body).toContain("name: .yenLayoutStatusToast");
		expect(body).toContain(
			"Notification.Name.yenLayoutStatusSeverityKey: LayoutStatusSeverity.error.rawValue",
		);
		expect(body).toContain(
			'"YEN could not become the default terminal: \\(error.localizedDescription)"',
		);
	});

	test("logs the failure, which stays on record when no window can show it", () => {
		expect(body).toContain("AppDelegate.logger.error(");
	});
});
