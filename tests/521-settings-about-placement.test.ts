import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Settings opens with the frame it had when it closed. The display it was on
// can be gone by then. This runs the real window controller; the window is made
// but never ordered in, so nothing appears on screen.

const root = mkdtempSync(join(tmpdir(), "yen-settings-placement-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("Settings never opens where no display is", () => {
	const features = join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features",
	);
	const main = join(root, "main.swift");
	writeFileSync(
		main,
		`import AppKit
enum SettingsSpacing { static let panelIdealWidth: CGFloat = 900; static let panelMinWidth: CGFloat = 760 }
enum SettingsPane { case general; var title: String { "General" } }
MainActor.assumeIsolated {
    _ = NSApplication.shared
    let settings = SettingsWindowController()
    @MainActor func reopen(_ frame: NSRect) -> NSRect {
        _ = settings.ensureWindow()
        settings.window!.setFrame(frame, display: false)
        settings.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: settings.window))
        _ = settings.ensureWindow()
        return settings.window!.frame
    }
    let visible = NSScreen.main!.visibleFrame
    let far = reopen(NSRect(x: visible.maxX + 50_000, y: 50_000, width: 900, height: 700))
    print("after its display left", visible.contains(far), far.size == NSSize(width: 900, height: 700))
    print("stored for the next step", settings.storedFrame == far)
    let same = NSRect(x: visible.minX + 40, y: visible.minY + 40, width: 900, height: 700)
    print("on the same display", reopen(same) == same)
    // The 2 displays of a Mac with an external one on its left.
    let builtIn = NSRect(x: 0, y: 0, width: 1800, height: 1130)
    let external = NSRect(x: -1920, y: 54, width: 1920, height: 1050)
    let last = NSRect(x: 300, y: 200, width: 900, height: 700)
    print("key window on its display", YENGeometryClamp.reopened(last, on: builtIn) == last)
    print("key window on the other", YENGeometryClamp.reopened(last, on: external))
    print("half below the screen", YENGeometryClamp.reopened(NSRect(x: 300, y: -300, width: 900, height: 700), on: builtIn))
    print("larger than the display", YENGeometryClamp.reopened(NSRect(x: 0, y: 0, width: 2600, height: 1400), on: external))
    print("About", YENGeometryClamp.centered(size: NSSize(width: 300, height: 204), on: external))
    print("windows on screen", NSApp.windows.filter(\\.isVisible).count)
}
`,
	);
	const binary = join(root, "placement");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			join(features, "Settings/SettingsWindowController.swift"),
			join(features, "Settings/SettingsWindowFactory.swift"),
			join(features, "Settings/SettingsWindow.swift"),
			join(features, "Terminal/GeometryClamp.swift"),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual([
		"after its display left true true",
		"stored for the next step true",
		"on the same display true",
		"key window on its display true",
		"key window on the other (-1410.0, 317.0, 900.0, 700.0)",
		"half below the screen (300.0, 0.0, 900.0, 700.0)",
		"larger than the display (-1920.0, 54.0, 1920.0, 1050.0)",
		"About (-1110.0, 689.0, 300.0, 204.0)",
		"windows on screen 0",
	]);
}, 300_000);
