import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Dictation asks for its permissions inside Settings > Dictation. The
// onboarding window is gone: the pane shows one row per permission with its
// state and one action, and turning Dictation on opens no window of its own.
// Nothing here compiles, so these contracts read the overlay sources.

const repoRoot = process.cwd();
const overlay = join(repoRoot, "yen-terminal/overlays/macos");
const sources = join(overlay, "Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const controllerPath = "Features/Dictation/DictationController.swift";
const policyPath = "Features/Dictation/DictationPermissionMenuPolicy.swift";
const settingsPath = "Features/Settings/SettingsController.swift";
const panesPath = "Features/Settings/SettingsStudioPanes.swift";
const refreshingPath = "Helpers/PermissionRefreshing.swift";

const retiredFiles = [
	"Sources/Features/Onboarding/OnboardingController.swift",
	"Sources/Features/Onboarding/OnboardingPanel.swift",
	"Sources/App/AppDelegate+Onboarding.swift",
];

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

const systemReads = [
	"AXIsProcessTrusted",
	"authorizationStatus(",
	"isAccessibilityGranted",
	"isMicrophoneGranted",
	"isSpeechRecognitionGranted",
];

describe("dictation permissions in Settings", () => {
	test("no file, type, call or stored setup key of the onboarding window remains", () => {
		for (const file of retiredFiles) {
			expect(existsSync(join(overlay, file))).toBe(false);
		}
		const retiredNames = [
			"OnboardingController",
			"OnboardingPanel",
			"showOnboardingIfNeeded",
			"needsOnboarding",
			"hasCompletedSetup",
			"hasDismissedSetup",
			"OnboardingWindowLifecycleTests",
		];
		const scanned = [
			...swiftFiles(join(overlay, "Sources")),
			...swiftFiles(join(overlay, "Tests")),
			join(repoRoot, "scripts/lib/overlay-data/app-delegate-hooks.txt"),
			join(repoRoot, "scripts/native/01-macos-smoke.sh"),
		];
		const hits = scanned.flatMap((file) => {
			const text = readFileSync(file, "utf8");
			return retiredNames
				.filter((name) => text.includes(name))
				.map((name) => `${relative(repoRoot, file)}: ${name}`);
		});
		expect(hits).toEqual([]);
	});

	test("the reference pipeline removes the copied onboarding files", () => {
		const rows = readFileSync(
			join(repoRoot, "scripts/lib/overlay-data/retired-paths.tsv"),
			"utf8",
		)
			.trim()
			.split("\n")
			.filter((row) => row.startsWith("onboarding\t"))
			.map((row) => row.split("\t")[1]);
		expect(rows.sort()).toEqual(
			retiredFiles.map((file) => `ghostty/macos/${file}`).sort(),
		);
		const copyPhase = readFileSync(
			join(repoRoot, "scripts/lib/overlay-phases/06-copy.sh"),
			"utf8",
		);
		expect(copyPhase).toMatch(/^remove_overlay_retired_files onboarding$/m);
	});

	test("the Dictation pane shows 3 permission rows only while Dictation is on", () => {
		const pane = body(read(panesPath), "struct SettingsDictationPane: View");
		expect(pane).toMatch(
			/if controller\.dictationEnabled \{\s*Section \{\s*ForEach\(controller\.dictationPermissionRows\)/,
		);
		// The row view is shared with the Shortcuts pane's Accessibility row.
		expect(pane).toContain("SettingsPermissionRow(row: row)");
		expect(
			body(read(panesPath), "struct SettingsPermissionRow: View"),
		).toContain("SettingsStudioStatusLabel(");
		expect(pane).toContain(
			"controller.performDictationPermissionAction(for: row.destination)",
		);
		const rows = body(read(policyPath), "static func permissionRows(");
		const order = [
			"row(for: .accessibility",
			"row(for: .microphone",
			"row(for: .speechRecognition",
		].map((call) => rows.indexOf(call));
		for (const index of order) expect(index).toBeGreaterThanOrEqual(0);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(rows.match(/row\(for: \./g) ?? []).toHaveLength(3);
	});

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
		const refreshing = read(refreshingPath);
		expect(refreshing).not.toContain("OnboardingController");
		expect(body(refreshing, "func refreshPermissions()")).toContain(
			"DictationPermissionMenuPolicy.livePermissionRows()",
		);
		expect(refreshing).toContain(
			"var dictationPermissionRows: [DictationPermissionRow]",
		);
	});

	test("turning Dictation on opens no window and shows the pane instead", () => {
		const setEnabled = body(
			read(controllerPath),
			"func setEnabled(_ enabled: Bool)",
		);
		expect(setEnabled).toContain(
			"SettingsController.shared.showDictationPaneIfHidden()",
		);
		for (const call of ["Onboarding", "NSWindow", "makeKeyAndOrderFront"]) {
			expect(setEnabled).not.toContain(call);
		}
		const reveal = body(read(settingsPath), "func showDictationPaneIfHidden()");
		expect(reveal).toContain("show(pane: .dictation)");
	});

	test("the rows refresh on activation and after a request, and never poll", () => {
		const settings = read(settingsPath);
		expect(settings).toContain(
			"private static let permissionPollingPanes: Set<SettingsPane> = [.notifications]",
		);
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
		expect(refresh).toContain("Self.readsDictationPermissions(");
		expect(refresh).toContain("refreshPermissions()");
		// Every read of the rows goes through the guarded refresh.
		expect(settings.match(/\brefreshPermissions\(\)/g) ?? []).toHaveLength(1);
		expect(
			body(settings, "private func refreshSystemOwnedStateAfterActivation()"),
		).toContain("refreshDictationPermissionRowsIfShown()");
		const action = body(
			settings,
			"func performDictationPermissionAction(for destination:",
		);
		expect(action).toContain("DictationController.shared.openSettings(");
		expect(action).toContain("refreshDictationPermissionRowsIfShown()");
		const tick = body(settings, "private func startPermissionPolling()");
		expect(tick).not.toContain("refreshPermissions");
		expect(tick).not.toContain("refreshDictation");
	});
});
