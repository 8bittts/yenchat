import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Dictation is opt-in in 2.000. A new install starts no event tap, timer,
// menu bar item, permission request or onboarding window until the user turns
// Dictation on. That holds for a 1.313 install too: 2.000 carries no continuity.
// Nothing here compiles, so these contracts read the overlay sources.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const appDelegatePath = "App/AppDelegate.swift";
const onboardingHookPath = "App/AppDelegate+Onboarding.swift";
const controllerPath = "Features/Dictation/DictationController.swift";
const hotKeyPath = "Features/Dictation/DictationHotKey.swift";
const settingsPath = "Features/Settings/SettingsController.swift";
const panesPath = "Features/Settings/SettingsStudioPanes.swift";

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

/** The `DictationEnablement` type, wherever the Dictation feature declares it. */
function enablementSource(): string {
	const files = swiftFiles(join(sources, "Features/Dictation")).filter((file) =>
		readFileSync(file, "utf8").includes("enum DictationEnablement"),
	);
	expect(files).toHaveLength(1);
	return body(
		readFileSync(files[0] as string, "utf8"),
		"enum DictationEnablement",
	);
}

/** Files under Sources that contain `needle`, as paths relative to Sources. */
function filesContaining(needle: string): string[] {
	return swiftFiles(sources)
		.filter((file) => readFileSync(file, "utf8").includes(needle))
		.map((file) => relative(sources, file))
		.sort();
}

describe("dictation opt-in", () => {
	test("the launch path starts Dictation only behind the stored choice", () => {
		const launch = body(
			read(appDelegatePath),
			"func applicationDidFinishLaunching(",
		);
		const calls = launch.match(/DictationController\.shared\.setup\(\)/g) ?? [];
		expect(calls).toHaveLength(1);
		expect(launch).toMatch(
			/if DictationEnablement\.isEnabled \{\s*DictationController\.shared\.setup\(\)\s*\}/,
		);
		expect(filesContaining("DictationController.shared.setup()")).toEqual([
			appDelegatePath,
		]);
	});

	test("one preference holds the choice, with no upgrade rule", () => {
		const enablement = enablementSource();
		expect(enablement).toContain(
			'static let preferenceKey = "com.yenchat.yen.dictationEnabled"',
		);
		// Absent or false is off and true is on, for every install: 2.000 carries
		// no 1.313 continuity, so launch reads no earlier-launch evidence, asks no
		// Accessibility state and writes no key.
		for (const retired of [
			"AXIsProcessTrusted",
			"persistentDomain",
			"hasCompletedSetup",
			"hasDismissedSetup",
			"launchDecision",
			"resolveAtLaunch",
		]) {
			expect(enablement).not.toContain(retired);
		}
		expect(filesContaining("resolveAtLaunch")).toEqual([]);
		const getter = body(read(settingsPath), "var dictationEnabled: Bool");
		expect(getter).toContain("access(keyPath: \\.dictationEnabled)");
		expect(getter).toContain("DictationEnablement.isEnabled");
		expect(getter).not.toContain("AXIsProcessTrusted");
	});

	test("a stop path invalidates the tap and every timer and removes the menu bar item", () => {
		const controller = read(controllerPath);
		const stop = body(controller, "    func stop()");
		for (const call of [
			"DictationHotKey.shared.stop()",
			"permissions.stopMonitoring()",
			"forceStopAndResetSession(",
			"stopBlinkTimer()",
			"pausedOverlayDismissWorkItem?.cancel()",
			"removeStatusItem()",
		]) {
			expect(stop).toContain(call);
		}
		const remove = body(controller, "private func removeStatusItem()");
		expect(remove).toContain("NSStatusBar.system.removeStatusItem(");

		const hotKey = read(hotKeyPath);
		const hotKeyStop = body(hotKey, "    func stop()");
		for (const call of [
			"stopHealthMonitoring()",
			"retryTimer?.invalidate()",
			"stopTapResources()",
		]) {
			expect(hotKeyStop).toContain(call);
		}
		const tapResources = body(hotKey, "private func stopTapResources()");
		expect(tapResources).toContain("CFMachPortInvalidate(tap)");
		expect(tapResources).toContain("CFRunLoopRemoveSource(");

		const setEnabled = body(controller, "func setEnabled(_ enabled: Bool)");
		expect(setEnabled).toContain("DictationEnablement.storeChoice(enabled)");
		expect(setEnabled).toContain("setup()");
		expect(setEnabled).toContain("stop()");
	});

	test("the hotkey and the menu bar item do nothing while Dictation is off", () => {
		const controller = read(controllerPath);
		const callbacks = body(controller, "private func bindHotkeyCallbacks()");
		expect(
			callbacks.match(/guard self\?\.isRunning == true/g) ?? [],
		).toHaveLength(2);
		const presence = body(controller, "func updateIdlePresence()");
		expect(presence).toContain("guard isRunning");
		expect(controller).not.toContain("private lazy var statusItem");
		const keepAlive = body(
			read(appDelegatePath),
			"func applicationShouldTerminateAfterLastWindowClosed(",
		);
		expect(keepAlive).toContain(
			"DictationEnablement.isEnabled, DictationController.backgroundModeActive",
		);
	});

	test("onboarding opens only from the opt-in path", () => {
		const hook = body(
			read(onboardingHookPath),
			"func showOnboardingIfNeeded()",
		);
		const enabledGuard = hook.indexOf("guard DictationEnablement.isEnabled");
		expect(enabledGuard).toBeGreaterThanOrEqual(0);
		expect(enabledGuard).toBeLessThan(
			hook.indexOf("OnboardingController.shared.show()"),
		);
		expect(filesContaining("OnboardingController.shared.show()")).toEqual([
			onboardingHookPath,
			controllerPath,
		]);
		const setEnabled = body(
			read(controllerPath),
			"func setEnabled(_ enabled: Bool)",
		);
		expect(setEnabled).toContain("OnboardingController.shared.show()");
	});

	test("Settings turns Dictation on and off and disables the other rows while off", () => {
		const pane = body(read(panesPath), "struct SettingsDictationPane: View");
		expect(pane).toContain("isOn: $controller.dictationEnabled");
		expect(
			pane.match(/\.disabled\(!controller\.dictationEnabled\)/g) ?? [],
		).toHaveLength(3);
		const setter = body(read(settingsPath), "var dictationEnabled: Bool");
		expect(setter).toContain("DictationController.shared.setEnabled(newValue)");
		const reset = body(
			read(settingsPath),
			"private func resetAllSettingsToDefaults()",
		);
		// Reset removes the stored choice, like every other setting: absent is off,
		// and Dictation stops in the running app.
		expect(reset).toContain("self.resetDictationChoice()");
		expect(reset).not.toContain("self.dictationEnabled = false");
		const resetChoice = body(read(settingsPath), "func resetDictationChoice()");
		expect(resetChoice).toContain("withMutation(keyPath: \\.dictationEnabled)");
		expect(resetChoice).toContain("DictationController.shared.stop()");
		expect(resetChoice).toContain("DictationEnablement.removeChoice()");
		const enablement = enablementSource();
		expect(body(enablement, "static func removeChoice()")).toContain(
			"removeObject(forKey: preferenceKey)",
		);
	});
});
