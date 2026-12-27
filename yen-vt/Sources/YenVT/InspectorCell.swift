// The terminal inspector's panels "Cell" and "Pages" (src/inspector/widgets/page.zig and pagelist.zig).
import Foundation
import GhosttyVt

/// The coordinate spaces of terminal/point.zig Tag. Each counts from zero at its own top left.
public enum InspectorRegion: String, Sendable, CaseIterable {
    case active, viewport, screen, history
}

public struct InspectorCell: Sendable, Equatable {
    public var content = "", width = "", semantic = ""
    /// Nil for a cell without text.
    public var codepoint: UInt32?
    public var combining: [UInt32] = []
    public var rowFlags: [String] = []
    public var style = InspectorSnapshot.Style()
    /// The color of a cell that has only a background.
    public var background = InspectorSnapshot.StyleColor.none
    public var link: String?
    public var protected = false
}

/// The page list of the active screen.
public struct InspectorPages: Sendable, Equatable {
    public struct Scrollbar: Sendable, Equatable {
        public var total = 0, offset = 0, length = 0
    }

    /// Bytes. `raw` is the size of all pages without compression.
    public struct Memory: Sendable, Equatable {
        public var supportsCompression = false
        public var compressedPages = 0
        public var raw: UInt64 = 0, resident: UInt64 = 0, encoded: UInt64 = 0, images: UInt64 = 0
    }

    public var columns = 0, rows = 0, pages = 0, totalRows = 0
    /// Nil without a limit.
    public var limitBytes: Int?, limitLines: Int?
    public var viewport = ""
    public var scrollbar = Scrollbar()
    /// Rows of each region; a region without rows is absent.
    public var regions: [InspectorRegion: Int] = [:]
    public var memory = Memory()
}

extension TerminalCore {
    func inspectCell(_ region: InspectorRegion, x: Int, y: Int) throws -> InspectorCell? { InspectorCell() }
    func inspectPages() throws -> InspectorPages { InspectorPages() }
}
