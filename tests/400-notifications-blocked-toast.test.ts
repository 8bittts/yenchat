import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// One view per task: a state that a Settings pane already shows opens no modal.
// Notifications that macOS blocks raise one toast per denied run, in a visible
// terminal window, whose action opens Settings on the Notifications pane; the
// disabled-feature toast names the pane that holds the switch.
// These contracts read the overlay sources, because nothing compiles here.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const source = (path: string) => readFileSync(join(macos, path), "utf8");

const DELIVERY = "Sources/App/AppDelegate+NotificationSound.swift";
const POLICIES = "Sources/Helpers/NotificationPolicies.swift";
const POSTER = "Sources/Helpers/DisabledFeatureToast.swift";
const TOAST = "Sources/Features/Terminal/HotkeyDisabledToast.swift";
const TERMINAL_VIEW = "Sources/Features/Terminal/TerminalView.swift";
const PANES = "Sources/Features/Settings/SettingsPanel.swift";

/** The text of one Swift declaration, from its first line to its closing brace. */
function declaration(text: string, opening: string): string {
	const lines = text.split("\n");
	const start = lines.findIndex((line) => line.trim().startsWith(opening));
	expect(start, opening).toBeGreaterThanOrEqual(0);
	const indent = /^\s*/.exec(lines[start] ?? "")?.[0] ?? "";
	const end = lines.findIndex((line, i) => i > start && line === `${indent}}`);
	expect(end, opening).toBeGreaterThan(start);
	return lines.slice(start, end + 1).join("\n");
}

/** The title the Settings window shows for a pane. */
function paneTitle(pane: string): string {
	const match = new RegExp(`case \\.${pane}: return "([^"]+)"`).exec(
		source(PANES),
	);
	expect(match, pane).not.toBeNull();
	return match?.[1] ?? "";
}

describe("blocked notifications", () => {
	test("raise no alert and name no Sounds pane", () => {
		const delivery = source(DELIVERY);
		expect(delivery).not.toContain("NSAlert");
		expect(delivery).not.toContain("runModal");
		expect(delivery).not.toContain("beginSheetModal");
		expect(delivery).not.toContain("Open Sounds");
		expect(delivery).not.toContain("Notifications Are Blocked");
	});

	test("raise no Dock bounce while YEN is in the background", () => {
		const handler = declaration(
			source(DELIVERY),
			"private static func handleDeniedManagedNotificationDelivery(",
		);
		expect(handler).not.toContain("requestUserAttention");
	});

	test("post one toast whose action opens the Notifications pane", () => {
		const handler = declaration(
			source(DELIVERY),
			"private static func handleDeniedManagedNotificationDelivery(",
		);
		expect(handler).toContain(
			"NotificationsBlockedToastPolicy.hostWindowNumber(",
		);
		expect(handler).toMatch(
			/DisabledFeatureToast\.post\(\s*message: NotificationsBlockedToastPolicy\.message,\s*settingsPane: \.notifications,/,
		);
		expect(handler).toContain("hasShownBlockedToast = true");
	});

	test("decide when to show in one pure policy beside the notification tests", () => {
		const policy = declaration(
			source(POLICIES),
			"enum NotificationsBlockedToastPolicy",
		);
		expect(policy).toContain("static func hostWindowNumber(");
		for (const input of [
			"authorizationStatus: UNAuthorizationStatus",
			"appIsActive: Bool",
			"hasShownToast: Bool",
			"terminalWindowNumber: Int?",
		])
			expect(policy, input).toContain(input);
		expect(source(POLICIES)).not.toContain("ManagedNotificationRecoveryPolicy");
		const tests = source(
			"Tests/Terminal/ServiceNotificationPayloadTests.swift",
		);
		expect(tests).toContain(
			"NotificationsBlockedToastPolicy.hostWindowNumber(",
		);
		expect(tests).toContain("TerminalToastHostPolicy.windowNumber(");
	});

	test("name the Notifications pane by its title", () => {
		const policy = declaration(
			source(POLICIES),
			"enum NotificationsBlockedToastPolicy",
		);
		expect(policy).toContain("Settings › \\(SettingsPane.notifications.title)");
		expect(paneTitle("notifications")).toBe("Notifications");
	});

	test("choose only a visible terminal window as the host", () => {
		const host = declaration(source(POLICIES), "enum TerminalToastHostPolicy");
		expect(host).toContain("isTerminalHost");
		expect(host).toContain("isOnScreen");
		const delivery = source(DELIVERY);
		expect(delivery).toContain("static func terminalToastHostWindowNumber()");
		expect(delivery).toContain("occlusionState.contains(.visible)");
	});
});

describe("the Open Settings toast", () => {
	test("opens the pane its post names, not a fixed one", () => {
		const toast = source(TOAST);
		expect(toast).toContain("@Binding var settingsPane: SettingsPane");
		expect(toast).toContain(
			"SettingsController.shared.show(pane: settingsPane)",
		);
		expect(toast).not.toContain("show(pane: .general)");
		expect(toast).toContain(
			'actionAccessibilityHint: "Opens the \\(settingsPane.title) pane in YEN Settings"',
		);
	});

	test("reads the pane from the post in the terminal window", () => {
		const view = source(TERMINAL_VIEW);
		expect(view).toContain("settingsPane: $hotkeyDisabledSettingsPane");
		expect(view).toContain(
			"Notification.Name.yenHotkeyDisabledSettingsPaneKey",
		);
		const poster = declaration(
			source(POSTER),
			"static func post(message: String, settingsPane: SettingsPane, windowNumber: Int)",
		);
		expect(poster).toContain(
			"Notification.Name.yenHotkeyDisabledSettingsPaneKey: settingsPane.rawValue",
		);
	});

	test("names the General pane, which holds the Workspace switches", () => {
		const poster = source(POSTER);
		expect(poster).toContain(
			'"\\(featureName) is off — enable it in Settings › \\(SettingsPane.general.title)"',
		);
		expect(paneTitle("general")).toBe("General");
		for (const path of [POSTER, TOAST]) {
			const text = source(path);
			expect(text, path).not.toContain("Settings › Workspace");
			expect(text, path).not.toContain("right-side scratchpad");
			expect(text, path).not.toContain("with the workspace and links");
		}
	});
});
