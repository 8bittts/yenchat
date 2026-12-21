import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The default Quick Terminal shortcut (Ctrl+backquote) works while YEN is
// active and installs nothing system-wide, as in the engine's own defaults.
// A default that carries the engine's `global` flag makes every install
// either run a session-wide key event tap or ask for Accessibility at each
// launch and then poll for the grant once a second. A user opts in with a
// `global:` keybind line, and even then YEN asks for nothing at launch: it
// installs the tap only when Accessibility is already granted. Nothing
// compiles here, so these are source contracts.

const repoRoot = process.cwd();
const patchesDir = join(repoRoot, "scripts/lib/patches");
const macos = join(repoRoot, "yen-terminal/overlays/macos/Sources");

function read(path: string): string {
	return readFileSync(path, "utf8");
}

function quickTerminalBlock(source: string): string {
	const start = source.indexOf("// Toggle quick terminal (YEN default");
	expect(start).toBeGreaterThanOrEqual(0);
	const end = source.indexOf(");", start);
	expect(end).toBeGreaterThan(start);
	return source.slice(start, end + 2);
}

describe("Quick Terminal default shortcut", () => {
	test("the engine default binds Ctrl+backquote without the global flag", () => {
		const block = quickTerminalBlock(
			read(join(patchesDir, "quick-terminal.new")),
		);
		expect(block).toContain("try self.set.put(");
		expect(block).toContain(
			".{ .key = .{ .physical = .backquote }, .mods = .{ .ctrl = true } },",
		);
		expect(block).toContain(".{ .toggle_quick_terminal = {} },");
		expect(block).not.toContain("putFlags");
		expect(block).not.toContain(".global = true");
	});

	test("the Shift+Enter patch anchors on the same local default", () => {
		const quick = quickTerminalBlock(
			read(join(patchesDir, "quick-terminal.new")),
		);
		for (const side of ["old", "new"]) {
			const source = read(join(patchesDir, `shift-enter.${side}`));
			expect(quickTerminalBlock(source)).toBe(quick);
			expect(source).not.toContain(".global = true");
		}
	});

	test("the engine config doc names the local default and the global opt-in", () => {
		const doc = read(join(patchesDir, "quick-terminal-doc.new"));
		expect(doc).not.toContain("(global)");
		expect(doc).toContain("global:");
	});

	test("the pipeline checks require the local default, not the global flag", () => {
		for (const script of [
			"scripts/lib/overlay-phases/07-patches.sh",
			"scripts/04-verify-branding.sh",
		]) {
			const source = read(join(repoRoot, script));
			expect(source).not.toContain("\\.global = true");
			expect(source).toContain("toggle_quick_terminal");
		}
	});

	test("Settings writes the Quick Terminal shortcut without a global prefix by default", () => {
		const registry = read(
			join(macos, "Features/Settings/KeybindRegistry.swift"),
		);
		const line = registry
			.split("\n")
			.find((l) => l.includes('keybind("toggle_quick_terminal"'));
		expect(line).toBeDefined();
		expect(line).not.toContain("isGlobal: true");
		expect(registry).not.toMatch(/isGlobal: true\)\)/);
	});

	test("a global keybind installs the tap only with Accessibility already granted", () => {
		const delegate = read(join(macos, "App/AppDelegate.swift"));
		const calls = delegate.split("GlobalEventTap.shared.enable()").length - 1;
		expect(calls).toBe(1);
		const before = delegate.slice(
			0,
			delegate.indexOf("GlobalEventTap.shared.enable()"),
		);
		const guardLines = before.split("\n").slice(-6).join("\n");
		expect(guardLines).toContain("GlobalKeyTapPolicy.shouldEnable(");
		expect(guardLines).toContain(
			"isAccessibilityTrusted: AXIsProcessTrusted()",
		);
		const policyStart = delegate.indexOf("enum GlobalKeyTapPolicy");
		expect(policyStart).toBeGreaterThanOrEqual(0);
		expect(delegate.slice(policyStart)).toContain(
			"hasGlobalKeybinds && isAccessibilityTrusted",
		);
		expect(delegate).not.toContain("AXIsProcessTrustedWithOptions");
		expect(delegate).not.toContain("kAXTrustedCheckOptionPrompt");
	});

	test("a grant given while YEN runs takes effect the next time YEN is active", () => {
		const delegate = read(join(macos, "App/AppDelegate.swift"));
		const start = delegate.indexOf("func applicationDidBecomeActive(");
		expect(start).toBeGreaterThanOrEqual(0);
		const body = delegate.slice(start, delegate.indexOf("\n    }\n", start));
		expect(body).toContain("updateGlobalEventTap()");
	});
});
