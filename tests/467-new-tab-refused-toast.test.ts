import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// One view per task: where a tab cannot open (non-native full screen, the Quick
// Terminal, no window decorations), the terminal's toast stack says so and
// offers the step that works. No alert blocks the window. Nothing here
// compiles, so this reads the source.

const root = process.cwd();
const inherited = (path: string) =>
	readFileSync(join(root, "yen-app/inherited/macos/Sources", path), "utf8");
const overlay = (path: string) => {
	const file = join(root, "yen-terminal/overlays/macos/Sources", path);
	return existsSync(file) ? readFileSync(file, "utf8") : "";
};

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

const toast = overlay("Features/Terminal/NewTabRefusedToast.swift");
const view = overlay("Features/Terminal/TerminalView.swift");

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

	test("the Quick Terminal keeps no alert helper", () => {
		expect(
			inherited("Features/QuickTerminal/QuickTerminalController.swift"),
		).not.toContain("showNoNewTabAlert");
	});

	test("the toast is the shared one, with an action per reason", () => {
		const body = member(toast, "struct NewTabRefusedToast: View {");
		expect(body).toContain("MessageToast(");
		expect(body).toContain("actionTitle: refusal.actionTitle");
		expect(body).toContain("action: { refusal.act(in: window) }");
		expect(toast).toContain('"Exit Full Screen"');
		expect(toast).toContain('"New Window"');
	});

	test("the full-screen action only leaves full screen", () => {
		const act = member(toast, "func act(in window: NSWindow?) {");
		expect(act).toMatch(/style\.isFullscreen/);
		expect(act).toContain(
			"controller.toggleFullscreen(mode: style.fullscreenMode)",
		);
	});

	test("the post reaches only the window it names", () => {
		const post = member(toast, "func post(in window: NSWindow?) {");
		expect(post).toContain("guard let window else { return }");
		expect(post).toContain("name: .yenNewTabRefusedToast");
		expect(post).toContain("window.windowNumber");
		expect(view).toMatch(
			/publisher\(for: \.yenNewTabRefusedToast\)[\s\S]{0,300}observedWindowNumbers: observedWindowNumbers/,
		);
		expect(view).toContain("NewTabRefusedToast(");
	});
});
