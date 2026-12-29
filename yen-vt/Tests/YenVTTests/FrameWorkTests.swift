import AppKit
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct FrameWorkTests {
    // Ghostty draws from its own thread (renderer/Thread.zig), so a busy app does not stop the output.
    @Test func outputDrawsWhileTheMainThreadIsBusy() throws {
        try #require(CGDisplayIsAsleep(CGMainDisplayID()) == 0, "The display sleeps")
        let device = try #require(MTLCreateSystemDefaultDevice())
        let screen = try #require(NSScreen.main)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let view = try physicalTestView(pane, scale: 1)
        let drawn = Mutex(0)
        let enough = DispatchSemaphore(value: 0)
        try view.showSurface(device: device, scale: 1, link: { screen.displayLink(target: $0, selector: $1) }) { _ in
            { { _, _ in
                if drawn.withLock({ $0 += 1; return $0 }) == 10 { enough.signal() }
            } }
        }
        let feeding = Mutex(true)
        defer { feeding.withLock { $0 = false } }
        DispatchQueue.global().async {
            while feeding.withLock({ $0 }) {
                pane.writeOutput("x")
                pane.display.request()
                Thread.sleep(forTimeInterval: 0.005)
            }
        }
        #expect(enough.wait(timeout: .now() + 5) == .success, "\(drawn.withLock { $0 }) frames")
    }

    // font/shaper/Cache.zig keeps shaped runs, so text that comes again is not shaped again.
    @Test func knownRunsAreNotShapedAgain() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        _ = try screen.readback("ab->\r\n\u{1b}[1mab->\u{1b}[0m\r\n")
        let shaped = screen.atlas.page.shaped
        let first = shaped.shapings
        #expect(first > 0)
        let line = "\u{1b}[31mab->\u{1b}[0m"
        let again = try screen.readback(line)
        #expect(shaped.shapings == first)
        let fresh = try PhysicalDoubleUnderlineTests.Screen(f.font)
            .readback("ab->\r\n\u{1b}[1mab->\u{1b}[0m\r\n" + line)
        #expect(again.rgba.elementsEqual(fresh.rgba))
        _ = try screen.readback("\rabc>")
        #expect(shaped.shapings == first + 1)
    }

    // Two faces of a family give the same letter the same number, so a tile belongs to a number and a face.
    @Test func aGlyphNumberBelongsToItsFace() throws {
        let f = try #require(try InkFixture.cases().first), hidden = "\u{1b}[?25l"
        func drawn(_ texts: [String]) throws -> [UInt8] {
            let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
            return try texts.map { try screen.readback(hidden + "\r" + $0 + "\u{1b}[0m").rgba }.last!
        }
        let regular = "abc", bold = "\u{1b}[1mabc", italic = "\u{1b}[3mabc"
        #expect(try drawn([regular]) != drawn([bold]))
        #expect(try drawn([regular]) != drawn([italic]))
        #expect(try drawn([regular, bold]) == drawn([bold]))
        #expect(try drawn([bold, italic]) == drawn([italic]))
        #expect(try drawn([italic, bold, regular]) == drawn([regular]))
    }

    // `constraintWidth` in renderer/cell.zig: an icon may cover the cell after it only while that cell is empty.
    @Test func anIconFollowsTheRoomBesideIt() throws {
        let font = try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2,
                                    settings: nil, styles: .init(fallbacks: TextReference.fallbacks)), icon = "\u{E8EF}"
        func drawn(_ texts: [String]) throws -> [UInt8] {
            let screen = try PhysicalDoubleUnderlineTests.Screen(font)
            return try texts.map { try screen.readback("\u{1b}[?25l\r" + $0).rgba }.last!
        }
        let alone = icon + "  ", beside = icon + "xx"
        #expect(try drawn([alone]) == drawn([beside, alone]))
        #expect(try drawn([beside]) == drawn([alone, beside]))
    }

    // datastruct/cache_table.zig: a full bucket drops the run that was not used for the longest time.
    @Test func aRunThatShowsInEveryFrameStaysShaped() {
        let runs = ShapedRuns(), prompt = TextRun(face: .sprite, units: [.init(scalar: 0x24, cell: 0)])
        for scalar in UInt32(0x4E00)..<0x5A00 {
            for run in [prompt, TextRun(face: .sprite, units: [.init(scalar: scalar, cell: 0)])] {
                _ = runs.shaped(run) { _ in [] }
            }
        }
        #expect(runs.shapings == 0x5A00 - 0x4E00 + 1)
    }

    @Test func framesShareOneBufferUntilOneNeedsMore() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        _ = try screen.readback("abc")
        for text in ["\rb", "c", "\r   ", "\rabc"] { _ = try screen.readback(text) }
        #expect(screen.pass.buffersMade == 1)
        let big = "\u{1b}[H" + String(repeating: "\u{1b}[4;9;53;41mW", count: 26)
        let image = try screen.readback(big)
        #expect(screen.pass.buffersMade == 2)
        #expect(image.rgba.elementsEqual(try PhysicalDoubleUnderlineTests.Screen(f.font).readback(big).rgba))
    }
}
