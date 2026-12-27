import AppKit
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct RenderReferenceTests {
    private struct Shown: Sendable {
        let width: Int
        let bytes: [UInt8]

        func pixel(_ x: Int, _ y: Int) -> RGB {
            let i = (y * width + x) * 4
            return RGB(bytes[i + 2], bytes[i + 1], bytes[i])
        }
    }

    private final class Sink: Sendable {
        let frames = Mutex<[Shown]>([])

        func destination(_ device: any MTLDevice) -> PaneScreen.Destination {
            { [self] layer in
                let drawable = try MetalDrawable(device: device, layer: layer)
                return { { source, commands in try self.encode(drawable, source, commands) } }
            }
        }

        private struct Copy: @unchecked Sendable { let texture: any MTLTexture }

        private func encode(_ output: MetalDrawable, _ source: any MTLTexture,
                            _ commands: any MTLCommandBuffer) throws {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
                width: source.width, height: source.height, mipmapped: false)
            descriptor.usage = .renderTarget
            descriptor.storageMode = .shared
            let copy = Copy(texture: try #require(source.device.makeTexture(descriptor: descriptor)))
            try output.encode(source: source, destination: copy.texture, commands: commands)
            commands.addCompletedHandler { [self] _ in
                let w = copy.texture.width, h = copy.texture.height
                var bytes = [UInt8](repeating: 0, count: w * h * 4)
                copy.texture.getBytes(&bytes, bytesPerRow: w * 4, from: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0)
                frames.withLock { $0.append(Shown(width: w, bytes: bytes)) }
            }
        }
    }

    private func layers(_ view: PaneView) -> [CAMetalLayer] {
        view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer } ?? []
    }

    private func wait(_ view: PaneView, _ sink: Sink, until done: (Shown) -> Bool) async throws -> Shown? {
        let deadline = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < deadline {
            view.displayTick()
            if let last = sink.frames.withLock({ $0.last }), done(last) { return last }
            try await Task.sleep(for: .milliseconds(5))
        }
        return nil
    }

    // Ghostty draws into one layer, which keeps its last contents until the next frame (metal/IOSurfaceLayer.zig).
    @Test func resizeKeepsTheShownFrameUntilTheNextOne() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let sink = Sink()
        try view.showSurface(device: device, scale: 1, destination: sink.destination(device))
        _ = try #require(try await wait(view, sink) { _ in true })
        let shown = try #require(layers(view).first)
        let presenter = try #require(view.surface?.presenter)
        let columns = pane.geometry.cols
        view.setFrameSize(CGSize(width: view.frame.width + 40, height: view.frame.height))
        try #require(pane.geometry.cols > columns)
        #expect(layers(view).contains { $0 === shown }, "Only a layer that never presented is left")
        #expect(view.surface?.presenter === presenter, "The resize would rasterize every glyph again")
    }

    // Ghostty draws text and images in one frame (renderer/generic.zig drawFrame).
    @Test func textStillDrawsWhileAnImageIsVisible() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let errors = Mutex<[String]>([])
        view.onError = { error in errors.withLock { $0.append("\(error)") } }
        let sink = Sink()
        pane.writeOutput("\u{1b}[?25l")
        try view.showSurface(device: device, scale: 1, destination: sink.destination(device))
        _ = try #require(try await wait(view, sink) { _ in true })
        let image = Data([UInt8](repeating: 255, count: 16 * 16 * 4)).base64EncodedString()
        pane.writeOutput("\u{1b}_Ga=T,q=2,f=32,s=16,v=16,i=7;\(image)\u{1b}\\\u{1b}[3;1H\u{1b}[48;2;0;200;0m   \u{1b}[0m")
        pane.display.request()
        let drawn = try await wait(view, sink) { $0.pixel(5, 2 * 21 + 10) == RGB(0, 200, 0) }
        try #require(try pane.capture().images.count == 1)
        #expect(drawn != nil, "\(sink.frames.withLock { $0.count }) frames, errors \(errors.withLock { Set($0) })")
    }

    // Ghostty parses and renders off the main thread, so a finished frame cannot make the app wait for a parse.
    @Test func finishedFrameDoesNotWaitForTheParser() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let frame = try pane.capture()
        let parsing = DispatchSemaphore(value: 0), finish = DispatchSemaphore(value: 0)
        let parsed = Mutex(false)
        pane.core.queue.async {
            parsing.signal()
            _ = finish.wait(timeout: .now() + 2)
            parsed.withLock { $0 = true }
        }
        parsing.wait()
        view.completed(frame, projection: view.projection, success: true)
        #expect(!parsed.withLock { $0 }, "The main thread waited until the terminal queue was free")
        finish.signal()
        #expect(view.lastCursor != nil)
    }

    // Ghostty paints a full block's cell background with the cell foreground at full opacity
    // when the cell has its own background (renderer/generic.zig isCovering, bg_alpha).
    @Test func faintFullBlockKeepsItsColorOverAnExplicitBackground() throws {
        for f in try InkFixture.cases() {
            let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
            let image = try screen.readback("\u{1b}[?25l\u{1b}[2;38;2;200;100;40;48;2;0;0;200m█")
            #expect(image.pixel(x: f.w / 2, y: f.h / 2) == RGB(200, 100, 40), "\(f.points) pt at \(f.scale)x")
        }
    }

    // Ghostty font/shaper/run.zig comparableStyle: "We allow background colors to differ".
    @Test func ligatureCrossesABackgroundChange() {
        let cells = "->".map { CellModel(text: String($0), foreground: nil, background: nil, flags: 0, wide: 0) }
        var line = RowModel(id: [1], revision: 1, cells: cells, selection: nil)
        line.cells[1].background = RGB(0, 0, 200)
        let changed = GlyphRun.substitutions(line, cursor: nil) { text, _ in text == "->" ? [10, 11] : [] }
        #expect(changed == [0: 10, 1: 11])
    }

    // Ghostty logs a glyph it cannot draw and continues with the next cell (renderer/generic.zig rebuildRow).
    // One cell holds at most 64 code points (terminal/page.zig grapheme_max_len); font sizes end at 255 points.
    @Test func oneOversizedCellLeavesTheOtherRowsDrawn() throws {
        let font = try PhysicalFont(data: #require(InkFixture.cases().first).data, points: 160, scale: 2)
        let screen = try PhysicalDoubleUnderlineTests.Screen(font)
        let marks = String(repeating: "\u{301}", count: 63)
        #expect(throws: Never.self) {
            let image = try screen.readback("\u{1b}[?25la\(marks)\u{1b}[3;1H\u{1b}[48;2;0;200;0m \u{1b}[0m")
            #expect(image.pixel(x: font.width / 2, y: 2 * font.height + font.height / 2) == RGB(0, 200, 0))
        }
    }
}
