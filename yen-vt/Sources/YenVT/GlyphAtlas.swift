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

struct GlyphUpload {
    let tile: GlyphTile
    let pixels: [UInt8]
    var alignedSize: Int { (pixels.count + 3) & ~3 }
}

/// One font and scale per page. Only the render thread owns the page and its textures.
final class GlyphPage {
    struct Full: Error {}
    private struct Key: Hashable {
        // Swift String equality folds canonically equivalent scalar sequences.
        let utf8: [UInt8]
        let traits: UInt16
        let substitution: CGGlyph?
        let fitWide: Bool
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
    var scale: Int { raster.scale }
    var physical: PhysicalFont? {
        if case .physical(let face) = raster { return face }
        return nil
    }
    var regularFont: CTFont { faces[0].font }
    private let faces: [TextFace]
    private let baseline: CGFloat
    private(set) var tileCount = 0
    private var bitmapFace: CTFont?
    private var colorFaces: [CTFont: ColorGlyphs] = [:]
    private var tiles: [Key: Glyphs] = [:]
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
        switch raster {
        case .points(let font, _):
            guard font.size.isFinite, font.size > 0, font.size <= 512 else {
                throw VTError.host("Invalid glyph page dimensions")
            }
            faces = (0..<4).map { TextFace(font: font.font(bold: $0 & 1 != 0, italic: $0 & 2 != 0)) }
            baseline = CGFloat(font.cellSize().height) - CTFontGetDescent(faces[0].font)
        case .physical(let face):
            faces = try [face.styled(.regular), face.styled(.bold), face.styled(.italic), face.styled(.boldItalic)]
            baseline = CGFloat(face.topBaseline)
        }
    }

    private init(replacing other: GlyphPage) {
        limit = other.limit
        masks = Shelf(side: other.maskSide)
        colors = Shelf(side: other.colorSide)
        raster = other.raster
        faces = other.faces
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

    func substitutions(_ row: RowModel, cursor: Int?) -> [Int: CGGlyph] {
        GlyphRun.substitutions(row, cursor: cursor) { text, flags in
            GlyphRun.shape(text, font: faces[Int(flags & 3)].font)
        }
    }

    enum Glyphs {
        case single(GlyphTile)
        case ordered([GlyphTile])

        func forEach(_ paint: (GlyphTile) -> Void) {
            switch self {
            case .single(let tile): paint(tile)
            case .ordered(let tiles): tiles.forEach(paint)
            }
        }
    }

    func tile(_ text: String, flags: UInt16, substitution: CGGlyph? = nil, wide: Bool = false) throws -> GlyphTile {
        guard case .single(let tile) = try glyphs(text, flags: flags, substitution: substitution, wide: wide) else {
            throw VTError.host("Expected one glyph tile")
        }
        return tile
    }

    func glyphs(_ text: String, flags: UInt16, substitution: CGGlyph? = nil, wide: Bool = false) throws -> Glyphs {
        guard !text.isEmpty, text.utf8.count <= 4096 else { throw VTError.host("Invalid glyph text") }
        // An image covers its placeholder cells, so the engine shapes each one as a space.
        if physical != nil, text != " ", text.unicodeScalars.first == "\u{10EEEE}" { return try glyphs(" ", flags: flags) }
        let key = Key(utf8: Array(text.utf8), traits: flags & 3, substitution: substitution,
                      fitWide: wide && physical != nil)
        if let hit = tiles[key] { return hit }
        let face = faces[Int(key.traits)], font = face.font
        if let substitution {
            return try store(key, ink: face.bounds(substitution), colored: false) { context in
                face.draw([substitution], at: [.zero], in: context)
            }
        }
        if let physical, !wide, let (rect, pixels) = try Self.sampledBox(text, grid: physical, limit: limit) {
            var shelf = masks
            let tile = try shelf.place(rect, colored: false, limit: limit)
            masks = shelf
            return store(key, upload: GlyphUpload(tile: tile, pixels: pixels))
        }
        if let physical, !wide,
           let strokes = Self.boxStrokes(text, width: physical.width, height: physical.height,
                                         light: physical.underline.count) {
            let bounds = strokes.reduce(CGRect.null) { $0.union($1) }
            return try store(key, bitmap: bounds, colored: false) { context in
                // Cell coordinates start at the top left of the cell. The bitmap starts at the crop's bottom left.
                context.translateBy(x: -bounds.minX, y: bounds.maxY)
                context.scaleBy(x: 1, y: -1)
                for stroke in strokes { context.fill(stroke) }
            }
        }
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        let runs = CTLineGetGlyphRuns(line) as! [CTRun]
        let colored = runs.contains { run in
            let attributes = CTRunGetAttributes(run) as NSDictionary
            guard let value = attributes[kCTFontAttributeName] else { return false }
            return hasColor(run, face: value as! CTFont)
        }
        if physical != nil, let missing = Self.missingGlyph(runs), missing != text {
            return try glyphs(missing, flags: flags)
        }
        if key.fitWide, colored, let physical {
            let joined = text.unicodeScalars.contains("\u{200D}")
            var selected: CTRun?
            if runs.count == 1, CTRunGetGlyphCount(runs[0]) == 1 {
                selected = runs[0]
            } else if joined || runs.count > 1, text.unicodeScalars.first?.properties.isEmoji == true {
                if let face = Self.coveringEmojiFace(text, primary: font, runs: runs) {
                    let styled = CFEqual(face, font) ? font : physical.settings?.applying(to: face) ?? face
                    selected = Self.joinedEmojiRun(text, font: styled)
                } else if runs.count > 1 {
                    return try glyphs("\u{FFFD}", flags: flags)
                }
            }
            if let selected, joined || CTRunGetGlyphCount(selected) == 1,
               let result = try wideBitmaps(key, run: selected, grid: physical) {
                return result
            }
        }
        let ink = CTLineGetImageBounds(line, nil)
        guard let stroke = face.stroke, !colored else {
            return try store(key, ink: ink, colored: colored) { CTLineDraw(line, $0) }
        }
        let outline = ink.isEmpty ? ink : ink.insetBy(dx: -stroke / 2, dy: -stroke / 2)
        return try store(key, ink: outline, colored: false) { context in
            for run in runs { Self.draw(run, in: face, context) }
        }
    }

    private func hasColor(_ run: CTRun, face: CTFont) -> Bool {
        let colors = colorFaces[face] ?? ColorGlyphs(face)
        colorFaces[face] = colors
        var ids = [CGGlyph](repeating: 0, count: CTRunGetGlyphCount(run))
        CTRunGetGlyphs(run, CFRange(), &ids)
        return ids.contains(where: colors.contains)
    }

    /// CoreText's last resort draws a box for every character. The engine draws U+FFFD in its place.
    private static func missingGlyph(_ runs: [CTRun]) -> String? {
        let names = runs.compactMap { run in
            (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName].map {
                CTFontCopyPostScriptName($0 as! CTFont) as String
            }
        }
        guard names.contains("LastResort") else { return nil }
        return "\u{FFFD}"
    }

    /// Only the primary face is thickened. A fallback face keeps its own weight.
    private static func draw(_ run: CTRun, in primary: TextFace, _ context: CGContext) {
        let count = CTRunGetGlyphCount(run)
        guard let value = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] else { return }
        let font = value as! CTFont
        var glyphs = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
        CTRunGetGlyphs(run, CFRange(), &glyphs)
        CTRunGetPositions(run, CFRange(), &positions)
        let face = CFEqual(font, primary.font) ? primary : TextFace(font: font)
        face.draw(glyphs, at: positions, in: context)
    }

    private static func coveringEmojiFace(_ text: String, primary: CTFont, runs: [CTRun]) -> CTFont? {
        let presentation = text.unicodeScalars.dropFirst().first
        // A presentation selector applies to the base. Neither it nor the joiner needs a glyph.
        let units = text.utf16.filter { $0 != 0x200D && $0 != 0xFE0E && $0 != 0xFE0F }
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        func covers(_ face: CTFont) -> Bool {
            let color = CTFontGetSymbolicTraits(face).contains(.traitColorGlyphs)
            if presentation == "\u{FE0F}" && !color || presentation == "\u{FE0E}" && color { return false }
            return CTFontGetGlyphsForCharacters(face, units, &glyphs, units.count)
        }
        if covers(primary) { return primary }
        for run in runs {
            guard let value = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] else { continue }
            let face = value as! CTFont
            if covers(face) { return face }
        }
        return nil
    }

    private static func joinedEmojiRun(_ text: String, font: CTFont) -> CTRun? {
        // The pinned shaper drops presentation selectors after face selection but keeps each ZWJ.
        let units = text.utf16.filter { $0 != 0xFE0E && $0 != 0xFE0F }
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: String(decoding: units, as: UTF16.self),
            attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font]))
        let runs = CTLineGetGlyphRuns(line) as! [CTRun]
        guard runs.count == 1, let run = runs.first,
              let face = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName],
              CFEqual(face as! CTFont, font) else { return nil }
        return run
    }

    private func wideBitmaps(_ key: Key, run: CTRun, grid: PhysicalFont) throws -> Glyphs? {
        let count = CTRunGetGlyphCount(run)
        guard count > 0, let value = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] else { return nil }
        let face = value as! CTFont
        if bitmapFace != face {
            guard let table = CTFontCopyTable(face, 0x73626978, []), CFDataGetLength(table) > 0 else { return nil }
            bitmapFace = face
        }
        // A full page may be retried. Publish the shelf and uploads only after every glyph fits.
        var shelf = colors
        var uploads = [GlyphUpload]()
        for index in 0..<count {
            let range = CFRange(location: index, length: 1)
            var glyph = CGGlyph()
            var offset = CGPoint.zero
            CTRunGetGlyphs(run, range, &glyph)
            if count > 1 { CTRunGetPositions(run, range, &offset) }
            guard let upload = try wideBitmap(glyph, face: face, offset: offset, grid: grid, shelf: &shelf) else {
                return nil
            }
            if count == 1 {
                colors = shelf
                return store(key, upload: upload)
            }
            uploads.append(upload)
        }
        colors = shelf
        pending.append(contentsOf: uploads)
        tileCount += count
        let result = Glyphs.ordered(uploads.map(\.tile))
        tiles[key] = result
        return result
    }

    private func wideBitmap(_ id: CGGlyph, face: CTFont, offset: CGPoint, grid: PhysicalFont,
                            shelf: inout Shelf) throws -> GlyphUpload? {
        var glyph = id
        let ink = CTFontGetBoundingRectsForGlyphs(face, .horizontal, &glyph, nil, 1)
        guard glyph != 0, ink.width > 0, ink.height > 0, ink.width.isFinite, ink.height.isFinite else { return nil }

        // SharedGrid pads by 0.025 advances per side. Ghostty rounds both sbix bearings independently.
        let factor = min(1.95 * grid.advance / ink.width, grid.faceHeight / ink.height)
        let w = ink.width * factor, h = ink.height * factor
        let cw = CGFloat(grid.width), ch = CGFloat(grid.height)
        let x = max(0.025 * grid.advance, (grid.advance + cw - w) / 2) + grid.inset
        let y = grid.faceY + (grid.faceHeight - h) / 2
        let top = (ch - h - y).rounded()
        let rect = CGRect(x: x.rounded(), y: top, width: cw - (cw - w - x).rounded() - x.rounded(),
                          height: ch - top - y.rounded())
        guard !rect.isEmpty else { return nil }
        let placed = rect.offsetBy(dx: offset.x.rounded(), dy: -offset.y.rounded())
        guard rect.width <= CGFloat(limit), rect.height <= CGFloat(limit),
              abs(placed.minX) <= CGFloat(limit), abs(placed.minY) <= CGFloat(limit) else { return nil }
        let tile = try shelf.place(placed, colored: true, limit: limit)

        // Raster color space affects sbix alpha. Convert to the atlas's sRGB only after CoreText draws.
        let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let space = CGColorSpace(name: CGColorSpace.displayP3),
              let context = CGContext(data: nil, width: Int(rect.width), height: Int(rect.height),
                                      bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info) else {
            throw VTError.host("Cannot allocate emoji bitmap")
        }
        configureText(context)
        context.scaleBy(x: rect.width / ink.width, y: rect.height / ink.height)
        var position = CGPoint(x: -ink.minX, y: -ink.minY)
        CTFontDrawGlyphs(face, &glyph, &position, 1, context)
        guard let image = context.makeImage() else { throw VTError.host("Cannot copy emoji bitmap") }
        let pixels = try rasterize(tile) { target in
            target.setBlendMode(.copy)
            target.draw(image, in: CGRect(origin: .zero, size: rect.size))
        }
        return GlyphUpload(tile: tile, pixels: pixels)
    }

    private func store(_ key: Key, ink: CGRect, colored: Bool, draw: (CGContext) -> Void) throws -> Glyphs {
        let rect = try bounds(ink)
        return try store(key, bitmap: rect, colored: colored) { context in
            context.translateBy(x: -rect.minX + (physical?.inset ?? 0), y: rect.maxY)
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            context.textPosition = CGPoint(x: 0, y: -baseline)
            draw(context)
        }
    }

    private func store(_ key: Key, bitmap rect: CGRect, colored: Bool, draw: (CGContext) -> Void) throws -> Glyphs {
        var shelf = colored ? colors : masks
        let tile = try shelf.place(rect, colored: colored, limit: limit)
        let pixels = try rasterize(tile, draw: draw)
        if colored { colors = shelf } else { masks = shelf }
        return store(key, upload: GlyphUpload(tile: tile, pixels: pixels))
    }

    private func store(_ key: Key, upload: GlyphUpload) -> Glyphs {
        pending.append(upload)
        tileCount += 1
        tiles[key] = .single(upload.tile)
        return .single(upload.tile)
    }

    private func bounds(_ ink: CGRect) throws -> CGRect {
        let factor = CGFloat(scale)
        if ink.isNull || ink.isEmpty { return CGRect(x: 0, y: 0, width: 1, height: 1) }
        // Include the antialiasing fringe after aligning the baseline to the cell.
        let rect = CGRect(x: ink.minX * factor + (physical?.inset ?? 0), y: (baseline - ink.maxY) * factor,
                          width: ink.width * factor, height: ink.height * factor)
            .integral.insetBy(dx: -1, dy: -1)
        // One cluster can be wider than a page. Keep the part around its cell.
        let half = CGFloat(limit / 2), side = CGFloat(limit)
        let page = CGRect(x: max(rect.minX, -half), y: max(rect.minY, -half), width: side, height: side)
        let part = rect.intersection(page)
        return part.isEmpty ? CGRect(x: 0, y: 0, width: 1, height: 1) : part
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
