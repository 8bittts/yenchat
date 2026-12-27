import Foundation
import Testing
@testable import YenVT

/// The pinned engine's glyphs for `text-cases.json`. `136-text-reference.ts` draws them.
struct TextReference {
    struct Glyph {
        let column: Int
        let color: Bool
        /// Pixels from the top left of the column's cell.
        let x, y, width, height: Int
        var mask: [UInt8]
        let face: String
    }

    struct Group: Decodable {
        let name, font: String
        let points: CGFloat
        let scale: Int
        let config, texts: [String]

        private func values(_ key: String) -> [String] {
            config.compactMap { $0.hasPrefix("--\(key)=") ? String($0.dropFirst(key.count + 3)) : nil }
        }

        var features: FontFeatureSetting {
            values("font-feature").reduce(into: .init()) { $0.assign($1) }
        }

        var styles: PhysicalFont.Styles {
            var result = PhysicalFont.Styles()
            switch values("font-synthetic-style").last {
            case "false": result.synthetic = []
            case "no-bold,no-italic": result.synthetic = [.boldItalic]
            default: break
            }
            result.fallbacks = TextReference.fallbacks
            result.families = Array(values("font-family"))
            for (key, face) in [("bold", FontVariationSetting.Face.bold), ("italic", .italic), ("bold-italic", .boldItalic)]
            where values("font-style-\(key)").last == "false" { result.disabled.insert(face) }
            result.breaksAtCursor = values("font-shaping-break").last != "no-cursor"
            if values("font-thicken").last == "true" {
                result.thicken = values("font-thicken-strength").last.flatMap { UInt8($0) } ?? 255
            }
            result.codepoints = values("font-codepoint-map").map(Self.family)
            for (key, part) in Self.parts { result.adjustments[part] = values("adjust-\(key)").last.map(Self.modifier) }
            return result
        }

        private static let parts: [String: GridMetrics.Part] = [
            "cell-width": .cellWidth, "cell-height": .cellHeight, "font-baseline": .baseline,
            "underline-position": .underlinePosition, "underline-thickness": .underlineThickness,
            "strikethrough-position": .strikePosition, "strikethrough-thickness": .strikeThickness,
            "overline-position": .overlinePosition, "overline-thickness": .overlineThickness,
            "box-thickness": .boxThickness, "cursor-thickness": .cursorThickness,
            "cursor-height": .cursorHeight, "icon-height": .iconHeight,
        ]

        /// `U+0061-U+0062=Menlo`
        private static func family(_ value: String) -> PhysicalFont.CodepointFamily {
            let sides = value.split(separator: "=", maxSplits: 1)
            let ends = sides[0].split(separator: "-").map { UInt32($0.dropFirst(2), radix: 16)! }
            return .init(characters: ends[0]...ends[ends.count - 1], family: String(sides[1]))
        }

        private static func modifier(_ value: String) -> MetricModifier {
            value.hasSuffix("%") ? .percent(1 + Double(value.dropLast())! / 100) : .absolute(Int32(value)!)
        }
    }

    struct Result {
        var same = 0
        /// Equal inside every engine glyph box, with more ink outside it. `_docs/16-rebuild.md` accepts this difference.
        var fuller = [String]()
        var different = [String]()
        /// The largest difference of one pixel, of 255.
        var largest = 0
        var total: Int { same + fuller.count + different.count }
    }

    static let columns = 24
    /// The macOS build that drew the fixture. Its system fonts drew the fallback text.
    let system: String
    let group: Group
    /// Cell width, cell height, cell baseline, then the lines in `reference.zig` order.
    let metrics: [Double]
    var texts: [(text: String, glyphs: [Glyph])]

    private static let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("Reference")

    /// The three fonts that the engine embeds, from the mirror's packages.
    static let fallbacks = FallbackFonts { name in
        var root = folder
        while root.path != "/" {
            root.deleteLastPathComponent()
            let packages = root.appending(path: "yen-terminal/ghostty/zig-pkg")
            for package in (try? FileManager.default.contentsOfDirectory(at: packages, includingPropertiesForKeys: nil)) ?? [] {
                for place in ["", "fonts/variable/"] {
                    if let data = try? Data(contentsOf: package.appending(path: place + name)) { return data }
                }
            }
        }
        Issue.record("\(name) is not in the engine's packages")
        return nil
    }

    /// The font under a name that no Mac has, as in `136-text-reference.ts`, so an installed family cannot answer.
    static func font(_ name: String) throws -> Data {
        let near = folder.appendingPathComponent(name)
        var data: Data
        if FileManager.default.fileExists(atPath: near.path) {
            data = try Data(contentsOf: near)
        } else {
            let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
            data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent(name))
        }
        let families = ["JetBrainsMono-Regular.ttf": "JetBrains Mono", "GeistMono-Regular.ttf": "Geist Mono"]
        let family = try #require(families[name])
        for old in [family, family.replacing(" ", with: "")] {
            let new = "YenReferenceFace".prefix(old.count)
            let from = Data(old.utf8.flatMap { [0, $0] }), to = Data(new.utf8.flatMap { [0, $0] })
            var found = 0
            while let hit = data.range(of: from) {
                data.replaceSubrange(hit, with: to)
                found += 1
            }
            try #require(found > 0)
        }
        return data
    }

    static func all() throws -> [TextReference] {
        let groups = try JSONDecoder().decode([Group].self,
                                              from: Data(contentsOf: folder.appendingPathComponent("text-cases.json")))
        let packed = NSData(data: try Data(contentsOf: folder.appendingPathComponent("text-reference.deflate")))
        let lines = String(decoding: try packed.decompressed(using: .zlib) as Data, as: UTF8.self).split(separator: "\n")
        var result = [TextReference]()
        var system = ""
        for line in lines {
            let part = line.split(separator: " ", maxSplits: 7)
            switch part.first {
            case "SYSTEM": system = String(part[1])
            case "GROUP":
                let group = try #require(groups.indices.contains(result.count) ? groups[result.count] : nil)
                try #require(group.name == part[1])
                let values = try line.split(separator: " ").dropFirst(4).map { try #require(Double($0)) }
                result.append(.init(system: system, group: group, metrics: values, texts: []))
            case "CASE":
                let text = String(decoding: try bytes(part[1]), as: UTF8.self)
                result[result.count - 1].texts.append((text, []))
            case "G":
                let n = try part[1..<7].map { try #require(Int($0)) }
                let tail = part[7].split(separator: " ", maxSplits: 1)
                let glyph = Glyph(column: n[0], color: n[1] == 1, x: n[2], y: n[3], width: n[4], height: n[5],
                                  mask: try bytes(tail[0]), face: String(tail[1]))
                try #require(glyph.mask.count == glyph.width * glyph.height)
                let last = result.count - 1
                result[last].texts[result[last].texts.count - 1].glyphs.append(glyph)
            default: throw VTError.host("Damaged text reference")
            }
        }
        try #require(result.count == groups.count)
        for item in result { try #require(item.texts.map(\.text) == item.group.texts) }
        return result
    }

    private static func bytes(_ hex: Substring) throws -> [UInt8] {
        let digits = try hex.utf8.map { UInt8(try #require(Character(UnicodeScalar($0)).hexDigitValue)) }
        return stride(from: 0, to: digits.count, by: 2).map { digits[$0] << 4 | digits[$0 + 1] }
    }

    /// One text on the middle row of three, so ink above and below its cells stays visible.
    private struct Canvas {
        let width, height, cell: Int
        var alpha: [UInt8]

        init(_ font: PhysicalFont) {
            width = (TextReference.columns + 2) * font.width
            height = 3 * font.height
            cell = font.width
            alpha = [UInt8](repeating: 0, count: width * height)
        }

        func index(_ x: Int, _ y: Int) -> Int? {
            (0..<width).contains(x + cell) && (0..<height).contains(y) ? y * width + x + cell : nil
        }

        mutating func add(_ mask: some Collection<UInt8>, x: Int, y: Int, width: Int) {
            for (i, value) in mask.enumerated() {
                if let at = index(x + i % width, y + i / width) { alpha[at] = max(alpha[at], value) }
            }
        }
    }

    func compare(font: PhysicalFont) throws -> Result {
        try VTLibrary.bootstrap()
        let page = try GlyphPage(raster: .physical(font), side: 1024, maximum: 4096)
        var result = Result()
        for (text, glyphs) in texts {
            var want = Canvas(font), boxes = Canvas(font)
            for glyph in glyphs {
                let x = glyph.column * font.width + glyph.x, y = font.height + glyph.y
                want.add(glyph.mask, x: x, y: y, width: glyph.width)
                boxes.add(repeatElement(1, count: glyph.mask.count), x: x, y: y, width: glyph.width)
            }
            let got = try draw(text, font: font, page: page)
            let wrong = want.alpha.indices.filter { want.alpha[$0] != got.alpha[$0] }
            result.largest = max(result.largest, wrong.map { abs(Int(want.alpha[$0]) - Int(got.alpha[$0])) }.max() ?? 0)
            if wrong.isEmpty {
                result.same += 1
            } else if wrong.allSatisfy({ boxes.alpha[$0] == 0 }), !glyphs.isEmpty {
                result.fuller.append(text)
            } else {
                result.different.append(text)
            }
        }
        return result
    }

    private func draw(_ text: String, font: PhysicalFont, page: GlyphPage) throws -> Canvas {
        let grid = Geometry(cols: UInt16(Self.columns), rows: 3, cellWidth: UInt32(font.width),
                            cellHeight: UInt32(font.height))
        let core = try TerminalCore(geometry: grid, scrollback: .reference, label: "reference")
        try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
        let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        // Origin mode in rows 2 and 3 keeps the cursor moves of a text on its own row.
        core.write(Array(("\u{1b}[?25l\u{1b}[2;3r\u{1b}[?6h" + text).utf8))
        let layout = try page.layout(pipe.capture(), previous: nil)
        var canvas = Canvas(font)
        for quad in layout.batches() where quad.color.w < 2 {
            let upload = try #require(page.pending.first {
                $0.tile.intrinsicColor == (quad.color.w == 1) && $0.tile.x == Int(quad.origin.x) &&
                    $0.tile.y <= Int(quad.origin.y) && Int(quad.origin.y) < $0.tile.y + $0.tile.height
            })
            let skipped = Int(quad.origin.y) - upload.tile.y, width = Int(quad.rect.z)
            let alpha = (0..<(width * Int(quad.rect.w))).lazy.map {
                upload.pixels[(skipped * width + $0 + 1) * upload.tile.depth - 1]
            }
            canvas.add(alpha, x: Int(quad.rect.x), y: Int(quad.rect.y), width: width)
        }
        return canvas
    }
}
