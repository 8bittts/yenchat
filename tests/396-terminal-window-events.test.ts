import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A terminal view reacts only to its own window. The container observes that
// one window with an object filter and hands the view its events, so a focus,
// occlusion or full-screen change in one window runs no closure in the tabs
// of every other window.

const terminal = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Terminal",
);
const read = (name: string) => readFileSync(join(terminal, name), "utf8");

function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = source.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < source.length; index++) {
		if (source[index] === "{") depth++;
		if (source[index] === "}" && --depth === 0) {
			return source.slice(open, index + 1);
		}
	}
	throw new Error(`no closing brace for ${signature}`);
}

const windowStateNames = [
	"NSWindow.didBecomeKeyNotification",
	"NSWindow.didResignKeyNotification",
	"NSWindow.didBecomeMainNotification",
	"NSWindow.didResignMainNotification",
	"NSWindow.didChangeOcclusionStateNotification",
];

describe("TerminalView window subscriptions", () => {
	const view = read("TerminalView.swift");

	test("the view holds no subscription to a window notification", () => {
		expect(view).not.toMatch(/publisher\(for: NSWindow\./);
		expect(view).not.toMatch(
			/publisher\(for: \.yenNativeFullscreenTransitionDidChange/,
		);
		expect(view).not.toContain("matchesObservedWindow");
	});

	test("the view takes its window events from its container", () => {
		expect(view).toContain(
			"@Environment(\\.terminalWindowEvents) private var windowEvents",
		);
		expect(view.match(/\.onReceive\(windowEvents/g)?.length).toBe(1);
		const handler = body(view, ".onReceive(windowEvents");
		expect(handler).toContain("case .stateChanged(let window):");
		expect(handler).toContain("case .fullscreenTransition(let window):");
		expect(handler.match(/trackWindowAndSyncState\(window\)/g)?.length).toBe(2);
		expect(handler).toContain(
			"if shouldShowFocusedSplitBorder { focusedSurfaceFrameTick &+= 1 }",
		);
	});
});

describe("TerminalViewContainer window events", () => {
	const container = read("TerminalViewContainer.swift");

	test("the hosted root view receives the container's events object", () => {
		// The parameter list holds default closures, so cut at the designated init.
		const start = container.indexOf("convenience init<Root: View>(");
		const end = container.indexOf("\n\tinit(\n", start);
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		const convenience = container.slice(start, end);
		expect(convenience).toContain("let windowEvents = TerminalWindowEvents()");
		expect(convenience).toContain("windowEvents: windowEvents");
		expect(convenience).toContain(
			".environment(\\.terminalWindowEvents, windowEvents)",
		);
	});

	test("every window observer filters on the container's window", () => {
		const install = body(
			container,
			"private func installWindowScopedObservers(for window: NSWindow)",
		);
		for (const name of [
			...windowStateNames,
			".yenNativeFullscreenTransitionDidChange",
		]) {
			expect(install, name).toContain(name);
		}
		const observers = install.match(/addObserver\(/g)?.length ?? 0;
		const filtered = install.match(/object: window,/g)?.length ?? 0;
		expect(observers).toBeGreaterThan(0);
		expect(filtered).toBe(observers);
		expect(install).toContain("windowEvents.send(.stateChanged(window))");
		expect(install).toContain(
			"windowEvents.send(.fullscreenTransition(window))",
		);
		expect(install).toContain("windowScopedObservers.append(");
	});
});
