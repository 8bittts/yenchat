import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { swiftBlock } from "./fixtures/swift-block";

// Nothing downloads before the user presses Download, and installing takes
// Restart to Update or a quit after it. UpdateStateTests and
// UpdateSettingsModelTests run YEN's driver, the verify copy's install guard
// and the config line natively. These checks hold what no run shows: a Sparkle
// call that must not exist, the feed, and the fixture's guard.

const repoRoot = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const update = "yen-terminal/overlays/macos/Sources/Features/Update";

test("Sparkle reads YEN's feed, asks no permission question and installs nothing on its own", () => {
	const delegate = read(`${update}/UpdateDelegate.swift`);
	expect(swiftBlock(delegate, "func feedURLString(")).toContain(
		'"https://yen.chat/stable/appcast.xml"',
	);
	expect(
		swiftBlock(delegate, "func updaterShouldPromptForPermissionToCheck("),
	).toMatch(/^\{\s*false\s*\}$/);
	expect(delegate).not.toContain("willInstallUpdateOnQuit");
});

test("nothing in the app turns on automatic downloads", () => {
	for (const [sources, floor] of [
		["yen-terminal/overlays/macos/Sources", 100],
		["yen-app/inherited/macos/Sources", 50],
	] as const) {
		const files = [
			...new Glob("**/*.swift").scanSync(join(repoRoot, sources)),
		].map((path) => `${sources}/${path}`);
		expect(files.length, sources).toBeGreaterThan(floor);
		expect(
			files.filter((p) => read(p).includes("automaticallyDownloadsUpdates")),
		).toEqual([]);
	}
});

test("the fixture that draws an update state works only in the verify copy and calls no updater", () => {
	const fixture = swiftBlock(
		read(`${update}/UpdateController.swift`),
		"func applyVerifyFixture(",
	);
	expect(fixture).toMatch(
		/guard Bundle\.main\.bundleIdentifier == "com\.yenchat\.yenverify",/,
	);
	expect(fixture).not.toContain("updater.");
});
