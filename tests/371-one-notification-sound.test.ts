import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 keeps one alert sound (`_docs/todos.md` → 2.000 trim).
// One stored choice is the sound of every alert that plays one; the streams
// keep only their names, which route a click on a banner. Under the 2.000
// reset rule nothing maps or reads the 1.313 per-stream sound, volume and
// delivery keys, and no code serves a retired sound form. Whether a Usage
// alert is shown, its thresholds and the notification permission flow are
// not sounds and stay.

const repoRoot = process.cwd();
const macos = "yen-terminal/overlays/macos";
const NATIVE_ROOTS = ["yen-terminal/overlays", "yen-app", "yen-vt"];

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

function source(rel: string): string {
	return read(`${macos}/${rel}`);
}

function gitGrep(args: string[], roots: string[]): string[] {
	const run = spawnSync("git", ["grep", "-n", "-I", ...args, "--", ...roots], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	if (run.status === 1) return [];
	expect(run.status, run.stderr).toBe(0);
	return run.stdout.trim().split("\n");
}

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

const manager = () => source("Sources/Helpers/NotificationSoundManager.swift");

describe("one alert sound", () => {
	test("the manager stores one sound choice", () => {
		const text = manager();
		expect(text).toContain(
			'nonisolated static let soundKey = "YENNotificationSoundGeneral"',
		);
		for (const gone of [
			"for service",
			"func volume(",
			"configurableCases",
			"defaultSelectionID",
			"activeSounds",
			"migrate",
			"custom:",
			"bundled:",
			"removeObject(forKey:",
		])
			expect(text, gone).not.toContain(gone);
	});

	test("nothing reads a per-stream sound, volume or delivery key", () => {
		for (const key of [
			'"YENNotificationSound\\(',
			"YENNotificationSoundUsage",
			"YENNotificationSoundBuild",
			"YENNotificationVolume",
			"YENNotificationDelivery",
		])
			expect(gitGrep(["-F", key], NATIVE_ROOTS), key).toEqual([]);
		for (const symbol of [
			"NotificationDeliveryMode",
			"NotificationServiceSettings",
			"NotificationServicePreference",
			"isValidStoredSelectionID",
			"defaultsKey",
			"volumeDefaultsKey",
			"deliveryDefaultsKey",
		])
			expect(gitGrep(["-w", symbol], NATIVE_ROOTS), symbol).toEqual([]);
	});

	test("every alert that plays a sound plays the one choice", () => {
		expect(gitGrep(["-F", "resolveAndPlay(for"], NATIVE_ROOTS)).toEqual([]);
		const delivery = source("Sources/App/AppDelegate+NotificationSound.swift");
		expect(delivery).toContain("_ = manager.resolveAndPlay()");
		const bell = source("Sources/App/AppDelegate.swift");
		expect(bell).toContain("_ = manager.resolveAndPlay()");
	});

	test("Settings shows one sound row with the existing picker", () => {
		const panes = source("Sources/Features/Settings/SettingsStudioPanes.swift");
		const pane = block(panes, "struct SettingsNotificationsPane: View");
		// The one sound row sits under the Notifications status row.
		const section = block(pane, "SettingsStudioForm {");
		const first = block(section.slice(section.indexOf("Section")), "Section");
		expect(first).toContain('LabeledContent("Notifications")');
		expect(first.match(/soundPicker\(/g)?.length).toBe(1);
		expect(pane.match(/soundPicker\(/g)?.length).toBe(2);
		expect(pane.match(/\bPicker\(/g)?.length).toBe(2);
		for (const gone of ["volume", "deliveryMode"])
			expect(pane, gone).not.toContain(gone);
		for (const gone of ["serviceTitle", "Build Finished", "Usage Limits"])
			expect(gitGrep(["-F", gone], NATIVE_ROOTS), gone).toEqual([]);
	});

	test("what is not a sound stays", () => {
		const alerts = source("Sources/Features/TokenUsage/TokenLimitAlerts.swift");
		expect(alerts).toContain(
			'static let enabledKey = "com.yenchat.yen.tokenUsage.limitAlerts"',
		);
		const delivery = source("Sources/App/AppDelegate+NotificationSound.swift");
		expect(delivery).toContain(
			"requestNotificationAuthorizationIfNeededOnMainActor()",
		);
		expect(delivery).toContain("handleDeniedManagedNotificationDelivery");
		expect(source("Sources/App/AppDelegate+Build.swift")).toContain(
			"handleServiceNotification(notification, service: .build",
		);
		expect(
			source("Sources/Features/TokenUsage/TokenUsageMenu.swift"),
		).toContain("deliverManagedLocalNotification(service: .usage");
	});

	test("the smoke lane still runs the notification suites", () => {
		const smoke = read("scripts/native/01-macos-smoke.sh");
		for (const suite of [
			"NotificationSoundImportTests",
			"SettingsNotificationSoundControlsTests",
		])
			expect(smoke, suite).toContain(`-only-testing:YENTests/${suite}`);
	});
});
