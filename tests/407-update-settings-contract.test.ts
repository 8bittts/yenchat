import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 moves the updater into one Updates section, the first section
// of Settings > General (`_docs/todos.md` → 2.000 trim). Nothing downloads
// before the user presses Download, installing takes Restart to Update, and
// the titlebar capsule and a badge on Check for Updates… are the only signals.
// Every file this contract reads must exist, so a moved or deleted file fails.

const repoRoot = process.cwd();
const update = "yen-terminal/overlays/macos/Sources/Features/Update";
const updateTests = "yen-terminal/overlays/macos/Tests/Update";

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

const model = () => read(`${update}/UpdateSettingsModel.swift`);
const modelTests = () => read(`${updateTests}/UpdateSettingsModelTests.swift`);

describe("the pure update functions compile outside the app", () => {
	test("the model file imports Foundation and Observation only", () => {
		const imports = model()
			.split("\n")
			.filter((line) => /^\s*(@testable\s+)?import\s/.test(line))
			.map((line) => line.trim());
		expect(imports.length).toBeGreaterThan(0);
		expect(imports).toEqual(["import Foundation", "import Observation"]);
	});

	const entryPoints: [string, string][] = [
		["UpdateSettingsPresentation", "static func make("],
		[
			"UpdateNotes",
			"static func plainText(description: String?, format: String?)",
		],
		[
			"UpdateSignal",
			"static func isVisible(kind: UpdateStateKind, userStarted: Bool, revealed: Bool)",
		],
		[
			"UpdateDownloadSize",
			"static func bytes(deltaLength: UInt64?, fullLength: UInt64?)",
		],
		["AutoUpdateConfig", "static func effective(_ rawValue: String?)"],
	];

	test("the 5 pure functions of the design exist", () => {
		const text = model();
		expect(entryPoints.length).toBe(5);
		for (const [type, signature] of entryPoints) {
			expect(text, type).toMatch(new RegExp(`(struct|enum) ${type}\\b`));
			expect(text, signature).toContain(signature);
		}
	});

	test("each pure function has native tests", () => {
		const tests = modelTests();
		expect(tests).toContain("import Testing");
		for (const call of [
			"UpdateSettingsPresentation",
			"UpdateNotes.plainText(",
			"UpdateSignal.isVisible(",
			"UpdateSignalGate()",
			"UpdateDownloadSize.bytes(",
			"AutoUpdateConfig.effective(",
			"UpdateSettingsModel(",
		]) {
			expect(tests, call).toContain(call);
		}
	});

	test("the section words are the operator's", () => {
		const text = model();
		for (const words of [
			'return "Check Now"',
			'return "Download"',
			'return "Cancel"',
			'return "Restart to Update"',
			'return "Try Again"',
			'"All Release Notes…"',
			'"Check for Updates Automatically"',
			'"Updates"',
			'"Set by auto-update in config.yen."',
			"YEN restarts and your sessions reattach. The update also installs when you quit YEN.",
			"YEN restarts and running programs end. The update also installs when you quit YEN.",
			"Once a day, YEN asks yen.chat for the newest version. It downloads nothing until you choose Download.",
			'"https://blog.yen.chat/releases"',
		]) {
			expect(text, words).toContain(words);
		}
	});

	test("auto-update = download acts as check", () => {
		expect(model()).toContain(
			'case "check", "download": return Effect(automaticChecks: true)',
		);
	});
});

const delegate = () => read(`${update}/UpdateDelegate.swift`);

/** The text from `marker` to the brace that closes the block opening after it. */
function block(text: string, marker: string): string {
	const start = text.indexOf(marker);
	expect(start, marker).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "{") depth++;
		if (text[i] === "}") depth--;
		if (depth === 0) return text.slice(start, i + 1);
	}
	throw new Error(`unclosed block after ${marker}`);
}

describe("the driver waits for the user at every step", () => {
	test("the feed address and the verify-copy guard stay as they are", () => {
		const text = delegate();
		expect(text).toContain('"https://yen.chat/stable/appcast.xml"');
		expect(text).toContain(
			'if updater.hostBundle.bundleIdentifier == "com.yenchat.yenverify" {',
		);
		expect(text).toContain(
			'"An update is available. Open YEN in Applications to install it."',
		);
	});

	test("Sparkle never asks for permission and never installs on its own", () => {
		const text = delegate();
		expect(text).not.toContain("willInstallUpdateOnQuit");
		expect(
			block(
				text,
				"func updaterShouldPromptForPermissionToCheck(forUpdates updater: SPUUpdater)",
			),
		).toContain("false");
	});

	test("YEN's driver shows no Sparkle window and holds the ready reply", () => {
		const driver = block(
			delegate(),
			"final class YENUpdateDriver: UpdateDriver",
		);
		expect(driver).toMatch(
			/override var hasUnobtrusiveTarget: Bool \{\s*true\s*\}/,
		);
		expect(driver).not.toContain("standard.");
		const ready = block(driver, "override func showReady(toInstallAndRelaunch");
		expect(ready).toContain("viewModel.state = .installing(");
		expect(ready).toContain("retryTerminatingApplication: { reply(.install) }");
		expect(ready.replace(/\{ reply\(\.install\) \}/g, "")).not.toContain(
			"reply(",
		);
		expect(driver).toContain("override func showUpdateInstalledAndRelaunched(");
	});
});
