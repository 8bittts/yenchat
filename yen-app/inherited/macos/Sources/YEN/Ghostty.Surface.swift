import CoreText
import Foundation

extension YEN {
    @MainActor
    protocol Surface: AnyObject {
        var foregroundPID: Int? { get }
        var ttyName: String? { get }
        var mouseCaptured: Bool { get }
        var needsConfirmQuit: Bool { get }
        var processExited: Bool { get }
        var hasSelection: Bool { get }
        var selectedRange: NSRange? { get }
        /// The place of the selection in the whole text, in UTF-16 units.
        var selectedTextRange: NSRange? { get }
        var selectionOrigin: CGPoint? { get }
        var selectedText: String? { get }
        var textFont: CTFont? { get }
        func wordAtCursor() -> (text: String, origin: CGPoint)?
        func contents(visibleOnly: Bool) -> String
        func inputMethodRect(cellSize: CGSize) -> CGRect
        func resize(width: UInt32, height: UInt32) -> TerminalGridSize
        func setDisplayID(_ id: UInt32)
        func setContentScale(x: Double, y: Double)
        func setFocused(_ focused: Bool)
        func setPreedit(_ text: String?)
        func sendPressure(stage: UInt32, pressure: Double)
        func sendText(_ text: String)
        func pasteText(_ text: String)
        func keyTranslationMods(_ mods: Input.Mods) -> Input.Mods
        /// Answers whether the pane used the key.
        @discardableResult func send(_ key: Input.RawKey) -> Bool
        /// The binding this key would run now, without running it.
        func binding(for key: Input.RawKey) -> Input.BindingFlags?
        @discardableResult func sendMouseButton(_ event: Input.MouseButtonEvent) -> Bool
        func sendMousePos(_ event: Input.MousePosEvent)
        func sendMouseScroll(_ event: Input.MouseScrollEvent)
        func send(_ command: TerminalCommand)
        func perform(action: String) -> Bool
        func setVisible(_ visible: Bool)
        func setDarkMode(_ dark: Bool)
        func apply(_ config: YEN.Config)
        func splitConfiguration() -> YEN.SurfaceConfiguration
    }
}

extension YEN.Surface {
    func sendKeyEvent(_ event: YEN.Input.KeyEvent) { send(YEN.Input.RawKey(event)) }
}

enum TerminalCommand {
    enum Direction { case up, down, left, right }
    case newTab, newWindow, toggleFullscreen, toggleInspector, toggleSplitZoom
    case increaseFontSize(Int), decreaseFontSize(Int), resetFontSize, resetTerminal
    case split(Direction), focus(YEN.SplitFocusDirection), resize(YEN.SplitResizeDirection, UInt16)
    case equalize, requestClose
}

struct TerminalGridSize {
    let columns: UInt16
    let rows: UInt16
}
