import CoreGraphics
import GhosttyVt

/// Everything a pane tells the app, in terminal order on the main actor.
public enum HostEvent: Sendable, Equatable {
    case title(String)
    case workingDirectory(String)
    case bell
    case notification(title: String, body: String)
    case progress(state: Int32, percent: Int32)
    /// Nil when the shell reports no exit code.
    case commandFinished(exitCode: UInt8?, nanoseconds: UInt64)
    case colorChanged(HostColorRole, RGBColor)
    /// The W3C cursor name the program selected with OSC 22.
    case mouseShape(String)
    case mouseVisible(Bool)
    case linkHover(String?)
    case openURL(String, HostLinkKind)
    /// Physical pixels.
    case cellSize(width: UInt32, height: UInt32)
    case scrollbar(total: UInt64, offset: UInt64, visible: UInt64)
    case selectionChanged
    case readOnly(Bool)
    case secureInput(Bool)
    case searchStarted(needle: String)
    case searchEnded
    case searchTotal(Int?)
    case searchSelected(Int?)
    case rendererHealthy(Bool)
    /// Points; 0 keeps that side.
    case resizeWindow(width: UInt32, height: UInt32)
    /// Nil ends the sequence.
    case keySequence(HostTrigger?)
    case keyTable(HostKeyTable)
    case launchFailed(String)
    /// A call into the terminal failed; the app only logs it.
    case failed(String)
    case childExited(ProcessExit, milliseconds: UInt64)
}

public enum HostColorRole: Sendable, Equatable {
    case foreground, background, cursor, palette(UInt8)
}

public enum HostLinkKind: Sendable { case osc8, text, html, unknown }

public enum HostKeyTable: Sendable, Equatable {
    case activate(String), deactivate, deactivateAll
}

/// The stroke a key sequence shows while it waits for the next one.
public enum HostTrigger: Sendable, Equatable {
    case physical(keyCode: UInt16, mods: UInt16)
    case unicode(UInt32, mods: UInt16)
    case catchAll(mods: UInt16)
}

public enum HostDirection: Sendable { case up, down, left, right }

/// Work a key binding asks of the app. The app answers whether it did it,
/// because `performable:` decides from that answer if the key reaches the program.
public enum HostAction: Sendable, Equatable {
    public enum Tab: Sendable, Equatable { case previous, next, last, number(UInt) }
    public enum CloseTabs: Sendable { case this, other, right }
    public enum Focus: Sendable, Equatable { case previous, next, toward(HostDirection) }
    public enum Toggle: Sendable { case toggle, show, hide }
    public enum WindowTheme: Sendable { case config, system, light, dark }

    case newWindow, newTab, newSplit(HostDirection)
    case closePane, closeTab(CloseTabs), closeWindow, closeAllWindows
    case selectTab(Tab), moveTab(Int), moveTabToNewWindow
    case focusSplit(Focus), focusWindow(next: Bool)
    case resizeSplit(HostDirection, UInt16), equalizeSplits, toggleSplitZoom
    case toggleFullscreen, toggleMaximize, toggleFloating, toggleVisibility, resetWindowSize
    case toggleCommandPalette, toggleQuickTerminal, toggleBackgroundOpacity, toggleSecureInput
    case promptPaneTitle, promptTabTitle, setPaneTitle(String), setTabTitle(String), copyTitle
    case inspector(Toggle), setWindowTheme(WindowTheme)
    case openConfig, reloadConfig, checkForUpdates, undo, redo, quit
    /// Put these representations of one text on a clipboard together.
    case copy([ClipboardContent], HostClipboard)
    /// Read the clipboard's text and give it to `HostPane.paste`.
    case paste(HostClipboard)
    /// `all:` and `global:` run this configured action in every pane.
    case everyPane(String)
}

/// The system clipboard, or the app's own clipboard of the last selection.
public enum HostClipboard: Sendable { case standard, selection }

/// A key event as the app has it: the macOS key code and the modifier bits that both engines share.
public struct HostKey: Sendable, Equatable {
    public var keyCode: UInt32
    public var action: KeyInput.Action
    public var mods, consumedMods: UInt16
    public var text: String
    public var unshifted: UInt32
    public var composing: Bool

    public init(keyCode: UInt32, action: KeyInput.Action, mods: UInt16 = 0, consumedMods: UInt16 = 0,
                text: String = "", unshifted: UInt32 = 0, composing: Bool = false) {
        self.keyCode = keyCode
        self.action = action
        self.mods = mods
        self.consumedMods = consumedMods
        self.text = text
        self.unshifted = unshifted
        self.composing = composing
    }

    var input: KeyInput {
        KeyInput(key: UInt16(exactly: keyCode).map(KeyMap.key) ?? GHOSTTY_KEY_UNIDENTIFIED, action: action,
                 mods: mods, consumedMods: consumedMods, text: text, unshifted: unshifted, composing: composing)
    }
}

public struct HostBinding: Sendable, Equatable {
    public var consumed, all, global, performable: Bool
}

public enum HostButton: Sendable, Equatable { case left, right, middle, other(UInt32) }

public struct HostSelection: Sendable, Equatable {
    public let text: String
    /// Cell offsets from the top left of the viewport, as the engine counts them for accessibility.
    public let offset, length: Int
    /// View points, measured from the top left.
    public let origin: CGPoint
}

/// Text the pane must not send or share before a person agrees. Without an answer nothing happens.
@MainActor
public final class HostQuestion {
    public enum Kind: Sendable { case unsafePaste, clipboardRead, clipboardWrite }
    public let kind: Kind
    public let text: String
    /// What a program would get or write, for a picture of it.
    public let contents: [ClipboardContent]
    /// The program sent a password, so a yes can hold for its later requests of this kind.
    public let canRemember: Bool
    private var reply: ((_ allow: Bool, _ remember: Bool) -> Void)?

    public init(kind: Kind, text: String, contents: [ClipboardContent] = [], canRemember: Bool = false,
                reply: @escaping (_ allow: Bool, _ remember: Bool) -> Void) {
        self.kind = kind
        self.text = text
        self.contents = contents
        self.canRemember = canRemember
        self.reply = reply
    }

    public func answer(allow: Bool, remember: Bool = false) {
        let reply = reply
        self.reply = nil
        reply?(allow, remember)
    }

    isolated deinit { reply?(false, false) }
}
