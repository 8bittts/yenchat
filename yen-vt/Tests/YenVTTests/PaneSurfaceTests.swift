import AppKit
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct PaneSurfaceTests {
    @Test func viewDrawsPartialAndReplacementSurfacesAtBothScales() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let script = #"""
        stty -echo
        printf READY
        while read -r line; do
            if [[ "$line" == a ]]; then printf '\e[1;1H\e[38;2;16;139;76mupdate\e[0m'
            else printf '\e[6;1H\r\nlast row'; fi
        done
        """#
        let pane = try Fixture.pane(Fixture.command(script), cols: 23, rows: 6)
        defer { pane.close() }
        try #require(try waitUntil { try pane.screenText().contains("READY") })
        let view = PaneView(pane: pane)
        view.onError = { Issue.record("Display error: \($0)") }
        pane.writeOutput("\u{1b}[1;1H\u{1b}[?25l\u{1b}[31mfirst\r\n\u{1b}[0mblocks ███")
        for scale in [1, 2] {
            let sink = Readback()
            try view.showSurface(device: device, scale: scale) { layer in
                let drawable = try MetalDrawable(device: device, layer: layer)
                return { { source, commands in try sink.encode(drawable, source, commands) } }
            }
            let g = pane.geometry
            let layer = try #require(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.first)
            #expect(layer.drawableSize == CGSize(width: Int(g.widthPixels) * scale, height: Int(g.heightPixels) * scale))
            try await match(view, sink, scale, count: 1)
            try pane.type("a")
            try await match(view, sink, scale, count: 2)
            try pane.type("b")
            try await match(view, sink, scale, count: 3)
            view.isHidden = true
            #expect(layer.superlayer == nil)
            pane.writeOutput("\u{1b}[2;1Hhidden")
            #expect(sink.frames.withLock { $0.count } == 3)
            view.isHidden = false
            try await match(view, sink, scale, count: 4)
            try pane.resize(cols: g.cols + 1, rows: g.rows + 1)
            try await match(view, sink, scale, count: 5)
            let replacement = try #require(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.first)
            #expect(replacement !== layer)
            #expect(replacement.drawableSize.width == CGFloat(Int(pane.geometry.widthPixels) * scale))
        }
    }

    @Test func zeroSizedViewRecoversOnRestoringOneCell() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 1, rows: 1)
        defer { pane.close() }
        let view = PaneView(pane: pane)
        let size = view.frame.size
        try view.showSurface(device: #require(MTLCreateSystemDefaultDevice()), scale: 1) { _ in
            { { _, _ in } }
        }
        func surfaces() -> Int { view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.count ?? 0 }
        #expect(surfaces() == 1)
        view.setFrameSize(.zero)
        #expect(surfaces() == 0)
        view.setFrameSize(size)
        #expect(surfaces() == 1)
    }

    @Test func quietPaneCanRecoverAfterTwoMissedDrawables() async throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 8, rows: 3)
        defer { pane.close() }
        let view = PaneView(pane: pane)
        let device = try #require(MTLCreateSystemDefaultDevice())
        let sink = Readback()
        let attempts = Mutex(0)
        try view.showSurface(device: device, scale: 1) { layer in
            let drawable = try MetalDrawable(device: device, layer: layer)
            return {
                let n = attempts.withLock { $0 += 1; return $0 }
                guard n > 2 else { return nil }
                return { source, commands in try sink.encode(drawable, source, commands) }
            }
        }
        try await match(view, sink, 1, count: 1)
        #expect(attempts.withLock { $0 } == 3)
    }

    private func match(_ view: PaneView, _ sink: Readback, _ scale: Int, count: Int) async throws {
        let until = ContinuousClock.now + .seconds(5)
        while sink.frames.withLock({ $0.count }) < count && ContinuousClock.now < until {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        let frames = sink.frames.withLock { $0 }
        try #require(frames.count == count)
        let pixels = try #require(frames.last)
        let frame = try view.pane.capture()
        let expected = try view.pane.draw(frame, scale: CGFloat(scale))
        #expect(pixels.elementsEqual(expected.rgba), "Frame \(count) at \(scale)x differs from a full redraw")
    }

    private final class Readback: Sendable {
        let frames = Mutex<[[UInt8]]>([])

        func encode(_ output: MetalDrawable, _ source: any MTLTexture, _ commands: any MTLCommandBuffer) throws {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
                width: source.width, height: source.height, mipmapped: false)
            descriptor.usage = .renderTarget
            descriptor.storageMode = .shared
            let result = Rendered(texture: try #require(source.device.makeTexture(descriptor: descriptor)))
            try output.encode(source: source, destination: result.texture, commands: commands)
            commands.addCompletedHandler { [self] buffer in
                guard buffer.status == .completed else { return }
                let pixels = result.rgba()
                frames.withLock { $0.append(pixels) }
            }
        }
    }

    // One command writes this texture. Only its completion handler reads it.
    private struct Rendered: @unchecked Sendable {
        let texture: any MTLTexture

        func rgba() -> [UInt8] {
            var bytes = [UInt8](repeating: 0, count: texture.width * texture.height * 4)
            texture.getBytes(&bytes, bytesPerRow: texture.width * 4,
                             from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0)
            for i in stride(from: 0, to: bytes.count, by: 4) { bytes.swapAt(i, i + 2) }
            return bytes
        }
    }
}
