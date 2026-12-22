import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// Nothing downloads before the user presses Download, and installing takes
// Restart to Update or a quit after it. These contracts hold the parts of that
// promise that sit in YEN's Sparkle delegate and driver; UpdateStateTests and
// UpdateSettingsModelTests run them natively. A text check stays here because a
// break installs or downloads an update the user did not ask for.

const repoRoot = process.cwd();
const overlays = "yen-terminal/overlays/macos/Sources";
const update = `${overlays}/Features/Update`;

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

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

	test("nothing in the app turns on automatic downloads", () => {
		const files = [
			...new Glob("**/*.swift").scanSync(join(repoRoot, overlays)),
		].sort();
		expect(files.length).toBeGreaterThan(100);
		expect(
			files.filter((path) =>
				read(`${overlays}/${path}`).includes("automaticallyDownloadsUpdates"),
			),
		).toEqual([]);
		// A user's `auto-update = download` line turns on the check only.
		expect(read(`${overlays}/App/AppDelegate.swift`)).toContain(
			"AutoUpdateConfig.effective(autoUpdate.rawValue)",
		);
		expect(read(`${update}/UpdateSettingsModel.swift`)).toContain(
			'case "check", "download": return Effect(automaticChecks: true)',
		);
	});

	test("the verify-copy fixture sits behind the delegate's bundle-id guard and touches no Sparkle call", () => {
		const controller = read(`${update}/UpdateController.swift`);
		const fixture = block(controller, "func applyVerifyFixture(");
		expect(fixture).toContain(
			'Bundle.main.bundleIdentifier == "com.yenchat.yenverify"',
		);
		expect(fixture).toContain('environment["YEN_UPDATE_FIXTURE"]');
		expect(fixture).not.toContain("updater.");
		const delegate = read(`${overlays}/App/AppDelegate.swift`);
		expect(delegate).toContain(
			"if !updateController.applyVerifyFixture() { updateController.startUpdater() }",
		);
	});
});
