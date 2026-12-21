import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// An idle YEN does no periodic work that the stock engine app does not do.
// A split header reads its pane's foreground process when the engine reports a
// change for that surface (title, working directory, focus, child exit), plus
// two settle reads after each change. The engine reports no foreground-process
// change, so one slow fallback read remains, and it runs only while the app is
// active and the window is visible. These are the source contracts, read from
// the overlay because nothing compiles here.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const source = readFileSync(
	join(macos, "Sources/Features/Splits/PaneActivity.swift"),
	"utf8",
);
const reader = swiftBlock(source, "struct PaneActivityReader");
const refresh = swiftBlock(source, "enum PaneActivityRefresh");

describe("pane activity reads on signals", () => {
	test("the reader restarts its read on each surface signal", () => {
		const key = swiftBlock(reader, "private var refreshKey");
		for (const signal of [
			"surface.title",
			"surface.pwd",
			"surface.focusInstant",
			"surface.childExitedMessage",
		]) {
			expect(key).toContain(signal);
		}
		expect(reader).toContain(".task(id: refreshKey)");
	});

	test("no fixed two-second loop remains", () => {
		expect(reader).not.toContain(".seconds(2)) } catch");
		expect(reader).not.toMatch(/while !Task\.isCancelled \{\s*activity =/);
	});

	test("every wait comes from the pure schedule", () => {
		const task = swiftBlock(reader, ".task(id: refreshKey)");
		expect(task).toContain("PaneActivityRefresh.delay(afterRead:");
		expect(task.match(/Task\.sleep\(/g)?.length).toBe(1);
		expect(task).toMatch(/Task\.sleep\(for: delay\)/);
	});

	test("the fallback is gated on an active app and a visible window", () => {
		const gate = swiftBlock(refresh, "static func runsFallback");
		expect(gate).toMatch(/appActive && windowVisible/);
		const key = swiftBlock(reader, "private var refreshKey");
		expect(key).toContain(
			"PaneActivityRefresh.runsFallback(appActive: appActive, windowVisible: windowVisible",
		);
		for (const name of [
			"NSApplication.didBecomeActiveNotification",
			"NSApplication.didResignActiveNotification",
			"NSWindow.didChangeOcclusionStateNotification",
		]) {
			expect(reader).toContain(name);
		}
	});

	test("the schedule ends without the fallback", () => {
		const delay = swiftBlock(refresh, "static func delay(afterRead");
		expect(delay).toContain("settleDelays");
		expect(delay).toMatch(/fallback \? fallbackInterval : nil/);
	});

	test("native tests cover the schedule", () => {
		const tests = readFileSync(
			join(macos, "Tests/Splits/SplitPaneLabelRulesTests.swift"),
			"utf8",
		);
		expect(tests).toContain("PaneActivityRefresh.runsFallback(");
		expect(tests).toContain("PaneActivityRefresh.delay(afterRead:");
	});
});
