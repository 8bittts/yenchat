import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Overlay members with no caller in the app after the 2.000 trim. Each one
// was either never called or called only by a test of itself, so the
// declaration and that test go together.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const read = (path: string) => readFileSync(join(macos, path), "utf8");

function swiftFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...swiftFiles(path));
		else if (name.endsWith(".swift")) out.push(path);
	}
	return out;
}

const files = ["Sources", "Tests"].flatMap((root) =>
	swiftFiles(join(macos, root)),
);

const removed = [
	"shouldHandleWindowNotification",
	"shouldConsumeDisabledToggleHotkey",
	"clampedLength",
	"resolveAutomationCommandAllowingLegacyIdentity",
	"syncFixedRegistryShortcut",
	"ttyRecordPath",
	"setExtent",
	"testingTrackedOnlyStatusArguments",
	"_testPreviewCacheEntryCount",
	"attachCommandLine",
	"hasCommits",
];

describe("dead overlay members are gone", () => {
	test("the scan sees the overlay sources and tests", () => {
		expect(files.length).toBeGreaterThan(300);
	});

	for (const symbol of removed) {
		test(`${symbol} has no declaration and no caller`, () => {
			const word = new RegExp(`(^|[^A-Za-z0-9_])${symbol}([^A-Za-z0-9_]|$)`);
			const hits = files
				.filter((path) => word.test(readFileSync(path, "utf8")))
				.map((path) => relative(macos, path));
			expect(hits).toEqual([]);
		});
	}

	test("the disabled-hotkey helper keeps only the key match the monitor calls", () => {
		const helper = read("Sources/Helpers/DisabledToggleHotkey.swift");
		expect(helper).toContain("static func isToggleHotkey(");
		expect(helper).not.toContain("static func shouldConsume(");
		expect(read("Sources/App/AppDelegate.swift")).toContain(
			"TabSidebarController.isToggleHotkey(",
		);
	});

	test("the remote attach quoting stays tested on the function panes use", () => {
		const tests = read("Tests/Sessions/RemoteSessionsTests.swift");
		expect(tests).toContain("RemoteSessions.shellQuoted(");
		expect(read("Sources/Features/Sessions/RemotePanes.swift")).toContain(
			"words.map(RemoteSessions.shellQuoted)",
		);
	});

	test("no comment describes the removed notifications alert", () => {
		expect(read("Sources/App/AppDelegate.swift")).not.toContain(
			'modal "Notifications Are Blocked" alert',
		);
	});
});
