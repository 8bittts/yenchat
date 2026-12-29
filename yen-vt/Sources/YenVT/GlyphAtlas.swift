import CoreGraphics
import CoreText
import Foundation
import Metal

struct GlyphTile: Equatable {
    let x, y, width, height: Int
    /// Physical pixels relative to the top left of the terminal cell.
    let dx, dy: Int
    let intrinsicColor: Bool
    var depth: Int { intrinsicColor ? 4 : 1 }

}

extension GlyphTile {
    init(_ quad: GlyphQuad) {
        self.init(x: Int(quad.origin.x), y: Int(quad.origin.y), width: Int(quad.rect.z), height: Int(quad.rect.w),
                  dx: Int(quad.rect.x), dy: Int(quad.rect.y), intrinsicColor: quad.isIntrinsic)
    }
}

/// One glyph of a cell, as its run placed it.
struct PlacedGlyph: Equatable {
    let face: FaceList.Index
    /// A glyph of the face, or the character itself for a sprite.
    let glyph: UInt32
    /// How a glyph that is not text fits the cells that it may cover.
    let constraint: GlyphConstraint
    let cells: Int
    var x = 0, y = 0
}

/// The runs of a row, in the order of their cells.
struct RowGlyphs {
    typealias Run = (start: Int, face: FaceList.Index, shaped: ShapedRun)

    let cells: [CellModel]
    fileprivate(set) var runs = [Run]()
    /// The cells that shaping decides, or nil for all. One without a glyph went to a ligature.
    fileprivate(set) var decided: Set<Int>?

    func column(_ index: Int, of run: Run) -> Int { run.start + Int(run.shaped.glyphs[index].cell) }

    fileprivate func placed(_ index: Int, of run: Run) -> PlacedGlyph {
        let glyph = run.shaped.glyphs[index], column = column(index, of: run)
        return PlacedGlyph(face: run.face, glyph: glyph.glyph, constraint: .of(cells[column].content.scalar),
                           cells: CellSymbols.width(column, in: cells), x: Int(glyph.x), y: Int(glyph.y))
    }

    /// Nil for a cell that shaping does not decide.
    subscript(column: Int) -> [PlacedGlyph]? {
        guard decided?.contains(column) ?? true else { return nil }
        return runs.flatMap { run in
            run.shaped.glyphs.indices.filter { self.column($0, of: run) == column }.map { placed($0, of: run) }
        }
    }
}

struct GlyphUpload {
    let tile: GlyphTile
    let pixels: [UInt8]
    var alignedSize: Int { (pixels.count + 3) & ~3 }
}

/// One font and scale per page. Only the render thread owns the page and its textures.
final class GlyphPage {
    struct Full: Error {}
    typealias Glyphs = [GlyphTile]
    private enum Key: Hashable {
        // Swift String equality folds canonically equivalent scalar sequences.
        case text([UInt8], traits: UInt16)
        case glyph(UInt32, FaceList.Index, GlyphConstraint, cells: Int)

        /// A glyph has few constraints, so its number and face find it. The comparison reads the rest.
        func hash(into hasher: inout Hasher) {
            switch self {
            case .text(let text, let traits):
                hasher.combine(text)
                hasher.combine(traits)
            case .glyph(let glyph, let face, _, _):
                hasher.combine(glyph)
                hasher.combine(face)
            }
        }
    }

    private struct Shelf {
        var side: Int
        var x = 0
        var y = 0
        var height = 0

        mutating func place(_ rect: CGRect, colored: Bool, limit: Int) throws -> GlyphTile {
            let w = Int(rect.width), h = Int(rect.height)
            while true {
                let wrap = x + w > side
                let left = wrap ? 0 : x
                let top = wrap ? y + height : y
                if w <= side && top + h <= side {
                    x = left + w
                    y = top
                    height = wrap ? h : max(height, h)
                    return GlyphTile(x: left, y: top, width: w, height: h, dx: Int(rect.minX),
                                     dy: Int(rect.minY), intrinsicColor: colored)
                }
                guard side < limit else { throw Full() }
                side = min(limit, side * 2)
            }
        }
    }

    private var masks: Shelf
    private var colors: Shelf
    private let limit: Int
    var maskSide: Int { masks.side }
    var colorSide: Int { colors.side }
    let raster: GlyphRaster
    let scale: Int
    var physical: PhysicalFont? {
        if case .physical(let face) = raster { return face }
        return nil
    }
    var regularFont: CTFont { list?.face(0, 0).font ?? faces[0].font }
    /// The four styles of a points page. A physical page asks its list.
    private let faces: [TextFace]
    private let list: FaceList?
    private let breaksAtCursor: Bool
    let shaped: ShapedRuns
    private let baseline: CGFloat
    private var tiles = [GlyphQuad]()
    /// Where `tiles` holds each glyph and text.
    private var places: [Key: Int] = [:]
    /// The same for each glyph that a plain run showed, by face and number. A number below 0 is not known yet.
    private var plain = [FaceList.Index: [Int32]]()
    var tileCount: Int { tiles.count }
    private(set) var pending: [GlyphUpload] = []

    convenience init(font: FontSpec, scale: Int, side: Int = 1024, maximum: Int? = nil) throws {
        try self.init(raster: .points(font, scale: scale), side: side, maximum: maximum)
    }

    init(raster: GlyphRaster, side: Int = 1024, maximum: Int? = nil) throws {
        let limit = maximum ?? side
        guard side <= limit, limit <= 4096, (1...4).contains(raster.scale), (1...4096).contains(side) else {
            throw VTError.host("Invalid glyph page dimensions")
        }
        self.limit = limit
        masks = Shelf(side: side)
        colors = Shelf(side: min(256, side))
        self.raster = raster
        scale = raster.scale
        shaped = ShapedRuns()
        switch raster {
        case .points(let font, _):
            guard font.size.isFinite, font.size > 0, font.size <= 512 else {
                throw VTError.host("Invalid glyph page dimensions")
            }
            faces = (0..<4).map { TextFace(font: font.font(bold: $0 & 1 != 0, italic: $0 & 2 != 0)) }
            list = nil
            breaksAtCursor = false
            baseline = CGFloat(font.cellSize().height) - CTFontGetDescent(faces[0].font)
        case .physical(let face):
            faces = []
            list = try FaceList(face)
            breaksAtCursor = face.styles.breaksAtCursor
            baseline = CGFloat(face.topBaseline)
        }
    }

    private init(replacing other: GlyphPage) {
        limit = other.limit
        masks = Shelf(side: other.maskSide)
        colors = Shelf(side: other.colorSide)
        raster = other.raster
        scale = other.scale
        faces = other.faces
        list = other.list
        breaksAtCursor = other.breaksAtCursor
        shaped = ShapedRuns(other.shaped)
        baseline = other.baseline
    }

    func layout(_ frame: FrameModel, previous: GlyphLayout?) throws -> GlyphLayout {
        let hadTiles = !tiles.isEmpty
        do {
            return try GlyphLayout(frame, page: self, previous: previous)
        } catch is Full where hadTiles {
            return try GlyphLayout(frame, page: GlyphPage(replacing: self), previous: nil)
        }
    }

    func substitutions(_ row: RowModel, cursor: Int?) -> RowGlyphs {
        guard let list else {
            var result = RowGlyphs(cells: row.cells)
            let changed = GlyphRun.substitutions(row, cursor: cursor) { text, flags in
                GlyphRun.shape(text, font: faces[Int(flags & 3)].font)
            }
            for (column, glyph) in changed.sorted(by: { $0.key < $1.key }) {
                let shaped = ShapedRun([ShapedGlyph(cell: 0, glyph: UInt32(glyph), x: 0, y: 0)])
                result.runs.append((column, .face(style: Int(row.cells[column].flags & 3), position: 0), shaped))
            }
            result.decided = Set(changed.keys)
            return result
        }
        let splitter = RunSplitter(row: row, cursor: breaksAtCursor ? cursor : nil, faces: list)
        var result = RowGlyphs(cells: row.cells)
        splitter.forEach { start, run in
            result.runs.append((start, run.face, shaped.shaped(run, shape: list.shape)))
        }
        return result
    }

    func tile(_ text: String, flags: UInt16, substitution: [PlacedGlyph]? = nil, wide: Bool = false) throws -> GlyphTile {
        let tiles = try glyphs(text, flags: flags, substitution: substitution, wide: wide)
        guard tiles.count == 1 else { throw VTError.host("Expected one glyph tile") }
        return tiles[0]
    }

    func glyphs(_ text: String, flags: UInt16, substitution: [PlacedGlyph]? = nil, wide: Bool = false) throws -> Glyphs {
        guard !text.isEmpty, text.utf8.count <= 4096 else { throw VTError.host("Invalid glyph text") }
        if let substitution { return try substitution.map(tile) }
        guard physical != nil else { return [try line(text, traits: flags & 3)] }
        func cell(_ text: String, _ wide: UInt8) -> CellModel {
            CellModel(text: text, foreground: nil, background: nil, flags: flags & 3, wide: wide)
        }
        let cells = wide ? [cell(text, 1), cell("", 2)] : [cell(text, 0)]
        let alone = substitutions(RowModel(id: 0, revision: 0, cells: cells, selection: nil), cursor: nil)
        return try (alone[0] ?? []).map(tile)
    }

    private func tile(_ placed: PlacedGlyph) throws -> GlyphTile {
        GlyphTile(tiles[try place(placed)].moved(right: Int32(placed.x), up: Int32(placed.y)))
    }

    /// The index of the tile of a glyph, which is drawn when it is new.
    private func place(_ placed: PlacedGlyph) throws -> Int {
        let key = Key.glyph(placed.glyph, placed.face, placed.constraint, cells: placed.cells)
        if let hit = places[key] { return hit }
        _ = try draw(placed, key)
        return tiles.count - 1
    }

    /// No glyph of a plain run has a constraint, so its face and number find its tile.
    private func text(of run: RowGlyphs.Run, in row: RowGlyphs, height: Int32) throws -> ShapedRun.Text {
        var text = ShapedRun.Text(), known = plain.removeValue(forKey: run.face) ?? []
        defer { plain[run.face] = known }
        let glyphs = run.shaped.glyphs
        if let most = glyphs.lazy.map(\.glyph).max(), Int(most) >= known.count {
            known += repeatElement(-1, count: Int(most) + 1 - known.count)
        }
        text.places = try .init(unsafeUninitializedCapacity: glyphs.count) { places, count in
            for (index, glyph) in glyphs.enumerated() {
                var found: Int32 = -1
                if !row.cells[run.start + Int(glyph.cell)].content.isBlank {
                    found = known[Int(glyph.glyph)]
                    if found < 0 {
                        found = Int32(try place(row.placed(index, of: run)))
                        known[Int(glyph.glyph)] = found
                    }
                    text.ink = tiles[Int(found)].moved(right: glyph.x, up: glyph.y).ink(height, with: text.ink)
                }
                places.initializeElement(at: index, to: found)
                count = index + 1
            }
        }
        return text
    }

    func glyphs(of row: RowGlyphs) -> TileReader { TileReader(row: row, page: self) }

    /// Reads the tiles of a row by column. The columns must go up.
    struct TileReader {
        fileprivate let row: RowGlyphs, page: GlyphPage
        /// Copies, because each look into a class costs a check.
        private var known = [ShapedRun.Tile](), glyphs = [ShapedGlyph]()
        private var run = -1, start = 0, index = 0

        var count: Int { row.runs.reduce(0) { $0 + $1.shaped.glyphs.count } }

        /// Goes to the run that holds the column.
        private mutating func enter(_ column: Int) {
            while run + 1 < row.runs.count, row.runs[run + 1].start <= column {
                (run, index) = (run + 1, 0)
                start = row.runs[run].start
                glyphs = row.runs[run].shaped.glyphs
                known = row.runs[run].shaped.tiles
            }
        }

        /// The cells of the plain run that starts at the column, or 0.
        mutating func plainCells(from column: Int) -> Int {
            enter(column)
            return run >= 0 && start == column ? row.runs[run].shaped.plainCells : 0
        }

        /// Adds the plain run that `plainCells` found to `list`, in one ink, and returns the rows that it reaches.
        func readPlain(width: Int, height: Int32, into list: inout [(column: Int, quad: GlyphQuad)],
                       paint: (inout GlyphQuad) -> Void) throws -> ClosedRange<Int> {
            let shaped = row.runs[run].shaped
            let text = try shaped.text ?? page.text(of: row.runs[run], in: row, height: height)
            shaped.text = text
            page.tiles.withUnsafeBufferPointer { tiles in
                shaped.glyphs.withUnsafeBufferPointer { glyphs in
                    list.append(addingCapacity: glyphs.count) { rest in
                        for index in 0..<glyphs.count {
                            let glyph = glyphs[index], place = text.places[index]
                            if place < 0 { continue }
                            let column = start + Int(glyph.cell)
                            var quad = tiles[Int(place)].moved(right: glyph.x + Int32(column * width), up: glyph.y)
                            paint(&quad)
                            rest.append((column, quad))
                        }
                    }
                }
            }
            return text.ink
        }

        /// Calls `body` with each tile of the column, in its cell and without a color.
        mutating func read(_ column: Int, _ body: (GlyphQuad) -> Void) throws {
            enter(column)
            while index < glyphs.count {
                let cell = start + Int(glyphs[index].cell)
                if cell > column { return }
                index += 1
                if cell == column { body(try tile(index - 1, column)) }
            }
        }

        /// The run remembers a tile until its cell holds another character or covers other cells.
        private func tile(_ index: Int, _ column: Int) throws -> GlyphQuad {
            let scalar = row.cells[column].content.scalar, cells = Int32(CellSymbols.width(column, in: row.cells))
            let glyph = glyphs[index]
            if index < known.count, known[index].place >= 0, known[index].scalar == scalar, known[index].cells == cells {
                return page.tiles[Int(known[index].place)].moved(right: glyph.x, up: glyph.y)
            }
            let place = try page.place(row.placed(index, of: row.runs[run])), shaped = row.runs[run].shaped
            if shaped.tiles.isEmpty {
                shaped.tiles = Array(repeating: .init(scalar: 0, cells: 0, place: -1), count: glyphs.count)
            }
            shaped.tiles[index] = .init(scalar: scalar, cells: cells, place: Int32(place))
            return page.tiles[place].moved(right: glyph.x, up: glyph.y)
        }
    }

    private func draw(_ placed: PlacedGlyph, _ key: Key) throws -> GlyphTile {
        guard case .face(let style, let position) = placed.face else { return try sprite(placed.glyph, key) }
        let glyph = CGGlyph(placed.glyph)
        guard let physical, let list else {
            let face = faces[style]
            return try store(key, ink: face.bounds(glyph)) { face.draw([glyph], at: [.zero], in: $0) }
        }
        let face = list.face(style, position)
        let colored = list.hasColor(glyph, style: style, position: position)
        let bitmap = colored && list.isBitmap(style: style, position: position)
        // A stroke does not change a bitmap.
        let ink = bitmap ? TextFace(font: face.font).bounds(glyph) : face.bounds(glyph)
        guard ink.width.isFinite, ink.height.isFinite, ink.width >= 0.25, ink.height >= 0.25 else {
            return try store(key, bitmap: CGRect(x: 0, y: 0, width: 1, height: 1), colored: false) { _ in }
        }
        let constraint = colored ? GlyphConstraint.emoji : placed.constraint
        var box = constraint.apply(ink.offsetBy(dx: 0, dy: CGFloat(physical.baseline)), grid: physical, cells: placed.cells)
        let inset = physical.inset
        // A stretched glyph already knows the cell.
        if constraint.size != .stretch { box.origin.x += inset < 0 ? inset - inset.rounded(.towardZero) : inset }
        if bitmap { box = Self.wholePixels(box, in: physical) }
        // Below the baseline is up here, because a tile counts from the top of its cell.
        let flipped = CGRect(x: box.minX, y: CGFloat(physical.height) - box.maxY, width: box.width, height: box.height)
        // Font smoothing can add one pixel to each edge.
        let edge: CGFloat = physical.styles.thicken == nil || bitmap ? 0 : -1
        let frame = crop(flipped.integral.insetBy(dx: edge, dy: edge))
        return try store(key, bitmap: frame, colored: colored) { context in
            context.translateBy(x: box.minX - frame.minX, y: frame.maxY - flipped.maxY)
            context.scaleBy(x: box.width / ink.width, y: box.height / ink.height)
            if let strength = physical.styles.thicken, !bitmap {
                context.setShouldSmoothFonts(true)
                context.setFillColor(gray: CGFloat(strength) / 255, alpha: 1)
                context.setStrokeColor(gray: CGFloat(strength) / 255, alpha: 1)
            }
            face.draw([glyph], at: [CGPoint(x: -ink.minX, y: -ink.minY)], in: context)
        }
    }

    /// A bitmap covers whole pixels. The engine rounds its two sides on their own.
    private static func wholePixels(_ box: CGRect, in grid: PhysicalFont) -> CGRect {
        let w = CGFloat(grid.width), h = CGFloat(grid.height)
        let x = box.minX.rounded(), y = box.minY.rounded()
        return CGRect(x: x, y: y, width: w - (w - box.width - box.minX).rounded() - x,
                      height: h - (h - box.height - box.minY).rounded() - y)
    }

    private func sprite(_ scalar: UInt32, _ key: Key) throws -> GlyphTile {
        let text = Unicode.Scalar(scalar).map { String($0) } ?? ""
        guard let physical else { throw VTError.host("A points page has no sprites") }
        if let (rect, pixels) = try Self.sampledBox(text, grid: physical, limit: limit) {
            var shelf = masks
            let tile = try shelf.place(rect, colored: false, limit: limit)
            masks = shelf
            return store(key, upload: GlyphUpload(tile: tile, pixels: pixels))
        }
        guard let strokes = Self.boxStrokes(text, width: physical.width, height: physical.height,
                                            light: physical.grid.boxThickness) else {
            throw VTError.host("Unknown sprite")
        }
        // Two lines of a double box can both lie outside a small cell.
        let bounds = strokes.isEmpty ? CGRect(x: 0, y: 0, width: 1, height: 1) : strokes.reduce(CGRect.null) { $0.union($1) }
        return try store(key, bitmap: bounds, colored: false) { context in
            // Cell coordinates start at the top left of the cell. The bitmap starts at the crop's bottom left.
            context.translateBy(x: -bounds.minX, y: bounds.maxY)
            context.scaleBy(x: 1, y: -1)
            for stroke in strokes { context.fill(stroke) }
        }
    }

    private func line(_ text: String, traits: UInt16) throws -> GlyphTile {
        let key = Key.text(Array(text.utf8), traits: traits)
        if let hit = places[key] { return GlyphTile(tiles[hit]) }
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): faces[Int(traits)].font,
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        let colored = (CTLineGetGlyphRuns(line) as! [CTRun]).contains { run in
            guard let value = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] else { return false }
            return CTFontGetSymbolicTraits(value as! CTFont).contains(.traitColorGlyphs)
        }
        return try store(key, ink: CTLineGetImageBounds(line, nil), colored: colored) { CTLineDraw(line, $0) }
    }

    private func store(_ key: Key, ink: CGRect, colored: Bool = false, draw: (CGContext) -> Void) throws -> GlyphTile {
        let factor = CGFloat(scale)
        // Include the antialiasing fringe after aligning the baseline to the cell.
        let rect = ink.isNull || ink.isEmpty ? CGRect(x: 0, y: 0, width: 1, height: 1)
            : crop(CGRect(x: ink.minX * factor, y: (baseline - ink.maxY) * factor,
                          width: ink.width * factor, height: ink.height * factor).integral.insetBy(dx: -1, dy: -1))
        return try store(key, bitmap: rect, colored: colored) { context in
            context.translateBy(x: -rect.minX, y: rect.maxY)
            context.scaleBy(x: factor, y: factor)
            context.textPosition = CGPoint(x: 0, y: -baseline)
            draw(context)
        }
    }

    private func store(_ key: Key, bitmap rect: CGRect, colored: Bool, draw: (CGContext) -> Void) throws -> GlyphTile {
        var shelf = colored ? colors : masks
        let tile = try shelf.place(rect, colored: colored, limit: limit)
        let pixels = try colored && physical != nil ? emoji(tile, draw: draw) : rasterize(tile, draw: draw)
        if colored { colors = shelf } else { masks = shelf }
        return store(key, upload: GlyphUpload(tile: tile, pixels: pixels))
    }

    private func store(_ key: Key, upload: GlyphUpload) -> GlyphTile {
        pending.append(upload)
        places[key] = tiles.count
        tiles.append(.glyph(upload.tile))
        return upload.tile
    }

    /// One cluster can be wider than a page. Keep the part around its cell.
    private func crop(_ rect: CGRect) -> CGRect {
        let half = CGFloat(limit / 2), side = CGFloat(limit)
        let page = CGRect(x: max(rect.minX, -half), y: max(rect.minY, -half), width: side, height: side)
        let part = rect.intersection(page)
        return part.isEmpty ? CGRect(x: 0, y: 0, width: 1, height: 1) : part
    }

    /// The color space of the raster changes the alpha of a bitmap, so CoreText draws in the engine's Display P3.
    private func emoji(_ tile: GlyphTile, draw: (CGContext) -> Void) throws -> [UInt8] {
        let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let space = CGColorSpace(name: CGColorSpace.displayP3),
              let context = CGContext(data: nil, width: tile.width, height: tile.height,
                                      bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info) else {
            throw VTError.host("Cannot allocate emoji bitmap")
        }
        configureText(context)
        draw(context)
        guard let image = context.makeImage() else { throw VTError.host("Cannot copy emoji bitmap") }
        return try rasterize(tile) { target in
            target.setBlendMode(.copy)
            target.draw(image, in: CGRect(x: 0, y: 0, width: tile.width, height: tile.height))
        }
    }

    private func configureText(_ context: CGContext) {
        context.setShouldSmoothFonts(false)
        guard physical != nil else { return }
        context.setAllowsFontSubpixelPositioning(true)
        context.setShouldSubpixelPositionFonts(true)
        context.setAllowsFontSubpixelQuantization(false)
        context.setShouldSubpixelQuantizeFonts(false)
    }

    private func rasterize(_ tile: GlyphTile, draw: (CGContext) -> Void) throws -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: tile.width * tile.height * tile.depth)
        try bytes.withUnsafeMutableBytes { raw in
            let alpha: CGImageAlphaInfo = tile.intrinsicColor ? .premultipliedLast : .alphaOnly
            guard let space = CGColorSpace(name: tile.intrinsicColor ? CGColorSpace.sRGB : CGColorSpace.linearGray),
                  let context = CGContext(data: raw.baseAddress, width: tile.width, height: tile.height,
                    bitsPerComponent: 8, bytesPerRow: tile.width * tile.depth, space: space,
                    bitmapInfo: alpha.rawValue) else {
                throw VTError.host("Cannot allocate glyph bitmap")
            }
            configureText(context)
            context.setFillColor(gray: 1, alpha: 1)
            draw(context)
        }
        return bytes
    }

    fileprivate func uploaded() { pending.removeAll(keepingCapacity: true) }
}

final class MetalGlyphAtlas {
    private(set) var page: GlyphPage
    private(set) var masks: any MTLTexture
    private(set) var colors: any MTLTexture

    convenience init(device: any MTLDevice, font: FontSpec, scale: Int, side: Int = 1024, maximum: Int = 4096) throws {
        try self.init(device: device, raster: .points(font, scale: scale), side: side, maximum: maximum)
    }

    init(device: any MTLDevice, raster: GlyphRaster, side: Int = 1024, maximum: Int = 4096) throws {
        let page = try GlyphPage(raster: raster, side: side, maximum: maximum)
        self.page = page
        masks = try Self.texture(device, .r8Unorm, page.maskSide)
        colors = try Self.texture(device, .rgba8Unorm, page.colorSide)
    }

    func layout(_ frame: FrameModel, previous: GlyphLayout?) throws -> GlyphLayout {
        let layout = try page.layout(frame, previous: previous)
        page = layout.page
        return layout
    }

    private static func texture(_ device: any MTLDevice, _ format: MTLPixelFormat, _ side: Int) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: side, height: side, mipmapped: false)
        descriptor.storageMode = .private
        descriptor.usage = .shaderRead
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Cannot allocate glyph texture")
        }
        return texture
    }

    private func grow(_ old: any MTLTexture, side: Int, encoder: any MTLBlitCommandEncoder) throws -> any MTLTexture {
        guard old.width < side else { return old }
        let next = try Self.texture(old.device, old.pixelFormat, side)
        encoder.copy(from: old, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(),
                     sourceSize: MTLSize(width: old.width, height: old.height, depth: 1),
                     to: next, destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin())
        return next
    }

    /// Submit on the drawing queue before sampling. Discard the atlas if submission fails.
    func encodeUploads(into commands: any MTLCommandBuffer) throws {
        guard !page.pending.isEmpty else { return }
        let size = page.pending.reduce(0) { $0 + $1.alignedSize }
        guard let buffer = masks.device.makeBuffer(length: size, options: .storageModeShared),
              let encoder = commands.makeBlitCommandEncoder() else {
            throw VTError.host("Cannot stage glyph uploads")
        }
        defer { encoder.endEncoding() }
        masks = try grow(masks, side: page.maskSide, encoder: encoder)
        colors = try grow(colors, side: page.colorSide, encoder: encoder)
        var offset = 0
        for entry in page.pending {
            let tile = entry.tile
            entry.pixels.withUnsafeBytes { bytes in
                buffer.contents().advanced(by: offset).copyMemory(from: bytes.baseAddress!, byteCount: bytes.count)
            }
            encoder.copy(from: buffer, sourceOffset: offset, sourceBytesPerRow: tile.width * tile.depth,
                         sourceBytesPerImage: 0,
                         sourceSize: MTLSize(width: tile.width, height: tile.height, depth: 1),
                         to: tile.intrinsicColor ? colors : masks, destinationSlice: 0, destinationLevel: 0,
                         destinationOrigin: MTLOrigin(x: tile.x, y: tile.y, z: 0))
            offset += entry.alignedSize
        }
        page.uploaded()
    }
}
