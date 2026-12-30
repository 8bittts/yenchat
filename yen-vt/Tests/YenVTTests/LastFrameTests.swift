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
        let bytes = try picture(), at = ((target.height - 1 - y) * target.width + x) * 4
        return RGB(bytes[at + 2], bytes[at + 1], bytes[at])
    }

    func picture() throws -> [UInt8] {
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
        var bytes = [UInt8](repeating: 0, count: target.width * target.height * 4)
        target.getBytes(&bytes, bytesPerRow: target.width * 4,
                        from: MTLRegionMake2D(0, 0, target.width, target.height), mipmapLevel: 0)
        return bytes
    }
}

@MainActor
final class LastFrameTests {
    private let green = RGB(0, 200, 0)

    private let withheld = Mutex(false)
    private let surfaces = Mutex<[IOSurface]>([])
    private let draws = Mutex(0)

    /// The state of each surface that a frame was drawn to.
    private func states() -> [IOSurfacePurgeabilityState] {
        surfaces.withLock { $0 }.map { surface in
            var state = IOSurfacePurgeabilityState()
            #expect(surface.setPurgeable(.purgeableKeepCurrent, oldState: &state) == KERN_SUCCESS)
            return state
        }
    }

    private func shown(_ pane: Pane, _ device: any MTLDevice) async throws -> PaneView {
        let view = try physicalTestView(pane, scale: 1)
        pane.writeOutput("\u{1b}[?25l\u{1b}[48;2;0;200;0m   \u{1b}[0m")
        try view.showSurface(device: device, scale: 1) { layer in
            let drawable = try MetalDrawable(device: device, layer: layer)
            return { [self] in
                guard !withheld.withLock({ $0 }), let screen = drawable.acquire() else { return nil }
                if let surface = screen.screen?.iosurface { surfaces.withLock { $0.append(surface as IOSurface) } }
                return { source, commands in
                    try screen.show(source, commands)
                    commands.addCompletedHandler { [self] _ in draws.withLock { $0 += 1 } }
                }
            }
        }
        try await draw(view, after: 0)
        return view
    }

    private func draw(_ view: PaneView, after count: Int) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while draws.withLock({ $0 }) <= count && ContinuousClock.now < deadline {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(draws.withLock { $0 } > count)
    }

    private func isKept() -> Bool { states().allSatisfy { $0 == [] } }
    /// Volatile, or empty once the system took it.
    private func isGiven() -> Bool { !states().contains([]) }

    private func empty() {
        for surface in surfaces.withLock({ $0 }) {
            #expect(surface.setPurgeable(.purgeableEmpty, oldState: nil) == KERN_SUCCESS)
        }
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
        #expect(isKept())
        view.isHidden = true
        #expect(isGiven())
        pane.writeOutput("\u{1b}[?2026h")
        view.isHidden = false
        #expect(isKept())
        view.setFrameSize(.zero)
        #expect(isGiven())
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

    private static let inverse = "void mainImage(out vec4 c, in vec2 p) { "
        + "c = vec4(vec3(1.0) - texture(iChannel0, p / iResolution.xy).rgb, 1.0); }"

    /// The system took the surfaces of a hidden pane. Nothing in the terminal changed, so no row asks for a draw.
    @Test(arguments: [false, true])
    func aPaneWhoseSurfacesWereTakenDrawsTheWholeFrame(shaded: Bool) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        pane.writeOutput("\r\none\r\ntwo")
        pane.display.request()
        try await draw(view, after: draws.withLock { $0 })
        if shaded {
            let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
            let path = "\(root)/\(UUID().uuidString).glsl"
            try Data(Self.inverse.utf8).write(to: URL(fileURLWithPath: path))
            view.setShaders(try await CustomShaders.load([.init(path: Array(path.utf8), optional: false)]), animation: .false)
            let deadline = ContinuousClock.now + .seconds(10)
            while try Compositor(view, device: device).pixel(12, 13) == green, ContinuousClock.now < deadline {
                view.displayTick()
                try await Task.sleep(for: .milliseconds(5))
            }
        }
        let whole = try Compositor(view, device: device).picture()
        #expect(try (Compositor(view, device: device).pixel(12, 13) == green) == !shaded)
        view.isHidden = true
        empty()
        view.isHidden = false
        try await draw(view, after: draws.withLock { $0 })
        #expect(try Compositor(view, device: device).picture() == whole)
    }

    /// Neither garbage nor black: every byte is 0 in a layer that is not opaque. CARenderer keeps the old picture,
    /// so it cannot answer this.
    @Test func aTakenSurfaceIsClear() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        func inked() -> Bool {
            surfaces.withLock { $0 }.contains { surface in
                surface.lock(options: .readOnly, seed: nil)
                defer { surface.unlock(options: .readOnly, seed: nil) }
                return UnsafeRawBufferPointer(start: surface.baseAddress, count: surface.allocationSize).contains { $0 != 0 }
            }
        }
        try #require(inked())
        view.isHidden = true
        // The system cannot take a surface while the GPU holds it, and until then it has the last frame.
        let deadline = ContinuousClock.now + .seconds(10)
        repeat {
            empty()
            try await Task.sleep(for: .milliseconds(20))
        } while inked() && ContinuousClock.now < deadline
        withheld.withLock { $0 = true }
        view.isHidden = false
        #expect(!inked())
        #expect(view.layer?.sublayers?.first?.isOpaque == false)
    }

    @Test func aPaneResizedWhileHiddenReturnsInItsNewSize() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        var pictures: [[UInt8]] = []
        for hidden in [false, true] {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
            defer { pane.close(grace: 0) }
            let view = try await shown(pane, device)
            view.isHidden = hidden
            if hidden { empty() }
            let count = draws.withLock { $0 }
            view.setFrameSize(CGSize(width: 184, height: 133))
            view.isHidden = false
            try await draw(view, after: count)
            try #require(pane.geometry.cols == 18 && pane.geometry.rows == 6)
            pictures.append(try Compositor(view, device: device).picture())
            surfaces.withLock { $0 = [] }
        }
        #expect(pictures[0] == pictures[1])
    }

    /// A resize that fails leaves the pane without a worker, so only its last frame can show.
    @Test(arguments: [true, false])
    func aPaneThatCannotFitWhenItShowsKeepsItsLastFrame(theRetryFits: Bool) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice()), failures = Mutex(0)
        var switches = PaneTestSwitches()
        switches.resizeError = { _ in
            failures.withLock { left in
                guard left > 0 else { return nil }
                left -= 1
                return EIO
            }
        }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), switches: switches)
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        var errors = 0
        view.onError = { _ in errors += 1 }
        func wait(errors count: Int) async throws {
            let deadline = ContinuousClock.now + .seconds(5)
            while errors < count && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
            #expect(errors == count)
        }

        // The resize fails, and then its one retry.
        view.isHidden = true
        failures.withLock { $0 = 2 }
        view.setFrameSize(CGSize(width: 184, height: 133))
        #expect(isGiven())
        try await wait(errors: 2)
        #expect(isGiven())

        failures.withLock { $0 = theRetryFits ? 1 : 2 }
        let count = draws.withLock { $0 }
        view.isHidden = false
        #expect(errors == 3 && view.surface == nil)
        #expect(isKept())
        if !theRetryFits {
            try await wait(errors: 4)
            #expect(isKept() && view.surface == nil)
            view.setFrameSize(CGSize(width: 194, height: 133))
        }
        try await draw(view, after: count)
        #expect(pane.geometry.cols == (theRetryFits ? 18 : 19) && pane.geometry.rows == 6)
        #expect(isKept())
        view.isHidden = true
        #expect(isGiven())
    }

    /// Each hide meets a frame at another point: waiting for a drawable, at the GPU, or on its way to the layer.
    @Test func fastHidesAndShowsLoseNoFrame() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try await shown(pane, device)
        let whole = try Compositor(view, device: device).picture()
        for round in 0..<200 {
            pane.writeOutput("\r\(round % 2 == 0 ? "\u{1b}[48;2;200;0;0m" : "\u{1b}[48;2;0;200;0m")   \u{1b}[0m")
            view.displayTick()
            if round % 3 > 0 { try await Task.sleep(for: .microseconds(300 * (round % 7))) }
            view.isHidden = true
            if round % 5 == 0 { empty() }
            view.isHidden = false
            view.displayTick()
        }
        let count = draws.withLock { $0 }
        pane.display.request()
        try await draw(view, after: count + 1)
        #expect(isKept())
        #expect(try Compositor(view, device: device).picture() == whole)
        view.isHidden = true
        #expect(isGiven())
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
