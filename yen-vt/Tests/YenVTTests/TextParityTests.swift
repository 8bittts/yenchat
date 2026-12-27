import CoreText
import Foundation
import Testing
@testable import YenVT

struct TextParityTests {
    /// The fixture face with bytes of one table replaced in memory.
    private func fixture(_ tag: String, _ edit: (inout Data, Range<Int>) -> Void) throws -> Data {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        var data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        func u32(_ at: Int) -> Int { data[at..<(at + 4)].reduce(0) { $0 << 8 | Int($1) } }
        let count = Int(data[4]) << 8 | Int(data[5])
        let record = try #require((0..<count).map { 12 + 16 * $0 }.first { data[$0..<($0 + 4)].elementsEqual(tag.utf8) })
        let start = u32(record + 8)
        edit(&data, start..<(start + u32(record + 12)))
        return data
    }

    private func frame(_ text: String, _ font: PhysicalFont) throws -> FrameModel {
        try VTLibrary.bootstrap()
        let g = Geometry(cols: 6, rows: 3, cellWidth: UInt32(font.width), cellHeight: UInt32(font.height))
        let core = try TerminalCore(geometry: g, scrollback: .reference, label: "parity")
        try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
        let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        core.write(Array(("\u{1b}[?25l" + text + "X").utf8))
        return try pipe.capture()
    }

    private func pixels(_ text: String, _ page: GlyphPage) throws -> (tile: GlyphTile, pixels: [UInt8]) {
        let tile = try page.tile(text, flags: 0)
        return (tile, try #require(page.pending.first { $0.tile == tile }).pixels)
    }

    // face/coretext.zig getMetrics measures the 95 printable ASCII advances and reads no monospace trait.
    @Test func faceWithoutTheMonospaceFlagStillOpens() throws {
        var data = try fixture("post") { bytes, table in
            bytes.replaceSubrange((table.lowerBound + 12)..<(table.lowerBound + 16), with: [0, 0, 0, 0])
        }
        let panose = try fixture("OS/2") { bytes, table in bytes[table.lowerBound + 35] = 0 }
        let original = try fixture("OS/2") { _, _ in }
        for i in panose.indices where panose[i] != original[i] { data[i] = panose[i] }
        let provider = try #require(CGDataProvider(data: data as CFData))
        let face = CTFontCreateWithGraphicsFont(try #require(CGFont(provider)), 13, nil, nil)
        try #require(!CTFontGetSymbolicTraits(face).contains(.traitMonoSpace))
        let font = try PhysicalFont(data: data, points: 13, scale: 2)
        #expect(font.width == 16 && font.height == 34 && font.baseline == 8)
    }

    // face/coretext.zig:710 and Metrics.zig:190: a zero thickness means 15% of the 0.55 em ex height, rounded up.
    @Test func zeroUnderlineThicknessUsesTheEstimate() throws {
        let data = try fixture("post") { bytes, table in
            bytes.replaceSubrange((table.lowerBound + 10)..<(table.lowerBound + 12), with: [0, 0])
        }
        for (scale, rows) in [(1, 15..<17), (2, 30..<33)] {
            let font = try PhysicalFont(data: data, points: 13, scale: scale)
            #expect(font.underline == rows)
        }
    }
}
