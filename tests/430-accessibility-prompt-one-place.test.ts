import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// YEN asks macOS for Accessibility in one place: the shared permission
// action behind the Settings rows. The global key tap is installed only
// through `GlobalKeyTapPolicy`, which needs a grant the user already gave,
// so launch and a config reload show no prompt and open no window. The default
// Quick Terminal shortcut is local for the same reason: a default with the
// engine's `global` flag would need that tap in every install.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const delegatePath = "App/AppDelegate.swift";
const dictationPath = "Features/Dictation/DictationController.swift";
const settingsPath = "Features/Settings/SettingsController.swift";
const shortcutsPath = "Features/Settings/SettingsShortcutsPane.swift";
const promptSignature = "static func requestAccessibilityThenOpenSettings()";

function swiftFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) out.push(...swiftFiles(full));
		else if (entry.endsWith(".swift")) out.push(full);
	}
	return out;
}

/** The text between the braces that open after `signature`, matched by depth. */
function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = source.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < source.length; index += 1) {
		if (source[index] === "{") depth += 1;
		if (source[index] === "}") {
			depth -= 1;
			if (depth === 0) return source.slice(open + 1, index);
		}
	}
	throw new Error(`unbalanced body after ${signature}`);
}

function hits(pattern: string): string[] {
	return swiftFiles(sources).flatMap((file) => {
		const text = readFileSync(file, "utf8");
		const count = text.split(pattern).length - 1;
		return Array.from({ length: count }, () => relative(sources, file));
	});
}

function quickTerminalBlock(source: string): string {
	const start = source.indexOf("// Toggle quick terminal (YEN default");
	expect(start).toBeGreaterThanOrEqual(0);
	const end = source.indexOf(");", start);
	expect(end).toBeGreaterThan(start);
	return source.slice(start, end + 2);
}

describe("one Accessibility prompt and a policy-gated key tap", () => {
	test("the global key tap is enabled only through GlobalKeyTapPolicy", () => {
		expect(hits("GlobalEventTap.shared.enable()")).toEqual([delegatePath]);
		const update = body(
			read(delegatePath),
			"private func updateGlobalEventTap()",
		);
		expect(update).toContain("isAccessibilityTrusted: AXIsProcessTrusted()");
		expect(update).toMatch(
			/if GlobalKeyTapPolicy\.shouldEnable\([\s\S]*?\n\s*\) \{\s*GlobalEventTap\.shared\.enable\(\)/,
		);
		for (const call of ["Timer", "asyncAfter", "SettingsController"]) {
			expect(update).not.toContain(call);
		}
	});

	test("the trust prompt exists only in the shared permission action", () => {
		for (const call of [
			"AXIsProcessTrustedWithOptions",
			"kAXTrustedCheckOptionPrompt",
		]) {
			expect(hits(call)).toEqual([dictationPath]);
			const dictation = read(dictationPath);
			const action = body(dictation, promptSignature);
			expect(action).toContain(call);
			expect(dictation.replace(action, "")).not.toContain(call);
		}
		expect(hits("requestAccessibilityPrompt")).toEqual([]);
	});

	test("only the two Settings buttons run the shared action", () => {
		const callers = hits("requestAccessibilityThenOpenSettings()").sort();
		// The definition, Dictation's Accessibility row and the Shortcuts row.
		expect(callers).toEqual(
			[dictationPath, dictationPath, settingsPath].sort(),
		);
		const openSettings = body(read(dictationPath), "func openSettings(");
		expect(openSettings).toMatch(
			/case \.promptAccessibilityThenOpenPrivacySettings:\s*Self\.requestAccessibilityThenOpenSettings\(\)/,
		);
		const action = body(
			read(settingsPath),
			"func performAccessibilityPermissionAction()",
		);
		expect(action).toContain(
			"DictationController.requestAccessibilityThenOpenSettings()",
		);
		expect(hits("performAccessibilityPermissionAction()").sort()).toEqual(
			[settingsPath, shortcutsPath].sort(),
		);
	});

	test("launch and a config reload ask nothing and show no Settings pane", () => {
		const delegate = read(delegatePath);
		for (const call of [
			"requestAccessibilityThenOpenSettings",
			"performAccessibilityPermissionAction",
			"show(pane: .shortcuts)",
		]) {
			expect(delegate).not.toContain(call);
		}
		const reload = body(
			read(settingsPath),
			"private func handleConfigReloadNotification()",
		);
		expect(reload).not.toContain("performAccessibilityPermissionAction");
		expect(reload).not.toContain("show(pane:");
	});

	test("the engine default binds Ctrl+backquote without the global flag", () => {
		const block = quickTerminalBlock(
			readFileSync(
				join(repoRoot, "scripts/lib/engine-prep/patches/default-keybinds.new"),
				"utf8",
			),
		);
		expect(block).toContain("try self.set.put(");
		expect(block).toContain(
			".{ .key = .{ .physical = .backquote }, .mods = .{ .ctrl = true } },",
		);
		expect(block).toContain(".{ .toggle_quick_terminal = {} },");
		expect(block).not.toContain("putFlags");
		expect(block).not.toContain(".global = true");
	});
	test("a grant given while YEN runs takes effect the next time YEN is active", () => {
		expect(
			body(read(delegatePath), "func applicationDidBecomeActive("),
		).toContain("updateGlobalEventTap()");
	});
});
