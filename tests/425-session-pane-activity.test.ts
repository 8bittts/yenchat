import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// In a persistent-session pane the pane's own pty runs the `zmx attach`
// client, so the engine's foreground pid always names zmx. The split header
// names the real program from the session's inner pty instead.
// SplitPaneLabelRulesTests runs the read itself; no test runs the call that
// chooses it for a live session pane, so that call is read from the source.

const source = readFileSync(
	join(
		import.meta.dir,
		"../yen-terminal/overlays/macos/Sources/Features/Splits/PaneActivity.swift",
	),
	"utf8",
);

test("a session pane's label comes from the session read, off the main actor", () => {
	const activity = swiftBlock(source, "enum PaneActivity: Hashable");
	const current = swiftBlock(activity, "static func current(");
	expect(current).toContain("PaneSessionRecords.isLive(surface.id)");
	expect(current).toContain("SessionForeground.processName(paneID:");
	expect(current).toMatch(/await Task\.detached\(priority: \.utility\)/);
});
