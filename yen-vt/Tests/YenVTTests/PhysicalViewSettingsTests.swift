import AppKit
import CoreText
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct PhysicalViewSettingsTests {
    private let size = CGSize(width: 320, height: 63)

    private func mono(_ italic: Bool = false) throws -> Data {
        let library = try #require(FileManager.default.urls(for: .libraryDirectory, in: .systemDomainMask).first)
        return try Data(contentsOf: library.appending(component: "Fonts")
            .appending(component: italic ? "SFNSMonoItalic.ttf" : "SFNSMono.ttf"))
    }

    private func snapshot(_ bold: Int = 750) throws -> PhysicalPaneSettings {
        let file = ConfigurationFile("""
            font-feature=-calt
            font-variation=wght=425
            font-variation-bold=wght=\(bold)
            font-variation-italic=wght=535
            font-variation-bold-italic=wght=710
            """, source: "physical")
        try #require(file.errors.isEmpty)
        let italic = try mono(true)
        return try PhysicalPaneSettings(features: file.fontFeatures,
            styles: .init(variations: file.fontVariations, bold: mono(), italic: italic, boldItalic: italic))
    }

    @Test func physicalViewSnapshotMeasuresTheInitialGridAndSurvivesDeferredScale() throws {
        let bytes = try mono(), settings = try snapshot()
        let initial = try #require(try PhysicalPaneLayout(data: bytes, points: 16, scale: 1, size: size,
                                                         insets: .init(), settings: settings))
        let grid = initial.geometry.grid
        var config = PaneConfiguration(launch: Fixture.command("exec /bin/sleep 60"), cols: grid.cols,
                                       rows: grid.rows, identity: Fixture.identity, renderHoldTimeout: 60)
        config.initialCellPixels = (grid.cellWidth, grid.cellHeight)
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane, initial: initial)
        try #require(view.window == nil && pane.geometry == grid && grid.revision == 0)
        func verify(_ scale: Int) throws {
            let face = try #require(view.physical?.font)
            let reference = try PhysicalFont(data: bytes, points: 16, scale: scale, features: settings.features,
                                             variations: settings.styles.variations)
            let axes = try #require(CTFontCopyVariation(face.font) as? [UInt32: Double])
            #expect(axes[0x77676874] == 425)
            #expect(face.settings == reference.settings)
            #expect(face.styles == settings.styles)
            #expect(face.displayScale == scale)
            #expect(CTFontGetSize(face.font) == CGFloat(16 * scale))
            #expect(view.projection?.grid == pane.geometry)
            #expect(Int(pane.geometry.cellWidth) == reference.width && Int(pane.geometry.cellHeight) == reference.height)
        }
        try verify(1)
        pane.writeOutput("\u{1b}[?2026h")
        try view.fitPhysical(scale: 2)
        try #require(pane.renderHoldActive && pane.geometry == grid)
        try verify(1)
        pane.writeOutput("\u{1b}[?2026l")
        view.completed(try pane.capture(), projection: initial.geometry, success: false)
        try verify(2)
        try view.fitPhysical(scale: 1)
        try verify(1)
        #expect(pane.geometry.revision == 2)
    }

    @Test func physicalViewSnapshotRejectsInvalidFeaturesBeforeChangingTheGrid() throws {
        let data = try mono()
        let file = ConfigurationFile("font-feature=cv01=2147483648", source: "invalid")
        let settings = PhysicalPaneSettings(features: file.fontFeatures)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let before = pane.geometry
        #expect(throws: FontFeatureError.valueOutOfRange(index: 0, value: 2147483648)) {
            _ = try PhysicalPaneLayout(data: data, points: 16, scale: 1, size: size, insets: .init(), settings: settings)
        }
        #expect(throws: FontFeatureError.valueOutOfRange(index: 0, value: 2147483648)) {
            _ = try PaneView(pane: pane, physicalData: data, points: 16, scale: 1, size: size, settings: settings)
        }
        #expect(pane.geometry == before)
    }
}

private final class PhysicalSurfacePixels: Sendable {
    let frames = Mutex<[[UInt8]]>([])

    // Only the completed command buffer reads this texture.
    private struct Output: @unchecked Sendable {
        let texture: any MTLTexture
    }

    func encode(_ source: any MTLTexture, _ commands: any MTLCommandBuffer) throws {
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
            width: source.width, height: source.height, mipmapped: false)
        desc.storageMode = .shared
        let output = Output(texture: try #require(source.device.makeTexture(descriptor: desc)))
        let blit = try #require(commands.makeBlitCommandEncoder())
        blit.copy(from: source, to: output.texture)
        blit.endEncoding()
        commands.addCompletedHandler { [self] buffer in
            guard buffer.status == .completed else { return }
            let width = output.texture.width, height = output.texture.height
            var rgba = [UInt8](repeating: 0, count: width * height * 4)
            output.texture.getBytes(&rgba, bytesPerRow: width * 4, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
            frames.withLock { $0.append(rgba) }
        }
    }

    @MainActor
    func image(_ view: PaneView? = nil, after count: Int = 0) async throws -> [UInt8] {
        let deadline = ContinuousClock.now + .seconds(10)
        while frames.withLock({ $0.count <= count }) && ContinuousClock.now < deadline {
            view?.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        return try #require(frames.withLock { $0.count > count ? $0.last : nil })
    }
}

extension PhysicalViewSettingsTests {
    private func writeSpans(_ pane: Pane) {
        pane.writeOutput("\u{1b}[?25l H->  \u{1b}[1m H->  \u{1b}[0;3m H->  \u{1b}[1m H->  \u{1b}[0m")
    }

    /// The surface covers the whole view, so the reference frame has the view's padding.
    private func reference(_ view: PaneView, _ device: any MTLDevice, _ bytes: Data, _ scale: Int,
                           _ settings: PhysicalPaneSettings, points: CGFloat) async throws -> [UInt8] {
        let sink = PhysicalSurfacePixels()
        let presenter = try GlyphPresenter(device: device, physicalData: bytes, points: points, features: settings.features,
                                           styles: { settings.styles })
        var frame = try view.pane.capture()
        frame.margins = try #require(view.projection).margins
        try #require(frame.cols >= 24 && frame.lines[0].cells[19].flags & 3 == 3)
        try presenter.submit(frame, scale: scale, output: sink.encode) { error in
            if let error { Issue.record("Reference failed \(error)") }
        }
        return try await sink.image()
    }

    private func differences(_ a: [UInt8], _ b: [UInt8], in view: PhysicalViewGeometry) throws -> [Int] {
        let grid = view.grid, margins = view.margins
        let width = Int(grid.widthPixels) + margins.left + margins.right
        try #require(a.count == b.count && a.count == width * (Int(grid.heightPixels) + margins.top + margins.bottom) * 4)
        var changed = [Int](repeating: 0, count: 5)
        for pixel in 0..<(a.count / 4) {
            let offset = pixel * 4
            if !a[offset..<(offset + 4)].elementsEqual(b[offset..<(offset + 4)]) {
                let x = pixel % width - margins.left, y = pixel / width - margins.top
                let inside = (0..<Int(grid.cellHeight)).contains(y) && x >= 0
                changed[inside ? min(x / (6 * Int(grid.cellWidth)), 4) : 4] += 1
            }
        }
        return changed
    }

    private func check(_ pixels: [UInt8], view: PaneView, device: any MTLDevice, bytes: Data,
                       scale: Int, settings: PhysicalPaneSettings, points: CGFloat = 16) async throws {
        let expected = try await reference(view, device, bytes, scale, settings, points: points)
        let delta = try differences(pixels, expected, in: #require(view.projection))
        #expect(delta == [0, 0, 0, 0, 0], "reference at \(scale)x")
        #expect(view.projection?.scale == scale && view.projection?.grid == view.pane.geometry)
    }

    @Test func physicalViewSettingsReachSurfaceRecoveryAndReplacement() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let data = try mono(), settings = try snapshot()
        let layout = try #require(try PhysicalPaneLayout(data: data, points: 16, scale: 1, size: size,
                                                        insets: .init(), settings: settings))
        let grid = layout.geometry.grid
        var config = PaneConfiguration(launch: Fixture.command("exec /bin/sleep 60"), cols: grid.cols,
                                       rows: grid.rows, identity: Fixture.identity)
        config.initialCellPixels = (grid.cellWidth, grid.cellHeight)
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane, initial: layout)
        view.onError = { Issue.record("Unexpected view error \($0)") }
        writeSpans(pane)
        let first = PhysicalSurfacePixels()
        try view.showSurface(device: device, scale: 1) { _ in { first.encode } }
        let original = try await first.image(view)
        try await check(original, view: view, device: device, bytes: data, scale: 1, settings: settings)
        let old = try #require(view.layer?.sublayers?.first as? CAMetalLayer)
        let second = PhysicalSurfacePixels()
        let failure = VTError.host("Destination unavailable")
        var attempts = 0
        do {
            try view.showSurface(device: device, scale: 2) { _ in
                attempts += 1
                if attempts == 1 { throw failure }
                return { second.encode }
            }
            Issue.record("The first 2x destination should fail")
        } catch let error as VTError { #expect(error == failure) }
        #expect(old.superlayer != nil)
        let recovered = try await second.image(view)
        #expect(attempts == 2 && view.layer?.sublayers == [old])
        try await check(recovered, view: view, device: device, bytes: data, scale: 2, settings: settings)
        let count = second.frames.withLock { $0.count }
        view.setBoundsOrigin(CGPoint(x: 1, y: 2))
        let moved = try await second.image(view, after: count)
        #expect(attempts == 3 && moved.elementsEqual(recovered))
        try await check(moved, view: view, device: device, bytes: data, scale: 2, settings: settings)
        let last = PhysicalSurfacePixels()
        try view.showSurface(device: device, scale: 1) { _ in { last.encode } }
        let returned = try await last.image(view)
        #expect(returned.elementsEqual(original))
        try await check(returned, view: view, device: device, bytes: data, scale: 1, settings: settings)
    }

    @Test func physicalViewSnapshotKeepsStylesAcrossPaneFeatureOverrideAndReset() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let data = try #require(InkFixture.cases().first).data
        let settings = try snapshot()
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try PaneView(pane: pane, physicalData: data, points: 16, scale: 1, size: size, settings: settings)
        view.onError = { Issue.record("Unexpected view error \($0)") }
        let grid = pane.geometry
        let sink = PhysicalSurfacePixels()
        writeSpans(pane)
        try view.showSurface(device: device, scale: 1) { _ in { sink.encode } }
        let first = try await sink.image(view)
        try await check(first, view: view, device: device, bytes: data, scale: 1, settings: settings)
        var enabled = settings
        enabled.features = ConfigurationFile("font-feature=+calt", source: "override").fontFeatures
        try pane.applyFontFeatures(enabled.features)
        let changed = try await sink.image(view, after: 1)
        try await check(changed, view: view, device: device, bytes: data, scale: 1, settings: enabled)
        let delta = try differences(first, changed, in: #require(view.projection))
        #expect(delta[0] > 0 && delta.dropFirst().allSatisfy { $0 == 0 })
        try pane.applyFontFeatures(.init())
        let reset = try await sink.image(view, after: 2)
        #expect(reset.elementsEqual(first))
        #expect(pane.geometry == grid && pane.currentFont.features == nil)
        try await check(reset, view: view, device: device, bytes: data, scale: 1, settings: settings)
    }
}

extension PhysicalViewSettingsTests {
    @Test func physicalViewStyleOnlyReplacementChangesExactlyTheRequestedSpan() async throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let data = try mono()
        var projection: PhysicalViewGeometry?
        func draw(_ settings: PhysicalPaneSettings, first: Bool) async throws -> [UInt8] {
            let view = try PaneView(pane: pane, physicalData: data, points: 16, scale: 1, size: size, settings: settings)
            view.onError = { Issue.record("Unexpected view error \($0)") }
            if first { writeSpans(pane) }
            let sink = PhysicalSurfacePixels()
            try view.showSurface(device: device, scale: 1) { _ in { sink.encode } }
            let pixels = try await sink.image(view)
            try await check(pixels, view: view, device: device, bytes: data, scale: 1, settings: settings)
            projection = view.projection
            view.isHidden = true
            return pixels
        }
        let first = try await draw(snapshot(475), first: true)
        let grid = pane.geometry
        let other = try await draw(snapshot(835), first: false)
        let delta = try differences(first, other, in: #require(projection))
        #expect(delta[1] > 0 && delta[0] == 0 && delta.dropFirst(2).allSatisfy { $0 == 0 })
        #expect(grid == pane.geometry && pane.currentFont.features == nil)
    }
}

extension PhysicalViewSettingsTests {
    @Test func invalidAlternateFacesLeaveTheCurrentPaneUntouched() throws {
        let bytes = try mono()
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let before = pane.geometry
        let variants: [PhysicalFont.Styles] = [.init(bold: Data()), .init(italic: Data()), .init(boldItalic: Data())]
        for styles in variants {
            let settings = PhysicalPaneSettings(styles: styles)
            #expect(throws: VTError.self) {
                _ = try PhysicalPaneLayout(data: bytes, points: 16, scale: 1, size: size,
                                           insets: .init(), settings: settings)
            }
            #expect(throws: VTError.self) {
                _ = try PaneView(pane: pane, physicalData: bytes, points: 16, scale: 2, size: size, settings: settings)
            }
            #expect(pane.geometry == before)
        }
    }
}

extension PhysicalViewSettingsTests {
    // The engine changes the font of a live surface and keeps drawing on it (src/Surface.zig setFontSize).
    @Test func visiblePaneDrawsANewPointSizeOnTheSameLayer() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let data = try mono(), settings = try snapshot()
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try PaneView(pane: pane, physicalData: data, points: 16, scale: 1, size: size, settings: settings)
        view.onError = { Issue.record("Unexpected view error \($0)") }
        writeSpans(pane)
        let sink = PhysicalSurfacePixels()
        try view.showSurface(device: device, scale: 1) { _ in { sink.encode } }
        try await check(try await sink.image(view), view: view, device: device, bytes: data, scale: 1, settings: settings)
        let layer = try #require(view.layer?.sublayers?.first), before = pane.geometry
        let small = try settings.measure(data: data, points: 11, scale: 1)
        let count = sink.frames.withLock { $0.count }
        try view.apply(data: data, points: 11, settings: settings, insets: .init(), balance: .false)
        let pixels = try await sink.image(view, after: count)
        #expect(pane.geometry.cellWidth == UInt32(small.width) && pane.geometry.cellHeight == UInt32(small.height))
        #expect(pane.geometry.cols > before.cols && view.layer?.sublayers == [layer])
        try await check(pixels, view: view, device: device, bytes: data, scale: 1, settings: settings, points: 11)
    }

    @Test func slowFrameOfTheOldGridNeverReachesTheResizedLayer() async throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let data = try mono(), settings = try snapshot()
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close(grace: 0) }
        let view = try PaneView(pane: pane, physicalData: data, points: 16, scale: 1, size: size, settings: settings)
        view.onError = { Issue.record("Unexpected view error \($0)") }
        writeSpans(pane)
        let release = DispatchSemaphore(value: 0), waiting = Mutex(false), late = Mutex(0)
        let sink = PhysicalSurfacePixels()
        var installs = 0
        try view.showSurface(device: device, scale: 1) { _ in
            installs += 1
            guard installs == 1 else { return { sink.encode } }
            return {
                waiting.withLock { $0 = true }
                _ = release.wait(timeout: .now() + 10)
                return { _, _ in late.withLock { $0 += 1 } }
            }
        }
        defer { release.signal() }
        for _ in 0..<1000 where !waiting.withLock({ $0 }) {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(waiting.withLock { $0 })
        view.setFrameSize(CGSize(width: size.width, height: size.height * 2))
        let pixels = try await sink.image(view)
        try await check(pixels, view: view, device: device, bytes: data, scale: 1, settings: settings)
        release.signal()
        try await Task.sleep(for: .milliseconds(200))
        #expect(installs == 2 && late.withLock { $0 } == 0)
    }
}
