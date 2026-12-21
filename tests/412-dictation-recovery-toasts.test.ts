import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// One view per task: Settings > Dictation shows each permission and the local
// speech state, so Dictation opens no modal for them. While YEN is active a
// missing or revoked permission, or a blocked start, shows the existing Open
// Settings toast in the visible terminal window, and its action opens the
// Dictation pane. In the background the system notification stays.
// These contracts read the overlay sources, because nothing compiles here.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const source = (path: string) => readFileSync(join(macos, path), "utf8");

const CONTROLLER = "Sources/Features/Dictation/DictationController.swift";
const POLICY = "Sources/Features/Dictation/DictationPermissionMenuPolicy.swift";

/** The text between the braces that open after `signature`, matched by depth. */
function body(text: string, signature: string): string {
	const start = text.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < text.length; index += 1) {
		if (text[index] === "{") depth += 1;
		if (text[index] === "}") {
			depth -= 1;
			if (depth === 0) return text.slice(open + 1, index);
		}
	}
	throw new Error(`unbalanced body after ${signature}`);
}

describe("dictation recovery toasts", () => {
	test("the Dictation sources raise no alert", () => {
		for (const path of [
			CONTROLLER,
			POLICY,
			"Sources/Features/Dictation/DictationPermissionController.swift",
		]) {
			const text = source(path);
			expect(text, path).not.toContain("NSAlert");
			expect(text, path).not.toContain("runModal");
			expect(text, path).not.toContain("beginSheetModal");
		}
		const controller = source(CONTROLLER);
		expect(controller).not.toContain("Dictation Permissions Changed");
		expect(controller).not.toContain('"Dictation Requires Permissions"');
		expect(controller).not.toContain("showPermissionAlert");
	});

	test("the toast is the existing Open Settings toast on the Dictation pane", () => {
		const controller = source(CONTROLLER);
		const poster = body(
			controller,
			"static func postRecoveryToast(_ message: String)",
		);
		expect(poster).toContain("AppDelegate.terminalToastHostWindowNumber()");
		expect(poster).toContain("DisabledFeatureToast.post(");
		expect(poster).toContain("settingsPane: .dictation");
	});

	test("a foreground recovery goes to the toast and a background one to the notification", () => {
		const controller = source(CONTROLLER);
		const missing = body(controller, "private func reportMissingPermissions()");
		expect(missing).toContain("guard appIsActiveProvider() else");
		expect(missing).toContain(
			"postPermissionNeededNotification(missing: missing)",
		);
		expect(missing).toContain(
			"foregroundRecoveryReporter(DictationRecoveryToastPolicy.missingPermissionsMessage(",
		);

		const revoked = body(
			controller,
			"private func showPermissionRevokedNotice(missing: [PrivacyDestination])",
		);
		expect(revoked).toContain("guard appIsActiveProvider() else");
		expect(revoked).toContain(
			"postPermissionRevokedNotification(missing: missing)",
		);
		expect(revoked).toContain(
			"foregroundRecoveryReporter(DictationRecoveryToastPolicy.revokedPermissionsMessage(",
		);

		const service = body(
			controller,
			"private func reportLocalServiceIssue(_ issue: LocalServiceIssue)",
		);
		expect(service).toContain("guard appIsActiveProvider() else");
		expect(service).toContain(
			"postLocalServiceNeededNotification(issue: issue)",
		);
		expect(service).toContain(
			"foregroundRecoveryReporter(DictationRecoveryToastPolicy.localServiceMessage(for: issue))",
		);
	});

	test("the toast reporter can be injected and is silent in a headless controller", () => {
		const controller = source(CONTROLLER);
		expect(controller).toContain(
			"typealias ForegroundRecoveryReporter = @MainActor (_ message: String) -> Void",
		);
		expect(controller).toContain(
			"foregroundRecoveryReporter: ForegroundRecoveryReporter? = nil,",
		);
		expect(controller).toMatch(
			/self\.foregroundRecoveryReporter = foregroundRecoveryReporter\s*\?\? \(suppressInteractiveUI \? \{ _ in \} : DictationController\.postRecoveryToast\)/,
		);
	});

	test("each message names the Dictation pane", () => {
		const policy = source(POLICY);
		const toast = body(policy, "enum DictationRecoveryToastPolicy");
		expect(toast).toContain("Settings › \\(SettingsPane.dictation.title)");
		for (const signature of [
			"static func missingPermissionsMessage(names: [String]) -> String",
			"static func revokedPermissionsMessage(names: [String]) -> String",
			"static func localServiceMessage(for issue: DictationController.LocalServiceIssue) -> String",
		]) {
			expect(toast, signature).toContain(signature);
		}
	});
});
