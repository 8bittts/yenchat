import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Dictation is off until the user turns it on. While it is off, YEN starts no
// event tap, timer or menu bar item, asks for no permission, opens no
// microphone, and prepares or downloads no speech model. The recognizer needs a
// microphone and a speech model to run, so these contracts read the overlay
// sources; DictationPermissionStateTests runs the controller with a fake one.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const appDelegatePath = "App/AppDelegate.swift";
const controllerPath = "Features/Dictation/DictationController.swift";
const copyPath = "Features/Dictation/DictationCopy.swift";
const hotKeyPath = "Features/Dictation/DictationHotKey.swift";
const policyPath = "Features/Dictation/DictationPermissionMenuPolicy.swift";
const recognizerPath = "Features/Dictation/SpeechAnalyzerRecognizer.swift";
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

const systemReads = [
	"AXIsProcessTrusted",
	"authorizationStatus(",
	"isAccessibilityGranted",
	"isMicrophoneGranted",
	"isSpeechRecognitionGranted",
];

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
	test("one preference holds the choice, and reading it asks macOS nothing", () => {
		const enablement = enablementSource();
		expect(enablement).toContain(
			'static let preferenceKey = "com.yenchat.yen.dictationEnabled"',
		);
		expect(enablement).not.toContain("AXIsProcessTrusted");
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
			"discardSessionWork()",
			"stopBlinkTimer()",
			"removeStatusItem()",
		]) {
			expect(stop).toContain(call);
		}
		const discard = body(controller, "    func discardSessionWork()");
		for (const call of [
			"forceStopAndResetSession(",
			"resetQueuedInsertions()",
			"recognizer.turnOff()",
		]) {
			expect(discard).toContain(call);
		}
		const remove = body(controller, "private func removeStatusItem()");
		expect(remove).toContain("NSStatusBar.system.removeStatusItem(");

		const hotKey = read(hotKeyPath);
		const hotKeyStop = body(hotKey, "    func stop()");
		for (const call of ["healthTimer?.invalidate()", "stopTapResources()"]) {
			expect(hotKeyStop).toContain(call);
		}
		expect(hotKey.match(/\bTimer\(/g) ?? []).toHaveLength(1);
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
	test("the menu bar item's menu turns Dictation off through the Settings switch", () => {
		expect(read(copyPath)).toContain(
			'static let turnOffActionTitle = "Turn Off Dictation"',
		);
		const controller = read(controllerPath);
		const item = body(controller, "private lazy var turnOffItem: NSMenuItem");
		expect(item).toContain("DictationCopy.turnOffActionTitle");
		expect(item).toContain("#selector(turnOffDictation)");
		expect(body(controller, "private func makeStatusItem()")).toContain(
			"menu.addItem(turnOffItem)",
		);
		expect(body(controller, "@objc private func turnOffDictation()")).toContain(
			"SettingsController.shared.dictationEnabled = false",
		);
	});

	test("Settings turns Dictation on and off and disables the other rows while off", () => {
		const pane = body(read(panesPath), "struct SettingsDictationPane: View");
		expect(pane).toContain("isOn: $controller.dictationEnabled");
		// The Permissions section shows only while Dictation is on; the other 2
		// sections stay visible and disabled.
		expect(
			pane.match(/\.disabled\(!controller\.dictationEnabled\)/g) ?? [],
		).toHaveLength(2);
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

describe("dictation permissions", () => {
	test("no authorization call sits in a view or a bound getter", () => {
		const pane = body(read(panesPath), "struct SettingsDictationPane: View");
		const settings = read(settingsPath);
		for (const call of [...systemReads, "permissionActionTitle("]) {
			expect(pane).not.toContain(call);
			expect(settings).not.toContain(call);
		}
		// The row policy is pure: the caller passes every state in.
		const rows = body(read(policyPath), "static func permissionRows(");
		for (const call of systemReads) expect(rows).not.toContain(call);
		// macOS is read only in the explicit refresh, never in a property.
		expect(
			body(settings, "func refreshDictationPermissionRowsIfShown()"),
		).toContain("DictationPermissionMenuPolicy.livePermissionRows()");
		expect(settings).toContain(
			"var dictationPermissionRows: [DictationPermissionRow] = []",
		);
	});
	test("the rows refresh on activation and after a request, and never poll", () => {
		const settings = read(settingsPath);
		const guarded = body(settings, "static func readsDictationPermissions(");
		for (const condition of [
			"windowVisible",
			"selectedPane == .dictation",
			"dictationEnabled",
		]) {
			expect(guarded).toContain(condition);
		}
		const refresh = body(
			settings,
			"func refreshDictationPermissionRowsIfShown()",
		);
		expect(refresh).toMatch(
			/^\s*guard Self\.readsDictationPermissions\([\s\S]*?\) else \{ return \}\s*let rows = DictationPermissionMenuPolicy\.livePermissionRows\(\)/,
		);
		// Every read of the rows goes through the guarded refresh.
		expect(filesContaining(".livePermissionRows()")).toEqual([settingsPath]);
		expect(settings.match(/\.livePermissionRows\(\)/g)).toHaveLength(1);
		expect(
			body(settings, "private func refreshSystemOwnedStateAfterActivation()"),
		).toContain("refreshDictationPermissionRowsIfShown()");
		const action = body(
			settings,
			"func performDictationPermissionAction(for destination:",
		);
		expect(action).toContain("DictationController.shared.openSettings(");
		expect(action).toContain("refreshDictationPermissionRowsIfShown()");
		const tick = body(settings, "private func updatePermissionPolling()");
		expect(tick).toContain("selectedSettingsPane == .notifications");
		expect(tick).not.toContain("livePermissionRows");
		expect(tick).not.toContain("refreshDictation");
	});
});

describe("Dictation off", () => {
	const recognizer = read(recognizerPath);

	test("ends the warm start and releases the speech models", () => {
		const off = body(recognizer, "    func turnOff()");
		expect(off).toContain("warmStartTask?.cancel()");
		expect(off).toContain("warmStartContext = nil");
		expect(off).toContain("SpeechModels.endRetention()");
		expect(off).not.toContain("scheduleWarmStartIfPossible");
		expect(
			read("Features/Dictation/DictationRecognizerProtocol.swift"),
		).toContain("func turnOff()");
	});
	test("a cancelled start opens no microphone and downloads no model", () => {
		const start = body(
			recognizer,
			"private func startAnalyzerPipeline() async throws",
		);
		const resources = start.indexOf("await startResources(");
		const opened = start.indexOf("await DictationMicrophone.open(");
		expect(resources).toBeGreaterThanOrEqual(0);
		expect(opened).toBeGreaterThan(resources);
		expect(start.slice(resources, opened)).toContain("!Task.isCancelled");
		const model = body(recognizer, "private func ensureSpeechModelReady(");
		const download = model.indexOf(
			"downloadSpeechModelWithReservationRecovery(",
		);
		const request = model.indexOf("AssetInventory.assetInstallationRequest(");
		expect(request).toBeGreaterThanOrEqual(0);
		expect(model.slice(request, download)).toContain(
			"try Task.checkCancellation()",
		);
	});
	test("only a session opens the microphone, and never on the main thread", () => {
		expect(recognizer.includes("AVAudioEngine()")).toBe(false);
		expect(recognizer.match(/DictationMicrophone\.open\(/g) ?? []).toHaveLength(
			1,
		);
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
	test("Settings asks macOS for no microphone before the Dictation pane shows", () => {
		const settings = read(settingsPath);
		// The model exists from launch on, so a stored property must not read them.
		expect(settings).toContain(
			"private(set) var dictationInputDeviceOptions: [DictationInputDeviceOption] = []",
		);
		const reads = settings.match(/DictationAudioDeviceResolver\./g) ?? [];
		const refresh = body(settings, "func refreshDictationInputDeviceOptions()");
		expect(reads.length).toBeGreaterThan(0);
		expect(refresh.match(/DictationAudioDeviceResolver\./g)).toHaveLength(
			reads.length,
		);
	});
	test("a late blink adds no menu bar item", () => {
		const blink = body(read(controllerPath), "private func toggleIndicator()");
		expect(blink).toContain("statusItemStorage?");
		expect(blink).not.toMatch(/\bstatusItem\./);
	});
});
