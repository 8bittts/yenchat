import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// One view per task: where a tab cannot open (non-native full screen, the Quick
// Terminal, no window decorations), the terminal's toast stack says so and
// offers the step that works. TerminalToastPayloadTests proves that the toast
// reaches the window it names; these 4 sites must post it.

const root = process.cwd();
const inherited = (path: string) =>
	readFileSync(join(root, "yen-app/inherited/macos/Sources", path), "utf8");

/** The text of one member, from its opening to the brace at its own indent. */
function member(source: string, opening: string): string {
	const lines = source.split("\n");
	const start = lines.findIndex((line) => line.trim().startsWith(opening));
	expect(start, opening).toBeGreaterThanOrEqual(0);
	const indent = /^\s*/.exec(lines[start] ?? "")?.[0] ?? "";
	const end = lines.findIndex((line, i) => i > start && line === `${indent}}`);
	expect(end, opening).toBeGreaterThan(start);
	return lines.slice(start, end + 1).join("\n");
}

describe("a refused new tab", () => {
	const sites: [string, string, string][] = [
		[
			"Features/Terminal/TerminalController.swift",
			"static func newTab(",
			"NewTabRefusal.fullScreen.post(in: parent)",
		],
		[
			"Features/QuickTerminal/QuickTerminalController.swift",
			"@IBAction func newTab(",
			"NewTabRefusal.quickTerminal.post(in: window)",
		],
		[
			"Features/QuickTerminal/QuickTerminalController.swift",
			"@objc private func onNewTab(",
			"NewTabRefusal.quickTerminal.post(in: window)",
		],
		[
			"YEN/Ghostty.App.swift",
			"private static func newTab(",
			"NewTabRefusal.noWindowDecorations.post(in: surfaceView.window)",
		],
	];

	for (const [file, opening, post] of sites) {
		test(`${opening} in ${file} posts the toast and opens no alert`, () => {
			const body = member(inherited(file), opening);
			expect(body).toContain(post);
			expect(body).not.toContain("NSAlert");
		});
	}
});
