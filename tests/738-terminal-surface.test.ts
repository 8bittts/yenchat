import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const program = new SwiftProgram([], () => {
	const source = readFileSync(
		"yen-app/inherited/macos/Sources/YEN/Ghostty.Surface.swift",
		"utf8",
	);
	const controller = readFileSync(
		"yen-app/inherited/macos/Sources/Features/Terminal/BaseTerminalController.swift",
		"utf8",
	);
	const actions = [
		"splitRight",
		"moveSplitDividerDown",
		"increaseFontSize",
		"close",
	].map((name) => {
		const signature = `func ${name}(_ sender: Any)`;
		return `${signature} ${swiftBlock(controller, signature)}`;
	});
	const engine = readFileSync(
		"yen-terminal/overlays/macos/Sources/YEN/EngineSurface.swift",
		"utf8",
	);
	const declaration = (name: string, from = source) =>
		`${name} ${swiftBlock(from, name)}`;
	return `
import CoreText
import Foundation
import os
struct TerminalGridSize {}
enum YEN {
    static let logger = Logger()
    struct Config { let config: Int? }
    struct SurfaceConfiguration { let from: Int }
    enum SplitResizeDirection { case up, down, left, right
        func toNative() -> Self { self }
    }
    enum SplitFocusDirection { case previous, next, up, down, left, right
        func toNative() -> Self { self }
    }
    enum Input {
        struct Mods {}
        struct RawKey {}
        struct BindingFlags {}
        struct MouseButtonEvent {}
        struct MousePosEvent {}
        struct MouseScrollEvent {}
    }
    @MainActor
    ${declaration("protocol Surface")}
    final class EngineSurface {
        let foregroundPID: Int? = nil
        let ttyName: String? = nil
        let mouseCaptured = false
        let needsConfirmQuit = false
        let processExited = false
        let hasSelection = false
        let selectedRange: NSRange? = nil
        let selectedTextRange: NSRange? = nil
        let selectionOrigin: CGPoint? = nil
        let selectedText: String? = nil
        let textFont: CTFont? = nil
        func wordAtCursor() -> (text: String, origin: CGPoint)? { nil }
        func contents(visibleOnly: Bool) -> String { "" }
        func inputMethodRect(cellSize: CGSize) -> CGRect { .zero }
        func resize(width: UInt32, height: UInt32) -> TerminalGridSize { .init() }
        func setDisplayID(_ id: UInt32) {}
        func setContentScale(x: Double, y: Double) {}
        func setFocused(_ focused: Bool) {}
        func setPreedit(_ text: String?) {}
        func sendPressure(stage: UInt32, pressure: Double) {}
        func sendText(_ text: String) {}
        func pasteText(_ text: String) {}
        func keyTranslationMods(_ mods: Input.Mods) -> Input.Mods { mods }
        func send(_ key: Input.RawKey) -> Bool { false }
        func binding(for key: Input.RawKey) -> Input.BindingFlags? { nil }
        func sendMouseButton(_ event: Input.MouseButtonEvent) -> Bool { false }
        func sendMousePos(_ event: Input.MousePosEvent) {}
        func sendMouseScroll(_ event: Input.MouseScrollEvent) {}
        let surface: Int
        init(_ id: Int = 47) { surface = id }
        func perform(action: String) -> Bool { print(surface, action); return true }
    }
}
let YEN_SPLIT_DIRECTION_LEFT = "left", YEN_SPLIT_DIRECTION_RIGHT = "right"
let YEN_SPLIT_DIRECTION_UP = "up", YEN_SPLIT_DIRECTION_DOWN = "down"
let YEN_COLOR_SCHEME_DARK = "dark", YEN_COLOR_SCHEME_LIGHT = "light", YEN_SURFACE_CONTEXT_SPLIT = 1
func yen_surface_set_occlusion(_ s: Int, _ visible: Bool) { print(s, "visible", visible) }
func yen_surface_set_color_scheme(_ s: Int, _ scheme: String) { print(s, scheme) }
func yen_surface_update_config(_ s: Int, _ config: Int) { print(s, "config", config) }
func yen_surface_inherited_config(_ s: Int, _ context: Int) -> Int { s + context }
func yen_surface_split(_ s: Int, _ direction: String) { print(s, "split", direction) }
func yen_surface_split_focus(_ s: Int, _ direction: YEN.SplitFocusDirection) { print(s, "focus", direction) }
func yen_surface_split_resize(_ s: Int, _ direction: YEN.SplitResizeDirection, _ amount: UInt16) { print(s, "resize", direction, amount) }
func yen_surface_split_equalize(_ s: Int) { print(s, "equalize") }
func yen_surface_request_close(_ s: Int) { print(s, "close") }
${declaration("enum TerminalCommand")}
${declaration("extension YEN.EngineSurface: YEN.Surface", engine)}
@MainActor func exercise(_ pane: any YEN.Surface) {
    for command: TerminalCommand in [
        .newTab, .newWindow, .toggleFullscreen, .toggleInspector, .toggleSplitZoom,
        .increaseFontSize(3), .decreaseFontSize(2), .resetFontSize, .resetTerminal,
        .split(.left), .split(.right), .split(.up), .split(.down),
        .focus(.previous), .focus(.next), .resize(.right, 65535), .equalize, .requestClose
    ] { pane.send(command) }
    pane.setVisible(false)
    pane.setDarkMode(true)
    pane.setDarkMode(false)
    pane.apply(YEN.Config(config: 23))
    print(pane.splitConfiguration().from)
    _ = pane.perform(action: "text:台")

}
@MainActor struct Controller {
    struct Pane { let surfaceModel: (any YEN.Surface)? }
    var focusedSurface: Pane?
    ${actions.join("\n")}
    func act() {
        splitRight(0)
        moveSplitDividerDown(0)
        increaseFontSize(0)
        close(0)
    }
}
MainActor.assumeIsolated {
    if CommandLine.arguments.count == 1 {
        exercise(YEN.EngineSurface())
    } else {
        var controller = Controller()
        controller.act()
        controller.focusedSurface = .init(surfaceModel: YEN.EngineSurface(99))
        controller.act()
        controller.focusedSurface = .init(surfaceModel: nil)
        controller.act()
        controller.focusedSurface = .init(surfaceModel: YEN.EngineSurface(12))
        controller.act()
    }
}
`;
});

test("terminal commands preserve the target pane, bindings, directions and size", () => {
	expect(program.run([]).trim()).toBe(`47 new_tab
47 new_window
47 toggle_fullscreen
47 inspector:toggle
47 toggle_split_zoom
47 increase_font_size:3
47 decrease_font_size:2
47 reset_font_size
47 reset
47 split left
47 split right
47 split up
47 split down
47 focus previous
47 focus next
47 resize right 65535
47 equalize
47 close
47 visible false
47 dark
47 light
47 config 23
48
47 text:台`);
});

test("actions follow focus and ignore absent or closed panes", () => {
	expect(program.run(["focus"]).trim()).toBe(`99 split right
99 resize down 10
99 increase_font_size:1
99 close
12 split right
12 resize down 10
12 increase_font_size:1
12 close`);
});
