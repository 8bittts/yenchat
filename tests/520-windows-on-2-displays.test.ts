import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the shipped window placement code on 2 made-up displays: a laptop
// display, and a larger one to its left that starts 54 points higher.

const inherited = "yen-app/inherited/macos/Sources";
const overlay = "yen-terminal/overlays/macos/Sources";
const root = mkdtempSync(join(tmpdir(), "yen-2-displays-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

/** The declaration that starts with `head`, to the brace that closes it. */
function declaration(path: string, head: string): string {
	const source = read(path);
	const at = source.indexOf(head);
	expect(at, `${head} in ${path}`).toBeGreaterThan(0);
	const start = source.lastIndexOf("\n", at) + 1;
	const indent = source.slice(start, at).match(/^[\t ]*/)?.[0] ?? "";
	const end = source.indexOf(`\n${indent}}\n`, at);
	expect(end).toBeGreaterThan(at);
	return `${source.slice(start, end)}\n${indent}}\n`;
}

/** The shipped lines of a file from `from` up to `to`. */
function lines(path: string, from: string, to: string): string {
	const source = read(path);
	const start = source.indexOf(from);
	const end = source.indexOf(to, start);
	expect(start, `${from} in ${path}`).toBeGreaterThan(0);
	expect(end, `${to} in ${path}`).toBeGreaterThan(start);
	return source.slice(start, end);
}

const screens = `
import AppKit

/// Stands in for AppKit's class, which knows only the real displays.
final class NSScreen: Equatable {
    static var screens: [NSScreen] = [laptop, desk]
    static var main: NSScreen? { screens.first }
    let frame: NSRect, visibleFrame: NSRect, displayID: UInt32?, displayUUID: UUID?
    let safeAreaInsets = NSEdgeInsets()
    init(_ frame: NSRect, menuBar: CGFloat, id: UInt32) {
        self.frame = frame
        visibleFrame = NSRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height - menuBar)
        displayID = id
        displayUUID = UUID(uuidString: "00000000-0000-0000-0000-00000000000\\(id)")
    }
    static func == (a: NSScreen, b: NSScreen) -> Bool { a === b }
}

let laptop = NSScreen(NSRect(x: 0, y: 0, width: 1800, height: 1169), menuBar: 39, id: 1)
let desk = NSScreen(NSRect(x: -1920, y: 54, width: 1920, height: 1080), menuBar: 30, id: 5)
`;

const displays = `${screens}
/// Stands in for AppKit's class: a frame, a 32 point title bar, and the
/// display that holds most of it.
class NSWindow: Equatable {
    static func == (a: NSWindow, b: NSWindow) -> Bool { a === b }
    var frame: NSRect
    var isVisible = true
    var alphaValue: CGFloat = 1
    init(_ frame: NSRect) { self.frame = frame }
    var screen: NSScreen? {
        NSScreen.screens.map { ($0, $0.frame.intersection(frame)) }
            .filter { !$0.1.isEmpty }
            .max { $0.1.width * $0.1.height < $1.1.width * $1.1.height }?.0
    }
    func setFrame(_ frame: NSRect, display: Bool) { self.frame = frame }
    func setFrameOrigin(_ point: NSPoint) { frame.origin = point }
    func setFrameTopLeftPoint(_ point: NSPoint) { frame.origin = NSPoint(x: point.x, y: point.y - frame.height) }
    func setContentSize(_ size: NSSize) {
        let top = frame.maxY
        frame.size = NSSize(width: size.width, height: size.height + 32)
        frame.origin.y = top - frame.height
    }
    func frameRect(forContentRect content: NSRect) -> NSRect {
        NSRect(x: content.minX, y: content.minY, width: content.width, height: content.height + 32)
    }
    func center() {
        guard let area = screen?.visibleFrame else { return }
        setFrameOrigin(NSPoint(x: area.midX - frame.width / 2, y: area.midY - frame.height / 2))
    }
    func cascadeTopLeft(from point: NSPoint) -> NSPoint {
        if point != .zero { setFrameTopLeftPoint(point) }
        return NSPoint(x: frame.minX + 29, y: frame.maxY - 29)
    }
}

func say(_ name: String, _ frame: NSRect) {
    print(name, [frame.minX, frame.minY, frame.width, frame.height].map { String(Int($0)) }.joined(separator: ","))
}
func say(_ name: String, _ screen: NSScreen?) {
    print(name, screen === laptop ? "laptop" : screen === desk ? "desk" : "none")
}
`;

/** Compiles the shipped parts with a small main program and returns its lines. */
function run(
	name: string,
	shipped: string[],
	main: string,
	globals = "",
	base = displays,
): string[] {
	const folder = mkdtempSync(join(root, `${name}-`));
	const files = [
		["displays.swift", base + globals],
		["shipped.swift", `import AppKit\n${shipped.join("\n")}`],
		["main.swift", `import AppKit\n${main}`],
	].map(([file, text]) => {
		const path = join(folder, file as string);
		writeFileSync(path, text as string);
		return path;
	});
	const binary = join(folder, "run");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-suppress-warnings",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			...files,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim().split("\n");
}

const placement = () =>
	read(`${overlay}/Features/Terminal/GeometryClamp.swift`);

const memory = `
final class Memory: UserDefaults {
    var values: [String: Any] = [:]
    override func set(_ value: Any?, forKey key: String) { values[key] = value }
    override func array(forKey key: String) -> [Any]? { values[key] as? [Any] }
}
extension UserDefaults { static let yen: UserDefaults = Memory() }
`;

test("a window comes back on the display it was last on", () => {
	const lines = run(
		"restore",
		[
			placement(),
			read(`${inherited}/Helpers/LastWindowPosition.swift`),
			`struct DockedSidebarWindowExpansion { let widthDelta, originShift: CGFloat }
final class TerminalViewContainer {
    var dockedSidebarWindowExpansion: DockedSidebarWindowExpansion?
    let ownsWindowFrame = true
}
extension NSWindow {
    var contentView: Any? { nil }
    var yenIsEffectivelyFullscreen: Bool { false }
}`,
		],
		`${memory}func restored(_ x: Double, _ y: Double, _ width: Double, _ height: Double) -> NSRect {
    UserDefaults.yen.set([x, y, width, height], forKey: "NSWindowLastPosition")
    let window = NSWindow(NSRect(x: 10, y: 10, width: 800, height: 600))
    LastWindowPosition.shared.restore(window)
    return window.frame
}
say("desk", restored(-1700, 120, 1500, 960))
say("wider-than-laptop", restored(-1910, 60, 1900, 1040))
say("mostly-desk", restored(-900, 120, 1000, 700))
NSScreen.screens = [laptop]
say("desk-gone", restored(-1910, 60, 1900, 1040))
`,
	);
	expect(lines).toEqual([
		"desk -1700,120,1500,960",
		"wider-than-laptop -1910,60,1900,1040",
		"mostly-desk -1000,120,1000,700",
		"desk-gone 0,60,1800,1040",
	]);
}, 300_000);

test("a new window steps down from the window it was opened from", () => {
	const lines = run(
		"cascade",
		[
			placement(),
			`final class TerminalController {
    static var all: [TerminalController] = []
    let window: NSWindow?
    init(_ window: NSWindow) { self.window = window; Self.all.append(self) }
    static func open(from parent: NSWindow?) -> NSWindow {
        let window = NSWindow(NSRect(x: 200, y: 200, width: 800, height: 600))
        _ = TerminalController(window)
        applyCascade(to: window, from: parent, hasFixedPos: false)
        return window
    }
${declaration(`${inherited}/Features/Terminal/TerminalController.swift`, "static func applyCascade(").replace("private static", "static")}}`,
		],
		`
let first = TerminalController.open(from: nil)
say("first", first.frame)
first.setFrameOrigin(NSPoint(x: -1500, y: 300))
say("second", TerminalController.open(from: first).frame)
say("third-from-first", TerminalController.open(from: first).frame)
first.setFrameOrigin(NSPoint(x: 500, y: 300))
say("moved-back", TerminalController.open(from: first).frame)
say("first-stays", first.frame)
`,
	);
	expect(lines).toEqual([
		"first 200,200,800,600",
		"second -1471,271,800,600",
		"third-from-first -1442,242,800,600",
		"moved-back 529,271,800,600",
		"first-stays 500,300,800,600",
	]);
}, 300_000);

const quickTerminal = `${inherited}/Features/QuickTerminal`;

test("the pointer on the top row of a display finds that display", () => {
	const lines = run(
		"pointer",
		[
			placement(),
			read(`${quickTerminal}/QuickTerminalScreen.swift`).replace(
				"NSEvent.mouseLocation",
				"pointer",
			),
		],
		`
say("desk", QuickTerminalScreen.mouse.screen)
pointer = NSPoint(x: 900, y: 1169)
say("laptop", QuickTerminalScreen.mouse.screen)
pointer = NSPoint(x: 900, y: 1)
say("bottom-row", QuickTerminalScreen.mouse.screen)
pointer = NSPoint(x: 5000, y: 5000)
say("off-every-display", QuickTerminalScreen.mouse.screen)
`,
		"var pointer = NSPoint(x: -900, y: 1134)",
	);
	expect(lines).toEqual([
		"desk desk",
		"laptop laptop",
		"bottom-row laptop",
		"off-every-display laptop",
	]);
}, 300_000);

test("Quick Terminal counts as shown only with a display to show it on", () => {
	const lines = run(
		"shown",
		[
			placement(),
			read(`${quickTerminal}/QuickTerminalScreen.swift`),
			`extension Notification.Name { static let quickTerminalDidChangeVisibility = Notification.Name("visibility") }
enum ManagedDisplaySpacesSnapshot {
    static func shownSpaces(on displays: [UUID]) -> [UUID: UInt64] { [:] }
}
final class Controller {
    struct Config { let quickTerminalScreen = QuickTerminalScreen.mouse }
    let derivedConfig = Config(), position = "top"
    let window: NSWindow? = NSWindow(laptop.frame)
    var visible = false, animated = 0
    var previousApp: NSRunningApplication?, previousSpaces: [UUID: UInt64] = [:]
    func animateWindowIn(window: NSWindow, from: String, on: NSScreen) { animated += 1 }
    func animateWindowIn(window: NSWindow, from: String) {
        if derivedConfig.quickTerminalScreen.screen != nil { animated += 1 }
    }
${declaration(
	`${quickTerminal}/QuickTerminalController.swift`,
	"func animateIn()",
)
	.replace(
		/ {8}\/\/ If our surface tree is empty then[\s\S]*?(?= {8}\/\/ Animate the window in)/,
		"",
	)
	.replace("restorationState = nil", "")}}`,
		],
		`
_ = NSApplication.shared
let controller = Controller()
NSScreen.screens = []
controller.animateIn()
print("no-display", controller.visible, controller.animated)
NSScreen.screens = [laptop]
controller.animateIn()
print("laptop", controller.visible, controller.animated)
`,
	);
	expect(lines).toEqual(["no-display false 0", "laptop true 1"]);
}, 300_000);

test("Quick Terminal keeps the keyboard only when its own display changed Space", () => {
	const lines = run(
		"space",
		[
			`import SwiftUI
extension Notification.Name { static let quickTerminalDidChangeVisibility = Notification.Name("visibility") }
extension NSWindow {
    typealias CollectionBehavior = AppKit.NSWindow.CollectionBehavior
    var attachedSheet: NSWindow? { nil }
    func makeKeyAndOrderFront(_ sender: Any?) { shown += 1 }
}
typealias CGSConnectionID = Int32
struct CGSSpace { static func active() -> CGSSpace { CGSSpace(rawValue: activeSpace) }; let rawValue: Int }
enum CGSSpaceType: UInt32 { case user = 0, system = 2, fullscreen = 4 }
/// What the system lists: each display's Space on screen, and all its Spaces.
func systemEntries() -> [[String: Any]] {
    func space(_ id: Int) -> [String: Any] { ["id64": id, "type": fullScreen.contains(id) ? 4 : 0] }
    return shownSpace.map { display, id in ["Display Identifier": display, "Current Space": space(id), "Spaces": allSpaces[display]!.map(space)] }
}
struct Style { let isFullscreen = false; func exit() {} }
struct Dock { func restore() {} }
class Base { func windowDidResignKey(_ notification: Notification) {} }`,
			read(
				`${overlay}/Features/MovingWallpaper/ManagedDisplaySpaces.swift`,
			).replace(
				/@_silgen_name\("CGSCopyManagedDisplaySpaces"\)\n(.*)/,
				"$1 { Unmanaged.passRetained(systemEntries() as CFArray) }",
			),
			read(`${quickTerminal}/QuickTerminalSpaceBehavior.swift`),
			`final class Controller: Base {
    struct Screen { let screen: NSScreen? = laptop }
    struct Config {
        let quickTerminalScreen = Screen(), quickTerminalAutoHide = true
        let quickTerminalSpaceBehavior: QuickTerminalSpaceBehavior
    }
    let derivedConfig: Config, position = "top", hiddenDock: Dock? = nil, fullscreenStyle: Style? = nil
    let window: NSWindow? = NSWindow(laptop.frame)
    var visible = false, previousApp: NSRunningApplication?
    init(_ behavior: QuickTerminalSpaceBehavior) { derivedConfig = Config(quickTerminalSpaceBehavior: behavior) }
    func onToggleFullscreen() {}
    func animateWindowIn(window: NSWindow, from: String, on: NSScreen) {}
    func animateOut() { visible = false }
${read(`${quickTerminal}/QuickTerminalController.swift`).match(/^ {4}private var previous\w*Space.*$/m)?.[0]}
${declaration(
	`${quickTerminal}/QuickTerminalController.swift`,
	"func animateIn()",
)
	.replace(
		/ {8}\/\/ If our surface tree is empty then[\s\S]*?(?= {8}\/\/ Animate the window in)/,
		"",
	)
	.replace("restorationState = nil", "")}
${declaration(`${quickTerminal}/QuickTerminalController.swift`, "override func windowDidResignKey(")}
}`,
		],
		`
_ = NSApplication.shared
func loseKey(_ name: String, _ behavior: QuickTerminalSpaceBehavior = .move, times: Int = 1, shared: Bool = false, _ change: () -> Void) {
    activeSpace = 1
    shownSpace = [own: 1, other: 716]
    allSpaces = [own: [1, 2, 3], other: [716, 722]]
    if shared { (shownSpace, allSpaces) = (["Main": 1], ["Main": [1, 2, 3]]) }
    shown = 0
    let controller = Controller(behavior)
    controller.animateIn()
    change()
    for _ in 1...times {
        controller.windowDidResignKey(Notification(name: AppKit.NSWindow.didResignKeyNotification))
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    }
    print(name, controller.visible ? "open" : "closed", shown)
}
func go(_ display: String, to space: Int) { (activeSpace, shownSpace[display]) = (space, space) }
loseKey("click-on-the-same-display") {}
loseKey("click-on-the-other-display") { activeSpace = 716 }
loseKey("the-other-display-changed-space") { go(other, to: 722) }
loseKey("its-display-changed-space") { go(own, to: 3) }
loseKey("then-a-click-there", times: 2) { go(own, to: 3) }
loseKey("remain", .remain) { go(own, to: 3) }
// Space 2 belongs to an app that is full screen, opened from desktop 1.
fullScreen = [2]
loseKey("its-display-went-to-a-full-screen-app") { go(own, to: 2) }
loseKey("a-full-screen-app-on-the-other-display") { fullScreen = [2, 722]; go(other, to: 722) }
// Without separate Spaces the system lists 1 entry for all displays.
loseKey("displays-that-share-spaces-click", shared: true) {}
loseKey("displays-that-share-spaces-switch", shared: true) { go("Main", to: 3) }
`,
		`var activeSpace = 1, shownSpace: [String: Int] = [:], allSpaces: [String: [Int]] = [:], fullScreen: Set<Int> = [], shown = 0
let own = laptop.displayUUID!.uuidString, other = desk.displayUUID!.uuidString`,
	);
	expect(lines).toEqual([
		"click-on-the-same-display closed 0",
		"click-on-the-other-display closed 0",
		"the-other-display-changed-space closed 0",
		"its-display-changed-space open 1",
		"then-a-click-there closed 1",
		"remain closed 0",
		"its-display-went-to-a-full-screen-app open 1",
		"a-full-screen-app-on-the-other-display closed 0",
		"displays-that-share-spaces-click closed 0",
		"displays-that-share-spaces-switch open 1",
	]);
}, 300_000);

const quickTerminalSize = () =>
	read(`${quickTerminal}/QuickTerminalSize.swift`)
		.replace("import YENKit", "")
		.replace(/ {4}init\(from cStruct: yen_config_quick[\s\S]*?\n {4}\}\n/, "")
		.replace(/ {8}init\?\(from cStruct: yen_quick[\s\S]*?\n {8}\}\n/, "");
const dock = `enum Dock { enum Edge { case top, bottom, left, right }; static let orientation: Edge? = nil }
extension NSScreen { var hasDock: Bool { false } }`;

test("Quick Terminal never starts on the display beside its own", () => {
	const lines = run(
		"slide",
		[
			placement(),
			quickTerminalSize(),
			read(`${quickTerminal}/QuickTerminalPosition.swift`),
			dock,
		],
		`
func start(_ name: String, _ position: QuickTerminalPosition, _ screen: NSScreen) {
    let window = NSWindow(NSRect(x: 0, y: 0, width: 500, height: 300))
    position.setInitial(in: window, on: screen, terminalSize: QuickTerminalSize())
    let from = window.frame
    print(name, "hidden", window.alphaValue == 0)
    position.setFinal(in: window, on: screen, terminalSize: QuickTerminalSize())
    say(name + "-from", from)
    say(name + "-to", window.frame)
}
start("desk-top", .top, desk)
start("desk-bottom", .bottom, desk)
start("desk-left", .left, desk)
start("desk-right", .right, desk)
start("desk-center", .center, desk)
start("laptop-center", .center, laptop)
start("laptop-left", .left, laptop)
start("laptop-right", .right, laptop)
let above = NSScreen(NSRect(x: 0, y: 1169, width: 1920, height: 1080), menuBar: 30, id: 6)
NSScreen.screens = [laptop, above]
start("above-bottom", .bottom, above)
start("under-top", .top, laptop)
`,
	).filter((line) => !line.endsWith("hidden true"));
	expect(lines).toEqual([
		"desk-top-from -1920,1104,1920,400",
		"desk-top-to -1920,704,1920,400",
		"desk-bottom-from -1920,-346,1920,400",
		"desk-bottom-to -1920,54,1920,400",
		"desk-left-from -2320,54,400,1050",
		"desk-left-to -1920,54,400,1050",
		// Its slide would start on the laptop, so it only fades in.
		"desk-right-from -400,54,400,1050",
		"desk-right-to -400,54,400,1050",
		// At the center there is no edge to slide from.
		"desk-center-from -1360,379,800,400",
		"desk-center-to -1360,379,800,400",
		"laptop-center-from 500,365,800,400",
		"laptop-center-to 500,365,800,400",
		"laptop-left-from 0,0,400,1130",
		"laptop-left-to 0,0,400,1130",
		"laptop-right-from 1800,0,400,1130",
		"laptop-right-to 1400,0,400,1130",
		"above-bottom-from 0,1169,1920,400",
		"above-bottom-to 0,1169,1920,400",
		"under-top-from 0,730,1800,400",
		"under-top-to 0,730,1800,400",
	]);
}, 300_000);

const terminal = `${inherited}/Features/Terminal`;
const change = "func didChangeScreenParametersNotification(";

/** The shipped answer to a display change, with a full screen style to refill. */
const displayChange = () => `
extension NSWindow { var yenIsEffectivelyFullscreen: Bool { false } }
struct SavedState { let screenID: UInt32? }
final class NonNativeFullscreen {
    struct Properties { var paddedNotch = false }
    let properties = Properties(), window: NSWindow
    var savedState: SavedState?, left = false
    var isFullscreen: Bool { savedState != nil }
    init(_ window: NSWindow) { self.window = window }
    func exit() { savedState = nil; left = true }
${declaration(`${inherited}/Helpers/Fullscreen.swift`, "func refill()")}
${declaration(`${inherited}/Helpers/Fullscreen.swift`, "private func fullscreenFrame(")}
}
class BaseTerminalController {
    var window: NSWindow?, fullscreenStyle: NonNativeFullscreen?
    init(_ window: NSWindow) { self.window = window }
${declaration(`${terminal}/BaseTerminalController.swift`, change)}
}
let change = Notification(name: NSApplication.didChangeScreenParametersNotification)
`;

test("a display change leaves each window where the user can reach it", () => {
	const lines = run(
		"change",
		[placement(), displayChange()],
		`
func after(_ name: String, _ x: Double, _ y: Double, _ width: Double, _ height: Double) {
    let controller = BaseTerminalController(NSWindow(NSRect(x: x, y: y, width: width, height: height)))
    controller.didChangeScreenParametersNotification(change)
    say(name, controller.window!.frame)
}
after("inside", 100, 100, 800, 600)
after("half-over-the-edge", -400, 200, 800, 600)
after("on-both-displays", -900, 200, 1850, 700)
after("over-the-right-edge", 1400, 200, 800, 600)
after("only-a-corner-left", 1750, 200, 800, 600)
after("title-above-the-top", 300, 700, 800, 600)
after("title-below-the-bottom", 300, -590, 800, 600)
NSScreen.screens = [laptop]
after("display-gone", -1900, 100, 800, 600)
after("larger-than-the-display", 40, -20, 1900, 1140)
NSScreen.screens = []
after("no-display", -1900, 100, 800, 600)
`,
	);
	expect(lines).toEqual([
		"inside 100,100,800,600",
		"half-over-the-edge -400,200,800,600",
		"on-both-displays -900,200,1850,700",
		"over-the-right-edge 1400,200,800,600",
		"only-a-corner-left 1000,200,800,600",
		"title-above-the-top 300,530,800,600",
		"title-below-the-bottom 300,0,800,600",
		"display-gone 0,100,800,600",
		"larger-than-the-display 0,0,1800,1130",
		"no-display -1900,100,800,600",
	]);
}, 300_000);

test("non-native full screen fills its display again after a display change", () => {
	const lines = run(
		"refill",
		[placement(), displayChange()],
		`
_ = NSApplication.shared
let window = NSWindow(laptop.frame)
let controller = BaseTerminalController(window)
let style = NonNativeFullscreen(window)
style.savedState = SavedState(screenID: 1)
controller.fullscreenStyle = style
controller.didChangeScreenParametersNotification(change)
say("same-size", window.frame)
NSScreen.screens = [NSScreen(NSRect(x: 0, y: 0, width: 1512, height: 982), menuBar: 39, id: 1)]
controller.didChangeScreenParametersNotification(change)
say("smaller", window.frame)
print("left", style.left)
NSScreen.screens = [desk]
controller.didChangeScreenParametersNotification(change)
print("left-when-its-display-is-gone", style.left)
`,
	);
	expect(lines).toEqual([
		"same-size 0,0,1800,1169",
		"smaller 0,0,1512,982",
		"left false",
		"left-when-its-display-is-gone true",
	]);
}, 300_000);

test("Quick Terminal goes back to its edge after a display change", () => {
	const lines = run(
		"edge",
		[
			placement(),
			displayChange(),
			quickTerminalSize(),
			read(`${quickTerminal}/QuickTerminalPosition.swift`),
			dock,
			`final class Cache { func frame(for screen: NSScreen) -> NSRect? { nil } }
final class QuickTerminalController: BaseTerminalController {
    struct Config { let quickTerminalSize = QuickTerminalSize() }
    let derivedConfig = Config(), screenStateCache = Cache(), position: QuickTerminalPosition
    var visible = true
    init(_ position: QuickTerminalPosition, _ frame: NSRect) {
        self.position = position
        super.init(NSWindow(frame))
    }
${declaration(`${quickTerminal}/QuickTerminalController.swift`, `override ${change}`)}
${declaration(`${quickTerminal}/QuickTerminalController.swift`, "private func returnToEdge()")}
}`,
		],
		`
func after(_ name: String, _ position: QuickTerminalPosition, _ frame: NSRect, shown: Bool = true) {
    let controller = QuickTerminalController(position, frame)
    controller.visible = shown
    controller.didChangeScreenParametersNotification(change)
    say(name, controller.window!.frame)
}
after("resized-by-hand", .top, NSRect(x: 400, y: 630, width: 1000, height: 500))
after("display-grew", .top, NSRect(x: -1860, y: 604, width: 1800, height: 400))
after("hidden", .top, NSRect(x: 0, y: 1130, width: 1800, height: 400), shown: false)
NSScreen.screens = [laptop]
after("display-gone", .top, NSRect(x: -1920, y: 704, width: 1920, height: 400))
after("right-edge", .right, NSRect(x: 900, y: 0, width: 400, height: 1050))
`,
	);
	expect(lines).toEqual([
		"resized-by-hand 400,630,1000,500",
		"display-grew -1920,704,1920,400",
		"hidden 0,1130,1800,400",
		"display-gone 0,730,1800,400",
		"right-edge 1400,0,400,1130",
	]);
}, 300_000);

const windowHelpers = () =>
	declaration(
		`${inherited}/Helpers/Extensions/NSWindow+Extension.swift`,
		"func constrainToScreen(",
	);
const newWindowCode = `${terminal}/TerminalController.swift`;

test("a pane dragged to another display keeps its size there", () => {
	const output = run(
		"drag-out",
		[
			placement(),
			`final class TerminalViewContainer { var dockedSidebarWindowExpansion: Int? }
extension NSWindow {
    var yenIsEffectivelyFullscreen: Bool { false }
${windowHelpers()}
}
final class Controller {
    struct Config { let windowPositionX: Int16? = nil, windowPositionY: Int16? = nil }
    let derivedConfig = Config(), window: NSWindow?, terminalViewContainer: TerminalViewContainer? = nil
    init(_ window: NSWindow) { self.window = window }
    static func applyCascade(to: NSWindow, from: NSWindow?, hasFixedPos: Bool) {}
    func scheduleInitialPresentation(_ present: () -> Void) { present() }
    static func present(_ c: Controller, treeSize: CGSize?, position: NSPoint?) {
        let parent: NSWindow? = nil
${lines(newWindowCode, "        c.scheduleInitialPresentation {\n            if let window", "        // Setup our undo")}
    }
}`,
		],
		`
func dropped(_ name: String, _ size: CGSize, at position: NSPoint?) {
    let controller = Controller(NSWindow(NSRect(x: 100, y: 100, width: 800, height: 632)))
    Controller.present(controller, treeSize: size, position: position)
    say(name, controller.window!.frame)
}
dropped("to-the-desk", CGSize(width: 1900, height: 700), at: NSPoint(x: -1910, y: 1000))
dropped("near-its-edge", CGSize(width: 900, height: 700), at: NSPoint(x: -100, y: 1000))
dropped("too-large-for-the-laptop", CGSize(width: 1900, height: 700), at: NSPoint(x: 50, y: 1000))
dropped("not-dragged", CGSize(width: 900, height: 700), at: nil)
`,
	);
	expect(output).toEqual([
		"to-the-desk -1910,268,1900,732",
		"near-its-edge -900,268,900,732",
		"too-large-for-the-laptop 0,268,1800,732",
		"not-dragged 100,0,900,732",
	]);
}, 300_000);

test("a new full screen window fills the display of its parent", () => {
	const output = run(
		"full-screen",
		[
			`enum FullscreenMode { case native, nonNative, nonNativeVisibleMenu, nonNativePaddedNotch }
extension NSWindow { var yenIsEffectivelyFullscreen: Bool { frame == desk.frame } }
final class TerminalController {
    struct Config { let windowFullscreen: FullscreenMode? }
    struct App { let config: Config }
    static var preferredParent: TerminalController?
    var window: NSWindow?, isBackgroundOpaque = false, filled: NSScreen?
    init(_ window: NSWindow) { self.window = window }
    func toggleFullscreen(mode: FullscreenMode) { filled = window?.screen }
    static func open(_ yen: App, withParent explicitParent: NSWindow?) -> NSScreen? {
        let c = TerminalController(NSWindow(NSRect(x: 0, y: 0, width: 800, height: 632)))
${lines(newWindowCode, "        let parent: NSWindow? = explicitParent", "        c.scheduleInitialPresentation {").replace("parent?.windowController as?", "nil as TerminalController? as?")}
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        return c.filled
    }
}`,
		],
		`
let configured = TerminalController.App(config: .init(windowFullscreen: .native))
let plain = TerminalController.App(config: .init(windowFullscreen: nil))
say("full-screen-parent", TerminalController.open(plain, withParent: NSWindow(desk.frame)))
say("full-screen-by-config", TerminalController.open(configured, withParent: NSWindow(NSRect(x: -1500, y: 200, width: 800, height: 600))))
say("full-screen-with-a-notch-by-config", TerminalController.open(TerminalController.App(config: .init(windowFullscreen: .nonNativePaddedNotch)), withParent: NSWindow(NSRect(x: -1500, y: 200, width: 800, height: 600))))
say("first-window", TerminalController.open(configured, withParent: nil))
`,
	);
	expect(output).toEqual([
		"full-screen-parent desk",
		"full-screen-by-config desk",
		"full-screen-with-a-notch-by-config desk",
		"first-window laptop",
	]);
}, 300_000);

test("a window larger than the display starts at its left and top edge", () => {
	const output = run(
		"fixed-position",
		[
			placement(),
			`extension NSScreen {
${declaration(`${inherited}/Helpers/Extensions/NSScreen+Extension.swift`, "func origin(fromTopLeftOffsetX")}
}
extension NSWindow {
${declaration(`${terminal}/Window Styles/TerminalWindow.swift`, "func setInitialWindowPosition(")}
}
final class Controller {
    struct Config { let windowPositionX: Int16?, windowPositionY: Int16? }
    let derivedConfig: Config
    init(_ x: Int16, _ y: Int16) { derivedConfig = Config(windowPositionX: x, windowPositionY: y) }
${declaration(newWindowCode, "func adjustForWindowPosition(")}
}`,
		],
		`
func placed(_ name: String, _ x: Int16, _ y: Int16, _ width: Double, _ height: Double) {
    let window = NSWindow(NSRect(x: 0, y: 0, width: width, height: height))
    _ = window.setInitialWindowPosition(x: x, y: y)
    say(name, window.frame)
    say(name + "-by-size", Controller(x, y).adjustForWindowPosition(frame: NSRect(x: 0, y: 0, width: width, height: height), on: laptop))
}
placed("fits", 100, 50, 800, 600)
placed("past-the-corner", 1500, 1000, 800, 600)
placed("larger", 0, 0, 2100, 1300)
`,
	);
	expect(output).toEqual([
		"fits 100,480,800,600",
		"fits-by-size 100,480,800,600",
		"past-the-corner 1000,0,800,600",
		"past-the-corner-by-size 1000,0,800,600",
		"larger 0,-170,2100,1300",
		"larger-by-size 0,-170,2100,1300",
	]);
}, 300_000);

/** The other types the sidebar container names. None of them runs here. */
const sidebarNeighbors = `
import AppKit
import SwiftUI

extension Notification.Name {
    static let yenTabSidebarStateDidChange = Notification.Name("sidebar")
    static let yenNativeFullscreenTransitionDidChange = Notification.Name("full-screen")
    static let fullscreenDidExit = Notification.Name("non-native-exit")
}
extension NSWindow {
    var yenIsEffectivelyFullscreen: Bool { false }
    func constrainToScreen() {}
}
enum FullscreenMode: String, Codable { case native, nonNative }
struct FullscreenStyle { var fullscreenMode = FullscreenMode.nonNative, isFullscreen = false }
class BaseTerminalController: NSWindowController { var fullscreenStyle: FullscreenStyle? }
final class TerminalController: BaseTerminalController {}
@MainActor final class DockedTabSidebarModel: ObservableObject {
    nonisolated init() {}
    func attach(to window: NSWindow?) {}
}
enum EdgeRevealPanelGeometry {
    @MainActor static func liveCornerRadius(of window: NSWindow) -> CGFloat? { nil }
}
final class TabSidebarController {
    static let shared = TabSidebarController()
    static let panelWidth: CGFloat = 300
    static func shouldShowDockedSidebar(in window: NSWindow?) -> Bool { false }
    func clearFullscreenSidebar(for window: NSWindow?) {}
}
enum TabSidebarHostingViewFactory {
    enum Style { case docked }
    static func make(model: DockedTabSidebarModel, style: Style) -> NSView { NSView() }
}
final class FullscreenWorkspaceControls: NSTitlebarAccessoryViewController { weak var terminalWindow: NSWindow? }
final class UpdateTitlebarStatus {
    init(window: NSWindow?, controller: AppDelegate.Updates?) {}
    func attach() {}
    func detach() {}
}
final class AppDelegate {
    static let shared: AppDelegate? = nil
    struct Model { func windowOrTabOpened() {} }
    struct Updates { let settingsModel = Model() }
    let updateController: Updates? = nil
}
enum YEN {
    struct Config {
        enum Blur { case macosGlassRegular, macosGlassClear, disabled }
        let backgroundBlur = Blur.disabled, backgroundColor = Color.black, backgroundOpacity = 1.0
    }
}
/// Tabs share 1 frame, and only the selected one is on screen.
final class Tabs {
    var all: [NSWindow] = [], front: NSWindow?, frame: NSRect?
    let group = unsafeDowncast(class_createInstance(TabGroup.self, 0) as AnyObject, to: TabGroup.self)
    init() { TabGroup.tabs[ObjectIdentifier(group)] = self }
}
/// AppKit refuses \`init\`, so this one has no storage of its own.
final class TabGroup: NSWindowTabGroup {
    static var tabs: [ObjectIdentifier: Tabs] = [:]
    override var windows: [NSWindow] { Self.tabs[ObjectIdentifier(self)]!.all }
    override var selectedWindow: NSWindow? { get { Self.tabs[ObjectIdentifier(self)]!.front } set {} }
}
/// Reports itself shown at the frame it was last given; it never is.
class Window: NSWindow {
    var placed: NSRect?, tabs: Tabs?, minimized = false
    override var tabGroup: NSWindowTabGroup? { tabs?.group }
    override var isVisible: Bool { !minimized && (tabs == nil || tabs?.front === self) }
    override var frame: NSRect { tabs?.frame ?? placed ?? super.frame }
    override func setFrame(_ frame: NSRect, display: Bool) {
        if tabs != nil { tabs!.frame = frame } else { placed = frame }
    }
}
`;

test("the tab sidebar moves its window only when it opens and closes", () => {
	const output = run(
		"sidebar",
		[
			placement(),
			read(`${overlay}/Features/Terminal/TerminalViewContainer.swift`),
		],
		`
_ = NSApplication.shared
var open = false
func turn() { for _ in 1...8 { RunLoop.main.run(until: Date().addingTimeInterval(0.04)) } }
func toggle() {
    open.toggle()
    NotificationCenter.default.post(name: .yenTabSidebarStateDidChange, object: nil)
    turn()
}
let edge = NSScreen.main!.visibleFrame.minX
let window = Window(contentRect: NSRect(x: edge + 200, y: 200, width: 700, height: 500), styleMask: [.borderless, .resizable], backing: .buffered, defer: true)
window.isReleasedWhenClosed = false
window.contentView = TerminalViewContainer(
    terminalContentView: NSView(), dockedSidebarVisibility: { _ in open }, dockedSidebarHostingViewFactory: { _ in NSView() })
func say(_ name: String) { print(name, Int(window.frame.minX - edge), Int(window.frame.width)) }
func drag(to x: CGFloat, width: CGFloat) {
    window.setFrame(NSRect(x: edge + x, y: 200, width: width, height: 500), display: false)
    for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification, NSWindow.didChangeScreenNotification, NSWindow.didBecomeKeyNotification] {
        NotificationCenter.default.post(name: name, object: window)
    }
    turn()
}
turn()
say("closed")
toggle()
say("open")
drag(to: -100, width: 1000)
say("dragged")
drag(to: 100, width: 800)
say("resized")
toggle()
say("closed-again")
`,
		"",
		sidebarNeighbors,
	);
	expect(output).toEqual([
		"closed 200 700",
		"open 0 1000",
		"dragged -100 1000",
		"resized 100 800",
		"closed-again 300 500",
	]);
}, 300_000);

test("the tabs of a window make room for the tab sidebar once", () => {
	const output = run(
		"sidebar-tabs",
		[
			placement(),
			read(`${overlay}/Features/Terminal/TerminalViewContainer.swift`),
		],
		`
_ = NSApplication.shared
var open = false
func turn() { for _ in 1...8 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) } }
func post(_ name: Notification.Name, _ window: NSWindow? = nil) { NotificationCenter.default.post(name: name, object: window); turn() }
func toggle() { open.toggle(); post(.yenTabSidebarStateDidChange) }
let edge = NSScreen.main!.visibleFrame.minX
func make() -> Window {
    let window = Window(contentRect: NSRect(x: edge + 200, y: 200, width: 700, height: 500), styleMask: [.borderless, .resizable], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = TerminalViewContainer(
        terminalContentView: NSView(), dockedSidebarVisibility: { open && ($0 as? Window)?.minimized == false }, dockedSidebarHostingViewFactory: { _ in NSView() })
    return window
}
func select(_ window: Window) {
    let before = window.tabs?.front
    window.tabs?.front = window
    if let before { post(NSWindow.didResignKeyNotification, before) }
    post(NSWindow.didBecomeKeyNotification, window)
}
func join(_ window: Window, _ first: Window) {
    let tabs = first.tabs ?? Tabs()
    if first.tabs == nil { (tabs.all, tabs.front, tabs.frame) = ([first], first, first.frame); first.tabs = tabs }
    tabs.all.append(window)
    window.tabs = tabs
}
func leave(_ window: Window) {
    let tabs = window.tabs!
    window.placed = tabs.frame
    window.tabs = nil
    tabs.all.removeAll { $0 === window }
    if tabs.front === window { select(tabs.all[0] as! Window) }
}
func say(_ name: String, _ window: NSWindow) { print(name, Int(window.frame.minX - edge), Int(window.frame.width)) }

do {
    let first = make()
    toggle()
    say("open", first)
    let second = make()
    join(second, first)
    select(second)
    say("new-tab", second)
    toggle()
    say("closed-from-the-new-tab", second)
    toggle()
    select(first)
    say("open-again", first)
    toggle()
    say("closed-from-the-first-tab", first)
}
do {
    let first = make()
    toggle()
    let second = make()
    join(second, first)
    select(second)
    leave(first)
    first.contentView = nil
    say("first-tab-gone", second)
    toggle()
    say("closed-without-it", second)
}
do {
    let first = make(), second = make()
    join(second, first)
    toggle()
    leave(first)
    first.contentView = nil
    say("hidden-tab-stays", second)
    toggle()
    say("closed-by-it", second)
}
do {
    let first = make(), second = make()
    join(second, first)
    toggle()
    select(second)
    second.minimized = true
    post(NSWindow.didMiniaturizeNotification, second)
    second.minimized = false
    post(NSWindow.didDeminiaturizeNotification, second)
    say("back-from-the-dock", second)
    toggle()
    say("closed-after-the-dock", second)
}
do {
    let first = make(), second = make()
    join(second, first)
    toggle()
    leave(second)
    select(second)
    say("dragged-out", second)
    let own = make()
    turn()
    say("window-of-its-own", own)
    toggle()
    say("first-closed", first)
    say("dragged-out-closed", second)
    say("own-closed", own)
}
`,
		"",
		sidebarNeighbors,
	);
	expect(output).toEqual([
		"open 0 1000",
		"new-tab 0 1000",
		"closed-from-the-new-tab 200 700",
		"open-again 0 1000",
		"closed-from-the-first-tab 200 700",
		"first-tab-gone 0 1000",
		"closed-without-it 200 700",
		"hidden-tab-stays 0 1000",
		"closed-by-it 200 700",
		"back-from-the-dock 0 1000",
		"closed-after-the-dock 200 700",
		"dragged-out 0 1000",
		"window-of-its-own 0 1000",
		"first-closed 200 700",
		"dragged-out-closed 200 700",
		"own-closed 200 700",
	]);
}, 300_000);

test("the tab sidebar gives and takes its room around non-native full screen", () => {
	const output = run(
		"sidebar-non-native",
		[
			placement(),
			read(`${overlay}/Features/Terminal/TerminalViewContainer.swift`),
		],
		`
_ = NSApplication.shared
var open = false
func turn() { for _ in 1...8 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) } }
func toggle() {
    open.toggle()
    NotificationCenter.default.post(name: .yenTabSidebarStateDidChange, object: nil)
    turn()
}
let display = NSScreen.main!.frame, area = NSScreen.main!.visibleFrame
func say(_ name: String, _ window: NSWindow) {
    print(name, window.frame == display ? "fills the display" : "\\(Int(window.frame.minX - area.minX)) \\(Int(window.frame.width))")
}
func check(_ name: String, before: Bool, inside: Bool) {
    open = before
    let window = Window(contentRect: NSRect(x: area.minX + 200, y: 200, width: 700, height: 500), styleMask: [.borderless, .resizable], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let controller = BaseTerminalController(window: window)
    window.contentView = TerminalViewContainer(
        terminalContentView: NSView(), dockedSidebarVisibility: { _ in open }, dockedSidebarHostingViewFactory: { _ in NSView() })
    turn()
    let saved = window.frame
    controller.fullscreenStyle = .init(isFullscreen: true)
    window.setFrame(display, display: true)
    if before != inside { toggle() }
    say(name, window)
    window.setFrame(saved, display: true)
    controller.fullscreenStyle = .init(isFullscreen: false)
    NotificationCenter.default.post(name: .fullscreenDidExit, object: nil)
    turn()
    say(name + "-after", window)
    if inside {
        toggle()
        say(name + "-closed", window)
    }
    window.contentView = nil
}
check("stays-open", before: true, inside: true)
check("opened-inside", before: false, inside: true)
check("closed-inside", before: true, inside: false)
`,
		"",
		sidebarNeighbors,
	);
	expect(output).toEqual([
		"stays-open fills the display",
		"stays-open-after 0 1000",
		"stays-open-closed 200 700",
		"opened-inside fills the display",
		"opened-inside-after 0 1000",
		"opened-inside-closed 200 700",
		"closed-inside fills the display",
		"closed-inside-after 200 700",
	]);
}, 300_000);

test("a tab that joins another window takes that window's room for the tab sidebar", () => {
	const output = run(
		"sidebar-joins",
		[
			placement(),
			read(`${overlay}/Features/Terminal/TerminalViewContainer.swift`),
		],
		`
_ = NSApplication.shared
var open = false
func turn() { for _ in 1...8 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) } }
func post(_ name: Notification.Name, _ window: NSWindow? = nil) { NotificationCenter.default.post(name: name, object: window); turn() }
func toggle(_ shown: Bool) { open = shown; post(.yenTabSidebarStateDidChange) }
let area = NSScreen.main!.visibleFrame
var controllers: [NSWindow: BaseTerminalController] = [:]
/// Like AppKit, a window has a tab group from the start, and a tab that joins
/// or comes back takes the frame of the group.
func make(_ width: CGFloat) -> Window {
    let window = Window(contentRect: NSRect(x: area.minX, y: 200, width: width, height: 500), styleMask: [.borderless, .resizable], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    controllers[window] = BaseTerminalController(window: window)
    alone(window, window.frame)
    window.contentView = TerminalViewContainer(
        terminalContentView: NSView(), dockedSidebarVisibility: { _ in open }, dockedSidebarHostingViewFactory: { _ in NSView() })
    return window
}
func alone(_ window: Window, _ frame: NSRect) {
    let tabs = Tabs()
    (tabs.all, tabs.front, tabs.frame, window.tabs) = ([window], window, frame, tabs)
}
func leave(_ window: Window) {
    let tabs = window.tabs!, frame = window.frame
    tabs.all.removeAll { $0 === window }
    if tabs.front === window { tabs.front = tabs.all.first }
    alone(window, frame)
}
func join(_ window: Window, _ other: Window) {
    leave(window)
    other.tabs!.all.append(window)
    window.tabs = other.tabs
}
func select(_ window: Window) {
    let before = window.tabs!.front!
    window.tabs!.front = window
    if before !== window { post(NSWindow.didResignKeyNotification, before) }
    post(NSWindow.didBecomeKeyNotification, window)
}
func close(_ name: String, _ window: Window) {
    toggle(false)
    let width = window.frame.width
    print(name, width == area.width ? "whole width" : "\\(Int(width))")
}
func pair(_ first: CGFloat, _ second: CGFloat) -> (Window, Window) {
    toggle(false)
    let pair = (make(first), make(second))
    toggle(true)
    return pair
}

do {
    let (normal, wide) = pair(700, area.width)
    join(wide, normal)
    select(wide)
    close("wide-joins-normal", wide)
}
do {
    let (normal, wide) = pair(700, area.width)
    join(normal, wide)
    select(normal)
    close("normal-joins-wide", normal)
}
do {
    let (normal, wide) = pair(700, area.width)
    join(wide, normal)
    post(NSWindow.didBecomeKeyNotification, normal)
    select(wide)
    select(normal)
    close("merged-and-the-first-in-front", normal)
}
do {
    let (stays, moves) = pair(700, 700)
    join(moves, stays)
    select(moves)
    leave(moves)
    post(NSWindow.didBecomeKeyNotification, moves)
    toggle(false)
    print("dragged-out-again", Int(stays.frame.width), Int(moves.frame.width))
}
do {
    let (stays, fills) = pair(700, 700)
    join(fills, stays)
    select(fills)
    leave(fills)
    let controller = controllers[fills]!
    controller.fullscreenStyle = .init(isFullscreen: true)
    post(NSWindow.didBecomeKeyNotification, stays)
    toggle(false)
    join(fills, stays)
    fills.tabs!.front = fills
    controller.fullscreenStyle = .init(isFullscreen: false)
    post(.fullscreenDidExit)
    print("closed-while-1-tab-fills-the-display", Int(fills.frame.width))
}
`,
		"",
		sidebarNeighbors,
	);
	expect(output).toEqual([
		"wide-joins-normal 700",
		"normal-joins-wide whole width",
		"merged-and-the-first-in-front 700",
		"dragged-out-again 700 700",
		"closed-while-1-tab-fills-the-display 700",
	]);
}, 300_000);

/** What the shipped open, restore, undo and drag-out code names around a window. */
const launchNeighbors = () =>
	`${screens}${memory}${sidebarNeighbors
		.replace("    func constrainToScreen() {}\n", windowHelpers())
		.replace(
			"var yenIsEffectivelyFullscreen: Bool { false }",
			"var yenIsEffectivelyFullscreen: Bool { (self as? TerminalWindow)?.fullScreen == true }",
		)
		.replace("final class TerminalController: BaseTerminalController {}\n", "")
		.replace(
			"final class AppDelegate {",
			"final class AppDelegate: NSObject, NSApplicationDelegate {\n    let yen = YEN.App()",
		)}
extension NSScreen {
${declaration(`${inherited}/Helpers/Extensions/NSScreen+Extension.swift`, "func origin(fromTopLeftOffsetX")}
}
extension NSWindow {
    /// The made-up display that holds most of the window.
    var screen: NSScreen? { NSScreen.holding(frame) }
    func addTabbedWindowSafely(_ window: NSWindow, ordered: NSWindow.OrderingMode) {
        guard let window = window as? Window, let tabs = (self as? Window)?.tabs else { return }
        tabs.all.append(window)
        tabs.front = window
        window.tabs = tabs
    }
}
extension YEN.Config { var windowSaveState: String { "default" } }
extension YEN {
    struct App { let config = Config() }
    struct SurfaceConfiguration {}
    final class SurfaceView: NSView { let id = UUID() }
    static func moveFocus(to: SurfaceView, from: SurfaceView?) {}
}
struct SplitTree<View>: Codable, Sequence {
    struct Root { let size: CGSize; func viewBounds() -> CGSize { size } }
    var root: Root? { nil }
    func makeIterator() -> AnyIterator<YEN.SurfaceView> { AnyIterator { nil } }
    var first: YEN.SurfaceView? { nil }
}
enum TerminalTabColor: Int, Codable { case none }
enum SplitPaneLabelPersistence {
    static func snapshot(for tree: SplitTree<YEN.SurfaceView>) -> [String: String] { [:] }
    static func restore(_ labels: [String: String], to tree: SplitTree<YEN.SurfaceView>) {}
}
enum RemotePanes {
    struct SavedIdentities: Codable { let entries: [String]?; init(_ entries: [String]) { self.entries = entries } }
    static func snapshot(for tree: SplitTree<YEN.SurfaceView>) -> [String]? { nil }
    static func decodingTree<T>(restoring: [String]?, _ decode: () throws -> T) rethrows -> T { try decode() }
}
/// Saves its frame as \`windowDidMove\` and \`windowDidResize\` do. Like AppKit, it
/// encodes its state again only after someone called the old state stale.
final class TerminalWindow: Window {
    var tabColor = TerminalTabColor.none, shown = false, fullScreen = false, stale = true, state = Data()
    override var isVisible: Bool { shown && super.isVisible }
    override func setFrame(_ frame: NSRect, display: Bool) {
        super.setFrame(frame, display: display)
        LastWindowPosition.shared.save(self)
    }
    override func setFrameOrigin(_ point: NSPoint) { setFrame(NSRect(origin: point, size: frame.size), display: true) }
    override func setFrameTopLeftPoint(_ point: NSPoint) { setFrameOrigin(NSPoint(x: point.x, y: point.y - frame.height)) }
    override func setContentSize(_ size: NSSize) {
        setFrame(NSRect(x: frame.minX, y: frame.maxY - size.height, width: size.width, height: size.height), display: true)
    }
    override func center() { setFrame(YENGeometryClamp.centered(size: frame.size, on: laptop.visibleFrame), display: true) }
    override func makeKeyAndOrderFront(_ sender: Any?) {}
    override func invalidateRestorableState() { stale = true }
    func encodeIfStale() {
        guard stale, let controller = windowController as? TerminalController else { return }
        let archiver = NSKeyedArchiver(requiringSecureCoding: true)
        TerminalRestorableState(from: controller).encode(with: archiver)
        (state, stale) = (archiver.encodedData, false)
    }
${declaration(`${terminal}/Window Styles/TerminalWindow.swift`, "func setInitialWindowPosition(")}
}
final class TerminalController: BaseTerminalController {
    struct Config { var windowPositionX: Int16?, windowPositionY: Int16? }
    /// The \`window-position-x/y\` and \`window-width/height\` settings.
    static var config = Config(), defaultSize: NSSize?
    /// What a window hears when it is shown: a window behind others never becomes key.
    static var shown = NSWindow.didBecomeKeyNotification
    let surfaceTree = SplitTree<YEN.SurfaceView>()
    var focusedSurface: YEN.SurfaceView?, titleOverride: String?
    var derivedConfig: Config { Self.config }
    var defaultSize: NSSize? { Self.defaultSize }
    convenience init(_ yen: YEN.App, withSurfaceTree tree: SplitTree<YEN.SurfaceView>) {
        let window = TerminalWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600), styleMask: [.borderless, .resizable], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        self.init(window: window)
        window.contentView = TerminalViewContainer(
            terminalContentView: NSView(), dockedSidebarVisibility: { open && $0?.yenIsEffectivelyFullscreen == false }, dockedSidebarHostingViewFactory: { _ in NSView() })
        if let defaultSize { window.setContentSize(defaultSize) }
    }
    func show() {
        (window as? TerminalWindow)?.shown = true
        NotificationCenter.default.post(name: Self.shown, object: window)
    }
    func syncAppearance() {}
    func toggleFullscreen(mode: FullscreenMode) {}
    func showWindowSafely(_ sender: Any?) { showWindow(sender) }
    func scheduleInitialPresentation(_ present: @escaping () -> Void) { DispatchQueue.main.async(execute: present) }
    static func applyCascade(to: NSWindow, from: NSWindow?, hasFixedPos: Bool) {}
    static func present(_ c: TerminalController, treeSize: CGSize?, position: NSPoint?) {
        let parent: NSWindow? = nil
${lines(newWindowCode, "        c.showWindowSafely(self)\n        c.scheduleInitialPresentation {\n            if let window", "        // Setup our undo")}
    }
${declaration(newWindowCode, "override func showWindow(").replace("super.showWindow(sender)", "show()")}
${declaration(newWindowCode, "struct UndoState {")}
${declaration(newWindowCode, "var undoState: UndoState?").replace("guard !surfaceTree.isEmpty else { return nil }", "")}
${declaration(newWindowCode, "func finishUndoneWindow(").replace("private func", "func")}
}
var open = false
`;

const launchCode = () => [
	placement(),
	read(`${overlay}/Features/Terminal/TerminalViewContainer.swift`),
	read(`${overlay}/Features/Terminal/TerminalRestorable.swift`),
	read(`${inherited}/Helpers/CodableBridge.swift`),
	read(`${inherited}/Helpers/LastWindowPosition.swift`),
];

/** Opens, quits and toggles as the user does, around the shipped code. */
const launchSteps = `
_ = NSApplication.shared
let delegate = AppDelegate()
NSApp.delegate = delegate
var app: [TerminalController] = []
var windows: [TerminalWindow] { app.map { $0.window as! TerminalWindow } }
/// Enough passes for each update that waits for the next one, at any load.
func turn() {
    for _ in 1...8 { RunLoop.main.run(until: Date().addingTimeInterval(0.004)) }
    windows.forEach { $0.encodeIfStale() }
}
func sidebar(_ shown: Bool) {
    open = shown
    NotificationCenter.default.post(name: .yenTabSidebarStateDidChange, object: nil)
    turn()
}
func create() -> TerminalController {
    let controller = TerminalController(delegate.yen, withSurfaceTree: .init())
    app.append(controller)
    return controller
}
func newWindow() -> TerminalWindow {
    let controller = create()
    controller.showWindow(nil)
    turn()
    return controller.window as! TerminalWindow
}
/// What AppKit does with a window it saved: it asks for the window, then sets the frame.
func restoreWindow(_ state: Data, _ frame: NSRect) -> TerminalWindow {
    let coder = try! NSKeyedUnarchiver(forReadingFrom: state)
    TerminalWindowRestoration.restoreWindow(withIdentifier: .init("TerminalWindowRestoration"), state: coder) { window, error in
        guard let controller = window?.windowController as? TerminalController else { fatalError("\\(String(describing: error))") }
        app.append(controller)
        window?.setFrame(frame, display: true)
        controller.show()
    }
    turn()
    return windows.last!
}
func quit() {
    for window in windows { window.shown = false; window.contentView = nil }
    app = []
}
func text(_ frame: NSRect) -> String {
    [frame.minX, frame.minY, frame.width, frame.height].map { String(Int($0)) }.joined(separator: ",")
}
/// AppKit gives a window that leaves full screen the frame it had before.
func fullScreen(_ window: TerminalWindow, _ on: Bool, before: NSRect) {
    window.fullScreen = on
    if !on { window.setFrame(before, display: true) }
    NotificationCenter.default.post(name: .yenNativeFullscreenTransitionDidChange, object: window)
    turn()
    if on { window.setFrame(laptop.frame, display: true) }
}
/// Forgets everything and opens 1 window at \`frame\`.
func fresh(_ frame: NSRect, sidebar shown: Bool) -> TerminalWindow {
    quit()
    (UserDefaults.yen as! Memory).values = [:]
    open = false
    let window = newWindow()
    window.setFrame(frame, display: true)
    if shown { sidebar(true) }
    return window
}
`;

test("a window keeps its frame over 5 launches with the tab sidebar open or closed", () => {
	const output = run(
		"sidebar-launches",
		launchCode(),
		`${launchSteps}
func launches(_ name: String, _ frame: NSRect, sidebar shown: Bool = true, by user: (TerminalWindow) -> Void = { _ in }) {
    for restored in [false, true] {
        var window = fresh(frame, sidebar: shown)
        user(window)
        turn()
        var frames = [text(window.frame)]
        for _ in 1...5 {
            let (state, last) = (window.state, window.frame)
            quit()
            window = restored ? restoreWindow(state, last) : newWindow()
            frames.append(text(window.frame))
        }
        let same = Set(frames).count == 1
        sidebar(false)
        print(restored ? "macos" : "yen", name, same ? frames[0] : frames.joined(separator: " "), "then", text(window.frame))
    }
}
func all() {
    launches("closed", NSRect(x: 500, y: 200, width: 700, height: 500), sidebar: false)
    launches("open", NSRect(x: 500, y: 200, width: 700, height: 500))
    launches("near-the-left-edge", NSRect(x: 120, y: 200, width: 700, height: 500))
    launches("near-the-right-edge", NSRect(x: 1100, y: 200, width: 700, height: 500))
    launches("room-for-200", NSRect(x: 100, y: 200, width: 1600, height: 500))
    launches("dragged", NSRect(x: 120, y: 200, width: 700, height: 500)) { $0.setFrame(NSRect(x: 600, y: 200, width: 1000, height: 500), display: true) }
    launches("wider", NSRect(x: 500, y: 200, width: 700, height: 500)) { $0.setFrame(NSRect(x: 200, y: 200, width: 1400, height: 500), display: true) }
    launches("narrower-from-full-width", NSRect(x: 0, y: 200, width: 1800, height: 500)) { $0.setFrame(NSRect(x: 400, y: 200, width: 900, height: 500), display: true) }
}
NSScreen.screens = [laptop]
all()
print("2 displays")
NSScreen.screens = [laptop, desk]
all()
launches("closed-on-the-desk", NSRect(x: -1500, y: 200, width: 700, height: 500), sidebar: false)
launches("on-the-desk", NSRect(x: -1500, y: 200, width: 700, height: 500))
launches("near-the-desk-edge", NSRect(x: -1900, y: 200, width: 700, height: 500))
`,
		"",
		launchNeighbors(),
	);
	const both = (line: string) => [`yen ${line}`, `macos ${line}`];
	const laptopOnly = [
		"closed 500,200,700,500 then 500,200,700,500",
		"open 200,200,1000,500 then 500,200,700,500",
		"near-the-left-edge 0,200,1000,500 then 120,200,700,500",
		"near-the-right-edge 800,200,1000,500 then 1100,200,700,500",
		"room-for-200 0,200,1800,500 then 100,200,1600,500",
		"dragged 600,200,1000,500 then 720,200,700,500",
		"wider 200,200,1400,500 then 500,200,1100,500",
		"narrower-from-full-width 400,200,900,500 then 400,200,900,500",
	].flatMap(both);
	expect(output).toEqual([
		...laptopOnly,
		"2 displays",
		...laptopOnly,
		...[
			"closed-on-the-desk -1500,200,700,500 then -1500,200,700,500",
			"on-the-desk -1800,200,1000,500 then -1500,200,700,500",
			"near-the-desk-edge -1920,200,1000,500 then -1900,200,700,500",
		].flatMap(both),
	]);
}, 300_000);

test("a configured size or position keeps the window in place at each launch", () => {
	const output = run(
		"sidebar-configured",
		launchCode(),
		`${launchSteps}
func launches(_ name: String, by user: (TerminalWindow) -> Void = { _ in }) {
    quit()
    (UserDefaults.yen as! Memory).values = [:]
    open = true
    var window = newWindow()
    user(window)
    var frames = [text(window.frame)]
    for _ in 1...5 {
        quit()
        window = newWindow()
        frames.append(text(window.frame))
    }
    sidebar(false)
    print(name, Set(frames).count == 1 ? frames[0] : frames.joined(separator: " "), "then", text(window.frame))
}
TerminalController.defaultSize = NSSize(width: 700, height: 500)
launches("size")
launches("size-dragged") {
    sidebar(false)
    $0.setFrame(NSRect(x: 120, y: 200, width: 700, height: 500), display: true)
    sidebar(true)
    $0.setFrameOrigin(NSPoint(x: 600, y: 200))
}
TerminalController.config = .init(windowPositionX: 400, windowPositionY: 100)
launches("size-and-position")
TerminalController.defaultSize = nil
launches("position")
`,
		"",
		launchNeighbors(),
	);
	expect(output).toEqual([
		"size 250,473,1000,500 then 550,473,700,500",
		"size-dragged 600,200,1000,500 then 720,200,700,500",
		"size-and-position 100,530,1000,500 then 400,530,700,500",
		"position 100,430,1100,600 then 400,430,800,600",
	]);
}, 300_000);

test("the room for the tab sidebar goes with a frame inside 1 launch", () => {
	const output = run(
		"sidebar-one-launch",
		launchCode(),
		`${launchSteps}
func say(_ name: String, _ window: NSWindow) { print(name, text(window.frame)) }
let base = NSRect(x: 500, y: 200, width: 700, height: 500)
func group(_ first: TerminalWindow) -> Tabs {
    let tabs = Tabs()
    (tabs.all, tabs.front, tabs.frame) = ([first], first, first.frame)
    first.tabs = tabs
    return tabs
}
do {
    let first = fresh(base, sidebar: true)
    let second = newWindow()
    say("new-window", second)
    sidebar(false)
    say("new-window-closed", second)
    say("first-closed", first)
}
do {
    _ = fresh(base, sidebar: true)
    quit()
    open = false
    say("sidebar-closed-without-a-window", newWindow())
}
for (name, size, position) in [("plain", nil, nil), ("size", NSSize(width: 700, height: 500), nil), ("position", nil, Int16(200))] as [(String, NSSize?, Int16?)] {
    TerminalController.defaultSize = size
    TerminalController.config = .init(windowPositionX: position, windowPositionY: position)
    let first = fresh(base, sidebar: true)
    let tabs = group(first)
    for _ in 1...3 {
        let tab = create()
        turn()
        first.addTabbedWindowSafely(tab.window!, ordered: .above)
        tab.showWindow(nil)
        turn()
    }
    print("tabs-" + name, Int(tabs.frame!.width))
    sidebar(false)
    print("tabs-" + name + "-closed", Int(tabs.frame!.width))
}
TerminalController.defaultSize = nil
TerminalController.config = .init()
do {
    _ = fresh(base, sidebar: true)
    let pane = create()
    TerminalController.present(pane, treeSize: CGSize(width: 400, height: 300), position: NSPoint(x: 900, y: 900))
    turn()
    say("dragged-out-pane", pane.window!)
    sidebar(false)
    say("dragged-out-pane-closed", pane.window!)
}
do {
    let closed = fresh(NSRect(x: 100, y: 200, width: 1600, height: 500), sidebar: true)
    let undo = (closed.windowController as! TerminalController).undoState!
    let other = newWindow()
    other.setFrame(base, display: true)
    sidebar(false)
    sidebar(true)
    let undone = create()
    undone.finishUndoneWindow(undo)
    turn()
    say("undone", undone.window!)
    sidebar(false)
    say("undone-closed", undone.window!)
}
do {
    let first = fresh(base, sidebar: true)
    let tabs = group(first)
    let tab = create()
    first.addTabbedWindowSafely(tab.window!, ordered: .above)
    tab.showWindow(nil)
    turn()
    let undo = tab.undoState!
    (tabs.all, tabs.front) = ([first], first)
    tab.window?.contentView = nil
    sidebar(false)
    create().finishUndoneWindow(undo)
    turn()
    print("undone-tab-after-the-sidebar-closed", tabs.all.count, text(tabs.frame!))
}
do {
    quit()
    (UserDefaults.yen as! Memory).values = [:]
    open = true
    let controller = create(), behind = controller.window as! TerminalWindow
    turn()
    TerminalController.shown = NSWindow.didChangeOcclusionStateNotification
    controller.showWindow(nil)
    TerminalController.shown = NSWindow.didBecomeKeyNotification
    turn()
    let (state, frame) = (behind.state, behind.frame)
    say("shown-behind", behind)
    quit()
    say("shown-behind-and-back", restoreWindow(state, frame))
}
do {
    let window = fresh(base, sidebar: true)
    for _ in 1...2 {
        let before = window.frame
        fullScreen(window, true, before: before)
        fullScreen(window, false, before: before)
    }
    say("after-full-screen", window)
    let before = window.frame
    fullScreen(window, true, before: before)
    let state = window.state
    quit()
    let again = restoreWindow(state, before)
    say("quit-in-full-screen", again)
    sidebar(false)
    say("quit-in-full-screen-closed", again)
}
do {
    let window = fresh(base, sidebar: true)
    fullScreen(window, true, before: window.frame)
    quit()
    let next = newWindow()
    say("next-window-from-full-screen", next)
    sidebar(false)
    say("next-window-from-full-screen-closed", next)
}
do {
    _ = fresh(NSRect(x: -1910, y: 200, width: 1600, height: 500), sidebar: true)
    quit()
    NSScreen.screens = [laptop]
    let moved = newWindow()
    say("display-gone", moved)
    sidebar(false)
    say("display-gone-closed", moved)
    NSScreen.screens = [laptop, desk]
}
do {
    let wide = fresh(NSRect(x: -1000, y: 200, width: 700, height: 500), sidebar: true)
    wide.setFrame(NSRect(x: -1300, y: 200, width: 2500, height: 500), display: true)
    sidebar(false)
    say("over-both-displays-closed", wide)
}
`,
		"",
		launchNeighbors(),
	);
	expect(output).toEqual([
		"new-window 200,200,1000,500",
		"new-window-closed 500,200,700,500",
		"first-closed 500,200,700,500",
		"sidebar-closed-without-a-window 500,200,700,500",
		"tabs-plain 1000",
		"tabs-plain-closed 700",
		"tabs-size 1000",
		"tabs-size-closed 700",
		"tabs-position 1000",
		"tabs-position-closed 700",
		"dragged-out-pane 600,600,700,300",
		"dragged-out-pane-closed 900,600,400,300",
		"undone 0,200,1800,500",
		"undone-closed 100,200,1600,500",
		"undone-tab-after-the-sidebar-closed 2 500,200,700,500",
		"shown-behind 200,398,1100,600",
		"shown-behind-and-back 200,398,1100,600",
		"after-full-screen 200,200,1000,500",
		"quit-in-full-screen 200,200,1000,500",
		"quit-in-full-screen-closed 500,200,700,500",
		"next-window-from-full-screen 0,0,1800,1130",
		"next-window-from-full-screen-closed 0,0,1800,1130",
		"display-gone 0,200,1800,500",
		"display-gone-closed 10,200,1600,500",
		"over-both-displays-closed -1000,200,2200,500",
	]);
}, 300_000);

const surfaceView = `${inherited}/YEN/Surface View`;

test("a pane follows the refresh rate of the display it is on", () => {
	const output = run(
		"display-link",
		[
			`var sent: [UInt32] = []
func yen_surface_set_display_id(_ surface: Int, _ id: UInt32) { sent.append(id) }
class View {
    var window: NSWindow?, surface: Int? = 1
    func viewDidMoveToWindow() {}
}
final class SurfaceView: View {
    func viewDidChangeBackingProperties() {}
${declaration(`${surfaceView}/SurfaceView_AppKit.swift`, "override func viewDidMoveToWindow()")}
${declaration(`${surfaceView}/SurfaceView_AppKit.swift`, "private func updateDisplayID()")}
${declaration(`${surfaceView}/SurfaceView_AppKit.swift`, "@objc private func windowDidChangeScreen(").replace("@objc private ", "").replace("SwiftUI.Notification", "Notification")}
${declaration(`${surfaceView}/SurfaceView_AppKit.swift`, "@objc private func didChangeScreenParameters(").replace("@objc private ", "").replace("SwiftUI.Notification", "Notification")}
}`,
		],
		`
func step(_ name: String, _ action: () -> Void) {
    sent = []
    action()
    print(name, sent)
}
let view = SurfaceView()
let window = NSWindow(NSRect(x: -1500, y: 200, width: 800, height: 600))
let screens = Notification(name: NSApplication.didChangeScreenParametersNotification)
step("new-pane") { view.window = window; view.viewDidMoveToWindow() }
step("moved") {
    window.setFrameOrigin(NSPoint(x: 100, y: 200))
    view.windowDidChangeScreen(notification: Notification(name: AppKit.NSWindow.didChangeScreenNotification, object: window))
}
window.setFrameOrigin(NSPoint(x: -1500, y: 200))
step("display-gone") { NSScreen.screens = [laptop]; view.didChangeScreenParameters(notification: screens) }
step("no-display") { NSScreen.screens = []; view.didChangeScreenParameters(notification: screens) }
step("removed") { view.window = nil; view.viewDidMoveToWindow() }
`,
	);
	expect(output).toEqual([
		"new-pane [5]",
		"moved [1]",
		"display-gone [1]",
		"no-display []",
		"removed []",
	]);
}, 300_000);

test("a pane starts without any display", () => {
	const scale = read(`${surfaceView}/SurfaceView.swift`).match(
		/config\.scale_factor = (.*)/,
	)?.[1];
	const output = run(
		"scale",
		[
			"extension NSScreen { var backingScaleFactor: CGFloat { 2 } }",
			`func scale() -> Double { ${scale} }`,
		],
		`
print(scale())
NSScreen.screens = []
print(scale())
`,
	);
	expect(output).toEqual(["2.0", "1.0"]);
}, 300_000);

/** The other names the full screen code uses. The windows are real and never shown. */
const fullscreenNeighbors = `
import AppKit

struct CGSSpace: Equatable {
    enum Kind { case user, fullscreen }
    let type = Kind.user
    static func active() -> CGSSpace { CGSSpace() }
    static func list(for window: CGWindowID) -> [CGSSpace] { [CGSSpace()] }
}
extension NSScreen {
    var displayID: UInt32? { 1 }
    var hasDock: Bool { false }
}
extension NSApplication {
    func acquirePresentationOption(_ option: PresentationOptions.Element) {}
    func releasePresentationOption(_ option: PresentationOptions.Element) {}
}
extension NSWindow {
    var cgWindowId: CGWindowID? { nil }
    var hasTitleBar: Bool { styleMask.contains(.titled) }
    func addTabbedWindowSafely(_ window: NSWindow, ordered: OrderingMode) {}
}
final class TerminalWindow: NSWindow {
    func isTabBar(_ controller: NSTitlebarAccessoryViewController) -> Bool { false }
    override var screen: NSScreen? { NSScreen.main }
    override func makeKeyAndOrderFront(_ sender: Any?) {}
}
`;

test("a window keeps its frame through non-native full screen", () => {
	const output = run(
		"non-native",
		[
			placement(),
			read(`${inherited}/Helpers/Fullscreen.swift`)
				.replace("import YENKit", "")
				.replace("return NativeFullscreen(window)", "return nil")
				.replace(
					/\/\/\/ macOS native fullscreen\.[\s\S]*?(?=class NonNativeFullscreen:)/,
					"",
				),
		],
		`
_ = NSApplication.shared
let area = NSScreen.main!.visibleFrame
func turn() { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
func rounds(_ name: String, _ mask: NSWindow.StyleMask, _ change: (TerminalWindow) -> Void = { _ in }) {
    let window = TerminalWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: mask, backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    change(window)
    let first = NSRect(x: area.minX + 100, y: area.minY + 100, width: 600, height: 420)
    window.setFrame(first, display: false)
    let style = NonNativeFullscreen(window)!
    for _ in 1...3 {
        style.enter()
        turn()
        let filled = window.frame.width == NSScreen.main!.frame.width
        style.exit()
        turn()
        let frame = window.frame
        print(name, filled, frame == first ? "same" : [frame.minX - first.minX, frame.minY - first.minY, frame.width - first.width, frame.height - first.height])
    }
}
func bar(_ style: NSWindow.ToolbarStyle) -> (TerminalWindow) -> Void {
    { $0.toolbar = NSToolbar(identifier: "bar"); $0.toolbarStyle = style }
}
let plain: NSWindow.StyleMask = [.titled, .resizable, .closable, .miniaturizable]
rounds("plain", plain)
rounds("toolbar", plain, bar(.unifiedCompact))
rounds("tabs", plain.union(.fullSizeContentView), bar(.unified))
rounds("hidden", plain.union(.fullSizeContentView))
rounds("accessory", plain) {
    let accessory = NSTitlebarAccessoryViewController()
    accessory.view = NSView(frame: NSRect(x: 0, y: 0, width: 200, height: 28))
    accessory.layoutAttribute = .bottom
    $0.addTitlebarAccessoryViewController(accessory)
}
rounds("no-title-bar", [.borderless, .resizable])
`,
		"",
		fullscreenNeighbors,
	);
	expect(output).toEqual(
		["plain", "toolbar", "tabs", "hidden", "accessory", "no-title-bar"].flatMap(
			(name) => Array(3).fill(`${name} true same`),
		),
	);
}, 300_000);

/** The other names the Quick Terminal's appearance code uses. */
const appearanceNeighbors = `
import AppKit
import Combine
import SwiftUI

enum YENDesignTokens { static let terminalFacingCornerRadius: CGFloat = 10 }
enum QuickTerminalPosition { case top, bottom, left, right, center }
struct TerminalConfig {
    struct Blur { let isGlassStyle: Bool }
    var backgroundColor = Color(red: 0, green: 0, blue: 1), backgroundOpacity = 1.0, backgroundBlur = Blur(isGlassStyle: false)
}
final class Pane {
    @Published var title = ""
    @Published var bell = false
    @Published var backgroundColor: Color?
    @Published var derivedConfig = TerminalConfig()
}
func == (a: Pane?, b: Pane) -> Bool { a === b }
/// A stack of panes, the first one at the top.
struct Tree {
    struct Spatial {
        let first: Pane
        func doesBorder(side: Side, from pane: Pane) -> Bool { pane === first }
    }
    enum Side { case up }
    var panes: [Pane] = []
    var isEmpty: Bool { panes.isEmpty }
    var root: Tree? { isEmpty ? nil : self }
    func node(view: Pane) -> Pane? { panes.first { $0 === view } }
    func spatial() -> Spatial { Spatial(first: panes[0]) }
    func leftmostLeaf() -> Pane { panes[0] }
    func contains(_ pane: Pane) -> Bool { node(view: pane) != nil }
}
final class Container {
    var glass: NSColor?
    func yenConfigDidChange(_ config: TerminalConfig, preferredBackgroundColor: NSColor?) { glass = preferredBackgroundColor }
}
struct Behavior { let collectionBehavior: NSWindow.CollectionBehavior = [] }
struct App { let app: Int? = 1; var config = TerminalConfig() }
struct Style { var isFullscreen = false }
func yen_set_window_background_blur(_ app: Int, _ window: UnsafeMutableRawPointer) { blurred += 1 }
var blurred = 0
extension Double {
    func clamped(to range: ClosedRange<Double>) -> Double { min(max(self, range.lowerBound), range.upperBound) }
}
`;

test("the space around the Quick Terminal's panes has the terminal's color", () => {
	const quick = `${quickTerminal}/QuickTerminalController.swift`;
	const colors = `${terminal}/BaseTerminalController.swift`;
	const base = read(`${terminal}/BaseTerminalController.swift`);
	const output = run(
		"surround",
		[
			`import Combine
import SwiftUI
enum YEN { typealias SurfaceView = Pane; typealias Config = TerminalConfig }
extension Notification.Name { static let YENConfigChangeKey = "config" }
enum RemotePanes { static func tabTitle(_ title: String, for: Pane?, in: Any) -> String { title } }`,
			read(`${overlay}/Features/QuickTerminal/QuickTerminalWindow.swift`),
			`class Base: NSObject {
    var window: NSWindow?, surfaceTree = Tree(), focusedSurface: Pane?
    var focusedSurfaceCancellables: Set<AnyCancellable> = []
    func syncAppearance() {}
    func computeTitle(title: String, bell: Bool) -> String { title }
    func titleDidChange(to: String) {}
${declaration(`${terminal}/BaseTerminalController.swift`, "func focusedSurfaceDidChange(")}
${base.match(/^ {4}private func syncAppearanceOnPropertyChange\([\s\S]*?^ {4}\}$/m)?.[0] ?? ""}
${declaration(colors, "var preferredBackgroundColor: NSColor?")}
}
final class QuickTerminalController: Base {
    struct Settings {
        let quickTerminalSpaceBehavior = Behavior(), backgroundBlur: YEN.Config.Blur
        var backgroundOpacity: Double
        init(_ config: YEN.Config) { (backgroundOpacity, backgroundBlur) = (config.backgroundOpacity, config.backgroundBlur) }
    }
    var settings = Settings(YEN.Config()), yen = App(), isBackgroundOpaque = false, fullscreenStyle: Style?
    let position: QuickTerminalPosition
    let terminalViewContainer: Container? = Container()
    init(_ position: QuickTerminalPosition) { self.position = position }
    func updateColorSchemeForSurfaceTree() {}
${declaration(quick, "override func syncAppearance()").replaceAll("derivedConfig.", "settings.")}
${declaration(quick, "@objc private func yenConfigDidChange(").replace("@objc private ", "").replace("self.derivedConfig = DerivedConfig(", "self.settings = Settings(")}
}`,
		],
		`
_ = NSApplication.shared
final class Window: QuickTerminalWindow {
    var shown = false
    override var isVisible: Bool { shown }
}
let content = NSRect(x: 0, y: 0, width: 80, height: 60)
func turn() { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
func make(_ position: QuickTerminalPosition) -> (QuickTerminalController, Window) {
    let window = Window(contentRect: content, styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let controller = QuickTerminalController(position)
    controller.window = window
    controller.surfaceTree.panes = [Pane(), Pane()]
    controller.focusedSurfaceDidChange(to: controller.surfaceTree.panes[0])
    return (controller, window)
}
/// The color of the window where no pane covers it, in 0 to 9 steps. A corner the
/// content view rounds off shows the window behind it.
func seen(_ window: NSWindow, corner: CACornerMask? = nil) -> String {
    let layer = window.contentView?.layer
    let cut = corner.map { layer?.masksToBounds == true && layer!.cornerRadius > 0 && layer!.maskedCorners.contains($0) } ?? false
    let fill = cut ? nil : layer?.backgroundColor.flatMap { NSColor(cgColor: $0) }
    let color = (fill ?? window.backgroundColor).usingColorSpace(.sRGB)!
    let parts = [color.redComponent, color.greenComponent, color.blueComponent].map { $0 * color.alphaComponent }
    return (parts + [color.alphaComponent]).map { String(Int(($0 * 9).rounded())) }.joined()
}
func say(_ name: String, _ window: NSWindow) {
    let corners: [CACornerMask] = [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner]
    print(name, "edge", seen(window), "corners", corners.map { seen(window, corner: $0) }.joined(separator: " "))
}

for (name, position) in [("top", QuickTerminalPosition.top), ("bottom", .bottom), ("left", .left), ("right", .right), ("center", .center)] {
    let (controller, window) = make(position)
    controller.syncAppearance()
    say(name + "-before-the-slide", window)
    window.shown = true
    controller.syncAppearance()
    say(name + "-open", window)
}
let (controller, window) = make(.top)
window.shown = true
let panes = controller.surfaceTree.panes
panes[0].backgroundColor = .init(red: 1, green: 0, blue: 0)
panes[1].backgroundColor = .init(red: 0, green: 1, blue: 0)
turn()
say("the-program-set-its-color", window)
print("glass", controller.terminalViewContainer?.glass?.redComponent ?? -1)
controller.focusedSurfaceDidChange(to: panes[1])
say("focus-below", window)
blurred = 0
controller.settings.backgroundOpacity = 0.5
controller.syncAppearance()
say("see-through", window)
print("blur", blurred)
controller.isBackgroundOpaque = true
controller.syncAppearance()
say("made-opaque", window)
controller.fullscreenStyle = Style(isFullscreen: true)
controller.syncAppearance()
say("full-screen", window)
controller.fullscreenStyle = nil
var config = TerminalConfig()
config.backgroundColor = .init(red: 1, green: 1, blue: 0)
for pane in panes { pane.backgroundColor = nil }
controller.yenConfigDidChange(Notification(name: .init("change"), userInfo: ["config": config]))
for pane in panes { pane.derivedConfig = config }
turn()
say("reloaded", window)
print("glass", controller.terminalViewContainer?.glass?.greenComponent ?? -1)
`,
		"",
		appearanceNeighbors,
	);
	const [blue, red, yellow, clear] = ["0099", "9009", "9909", "0000"];
	const corners = {
		top: [clear, clear, blue, blue],
		bottom: [blue, blue, clear, clear],
		left: [blue, clear, blue, clear],
		right: [clear, blue, clear, blue],
		center: [clear, clear, clear, clear],
	};
	expect(output).toEqual([
		...Object.entries(corners).flatMap(([name, shown]) =>
			["before-the-slide", "open"].map(
				(step) => `${name}-${step} edge ${blue} corners ${shown.join(" ")}`,
			),
		),
		`the-program-set-its-color edge ${red} corners ${clear} ${clear} ${red} ${red}`,
		"glass 1.0",
		`focus-below edge ${red} corners ${clear} ${clear} ${red} ${red}`,
		`see-through edge ${clear} corners ${clear} ${clear} ${clear} ${clear}`,
		"blur 1",
		`made-opaque edge ${red} corners ${clear} ${clear} ${red} ${red}`,
		`full-screen edge ${red} corners ${red} ${red} ${red} ${red}`,
		`reloaded edge ${yellow} corners ${clear} ${clear} ${yellow} ${yellow}`,
		"glass 1.0",
	]);
}, 300_000);

test("the Quick Terminal has its color before it slides in", () => {
	const output = run(
		"slide-color",
		[
			`enum SlidingUtilityPanel {
    static func animationDuration(configuredDuration: Double) -> Double { configuredDuration }
    static func transition(duration: Double, changes: () -> Void, completion: @escaping () -> Void) { print("slide") }
}
struct QuickTerminalPosition {
    func setInitial(in: NSWindow, on: NSScreen, terminalSize: Int, closedFrame: NSRect?) {}
    func setFinal(in: NSWindow, on: NSScreen, terminalSize: Int, closedFrame: NSRect?) {}
    func conflictsWithDock(on: NSScreen) -> Bool { false }
}
final class HiddenDock { func hide() {} }
extension NSWindow {
    enum Level { case popUpMenu, floating }
    var level: Level { get { .floating } set {} }
    func animator() -> NSWindow { self }
    func makeKeyAndOrderFront(_ sender: Any?) { print("shown") }
    var isKeyWindow: Bool { true }
}
final class Controller {
    struct Cache { func frame(for: NSScreen) -> NSRect? { nil } }
    let screenStateCache = Cache(), derivedConfig = (quickTerminalSize: 1, quickTerminalAnimationDuration: 0.2)
    var hiddenDock: HiddenDock?, visible = true, isHandlingResize = false
    func syncAppearance() { print("color") }
    func returnToEdge() {}
    func makeWindowKey(_ window: NSWindow, retries: Int = 0) {}
${declaration(`${quickTerminal}/QuickTerminalController.swift`, "private func animateWindowIn(").replace("private ", "")}
}`,
		],
		`
Controller().animateWindowIn(window: NSWindow(laptop.frame), from: QuickTerminalPosition(), on: laptop)
RunLoop.main.run(until: Date().addingTimeInterval(0.05))
`,
	);
	expect(output).toEqual(["color", "slide", "shown"]);
}, 300_000);

/** The shipped slides, with an animation that ends when the test says so. */
const slides = () => [
	placement(),
	quickTerminalSize(),
	read(`${quickTerminal}/QuickTerminalPosition.swift`),
	dock,
	`struct App {
    let delegate: Any? = AppDelegate(), isActive = true
    func hide(_ sender: Any?) { print("app-hidden") }
    func activate(ignoringOtherApps: Bool) {}
}
let NSApp = App()
final class AppDelegate { let hiddenState: Int? = 1 }
/// Moves like the window server: a running slide sets its own frame at the end.
enum SlidingUtilityPanel {
    nonisolated(unsafe) static var running: [() -> Void] = []
    static func animationDuration(configuredDuration: Double) -> Double { configuredDuration }
    static func transition(duration: Double, changes: () -> Void, completion: @escaping () -> Void) {
        changes()
        running.append(completion)
    }
    static func finish() {
        running.removeFirst()()
        turn()
    }
}
func turn() { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
final class HiddenDock { func hide() {} }
final class SlidingWindow: NSWindow {
    enum Level { case popUpMenu, floating }
    var level = Level.floating, shown = false
    let isOnActiveSpace = true, isKeyWindow = true, target = NSWindow(.zero)
    var resized: () -> Void = {}
    override func setFrame(_ frame: NSRect, display: Bool) {
        let old = self.frame.size
        super.setFrame(frame, display: display)
        if old != frame.size { resized() }
    }
    func animator() -> NSWindow { target }
    func makeKeyAndOrderFront(_ sender: Any?) { shown = true }
    func orderOut(_ sender: Any?) {
        shown = false
        print("window-hidden")
    }
}
class Base {
    var window: NSWindow?, fullscreenStyle: (isFullscreen: Bool, Int)?
    func windowDidResize(_ notification: Notification) {}
    func didChangeScreenParametersNotification(_ notification: Notification) {}
}
final class Controller: Base {
    struct Cache { func frame(for: NSScreen) -> NSRect? { nil } }
    let screenStateCache = Cache(), position: QuickTerminalPosition
    let derivedConfig = (quickTerminalSize: QuickTerminalSize(), quickTerminalAnimationDuration: 0.2)
    var hiddenDock: HiddenDock?, previousApp: NSRunningApplication?, visible = false, isHandlingResize = false
    init(_ position: QuickTerminalPosition, _ window: SlidingWindow) {
        self.position = position
        super.init()
        self.window = window
        window.resized = { [unowned self] in windowDidResize(Notification(name: .init("resize"), object: window)) }
    }
    func syncAppearance() {}
    func saveScreenState(exitFullscreen: Bool) {}
    func makeWindowKey(_ window: SlidingWindow, retries: Int = 0) { if visible { window.shown = true } }
    func open(on screen: NSScreen) {
        visible = true
        animateWindowIn(window: window as! SlidingWindow, from: position, on: screen)
    }
    func close() {
        visible = false
        animateWindowOut(window: window as! SlidingWindow, to: position)
    }
${[
	"private func animateWindowIn(",
	"private func animateWindowOut(",
	"override func windowDidResize(",
	`override ${change}`,
	"private func returnToEdge()",
]
	.map((head) =>
		declaration(`${quickTerminal}/QuickTerminalController.swift`, head).replace(
			"window: NSWindow, ",
			"window: SlidingWindow, ",
		),
	)
	.join("\n")}
}`,
];

test("a Quick Terminal called back while it slides out stays open", () => {
	const output = run(
		"called-back",
		slides(),
		`
let window = SlidingWindow(NSRect(x: 0, y: 730, width: 1800, height: 400))
let controller = Controller(.top, window)
controller.open(on: laptop)
SlidingUtilityPanel.finish()
print("open", window.shown)
controller.close()
controller.open(on: laptop)
SlidingUtilityPanel.finish()
print("called-back", window.shown)
SlidingUtilityPanel.finish()
print("at-rest", window.shown)
controller.close()
SlidingUtilityPanel.finish()
print("closed", window.shown)
`,
	);
	expect(output).toEqual([
		"open true",
		"called-back true",
		"at-rest true",
		"window-hidden",
		"app-hidden",
		"closed false",
	]);
}, 300_000);

test("the Quick Terminal starts its slide on the display it opens on", () => {
	const output = run(
		"slide-start",
		slides(),
		`
for (name, position) in [("bottom", QuickTerminalPosition.bottom), ("left", .left)] {
    // Its size is the one it had on the laptop.
    let window = SlidingWindow(NSRect(x: 0, y: 0, width: 700, height: 300))
    Controller(position, window).open(on: desk)
    say(name, window.frame)
}
`,
	);
	expect(output).toEqual([
		"bottom -1920,-346,1920,400",
		"left -2320,54,400,1050",
	]);
}, 300_000);

test("the Quick Terminal reaches an edge when its display goes away during the slide", () => {
	const output = run(
		"slide-display-gone",
		slides(),
		`
let window = SlidingWindow(NSRect(x: 0, y: 0, width: 700, height: 300))
let controller = Controller(.top, window)
controller.open(on: desk)
turn()
NSScreen.screens = [laptop]
controller.didChangeScreenParametersNotification(Notification(name: .init("change")))
window.setFrame(window.target.frame, display: true)
SlidingUtilityPanel.finish()
say("at-rest", window.frame)
`,
	);
	expect(output).toEqual(["at-rest 0,730,1800,400"]);
}, 300_000);

test("macOS storing the app's state leaves the Quick Terminal in full screen", () => {
	const output = run(
		"stored-state",
		[
			`struct App { let isFrontmost = true }
let NSApp = App()
extension NSScreen { var hasNotch: Bool { true } }
enum FullscreenMode { case nonNative, nonNativePaddedNotch, nonNativeVisibleMenu }
final class Style {
    let window: NSWindow, before: NSRect
    var isFullscreen = true
    init(_ window: NSWindow) {
        (self.window, before) = (window, window.frame)
        window.frame = laptop.frame
    }
    func exit() {
        isFullscreen = false
        window.frame = before
    }
}
final class Cache {
    var stateByDisplay: [UUID: NSRect] = [:]
    func save(frame: NSRect, for screen: NSScreen) { stateByDisplay[screen.displayUUID!] = frame }
}
final class QuickTerminalController {
    let window: NSWindow?, screenStateCache = Cache(), surfaceTree = [1], focusedSurface: (id: UUID, Int)? = nil
    var fullscreenStyle: Style?
    init(_ window: NSWindow) { self.window = window }
    func toggleFullscreen(mode: FullscreenMode) {
        if let fullscreenStyle, fullscreenStyle.isFullscreen { fullscreenStyle.exit() } else { fullscreenStyle = Style(window!) }
    }
${declaration(`${quickTerminal}/QuickTerminalController.swift`, "func saveScreenState(")}
${declaration(`${quickTerminal}/QuickTerminalController.swift`, "private func onToggleFullscreen()").replace("private ", "")}
}
enum SplitPaneLabelPersistence { static func snapshot(for: [Int]) -> [String: String] { [:] } }
enum RemotePanes {
    struct SavedIdentities { init(_ panes: Int) {} }
    static func snapshot(for: [Int]) -> Int? { nil }
}
struct StoredState {
    let frames: [UUID: NSRect]
    init(focusedSurface: String?, surfaceTree: [Int], screenStateEntries: [UUID: NSRect],
         splitPaneLabels: [String: String]?, remotePanes: RemotePanes.SavedIdentities?) { frames = screenStateEntries }
${declaration(`${overlay}/Features/QuickTerminal/QuickTerminalRestorableState.swift`, "init(from controller: QuickTerminalController)")}
}`,
		],
		`
let window = NSWindow(NSRect(x: 200, y: 630, width: 1400, height: 500))
let controller = QuickTerminalController(window)
func store(_ name: String) {
    let state = StoredState(from: controller)
    say(name, state.frames[laptop.displayUUID!]!)
    print(name, "full screen", controller.fullscreenStyle?.isFullscreen ?? false)
}
store("open")
window.frame = NSRect(x: 300, y: 730, width: 1200, height: 400)
controller.onToggleFullscreen()
store("in-full-screen")
say("window", window.frame)
controller.onToggleFullscreen()
store("back")
`,
	);
	expect(output).toEqual([
		"open 200,630,1400,500",
		"open full screen false",
		"in-full-screen 300,730,1200,400",
		"in-full-screen full screen true",
		"window 0,0,1800,1169",
		"back 300,730,1200,400",
		"back full screen false",
	]);
}, 300_000);

test("panes leave a gap at the top of a window without a title bar", () => {
	const view = read(`${overlay}/Features/Terminal/TerminalView.swift`);
	const aligned = view.match(/alignsWithTabBar: (.*),\n/)?.[1];
	const output = run(
		"top-gap",
		[
			`enum Style { case tabs, transparent }
extension NSWindow {
    struct Mask { let titled: Bool; func contains(_ part: Part) -> Bool { titled } }
    enum Part { case titled }
    var styleMask: Mask { Mask(titled: frame.minX == 0) }
}
struct View {
    let yen: (config: (macosTitlebarStyle: Style, Int), Int), borderWindow: NSWindow?, windowIsFullscreen: Bool
${view.match(/^ {4}private var hasTitleBar: Bool \{[\s\S]*?^ {4}\}$/m)?.[0] ?? ""}
    var meetsTheTop: Bool { ${aligned} }
}`,
		],
		`
func say(_ name: String, _ style: Style, _ window: NSWindow?, _ full: Bool = false) {
    print(name, View(yen: ((style, 0), 0), borderWindow: window, windowIsFullscreen: full).meetsTheTop)
}
let titled = NSWindow(NSRect(x: 0, y: 0, width: 800, height: 600)), borderless = NSWindow(NSRect(x: 1, y: 0, width: 800, height: 600))
say("tabs", .tabs, titled)
say("tabs-full-screen", .tabs, titled, true)
say("other-style", .transparent, titled)
say("quick-terminal", .tabs, borderless)
`,
	);
	expect(output).toEqual([
		"tabs true",
		"tabs-full-screen false",
		"other-style false",
		"quick-terminal false",
	]);
}, 300_000);
