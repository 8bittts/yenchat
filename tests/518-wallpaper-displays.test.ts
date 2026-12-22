import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real wallpaper manager, state, store and window router against
// displays described in the driver. The panels, the players and `NSScreen` are
// stand-ins, so no window opens and no display is touched.
//
// The displays behave as macOS was seen to: a display that is connected again
// can have a new number and new Space ids, and a number with no display
// has no UUID.

const macos = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const wallpaper = join(macos, "Features/MovingWallpaper");
const root = mkdtempSync(join(tmpdir(), "yen-wallpaper-displays-"));
const binary = join(root, "displays");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import AppKit
import CoreMedia

final class NSScreen {
    static var screens: [NSScreen] { World.displays.map(NSScreen.init) }
    let displayID: CGDirectDisplayID?
    let frame: NSRect
    init(_ display: Display) { displayID = display.id; frame = display.frame }
}

struct Display {
    var name: String
    var id: CGDirectDisplayID
    var frame: NSRect
    /// Space ids; a full-screen app's Space is negative.
    var spaces: [Int]
    var current: Int
    var reportsUUID = true
}

@MainActor enum World {
    nonisolated(unsafe) static var displays: [Display] = []
    static func snapshot() -> ManagedDisplaySpacesSnapshot {
        func space(_ id: Int) -> [String: Any] {
            ["id64": NSNumber(value: abs(id)), "type": NSNumber(value: id < 0 ? 4 : 0)]
        }
        return .from(
            rawEntries: displays.filter(\\.reportsUUID).map {
                ["Display Identifier": $0.name, "Current Space": space($0.current), "Spaces": $0.spaces.map(space)]
            },
            screensByDisplayIdentifier: Dictionary(uniqueKeysWithValues: displays.filter(\\.reportsUUID).map { ($0.name, $0.id) }),
            fallbackGlobalSpaceID: UInt64(abs(displays.first?.current ?? 1))
        )
    }
    static let identity = DisplayIdentity(
        uuid: { id in displays.first { $0.id == id && $0.reportsUUID }?.name },
        connectedDisplayID: { name in displays.first { $0.name == name }?.id }
    )
}

@MainActor protocol WallpaperContentView: NSView { var isPlaybackPaused: Bool { get set } }
@MainActor class Content: NSView, WallpaperContentView {
    var isPlaybackPaused = false
    var isMuted = true
    var onFailure: ((URL, String) -> Void)?
}
final class VideoWallpaperView: Content { func loadVideo(url: URL, resumeTime: CMTime?) {} }
final class GIFWallpaperView: Content { func loadGIF(url: URL) {} }

@MainActor final class WallpaperWindowController {
    static var open: [WallpaperWindowController] = []
    var frame: NSRect
    var currentURL: URL?
    var content: Content?
    var suspended = false
    var playbackTime: CMTime? { nil }
    init(screen: NSScreen) { frame = screen.frame; Self.open.append(self) }
    func show(_ view: any WallpaperContentView, url: URL) { content = view as? Content; currentURL = url }
    func setMuted(_ muted: Bool) { content?.isMuted = muted }
    func setPowerSuspended(_ suspended: Bool) { self.suspended = suspended }
    func reposition(to screen: NSScreen) { frame = screen.frame }
    func close() { Self.open.removeAll { $0 === self } }
}

enum DemoWallpapers {
    enum Outcome { case video(URL); case failed(String) }
    static func next<G: RandomNumberGenerator>(after current: String?, using generator: inout G) -> String { "demo" }
    static func cachedURL(_ name: String) -> URL? { nil }
    static func download(_ name: String) async -> Outcome { .failed("") }
}
enum PhotosShuffleFailure: Equatable { case accessDenied; var message: String { "" } }
enum PhotosService {
    enum Outcome { case video(URL); case failed(PhotosShuffleFailure) }
    static func shuffle() async -> Outcome { .failed(.accessDenied) }
}
enum WallpaperPresentation { static func announce(_ message: String) {} }

let builtIn = Display(name: "BUILT-IN", id: 1, frame: NSRect(x: 0, y: 0, width: 1800, height: 1169), spaces: [1], current: 1)
let external = Display(name: "EXTERNAL", id: 5, frame: NSRect(x: -1920, y: 54, width: 1920, height: 1080), spaces: [709], current: 709)
let folder = URL(filePath: CommandLine.arguments[2])

@MainActor final class App {
    let suite: String
    var manager: WallpaperManager!
    init(_ displays: [Display]) {
        suite = folder.appending(path: "defaults-" + UUID().uuidString).path
        World.displays = displays
        launch()
    }
    func launch() {
        manager = WallpaperManager(
            persistenceStore: WallpaperPersistenceStore(userDefaults: UserDefaults(suiteName: suite)!, displayIdentity: World.identity),
            spacesSnapshot: { World.snapshot() }
        )
    }
    func quit() { manager.tearDown(); manager = nil }
    func file(_ name: String) -> URL {
        let url = folder.appending(path: name + ".gif")
        try! Data().write(to: url)
        return url
    }
    func pick(_ name: String) { manager.setWallpaper(url: file(name)) }
    func displays(_ displays: [Display]) {
        World.displays = displays
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }
    func spaces(_ displays: [Display]) {
        World.displays = displays
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
    }
    /// The file on each connected display, read from the open panels' frames.
    func show(_ step: String) {
        let shown = World.displays.map { display in
            let files = WallpaperWindowController.open.filter { $0.frame == display.frame }
                .map { $0.currentURL!.deletingPathExtension().lastPathComponent }
            return display.name + "=" + (files.isEmpty ? "none" : files.joined(separator: "+"))
        }
        print(step + ": " + shown.joined(separator: " ") + " panels=\\(WallpaperWindowController.open.count)")
    }
}

func with(_ display: Display, id: CGDirectDisplayID? = nil, spaces: [Int]? = nil, current: Int? = nil) -> Display {
    var copy = display
    if let id { copy.id = id }
    if let spaces { copy.spaces = spaces; copy.current = spaces[0] }
    if let current { copy.current = current }
    return copy
}

MainActor.assumeIsolated {
    let app = App([builtIn, external])
    switch CommandLine.arguments[1] {
    case "all-replug":
        app.pick("a"); app.show("set")
        app.displays([builtIn]); app.show("unplugged")
        var nameless = external; nameless.reportsUUID = false
        app.displays([builtIn, nameless]); app.show("plugged in without a UUID")
        app.displays([builtIn, with(external, id: 6, spaces: [801])]); app.show("plugged in")
        app.quit()
        World.displays = [builtIn]; app.launch(); app.show("launched without it")
        app.displays([with(external, id: 7, spaces: [900]), builtIn]); app.show("connected")
        app.manager.togglePause(); app.show("paused")
        app.displays([builtIn]); app.displays([builtIn, external]); app.show("replugged while paused")
        app.manager.togglePause(); app.show("resumed")
    case "number-changed":
        app.manager.togglePerDesktop(); app.pick("a"); app.show("set")
        app.displays([builtIn])
        app.displays([builtIn, with(external, id: 6)]); app.show("plugged in")
        app.quit(); app.launch(); app.show("relaunched")
    case "saved-while-unplugged":
        app.manager.togglePerDesktop(); app.pick("a")
        app.displays([builtIn]); app.manager.toggleMute(); app.quit()
        World.displays = [builtIn, with(external, id: 6)]
        app.launch(); app.show("relaunched")
    case "another-display":
        app.manager.togglePerDesktop(); app.pick("a"); app.quit()
        var other = with(external, spaces: [40]); other.name = "OTHER"
        World.displays = [builtIn, other]; app.launch(); app.show("launched with another display")
        app.quit()
        World.displays = [builtIn, with(external, id: 6)]; app.launch(); app.show("launched with the first again")
    case "no-uuid":
        app.manager.togglePerDesktop(); app.pick("a"); app.quit()
        var nameless = with(external, spaces: [40]); nameless.name = "NO-UUID"; nameless.reportsUUID = false
        World.displays = [builtIn, nameless]; app.launch(); app.show("launched")
        app.pick("b"); app.manager.toggleMute()
        app.displays([builtIn, with(external, id: 6)]); app.show("the first display is back")
    case "full-screen":
        app.manager.togglePerDesktop()
        app.pick("a")
        app.spaces([builtIn, with(external, spaces: [709, -850], current: -850)])
        app.pick("b")
        app.spaces([builtIn, external]); app.show("full screen closed")
    case "full-screen-scope":
        app.pick("a")
        app.spaces([builtIn, with(external, spaces: [709, -850], current: -850)])
        app.manager.togglePerDesktop()
        app.spaces([builtIn, with(external, spaces: [709, -850], current: 709)]); app.show("beside the full-screen app")
    case "short-list":
        let two = with(external, spaces: [709, 710])
        app.displays([builtIn, two])
        app.manager.togglePerDesktop(); app.pick("a")
        app.spaces([builtIn, with(two, current: 710)]); app.pick("b")
        app.displays([builtIn])
        app.displays([builtIn, with(external, spaces: [900])])
        app.displays([builtIn, two]); app.show("first desktop")
        app.spaces([builtIn, with(two, current: 710)]); app.show("second desktop")
    case "sound":
        app.pick("a"); app.manager.toggleMute()
        print("players with sound: \\(WallpaperWindowController.open.filter { $0.content?.isMuted == false }.count)")
    default: fatalError()
    }
}
`;

beforeAll(() => {
	const main = join(root, "main.swift");
	writeFileSync(main, driver);
	const sources = [
		"WallpaperManager",
		"WallpaperState",
		"WallpaperTypes",
		"WallpaperPersistenceStore",
		"WallpaperWindowRouter",
		"WallpaperRequestCoordinator",
		"WallpaperControlsInput",
		"DisplayIdentity",
		"ManagedDisplaySpaces",
		"PowerStateMonitor",
		"Log",
	].map((name) => join(wallpaper, `${name}.swift`));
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
			...sources,
			join(
				process.cwd(),
				"yen-app/inherited/macos/Sources/Helpers/Private/CGS.swift",
			),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

function run(scenario: string): string[] {
	const ran = spawnSync(binary, [scenario, root], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim().split("\n");
}

describe("one wallpaper for all desktops", () => {
	test("covers every connected display through replug, relaunch and pause", () => {
		const both = "BUILT-IN=a EXTERNAL=a panels=2";
		expect(run("all-replug")).toEqual([
			`set: ${both}`,
			"unplugged: BUILT-IN=a panels=1",
			`plugged in without a UUID: ${both}`,
			`plugged in: ${both}`,
			"launched without it: BUILT-IN=a panels=1",
			"connected: EXTERNAL=a BUILT-IN=a panels=2",
			"paused: EXTERNAL=none BUILT-IN=none panels=0",
			"replugged while paused: BUILT-IN=none EXTERNAL=none panels=0",
			`resumed: ${both}`,
		]);
	});
});

describe("a wallpaper per desktop", () => {
	const both = "BUILT-IN=a EXTERNAL=a panels=2";

	test("stays on a display whose number changed when it was plugged in again", () => {
		expect(run("number-changed")).toEqual([
			`set: ${both}`,
			`plugged in: ${both}`,
			`relaunched: ${both}`,
		]);
	});

	test("survives a save while its display is unplugged", () => {
		expect(run("saved-while-unplugged")).toEqual([`relaunched: ${both}`]);
	});

	test("never moves to another display that has the first one's number", () => {
		expect(run("another-display")).toEqual([
			"launched with another display: BUILT-IN=a OTHER=none panels=1",
			`launched with the first again: ${both}`,
		]);
	});

	test("is not taken by a display that reports no UUID", () => {
		expect(run("no-uuid")).toEqual([
			"launched: BUILT-IN=a NO-UUID=none panels=1",
			"the first display is back: BUILT-IN=b EXTERNAL=a panels=2",
		]);
	});

	test("goes to the desktop, not to the Space of a full-screen app", () => {
		expect(run("full-screen")).toEqual([
			"full screen closed: BUILT-IN=b EXTERNAL=b panels=2",
		]);
	});

	test("stays on the desktop when the switch is turned on beside a full-screen app", () => {
		expect(run("full-screen-scope")).toEqual([
			`beside the full-screen app: ${both}`,
		]);
	});

	test("comes back when a returning display lists its Spaces in 2 steps", () => {
		expect(run("short-list")).toEqual([
			"first desktop: BUILT-IN=b EXTERNAL=a panels=2",
			"second desktop: BUILT-IN=b EXTERNAL=b panels=2",
		]);
	});
});

test("sound plays from one display at a time", () => {
	expect(run("sound")).toEqual(["players with sound: 1"]);
});
