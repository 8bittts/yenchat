import AppKit
import Darwin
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
            #expect(layer.superlayer != nil)
            pane.writeOutput("\u{1b}[2;1Hhidden")
            #expect(sink.frames.withLock { $0.count } == 3)
            view.isHidden = false
            try await match(view, sink, scale, count: 4)
            try pane.resize(cols: g.cols + 1, rows: g.rows + 1)
            try await match(view, sink, scale, count: 5)
            let replacement = try #require(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.first)
            #expect(replacement === layer)
            #expect(replacement.drawableSize.width == CGFloat(Int(pane.geometry.widthPixels) * scale))
        }
    }

    @Test func zeroSizedViewRecoversOnRestoringOneCell() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 1, rows: 1)
        defer { pane.close(grace: 0) }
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

    @Test func quietPaneCanRecoverAfterTwoMissedDrawables() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 8, rows: 3)
        defer { pane.close(grace: 0) }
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
        defer { #expect(attempts.withLock { $0 } == 3) }
        // This offscreen view has no display link. Drive its ticks independently of other main-actor tests.
        let until = ContinuousClock.now + .seconds(5)
        while sink.frames.withLock({ $0.isEmpty }) && ContinuousClock.now < until {
            view.displayTick()
            usleep(5_000)
        }
        try checkFrame(view, sink, 1, count: 1)
    }

    /// renderer/generic.zig syncDisplayLink: without the setting nothing waits for the display.
    /// Config.zig window-vsync: a change only affects new terminals.
    @Test(arguments: [("", "window-vsync = false\n"), ("window-vsync = false\n", "")])
    func onlyAPaneWithVsyncWaitsForTheDisplay(_ text: String, _ later: String) async throws {
        let files = try SettingsFixture(), quiet = "cursor-style-blink = false\n"
        let host = try HostFixture("sleep 60", settings: files.load(quiet + text))
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        let pane = try #require(host.pane.start()), view = try #require(host.pane.content)
        let drawn = Mutex(0)
        // No display ticks here.
        try view.showSurface(device: #require(MTLCreateSystemDefaultDevice()), scale: 2) { _ in
            { { _, _ in drawn.withLock { $0 += 1 } } }
        }
        #expect(await host.until { drawn.withLock { $0 } > 0 })
        host.pane.apply(try files.load(quiet + later))
        var more = false
        // The first change can still be part of the frame that is due.
        for text in ["one", "two"] {
            let before = drawn.withLock { $0 }
            pane.writeOutput(text)
            more = await host.until(later.isEmpty ? .seconds(10) : .milliseconds(500)) { drawn.withLock { $0 } > before }
        }
        #expect(more == later.isEmpty)
        let layer = view.layer?.sublayers?.lazy.compactMap { $0 as? CAMetalLayer }.first
        #expect(layer?.displaySyncEnabled == !later.isEmpty)
    }

    private func match(_ view: PaneView, _ sink: Readback, _ scale: Int, count: Int) async throws {
        let until = ContinuousClock.now + .seconds(5)
        while sink.frames.withLock({ $0.count }) < count && ContinuousClock.now < until {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        try checkFrame(view, sink, scale, count: count)
    }

    private func checkFrame(_ view: PaneView, _ sink: Readback, _ scale: Int, count: Int) throws {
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

extension PaneSurfaceTests {
    @Test func physicalSurfacePresentsOnceScaledPixelsAndDeferredOrigin() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        view.onError = { Issue.record("Physical presentation failed: \($0)") }
        pane.writeOutput("Grid")
        func layer() throws -> CAMetalLayer {
            try #require(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer }.first)
        }
        for scale in [1, 2] {
            let sink = Readback()
            try view.showSurface(device: device, scale: scale) { layer in
                let drawable = try MetalDrawable(device: device, layer: layer)
                return { { source, commands in try sink.encode(drawable, source, commands) } }
            }
            let installed = try layer()
            let pixels = scale == 1 ? CGSize(width: 100, height: 63) : CGSize(width: 190, height: 126)
            #expect(installed.contentsScale == CGFloat(scale))
            #expect(installed.drawableSize == pixels)
            #expect(installed.frame == CGRect(x: 2, y: 3, width: scale == 1 ? 100 : 95, height: 63))
            let deadline = ContinuousClock.now + .seconds(5)
            while view.lastCursor == nil && ContinuousClock.now < deadline {
                view.displayTick()
                try await Task.sleep(for: .milliseconds(5))
            }
            try #require(view.lastCursor != nil)
            let image = try #require(sink.frames.withLock { $0.last })
            #expect(image.count == Int(pixels.width * pixels.height) * 4)
            #expect(Set(stride(from: 0, to: image.count, by: 4).map { image[$0] }).count > 1)
        }
        let previous = try layer()
        pane.writeOutput("\u{1b}[?2026hXY")
        view.setBoundsOrigin(CGPoint(x: 1.5, y: 4))
        #expect(try layer() === previous)
        pane.writeOutput("\u{1b}[?2026l")
        pane.display.request()
        let deadline = ContinuousClock.now + .seconds(5)
        while view.lastCursor?.x != 6 && ContinuousClock.now < deadline {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(try layer() === previous)
        #expect(try layer().frame.origin == CGPoint(x: 3.5, y: 7))
        #expect(view.lastCursor?.x == 6)
    }
}

extension PaneSurfaceTests {
    enum TransitionFailure: Equatable, Sendable { case resize, destination }

    @Test func physicalResizeRecoversOnNextSize() async throws {
        try await recoverAfterFailure(.resize)
    }

    @Test func physicalDestinationRecoversOnNextSize() async throws {
        try await recoverAfterFailure(.destination)
    }

    private func recoverAfterFailure(_ failure: TransitionFailure) async throws {
        let failResize = Mutex(failure == .resize)
        var switches = PaneTestSwitches()
        switches.resizeError = { grid in
            guard grid.cellWidth == 19 else { return nil }
            return failResize.withLock { pending in
                defer { pending = false }
                return pending ? EIO : nil
            }
        }
        let script = #"""
        stty raw -echo
        printf '\033]2;ready\007'
        read -rk1 tag
        size=$(/usr/bin/perl -e '
            my $s = pack("S4",0,0,0,0);
            ioctl(STDIN,\#(TIOCGWINSZ),$s) or die;
            print join(",", unpack("S4",$s))
        ')
        printf '\033]2;%s\007\033[2;4HX' "$size"
        exec /bin/sleep 60
        """#
        weak var retired: Pane?
        do {
            let pane = try Fixture.pane(Fixture.command(script), switches: switches)
            retired = pane
            defer { pane.close() }
            try #require(waitUntil { pane.title == "ready" })
            try await exerciseReplacement(pane, failure: failure)
        }
        // A surviving RenderWorker owns its pane even after the view has gone.
        let deadline = ContinuousClock.now + .seconds(5)
        while retired != nil && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(retired == nil)
    }

    private func exerciseReplacement(_ pane: Pane, failure: TransitionFailure) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let view = try physicalTestView(pane, scale: 1)
        view.onError = { Issue.record("Unexpected display failure: \($0)") }
        func pressCell() throws {
            let point = view.convert(CGPoint(x: 11, y: 8), to: nil)
            let press = try #require(NSEvent.mouseEvent(
                with: .leftMouseDown, location: point, modifierFlags: [], timestamp: 1,
                windowNumber: 0, context: nil, eventNumber: 1, clickCount: 1, pressure: 1
            ))
            view.mouseDown(with: press)
        }
        func layers() -> [CAMetalLayer] {
            view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer } ?? []
        }
        func presented(_ sink: Readback, column: Int, after count: Int = 0) async throws -> [UInt8] {
            let deadline = ContinuousClock.now + .seconds(5)
            while (view.lastCursor?.x != column || sink.frames.withLock({ $0.count <= count }))
                && ContinuousClock.now < deadline {
                view.displayTick()
                try await Task.sleep(for: .milliseconds(5))
            }
            try #require(view.lastCursor?.x == column)
            return try #require(sink.frames.withLock { $0.count > count ? $0.last : nil })
        }

        let first = Readback()
        try view.showSurface(device: device, scale: 1) { layer in
            let output = try MetalDrawable(device: device, layer: layer)
            return { { source, commands in try first.encode(output, source, commands) } }
        }
        let initial = try await presented(first, column: 0)
        try #require(initial.count == 100 * 63 * 4)
        let old = try #require(layers().first)
        let before = pane.geometry
        let next = Readback()
        let setupError = VTError.host("Injected destination setup failure")
        var rejected: CAMetalLayer?
        do {
            try view.showSurface(device: device, scale: 2) { layer in
                if failure == .destination && rejected == nil {
                    rejected = layer
                    throw setupError
                }
                let output = try MetalDrawable(device: device, layer: layer)
                return { { source, commands in try next.encode(output, source, commands) } }
            }
            Issue.record("Expected the first 2x transition to fail")
        } catch let error as VTError {
            let expected = failure == .resize ? VTError.host("TIOCSWINSZ failed: errno \(EIO)") : setupError
            #expect(error == expected)
        }
        if failure == .resize {
            #expect(pane.geometry == before)
            #expect(view.projection?.grid == before)
            #expect(view.projection?.scale == 1)
        } else {
            #expect(rejected === old)
            #expect(old.contentsScale == 1 && old.drawableSize == CGSize(width: 100, height: 63))
            let rect = view.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil)
            #expect(rect == .zero)
            try pressCell()
            #expect(try pane.gestureClickCount() == 0)
        }
        #expect(layers().count == 1 && layers().first === old)

        view.setFrameSize(CGSize(width: 109, height: 70))
        let grid = pane.geometry
        #expect(grid.cols == 11 && grid.rows == 3)
        #expect(grid.cellWidth == 19 && grid.cellHeight == 42)
        if failure == .resize { #expect(grid.revision == before.revision + 1) }
        #expect(view.projection?.grid == grid && view.projection?.scale == 2)
        try #require(layers().count == 1)
        let current = try #require(layers().first)
        #expect(current === old)
        try #require(current.contentsScale == 2 && current.drawableSize == CGSize(width: 209, height: 126))
        let recovered = try await presented(next, column: 0)
        #expect(recovered.count == 209 * 126 * 4)
        let rect = view.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil)
        #expect(rect == CGRect(x: 2, y: 3, width: 0, height: 21))
        let cell = view.firstRect(forCharacterRange: NSRange(location: 0, length: 1), actualRange: nil)
        #expect(cell == CGRect(x: 2, y: 3, width: 9.5, height: 21))

        let oldCount = first.frames.withLock { $0.count }
        let count = next.frames.withLock { $0.count }
        try pane.type("a", enter: false)
        let updated = try await presented(next, column: 4, after: count)
        #expect(pane.title == "3,11,209,126")
        #expect(view.lastCursor?.y == 1)
        #expect(updated != recovered)
        #expect(first.frames.withLock { $0.count } == oldCount)
        #expect(layers().count == 1 && layers().first === current)
        try pressCell()
        #expect(try pane.gestureClickCount() == 1)
        view.isHidden = true
        #expect(layers() == [current])
    }
}

extension PaneSurfaceTests {
    @Test func explicitResizeRetriesFailedSurfaceAfterCollapse() async throws {
        try await retryAfterCollapse(held: false)
    }

    @Test func heldResizeRetriesFailedSurfaceOnRelease() async throws {
        try await retryAfterCollapse(held: true)
    }

    private func retryAfterCollapse(held: Bool) async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let probe = ExecutorProbe()
        var switches = PaneTestSwitches()
        switches.probe = probe
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 60, switches: switches)
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane, scale: 1)
        let old = Readback(), next = Readback()
        var layers = [CAMetalLayer]()
        let failure = VTError.host("Injected explicit resize setup failure")
        var errors = [VTError]()
        view.onError = { error in
            if let error = error as? VTError { errors.append(error) }
            else { Issue.record("Unexpected error: \(error)") }
        }
        try view.showSurface(device: device, scale: 1) { layer in
            layers.append(layer)
            if layers.count == 2 { throw failure }
            let sink = layers.count == 1 ? old : next
            let output = try MetalDrawable(device: device, layer: layer)
            return { { source, commands in try sink.encode(output, source, commands) } }
        }
        let ready = ContinuousClock.now + .seconds(5)
        while view.lastCursor == nil && ContinuousClock.now < ready {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(view.lastCursor != nil && layers.count == 1)
        view.setFrameSize(.zero)
        try #require(layers[0].superlayer == nil && view.projection == nil)
        let count = old.frames.withLock { $0.count }
        let before = pane.geometry
        try #require(view.resizePhysical(columns: 12, rows: 4))
        let committed = pane.geometry
        try #require(errors == [failure] && layers.count == 2)
        #expect(committed.cols == 12 && committed.rows == 4 && committed.revision == before.revision + 1)
        #expect(view.frame.size == CGSize(width: 124, height: 90) && view.projection?.grid == committed)
        #expect(layers[1].superlayer == nil && view.lastCursor == nil)
        if held {
            let offset = probe.all.count
            pane.writeOutput("\u{1b}[?2026hX")
            try #require(pane.renderHoldActive)
            let deadline = ContinuousClock.now + .seconds(5)
            while !probe.all.dropFirst(offset).contains(where: { $0.call == "clean" }) && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(5))
            }
            try #require(probe.all.dropFirst(offset).contains { $0.call == "clean" })
            #expect(layers.count == 2 && next.frames.withLock { $0.isEmpty })
            pane.writeOutput("\u{1b}[?2026l")
            pane.display.request()
        }
        let deadline = ContinuousClock.now + .seconds(5)
        while view.lastCursor == nil && ContinuousClock.now < deadline {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(layers.count == 3)
        #expect(view.lastCursor?.x == (held ? 1 : 0))
        #expect(errors == [failure] && pane.geometry == committed && view.projection?.grid == committed)
        #expect(layers[2].drawableSize == CGSize(width: 120, height: 84))
        #expect(view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer } == [layers[2]])
        #expect(next.frames.withLock { !$0.isEmpty && $0.allSatisfy { $0.count == 120 * 84 * 4 } })
        #expect(old.frames.withLock { $0.count } == count)
    }
}

extension PaneSurfaceTests {
    @Test func retainedExitRedrawsFinalCellsAcrossPhysicalGridChanges() async throws {
        let starts = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: starts, withIntermediateDirectories: true)
        let launch = Fixture.command(#"""
            : > "$$" || exit 41
            read -rt 20 line || exit 42
            printf '\033[2J\033[H\033[?25l\033[38;2;0;255;0mDONE'
            exit 23
            """#, cwd: starts.path)
        let device = try #require(MTLCreateSystemDefaultDevice())
        var latest: Readback?
        let destination: PaneScreen.Destination = { layer in
            let drawable = try MetalDrawable(device: device, layer: layer)
            let sink = Readback()
            latest = sink
            return { { source, commands in try sink.encode(drawable, source, commands) } }
        }
        let view = try finishedPhysicalPane(launch) { _, view in
            view.onError = { Issue.record($0) }
            try view.showSurface(device: device, scale: 1, destination: destination)
            try view.pane.type("")
        }
        let pane = view.pane
        let pid = pane.childPID
        try #require(pane.exitStatus?.code == 23)
        func check(_ columns: Int, cell: Int, scale: Int) async throws {
            let layers = view.layer?.sublayers?.compactMap { $0 as? CAMetalLayer } ?? []
            let width = columns * cell
            try #require(layers.count == 1 && layers[0].drawableSize == CGSize(width: width, height: 84 * scale))
            let sink = try #require(latest)
            let deadline = ContinuousClock.now + .seconds(5)
            while (view.lastCursor?.x != 4 || sink.frames.withLock { $0.isEmpty }) && ContinuousClock.now < deadline {
                view.displayTick()
                await Task.yield()
            }
            try #require(view.lastCursor?.x == 4)
            let pixels = try #require(sink.frames.withLock { $0.last })
            try #require(pixels.count == width * 84 * scale * 4)
            var ink = Set<Int>()
            for i in stride(from: 0, to: pixels.count, by: 4) where Int(pixels[i + 1]) > Int(pixels[i]) + 60 {
                ink.insert(i / 4 / width / (21 * scale) * columns + i / 4 % width / cell)
            }
            #expect(ink == Set(0..<4))
            let frame = try pane.capture()
            #expect(frame.text.first == "DONE" && frame.geometryRevision == pane.geometry.revision)
            #expect(view.projection?.grid == pane.geometry && view.projection?.scale == scale)
            #expect(pane.geometry.cols == columns && pane.geometry.rows == 4)
        }
        try await check(16, cell: 10, scale: 1)
        view.isHidden = true
        view.setFrameSize(CGSize(width: 190, height: 84))
        do { try view.showSurface(device: device, scale: 2, destination: destination) } catch { Issue.record(error) }
        view.isHidden = false
        try await check(20, cell: 19, scale: 2)
        let revision = pane.geometry.revision
        view.setFrameSize(CGSize(width: 209, height: 84))
        try await check(22, cell: 19, scale: 2)
        #expect(pane.geometry.revision != revision)
        #expect(pane.childPID == pid && pane.exitStatus?.code == 23)
        #expect(try FileManager.default.contentsOfDirectory(atPath: starts.path) == [String(pid)])
    }

    @Test func explicitPaneCloseStillRejectsPhysicalRefitting() throws {
        let view = try finishedPhysicalPane(Fixture.command("read -rt 20 line")) { session, _ in
            session.requestClose()
        }
        let before = view.projection
        #expect(throws: VTError.host("Cannot resize a closed PTY")) { try view.fitPhysical(scale: 2) }
        #expect(view.projection == before && view.pane.geometry == before?.grid)
    }

    private func finishedPhysicalPane(_ launch: LaunchSpec, end: (PaneLifetime, PaneView) throws -> Void) throws -> PaneView {
        let data = try Fixture.font()
        let layout = try #require(try PhysicalPaneLayout(data: data, points: 16, scale: 1,
            size: CGSize(width: 160, height: 84), insets: .init()))
        let closed = DispatchSemaphore(value: 0)
        let (session, pane) = try PaneLifetime.open(.init(launch: launch, identity: Fixture.identity),
            initialFit: layout.geometry, host: DispatchQueue(label: "test.physical.exit")) { status in
                if status != nil { closed.signal() }
            }
        defer { session.requestClose() }
        let view = PaneView(pane: pane, initial: layout)
        try end(session, view)
        try #require(closed.wait(timeout: .now() + 10) == .success)
        return view
    }
}
