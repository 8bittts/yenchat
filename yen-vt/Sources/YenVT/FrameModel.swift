// What one frame shows, copied out of the render state so the drawing reads a
// value with no lock held. Rows keep the render state's row identity, so a
// row that is neither new nor dirty is reused from the previous frame
// (guide-rendering: Row identity).

import Dispatch
import Metal
import Synchronization

public struct RGB: Sendable, Equatable, Hashable {
    public let r: UInt8
    public let g: UInt8
    public let b: UInt8

    public init(_ r: UInt8, _ g: UInt8, _ b: UInt8) {
        self.r = r
        self.g = g
        self.b = b
    }
}

/// GhosttyStyleFlags in style.h.
enum StyleBit {
    static let bold: UInt16 = 0x1
    static let italic: UInt16 = 0x2
    static let faint: UInt16 = 0x4
    static let blink: UInt16 = 0x8
    static let inverse: UInt16 = 0x10
    static let invisible: UInt16 = 0x20
    static let strikethrough: UInt16 = 0x40
    static let overline: UInt16 = 0x80
    static func underline(_ flags: UInt16) -> UInt16 { (flags >> 8) & 0x7 }
}

/// One color as the library takes it.
public struct RGBColor: Sendable, Equatable, Hashable {
    public var red: UInt8
    public var green: UInt8
    public var blue: UInt8

    public init(red: UInt8, green: UInt8, blue: UInt8) {
        self.red = red
        self.green = green
        self.blue = blue
    }
}

public enum TerminalColorValue: Equatable, Sendable {
    case rgb(RGBColor)
    case cellForeground, cellBackground
}

public struct SelectionColors: Sendable, Equatable {
    public var foreground: TerminalColorValue?
    public var background: TerminalColorValue?

    public init(foreground: TerminalColorValue? = nil,
                background: TerminalColorValue? = nil) {
        self.foreground = foreground
        self.background = background
    }
}

public struct CursorColors: Sendable, Equatable {
    public var fill: TerminalColorValue?
    public var text: TerminalColorValue?

    public init(fill: TerminalColorValue? = nil, text: TerminalColorValue? = nil) {
        self.fill = fill
        self.text = text
    }
}

/// What a style of the terminal gives its cells.
struct CellStyle {
    let foreground, background, underlineColor: RGB?
    let flags: UInt16
}

/// The characters of a cell, read once for a row.
struct CellText: Sendable, Equatable {
    /// The first character, or 0 in a blank cell.
    let scalar: UInt32
    /// Whether more characters follow the first.
    let isCluster: Bool
    /// Whether the cell shows no character. A space with a mark is not blank.
    var isBlank: Bool { scalar == 0 || scalar == 0x20 && !isCluster }

    init(scalar: UInt32) { (self.scalar, isCluster) = (scalar, false) }

    init(_ text: String) {
        if text.utf8.count == 1 {
            (scalar, isCluster) = (UInt32(text.utf8[text.startIndex]), false)
        } else {
            var scalars = text.unicodeScalars.makeIterator()
            scalar = scalars.next()?.value ?? 0
            isCluster = scalars.next() != nil
        }
    }
}

public struct CellModel: Sendable, Equatable {
    public var text: String {
        get {
            if content.isCluster { return cluster }
            guard content.scalar >= 128 else { return content.scalar == 0 ? "" : Self.ascii[Int(content.scalar)] }
            return Unicode.Scalar(content.scalar).map(String.init) ?? "\u{FFFD}"
        }
        set {
            content = CellText(newValue)
            cluster = content.isCluster ? newValue : ""
        }
    }
    private(set) var content: CellText
    /// The text of a cell with more than one character, or an empty one.
    private var cluster = ""
    public var foreground: RGB?
    public var background: RGB?
    /// GhosttyStyleFlags bits: bold, italic, faint, blink, inverse,
    /// invisible, strikethrough, overline, then the underline kind.
    public var flags: UInt16
    /// GhosttyCellWide: 0 narrow, 1 wide, 2 spacer tail, 3 spacer head.
    public var wide: UInt8
    /// The SGR 58 underline color, or nil for the text color.
    public var underlineColor: RGB?

    init(text: String, foreground: RGB?, background: RGB?, flags: UInt16, wide: UInt8, underlineColor: RGB? = nil) {
        content = CellText(text)
        cluster = content.isCluster ? text : ""
        self.foreground = foreground
        self.background = background
        self.flags = flags
        self.wide = wide
        self.underlineColor = underlineColor
    }

    /// Canonically equivalent strings are equal, but can be shaped differently.
    func looksLike(_ other: CellModel) -> Bool {
        content == other.content && wide == other.wide && background == other.background && hasInk(of: other)
            && (!content.isCluster || cluster.utf8.elementsEqual(other.cluster.utf8))
    }

    /// A cell with one character, or none for 0.
    init(_ style: CellStyle, scalar: UInt32, wide: UInt8) {
        content = CellText(scalar: scalar)
        foreground = style.foreground
        background = style.background
        flags = style.flags
        self.wide = wide
        underlineColor = style.underlineColor
    }

    private static let ascii = (UInt32(0)..<128).map { String(Unicode.Scalar($0)!) }

    /// Whether text of both cells can share a run. The background is painted under the glyph, so it does not count.
    func hasInk(of other: CellModel) -> Bool {
        flags == other.flags && foreground == other.foreground && underlineColor == other.underlineColor
    }

    func leadingColumn(_ column: Int) -> Int {
        wide == 2 ? max(0, column - 1) : column
    }

    /// The cell's own ink and paper. `cell-foreground` and `cell-background` name these.
    func pair(in frame: FrameModel) -> (ink: RGB, paper: RGB) {
        let fg = foreground ?? frame.foreground, bg = background ?? frame.background
        return flags & StyleBit.inverse == 0 ? (fg, bg) : (bg, fg)
    }

    func colors(in frame: FrameModel, mark: CellMark? = nil) -> (foreground: RGB, background: RGB) {
        let (ink, paper) = pair(in: frame)
        guard let mark else {
            // Ghostty fills a full block's cell with its color, so SGR 2 does not mix the background in.
            let filled = background != nil && flags & StyleBit.inverse == 0 && content.scalar == 0x2588
            return (ink, filled ? ink : paper)
        }
        let colors = switch mark {
        case .selection: frame.selectionColors
        case .match: frame.paint.search.match
        case .selectedMatch: frame.paint.search.selected
        }
        return (colors.foreground?.resolve(ink: ink, paper: paper) ?? frame.background,
                colors.background?.resolve(ink: ink, paper: paper) ?? frame.foreground)
    }
}

extension TerminalColorValue {
    func resolve(ink: RGB, paper: RGB) -> RGB {
        switch self {
        case .rgb(let color): RGB(color.red, color.green, color.blue)
        case .cellForeground: ink
        case .cellBackground: paper
        }
    }
}

enum CellMark { case selection, match, selectedMatch }

/// The part of a search match on one row, as inclusive columns.
struct SearchHighlight: Sendable, Equatable {
    let columns: ClosedRange<Int>
    let selected: Bool
}

/// `search-foreground`, `search-background` and their `search-selected` forms, with the engine's defaults.
struct SearchColors: Sendable, Equatable {
    var match = SelectionColors(foreground: .rgb(.init(red: 0, green: 0, blue: 0)),
                                background: .rgb(.init(red: 0xFF, green: 0xE0, blue: 0x82)))
    var selected = SelectionColors(foreground: .rgb(.init(red: 0, green: 0, blue: 0)),
                                   background: .rgb(.init(red: 0xF2, green: 0xA5, blue: 0x7E)))
}

public struct RowModel: Sendable, Equatable {
    /// GhosttyRenderStateRowId, stable while the row moves.
    public let id: UInt128
    /// Changes each time the row is rebuilt from the render state, so a
    /// cache keyed on id and revision follows the row's dirty flag.
    public let revision: UInt64
    public var cells: [CellModel]
    /// Inclusive selected columns of this row, if any.
    public var selection: ClosedRange<Int>?
    var highlights: [SearchHighlight] = []
    /// Whether shell integration marked the row as a prompt.
    var prompt = false

    /// The selection wins over a match, and the selected match over the others (renderer/generic.zig rebuildRow).
    func mark(_ column: Int) -> CellMark? {
        if selection?.contains(column) == true { return .selection }
        let hits = highlights.filter { $0.columns.contains(column) }
        return hits.isEmpty ? nil : hits.contains(where: \.selected) ? .selectedMatch : .match
    }

    /// The row's text with trailing blanks trimmed.
    public var text: String {
        var s = ""
        for cell in cells where cell.wide != 2 { s += cell.text.isEmpty ? " " : cell.text }
        while s.hasSuffix(" ") { s.removeLast() }
        return s
    }
}

/// Finds the rows of one frame in another. Rows mostly keep their order, so the search starts after the last row found.
struct RowFinder {
    private let rows: [RowModel]
    private var next = 0

    init(_ rows: [RowModel]) { self.rows = rows }

    mutating func index(of id: UInt128) -> Int? {
        guard let index = rows[next...].firstIndex(where: { $0.id == id }) ?? rows[..<next].firstIndex(where: { $0.id == id })
        else { return nil }
        next = index + 1
        return index
    }
}

public struct CursorModel: Sendable, Equatable {
    public let x: Int
    public let y: Int
    public let visible: Bool
    /// GhosttyCursorStyle raw value.
    public let style: UInt32
    /// Whether the terminal modes ask the cursor to blink.
    public let blinking: Bool
}

/// Straight RGBA pixels of one image generation, top-left origin. The first drawing on a GPU moves them
/// into a texture, which every frame and presenter then shares.
public final class ImagePixels: Sendable {
    private enum Store: @unchecked Sendable {
        case pages(PixelPages)
        case texture(any MTLTexture)
    }

    public let width: Int
    public let height: Int
    private let store: Mutex<Store>

    init(width: Int, height: Int, rgba: PixelPages) {
        self.width = width
        self.height = height
        store = Mutex(.pages(rgba))
    }

    public var rgba: [UInt8] {
        store.withLock { store in
            switch store {
            case .pages(let pages): return Array(pages.bytes)
            case .texture(let texture):
                var bytes = [UInt8](repeating: 0, count: 4 * width * height)
                read(texture, into: &bytes)
                return bytes
            }
        }
    }

    /// What the process holds next to the library's image and the texture.
    var heldBytes: Int {
        store.withLock { if case .pages(let pages) = $0 { pages.bytes.count } else { 0 } }
    }

    // The texture decodes sRGB, so a stretched image mixes light (renderer/Metal.zig imageTextureOptions).
    func texture(on device: any MTLDevice) -> (any MTLTexture)? {
        store.withLock { store in
            if case .texture(let texture) = store, texture.device === device { return texture }
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm_srgb, width: width,
                                                                     height: height, mipmapped: false)
            descriptor.storageMode = .shared
            descriptor.usage = .shaderRead
            guard let texture = device.makeTexture(descriptor: descriptor), let pixels = pages(of: store) else { return nil }
            withExtendedLifetime(pixels) {
                texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0,
                                withBytes: pixels.bytes.baseAddress!, bytesPerRow: 4 * width)
            }
            store = .texture(texture)
            return texture
        }
    }

    private func pages(of store: Store) -> PixelPages? {
        switch store {
        case .pages(let pages): pages
        case .texture(let texture): PixelPages(count: 4 * width * height) { read(texture, into: $0.baseAddress!) }
        }
    }

    private func read(_ texture: any MTLTexture, into bytes: UnsafeMutableRawPointer) {
        texture.getBytes(bytes, bytesPerRow: 4 * width, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
    }
}

public struct ImagePlacementModel: Sendable, Equatable {
    public let imageID: UInt32
    public let generation: UInt64
    public let column: Int32
    public let row: Int32
    public let pixelWidth: UInt32
    public let pixelHeight: UInt32
    public let sourceX: UInt32
    public let sourceY: UInt32
    public let sourceWidth: UInt32
    public let sourceHeight: UInt32
    public let z: Int32
    /// GhosttyImageLayer: 0 below the cell colors, 1 below the text, 2 above it.
    var layer: UInt32 = 2
    /// Pixels from the corner of the first cell.
    var offsetX: UInt32 = 0
    var offsetY: UInt32 = 0
}

struct Margins: Sendable, Equatable {
    var left = 0, top = 0, right = 0, bottom = 0
}

public struct FrameModel: Sendable {
    public let cols: Int
    public let rows: Int
    public let cellWidth: Int
    public let cellHeight: Int
    public let background: RGB
    public let foreground: RGB
    public let cursorColor: RGB?
    var paint = PaintSettings()
    /// Pixels between the grid and the edges of the pane.
    var margins = Margins()
    public var selectionColors = SelectionColors()
    public var cursorColors = CursorColors()
    /// The 256 colors, for custom shaders.
    var palette: [RGB] = []
    public var lines: [RowModel]
    public let cursor: CursorModel?
    /// Shaders still see the terminal's cursor mode and style when it has no viewport position.
    var offscreenCursor: (visible: Bool, style: UInt32)?
    public let images: [ImagePlacementModel]
    var imagePixels: [UInt64: ImagePixels] = [:]
    /// "clean", "partial" or "full", as the render state reported it.
    public let dirty: String
    /// Rows rebuilt from the render state, and rows reused from the cache.
    public let rowsRebuilt: Int
    public let rowsReused: Int
    /// Whether the frame came from a render hold.
    public let held: Bool
    public internal(set) var geometryRevision: UInt64 = 0
    /// Whether the pane has focus; an unfocused cursor is a hollow block.
    public var focused: Bool = true
    /// The blink phase; a blinking cursor is hidden while it is off.
    public var cursorBlinkOn: Bool = true
    /// When this frame stops being right without any new output.
    var changes: DispatchTime?
    /// Marked text of an input method, drawn at the cursor.
    public var preedit: String? = nil

    public var text: [String] { lines.map(\.text) }
}

extension FrameModel {
    /// The size of a frame's picture, with its margins.
    func pixels(_ scale: Int) -> (width: Int, height: Int) {
        (margins.left + cols * cellWidth * scale + margins.right, margins.top + rows * cellHeight * scale + margins.bottom)
    }

    var cursorBlinks: Bool { focused && cursor?.visible == true && cursor?.blinking == true }

    /// Compare with the backing texture, since a skipped capture can consume a dirty flag.
    /// Pass nil when replacing the texture, changing scale or loading a new font.
    /// Ink can extend past the cell in either frame, even when the new glyph is blank.
    func rowsToDraw(after previous: FrameModel?, redrawAll: Bool = false,
                    inkRows: (FrameModel, Int) -> ClosedRange<Int>) -> [Int] {
        guard !redrawAll, let previous, dirty != "full",
              cols == previous.cols, rows == previous.rows,
              cellWidth == previous.cellWidth, cellHeight == previous.cellHeight,
              paint == previous.paint, margins == previous.margins, foreground == previous.foreground, background == previous.background,
              images == previous.images, lines.count == previous.lines.count
        else { return Array(lines.indices) }

        let overlayChanged = cursor != previous.cursor || cursorColor != previous.cursorColor
            || cursorColors != previous.cursorColors
            || focused != previous.focused || preedit != previous.preedit
            || (cursorBlinks && cursorBlinkOn != previous.cursorBlinkOn)
        let changed = lines.indices.filter { y in
            if overlayChanged && (cursor?.y == y || previous.cursor?.y == y) { return true }
            let current = lines[y]
            let old = previous.lines[y]
            if current.selection != nil && selectionColors != previous.selectionColors { return true }
            return current.revision != old.revision || current.id != old.id || current.selection != old.selection
                || current.highlights != old.highlights
        }
        if changed.isEmpty || changed.count == lines.count { return changed }
        var damage = Array(repeating: false, count: lines.count)
        for y in changed {
            let before = inkRows(previous, y)
            let after = inkRows(self, y)
            let top = max(0, min(y, before.lowerBound, after.lowerBound))
            let bottom = min(lines.count - 1, max(y, before.upperBound, after.upperBound))
            for row in top...bottom { damage[row] = true }
        }
        return lines.indices.filter { damage[$0] }
    }
}
