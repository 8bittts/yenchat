import AppKit
import IOSurface
import Metal
import QuartzCore
import Synchronization
import Testing
@testable import YenVT

/// Composites the pane's layers without a window, so a test sees what the window would show.
@MainActor
private struct Compositor {
    let queue: any MTLCommandQueue
    let target: any MTLTexture
    let renderer: CARenderer

    init(_ view: NSView, device: any MTLDevice) throws {
        queue = try #require(device.makeCommandQueue())
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
            width: Int(view.frame.width), height: Int(view.frame.height), mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .shared
        target = try #require(device.makeTexture(descriptor: descriptor))
        renderer = CARenderer(mtlTexture: target, options: [kCARendererMetalCommandQueue: queue])
        renderer.layer = view.layer
        renderer.bounds = view.bounds
    }

    /// `y` counts from the top. The renderer's texture starts at the bottom.
    func pixel(_ x: Int, _ y: Int) throws -> RGB {
        CATransaction.flush()
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        let clear = try #require(queue.makeCommandBuffer())
        try #require(clear.makeRenderCommandEncoder(descriptor: pass)).endEncoding()
        clear.commit()
        renderer.beginFrame(atTime: CACurrentMediaTime(), timeStamp: nil)
        renderer.addUpdate(renderer.bounds)
        renderer.render()
        renderer.endFrame()
        let done = try #require(queue.makeCommandBuffer())
        done.commit()
        done.waitUntilCompleted()
        var bytes = [UInt8](repeating: 0, count: 4)
        target.getBytes(&bytes, bytesPerRow: target.width * 4,
                        from: MTLRegionMake2D(x, target.height - 1 - y, 1, 1), mipmapLevel: 0)
        return RGB(bytes[2], bytes[1], bytes[0])
    }
}

@MainActor
final class LastFrameTests {
    private let green = RGB(0, 200, 0)

    private let withheld = Mutex(false)
    private let surfaces = Mutex<[IOSurface]>([])

    /// The state of each surface that a frame was drawn to.
    private func states() -> [IOSurfacePurgeabilityState] {
        surfaces.withLock { $0 }.map { surface in
            var state = IOSurfacePurgeabilityState()
            #expect(surface.setPurgeable(.purgeableKeepCurrent, oldState: &state) == KERN_SUCCESS)
            return state
        }
    }

    private func shown(_ pane: Pane, _ device: any MTLDevice) async throws -> PaneView {
        let view = try physicalTestView(pane, scale: 1), drawn = Mutex(false)
        pane.writeOutput("\u{1b}[?25l\u{1b}[48;2;0;200;0m   \u{1b}[0m")
        try view.showSurface(device: device, scale: 1) { layer in
            let drawable = try MetalDrawable(device: device, layer: layer)
            return { [self] in
                guard !withheld.withLock({ $0 }), let screen = drawable.acquire() else { return nil }
                if let surface = screen.screen?.iosurface { surfaces.withLock { $0.append(surface as IOSurface) } }
                return { source, commands in
                    try screen.show(source, commands)
                    commands.addCompletedHandler { _ in drawn.withLock { $0 = true } }
                }
            }
        }
        let deadline = ContinuousClock.now + .seconds(5)
        while !drawn.withLock({ $0 }) && ContinuousClock.now < deadline {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(drawn.withLock { $0 })
        return view
    }

    // Ghostty keeps one layer. Its contents stay at the top left until the next frame (metal/IOSurfaceLayer.zig init).
    @Test func resizedPaneShowsItsLastFrameAtTheTopLeft() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        try #require(try Compositor(view, device: device).pixel(12, 13) == green)
        withheld.withLock { $0 = true }
        view.setFrameSize(CGSize(width: 184, height: 133))
        try #require(pane.geometry.cols == 18 && pane.geometry.rows == 6)
        #expect(try Compositor(view, device: device).pixel(12, 13) == green)
    }

    // Hiding frees only the swap chain in Ghostty (renderer/generic.zig setVisible), so the layer keeps its contents.
    @Test func returningPaneShowsItsLastFrame() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        view.isHidden = true
        pane.writeOutput("\u{1b}[?2026h")
        view.isHidden = false
        #expect(try Compositor(view, device: device).pixel(12, 13) == green)
    }

    // The engine empties the surfaces of a hidden pane (pkg/macos/iosurface/iosurface.zig deinit). A volatile one also
    // leaves the footprint, and the last frame stays in it unless the system needs the memory.
    @Test func aHiddenPaneLetsTheSystemTakeItsSurfaces() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        try #require(!states().isEmpty)
        #expect(states().allSatisfy { $0 == [] })
        view.isHidden = true
        #expect(states().allSatisfy { $0 == .purgeableVolatile })
        pane.writeOutput("\u{1b}[?2026h")
        view.isHidden = false
        #expect(states().allSatisfy { $0 == [] })
        view.setFrameSize(.zero)
        #expect(states().allSatisfy { $0 == .purgeableVolatile })
    }

    @Test func aSurfaceThatArrivesAfterTheHideGoesToo() throws {
        let layer = PaneLayer()
        layer.device = try #require(MTLCreateSystemDefaultDevice())
        layer.drawableSize = CGSize(width: 32, height: 32)
        layer.show(false)
        let late = try #require(layer.nextDrawable()?.texture.iosurface)
        surfaces.withLock { $0 = [late as IOSurface] }
        #expect(states() == [.purgeableVolatile])
        layer.show(true)
        #expect(states() == [[]])
    }

    // The engine's surface is the whole view, so the renderer paints the padding too (renderer/generic.zig drawFrame).
    @Test func paneDrawsItsPaddingToTheEdges() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        pane.core.perform { _ in pane.core.paint.padding = .extendAlways }
        let view = try await shown(pane, device)
        let screen = try Compositor(view, device: device)
        for (x, y) in [(0, 0), (12, 0), (0, 13), (12, 13)] { #expect(try screen.pixel(x, y) == green, "\(x), \(y)") }
        let layer = try #require(view.layer?.sublayers?.first as? CAMetalLayer)
        #expect(layer.frame == CGRect(x: 0, y: 0, width: 104, height: 69))
        view.setFrameSize(CGSize(width: 107, height: 71))
        try #require(pane.geometry.cols == 10 && pane.geometry.rows == 3)
        #expect(layer.frame == CGRect(x: 0, y: 0, width: 107, height: 71))
    }

    // The engine's layer blends with the window behind it (renderer/metal/IOSurfaceLayer.zig).
    @Test func layerLetsTheWindowShowThroughATranslucentPane() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let layer = try #require(try await shown(pane, device).layer?.sublayers?.first as? CAMetalLayer)
        #expect(!layer.isOpaque)
    }

    @Test func layerHasTheConfiguredColorSpace() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        let layer = try #require(view.layer?.sublayers?.first as? CAMetalLayer)
        #expect(layer.colorspace?.name == CGColorSpace.sRGB)
        view.paint.displayP3 = true
        #expect(layer.colorspace?.name == CGColorSpace.displayP3)
        view.paint.displayP3 = false
        #expect(layer.colorspace?.name == CGColorSpace.sRGB)
    }

    // Ghostty floors the padding to whole pixels (Surface.zig, DerivedConfig.scaledPadding).
    @Test func paddingCoversWholePixels() throws {
        let font = try #require(InkFixture.cases().first { $0.points == 16 && $0.scale == 1 }).font
        let insets = NSEdgeInsets(top: 3.25, left: 6.4, bottom: 2.9, right: 1.6)
        let fit = try #require(try PhysicalViewGeometry.fitting(
            bounds: CGRect(x: 0, y: 0, width: 107, height: 68), insets: insets, font: font))
        #expect(fit.layerFrame == CGRect(x: 6, y: 3, width: 100, height: 63))
    }

    @Test func holdEndedByAnotherCaptureIsDrawn() async throws {
        for round in 0..<5 {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 20, rows: 3, holdTimeout: 0.2)
            defer { pane.close(grace: 0) }
            let last = Mutex("")
            let worker = RenderWorker(pane: pane, requestDisplay: { [display = pane.display] in
                DispatchQueue.global().async { display.resume() }
            }, failed: { Issue.record($0) }, draw: { frame, done in
                last.withLock { $0 = frame.text[0] }
                done(nil)
            })
            defer { worker.stop() }
            pane.writeOutput("\u{1b}[?2026hlate")
            pane.display.request()
            let deadline = ContinuousClock.now + .seconds(5)
            while pane.renderHoldTimeouts == 0 && ContinuousClock.now < deadline { _ = try pane.capture() }
            try #require(pane.renderHoldTimeouts == 1)
            while last.withLock({ $0 }) != "late" && ContinuousClock.now < deadline - .seconds(3) {
                try await Task.sleep(for: .milliseconds(10))
            }
            #expect(last.withLock { $0 } == "late", "round \(round)")
        }
    }
}
