import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// Dictation is off until the user turns it on. While it is off, YEN starts no
// event tap, timer or menu bar item, asks for no permission, opens no
// microphone, and prepares or downloads no speech model. A run would need the
// event tap, the menu bar, a microphone and a speech model, so these contracts
// read the overlay sources. DictationTests runs the rest: the stored choice,
// what a turn-off drops, and when Settings may read the permissions.

const sources = join(import.meta.dir, "../yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const appDelegatePath = "App/AppDelegate.swift";
const settingsPath = "Features/Settings/SettingsController.swift";
const appDelegate = read(appDelegatePath);
const settings = read(settingsPath);
const controller = read("Features/Dictation/DictationController.swift");
const recognizer = read("Features/Dictation/SpeechAnalyzerRecognizer.swift");
const pane = swiftBlock(
	read("Features/Settings/SettingsStudioPanes.swift"),
	"struct SettingsDictationPane: View",
);

/** Files under Sources that contain `needle`, as paths relative to Sources. */
const filesContaining = (needle: string) =>
	(readdirSync(sources, { recursive: true }) as string[])
		.filter((file) => file.endsWith(".swift") && read(file).includes(needle))
		.sort();

function expectCalls(block: string, calls: string[]) {
	for (const call of calls) expect(block).toContain(call);
}

describe("dictation opt-in", () => {
	test("the launch path starts Dictation only behind the stored choice", () => {
		const launch = swiftBlock(
			appDelegate,
			"func applicationDidFinishLaunching(",
		);
		expect(launch).toMatch(
			/if DictationEnablement\.isEnabled \{\s*DictationController\.shared\.setup\(\)\s*\}/,
		);
		expect(launch.split("DictationController.shared.setup()")).toHaveLength(2);
		expect(filesContaining("DictationController.shared.setup()")).toEqual([
			appDelegatePath,
		]);
	});

	test("turning it off ends the event tap and the timers and removes the menu bar item", () => {
		expect(swiftBlock(controller, "func setEnabled(")).toMatch(
			/guard enabled else \{\s*stop\(\)\s*return\s*\}/,
		);
		expectCalls(swiftBlock(controller, "    func stop()"), [
			"DictationHotKey.shared.stop()",
			"permissions.stopMonitoring()",
			"discardSessionWork()",
			"stopBlinkTimer()",
			"removeStatusItem()",
		]);
		expect(swiftBlock(controller, "func removeStatusItem()")).toContain(
			"NSStatusBar.system.removeStatusItem(",
		);
		const hotKey = read("Features/Dictation/DictationHotKey.swift");
		expectCalls(swiftBlock(hotKey, "    func stop()"), [
			"healthTimer?.invalidate()",
			"stopTapResources()",
		]);
		expectCalls(swiftBlock(hotKey, "func stopTapResources()"), [
			"CFMachPortInvalidate(tap)",
			"CFRunLoopRemoveSource(",
		]);
	});

	test("the hotkey and the menu bar item do nothing while Dictation is off", () => {
		const callbacks = swiftBlock(controller, "func bindHotkeyCallbacks()");
		expect(callbacks.split("guard self?.isRunning == true")).toHaveLength(3);
		expect(swiftBlock(controller, "func updateIdlePresence()")).toContain(
			"guard isRunning",
		);
		// A late blink must not make the item again.
		expect(swiftBlock(controller, "func toggleIndicator()")).not.toMatch(
			/\bstatusItem\./,
		);
		expect(
			swiftBlock(
				appDelegate,
				"func applicationShouldTerminateAfterLastWindowClosed(",
			),
		).toContain(
			"DictationEnablement.isEnabled, DictationController.backgroundModeActive",
		);
	});

	test("the menu bar item's menu turns Dictation off through the Settings switch", () => {
		expect(swiftBlock(controller, "lazy var turnOffItem")).toContain(
			"#selector(turnOffDictation)",
		);
		expect(swiftBlock(controller, "func makeStatusItem()")).toContain(
			"menu.addItem(turnOffItem)",
		);
		expect(swiftBlock(controller, "func turnOffDictation()")).toContain(
			"SettingsController.shared.dictationEnabled = false",
		);
	});

	test("Settings turns Dictation on and off and disables the other rows while off", () => {
		expect(pane).toContain("isOn: $controller.dictationEnabled");
		// The Permissions section shows only while Dictation is on; the other 2
		// sections stay visible and disabled.
		expect(pane.split(".disabled(!controller.dictationEnabled)")).toHaveLength(
			3,
		);
		expect(swiftBlock(settings, "var dictationEnabled: Bool")).toContain(
			"DictationController.shared.setEnabled(newValue)",
		);
		// Reset removes the stored choice, so the default (off) applies, and
		// Dictation stops in the running app.
		expect(swiftBlock(settings, "func resetAllSettingsToDefaults()")).toContain(
			"resetDictationChoice()",
		);
		expectCalls(swiftBlock(settings, "func resetDictationChoice()"), [
			"DictationController.shared.stop()",
			"DictationEnablement.removeChoice()",
		]);
	});
});

test("the permission rows are read in one place, again on activation and after a request, and by no view", () => {
	for (const call of [
		"AXIsProcessTrusted",
		"authorizationStatus(",
		"isAccessibilityGranted",
		"isMicrophoneGranted",
		"isSpeechRecognitionGranted",
		"permissionActionTitle(",
	]) {
		expect(pane).not.toContain(call);
		expect(settings).not.toContain(call);
	}
	const refresh = "func refreshDictationPermissionRowsIfShown()";
	expect(filesContaining(".livePermissionRows()")).toEqual([settingsPath]);
	expect(settings.split(".livePermissionRows()")).toHaveLength(2);
	expect(swiftBlock(settings, refresh)).toMatch(
		/guard Self\.readsDictationPermissions\([\s\S]*\) else \{ return \}[\s\S]*\.livePermissionRows\(\)/,
	);
	for (const caller of [
		"func refreshSystemOwnedStateAfterActivation()",
		"func performDictationPermissionAction(for destination:",
	])
		expect(swiftBlock(settings, caller), caller).toContain(
			"refreshDictationPermissionRowsIfShown()",
		);
});

describe("the recognizer of a Dictation that is off", () => {
	test("ends the warm start and releases the speech models", () => {
		const off = swiftBlock(recognizer, "    func turnOff()");
		expectCalls(off, [
			"warmStartTask?.cancel()",
			"SpeechModels.endRetention()",
		]);
		expect(off).not.toContain("scheduleWarmStartIfPossible");
	});

	test("a cancelled start opens no microphone and downloads no model", () => {
		const start = swiftBlock(recognizer, "func startAnalyzerPipeline()");
		expect(start).toMatch(
			/await startResources\([\s\S]*!Task\.isCancelled[\s\S]*await DictationMicrophone\.open\(/,
		);
		expect(swiftBlock(recognizer, "func ensureSpeechModelReady(")).toMatch(
			/AssetInventory\.assetInstallationRequest\([\s\S]*try Task\.checkCancellation\(\)[\s\S]*downloadSpeechModelWithReservationRecovery\(/,
		);
	});

	test("only a session opens the microphone, and never on the main thread", () => {
		expect(recognizer).not.toContain("AVAudioEngine()");
		expect(recognizer.split("DictationMicrophone.open(")).toHaveLength(2);
		const microphone = read("Features/Dictation/DictationMicrophone.swift");
		const open = microphone.slice(
			microphone.indexOf("    static func open("),
			microphone.indexOf("    static func close("),
		);
		const queued = open.indexOf("try await run {");
		expect(queued).toBeGreaterThanOrEqual(0);
		for (const call of ["= makeEngine()", ".prepare()", ".start()"]) {
			expect(open.indexOf(call), call).toBeGreaterThan(queued);
			expect(microphone.split(call), call).toHaveLength(2);
		}
	});

	test("Settings lists the microphones only in the refresh that the shown pane asks for", () => {
		const refresh = swiftBlock(
			settings,
			"func refreshDictationInputDeviceOptions()",
		);
		const reads = refresh.split("DictationAudioDeviceResolver.").length;
		expect(reads).toBeGreaterThan(1);
		// The model exists from launch on, so no stored property may read them.
		expect(settings.split("DictationAudioDeviceResolver.")).toHaveLength(reads);
	});
});
