import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// Under the hardened runtime, macOS refuses these resources without a prompt when the
// responsible app lacks the entitlement, also for a program in a pane. A usage text
// without its entitlement is therefore never shown, and says YEN may ask for data that it
// cannot ask for. Reminders and system audio have no such entitlement: there the text is
// what lets a program in a pane ask, so it stays, as in Ghostty.

const APP = join(process.cwd(), "yen-app");
const NEEDS: [RegExp, string][] = [
	[/^NSAppleEvents/, "com.apple.security.automation.apple-events"],
	[/^NSCalendars/, "com.apple.security.personal-information.calendars"],
	[/^NSCamera/, "com.apple.security.device.camera"],
	[/^NSContacts/, "com.apple.security.personal-information.addressbook"],
	[/^NSLocation/, "com.apple.security.personal-information.location"],
	[/^NSMicrophone/, "com.apple.security.device.audio-input"],
	[/^NSPhotoLibrary/, "com.apple.security.personal-information.photos-library"],
];
const USAGE = /UsageDescription(?:Dictionary)?$/;

function plist<T>(path: string): T {
	const result = spawnSync(
		"/usr/bin/plutil",
		["-convert", "json", "-o", "-", path],
		{ encoding: "utf8" },
	);
	expect(result.status).toBe(0);
	return JSON.parse(result.stdout) as T;
}

interface BuildSettings {
	[key: string]: unknown;
	CODE_SIGN_ENTITLEMENTS?: string;
	INFOPLIST_FILE?: string;
}

interface Configuration {
	name: string;
	entitlements: Record<string, unknown>;
	texts: string[];
}

/** Each build configuration of the app target, with every usage text the app gets. */
function configurations(): Configuration[] {
	const { objects } = plist<{
		objects: Record<
			string,
			{ isa: string; name?: string; buildSettings?: BuildSettings }
		>;
	}>(join(APP, "YEN.xcodeproj/project.pbxproj"));
	const found: Configuration[] = [];
	for (const { isa, name = "", buildSettings = {} } of Object.values(objects)) {
		const file = buildSettings.CODE_SIGN_ENTITLEMENTS;
		if (isa !== "XCBuildConfiguration" || !file) continue;
		const info = plist<Record<string, unknown>>(
			join(APP, buildSettings.INFOPLIST_FILE ?? ""),
		);
		const generated = Object.keys(buildSettings).map((key) =>
			key.replace(/^INFOPLIST_KEY_/, ""),
		);
		found.push({
			name,
			entitlements: plist(join(APP, file)),
			texts: [...Object.keys(info), ...generated].filter((key) =>
				USAGE.test(key),
			),
		});
	}
	return found;
}

function lazy<T>(read: () => T): () => T {
	let value: T | undefined;
	return () => {
		value ??= read();
		return value;
	};
}

describe("the permission texts of the app", () => {
	const all = lazy(configurations);

	test("each configuration of the app is read, with its texts", () => {
		expect(
			all()
				.map(({ name }) => name)
				.toSorted(),
		).toEqual(["Debug", "Release", "ReleaseLocal"]);
		for (const { texts } of all()) {
			expect(texts).toContain("NSMicrophoneUsageDescription");
			expect(texts).toContain("NSAppleEventsUsageDescription");
		}
	});

	test("a text for a resource that needs an entitlement has that entitlement", () => {
		const useless = all().flatMap(({ name, entitlements, texts }) =>
			texts
				.filter((text) =>
					NEEDS.some(
						([key, entitlement]) =>
							key.test(text) && entitlements[entitlement] !== true,
					),
				)
				.map((text) => `${name}: ${text}`),
		);
		expect(useless).toEqual([]);
	});

	test("a program in a pane can still ask for reminders", () => {
		for (const { texts } of all()) {
			expect(texts).toContain("NSRemindersUsageDescription");
		}
	});
});
