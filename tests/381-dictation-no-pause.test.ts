import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Dictation has one off switch. The menu bar item's pause was a second, weaker
// one: the tap kept taking Option + Space while paused. It is gone, and the
// menu offers Turn Off Dictation instead. Nothing here compiles, so these
// contracts read the overlay sources.

const repoRoot = process.cwd();
const overlay = join(repoRoot, "yen-terminal/overlays/macos");
const dictation = join(overlay, "Sources/Features/Dictation");
const read = (name: string) => readFileSync(join(dictation, name), "utf8");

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
	expect(start).toBeGreaterThanOrEqual(0);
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

describe("dictation has no pause", () => {
	test("no pause state, key, item, copy or test hook remains", () => {
		const retired = [
			"dictationPaused",
			"pausedPreferenceKey",
			"isPaused",
			"pauseResumeItem",
			"toggleDictationPaused",
			"setPaused",
			"setPausedForTesting",
			"showPausedAttemptOverlay",
			"pausedOverlayDismissWorkItem",
			"pausedSummary",
			"pausedDetail",
			"pauseActionTitle",
			"resumeActionTitle",
			"pausedAttemptOverlayLine",
			"pausedToolTip",
			"pauseTitle",
			"pauseEnabled",
		];
		const files = [
			...swiftFiles(dictation),
			...swiftFiles(join(overlay, "Tests/Settings")),
			...swiftFiles(join(overlay, "Tests/Dictation")),
		];
		const hits = files.flatMap((file) => {
			const text = readFileSync(file, "utf8");
			return retired
				.filter((name) => new RegExp(`\\b${name}\\b`).test(text))
				.map((name) => `${relative(repoRoot, file)}: ${name}`);
		});
		expect(hits).toEqual([]);
	});

	test("no stop cause or hotkey eligibility is paused", () => {
		const controller = read("DictationController.swift");
		for (const signature of [
			"enum StopCause: String, Equatable",
			"enum HotkeyEligibility: Equatable",
		]) {
			expect(body(controller, signature)).not.toMatch(/\bcase paused\b/);
		}
		expect(controller).not.toMatch(/\.paused\b/);
		const matrix = readFileSync(
			join(repoRoot, "scripts/native/02-dictation-live-matrix.sh"),
			"utf8",
		);
		expect(matrix).not.toContain('sc == "paused"');
	});

	test("the menu bar item's menu turns Dictation off through the Settings switch", () => {
		expect(read("DictationCopy.swift")).toContain(
			'static let turnOffActionTitle = "Turn Off Dictation"',
		);
		const controller = read("DictationController.swift");
		const item = body(controller, "private lazy var turnOffItem: NSMenuItem");
		expect(item).toContain("DictationCopy.turnOffActionTitle");
		expect(item).toContain("#selector(turnOffDictation)");
		expect(body(controller, "private func makeStatusItem()")).toContain(
			"menu.addItem(turnOffItem)",
		);
		const action = body(controller, "@objc private func turnOffDictation()");
		expect(action).toContain(
			"SettingsController.shared.dictationEnabled = false",
		);
	});
});
