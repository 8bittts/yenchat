// The terminal inspector's panels "Terminal" and "Screen" (src/inspector/widgets/terminal.zig and screen.zig).
import Foundation
import GhosttyVt

/// One reading of the terminal's state. Nothing here is kept while no inspector is open.
public struct InspectorSnapshot: Sendable, Equatable {
    /// Counted from zero, both ends included.
    public struct Margins: Sendable, Equatable {
        public var top = 0, bottom = 0, left = 0, right = 0
    }

    public struct Mouse: Sendable, Equatable {
        public var event = "none", format = "x10", shape = ""
        /// Nil while the program has not chosen.
        public var shiftCapture: Bool?
    }

    /// A color that a program can replace.
    public struct Replaceable: Sendable, Equatable {
        public var program: RGB?, configured: RGB?
    }

    public struct Mode: Sendable, Equatable {
        public let label: String, name: String
        public var isOn: Bool
    }

    public enum StyleColor: Sendable, Equatable {
        case none, palette(UInt8), rgb(RGB)
    }

    public struct Style: Sendable, Equatable {
        public var foreground = StyleColor.none, background = StyleColor.none, underlineColor = StyleColor.none
        public var underline: String?
        public var attributes: [String] = []
    }

    /// The place counts from zero in the active area.
    public struct Cursor: Sendable, Equatable {
        public var x = 0, y = 0
        public var style = Style()
        public var link: String?
        public var pendingWrap = false, protected = false
    }

    public struct Keyboard: Sendable, Equatable {
        public var kittyFlags: [String] = []
        public var modifyOtherKeys = false
    }

    public struct Prompt: Sendable, Equatable {
        public var seen = false
        public var click: String?
    }

    /// The library lists placements and not images, so an image without a placement is not counted.
    public struct Images: Sendable, Equatable {
        public var placed = 0, placements = 0
        public var limit: UInt64 = 0
    }

    public var workingDirectory = ""
    public var columns = 0, rows = 0, width = 0, height = 0
    public var margins = Margins()
    public var mouse = Mouse()
    public var foreground = Replaceable(), background = Replaceable(), cursorColor = Replaceable()
    public var palette: [RGB] = []
    public var modes: [Mode] = []
    public var screen = ""
    public var cursor = Cursor()
    public var keyboard = Keyboard()
    public var prompt = Prompt()
    public var images = Images()
}

extension TerminalCore {
    func inspect() throws -> InspectorSnapshot { InspectorSnapshot() }
}
