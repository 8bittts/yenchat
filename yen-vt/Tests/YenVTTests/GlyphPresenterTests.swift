import CoreText
import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

struct GlyphPresenterTests {
    private enum Failure: Error { case interrupted, timeout }

    @Test func interruptedUploadsMatchFirstDraw() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 24, rows: 8)
        defer { pane.close() }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let presenter = try GlyphPresenter(device: device, font: .systemMonospaced)
        for scale in [1, 2] {
            pane.writeOutput("abc")
            _ = try pixels(try pane.capture(), scale, presenter)
            pane.writeOutput(scale == 1 ? "Wi" : "qj")
            let frame = try pane.capture()
            do {
                try presenter.submit(frame, scale: scale, output: { _, _ in throw Failure.interrupted },
                                     complete: { _ in Issue.record("Interrupted encoding completed") })
                Issue.record("Interrupted encoding did not throw")
            } catch Failure.interrupted {}
            let reference = try GlyphPresenter(device: device, font: .systemMonospaced)
            let expected = try pixels(frame, scale, reference)
            let actual = try pixels(try pane.capture(), scale, presenter)
            #expect(actual == expected)
            #expect(actual.count == frame.rows * frame.cellHeight * frame.cols * frame.cellWidth * scale * scale * 4)
            try pane.resize(cols: 32, rows: 9)
            let resized = try pane.capture()
            let fresh = try GlyphPresenter(device: device, font: .systemMonospaced)
            let next = try pixels(resized, scale, presenter)
            let full = try pixels(resized, scale, fresh)
            #expect(next == full)
        }
    }

    func pixels(_ frame: FrameModel, _ scale: Int, _ presenter: GlyphPresenter) throws -> [UInt8] {
        let done = DispatchSemaphore(value: 0)
        let error = Mutex<Error?>(nil)
        var copy: (any MTLTexture)?
        try presenter.submit(frame, scale: scale, output: { source, commands in
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
                width: source.width, height: source.height, mipmapped: false)
            descriptor.storageMode = .shared
            let target = try #require(source.device.makeTexture(descriptor: descriptor))
            let blit = try #require(commands.makeBlitCommandEncoder())
            blit.copy(from: source, to: target)
            blit.endEncoding()
            copy = target
        }, complete: { result in
            error.withLock { $0 = result }
            done.signal()
        })
        guard done.wait(timeout: .now() + 10) == .success else { throw Failure.timeout }
        if let failure = error.withLock({ $0 }) { throw failure }
        let target = try #require(copy)
        var data = [UInt8](repeating: 0, count: target.width * target.height * 4)
        target.getBytes(&data, bytesPerRow: target.width * 4, from: MTLRegionMake2D(0, 0, target.width, target.height), mipmapLevel: 0)
        return data
    }
}

extension GlyphPresenterTests {
    private func featurePane() throws -> Pane {
        let data = try Fixture.font()
        let spec = try #require(FontSpec(face: data, size: 13))
        let config = PaneConfiguration(launch: Fixture.command("exec /bin/sleep 60"), cols: 12, rows: 3,
                                       font: spec, identity: Fixture.identity)
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        pane.writeOutput("\u{1b}[?25l->\r\n🙂")
        return pane
    }

    private func features(_ text: String) -> FontFeatureSetting {
        ConfigurationFile(text, source: "fixture/config.yen").fontFeatures
    }

    @Test func cleanFrameRedrawsAfterChangingAlternatesAndResetting() throws {
        let pane = try featurePane()
        defer { pane.close() }
        let device = try #require(MTLCreateSystemDefaultDevice())
        let presenter = try GlyphPresenter(device: device, pane: pane)
        _ = try pane.capture()
        let frame = try pane.capture()
        for scale in [1, 2] {
            let arrow = try pixels(frame, scale, presenter)
            let separate = try pane.draw(frame, scale: CGFloat(scale)).rgba
            #expect(!arrow.elementsEqual(separate))
            try pane.applyFontFeatures(features("font-feature=+calt\nfont-feature=-calt"))
            let off = try pixels(frame, scale, presenter)
            #expect(off.elementsEqual(separate))
            let fresh = try GlyphPresenter(device: device, pane: pane)
            #expect(try pixels(frame, scale, fresh).elementsEqual(off))
            try pane.applyFontFeatures(features("font-feature=-calt\nfont-feature="))
            #expect(try pixels(frame, scale, presenter).elementsEqual(arrow))
        }
    }

    @Test func repeatedSettingsReuseTheDrawerAndKeepFallback() throws {
        let pane = try featurePane()
        defer { pane.close() }
        let reference = ReferenceRenderer(pane)
        let original = reference.drawer
        let frame = try pane.capture()
        let start = try reference.draw(frame)
        try pane.applyFontFeatures(features("theme=Nord"))
        #expect(reference.drawer.caches === original.caches)
        try pane.applyFontFeatures(features("font-feature=-calt"))
        #expect(pane.currentFont != original.font)
        let off = reference.drawer
        #expect(off.caches !== original.caches)
        #expect(GlyphRun.shape("->", font: off.font.font(bold: false, italic: false)).isEmpty)
        #expect(try reference.draw(frame).rgba.elementsEqual(start.rgba))
        try pane.applyFontFeatures(features("font-feature=+calt,-calt"))
        #expect(pane.currentFont == off.font)
        #expect(reference.drawer.caches === off.caches)
        try pane.applyFontFeatures(features("font-feature=-calt,+calt"))
        #expect(pane.currentFont != off.font)
        let enabled = reference.drawer
        #expect(GlyphRun.shape("->", font: enabled.font.font(bold: false, italic: false)) == [1742, 881])
    }

    @Test func invalidFeaturesFailAtomicallyBeforeReachingCoreText() throws {
        let pane = try featurePane()
        defer { pane.close() }
        let reference = ReferenceRenderer(pane)
        let original = reference.drawer
        #expect(features("font-feature=abcé").resolved(includingDefaults: false).isEmpty)
        for bad in ["éé", "abé", "a\0bc", "a\tbc", "xy\u{7f}z"] {
            #expect(throws: FontFeatureError.invalidTag(index: 1)) {
                try pane.applyFontFeatures(features("font-feature=-calt," + bad))
            }
        }
        for n: UInt32 in [2147483648, 4294967295] {
            #expect(throws: FontFeatureError.valueOutOfRange(index: 0, value: n)) {
                try pane.applyFontFeatures(features("font-feature=cv01=\(n)"))
            }
        }
        #expect(pane.currentFont == original.font)
        #expect(reference.drawer.caches === original.caches)
    }

    @Test func featureChangeWakesIdlePane() throws {
        let pane = try featurePane()
        defer { pane.close() }
        let wake = DispatchSemaphore(value: 0)
        let masks = Mutex<[[UInt8]]>([])
        let worker = RenderWorker(pane: pane, requestDisplay: { wake.signal() },
            failed: { error in Issue.record("Redraw failed \(error)") }) { frame, complete in
            let page = try GlyphPage(font: pane.currentFont, scale: 2)
            _ = try page.layout(frame, previous: nil)
            let pixels = page.pending.filter { !$0.tile.intrinsicColor }.flatMap(\.pixels)
            #expect(pixels.contains { $0 != 0 })
            masks.withLock { $0.append(pixels) }
            complete(nil)
        }
        defer { worker.stop() }
        func settle() throws {
            try #require(wake.wait(timeout: .now() + 3) == .success)
            #expect(!worker.offer())
        }
        try settle()
        try pane.applyFontFeatures(features("font-feature=+calt\nfont-feature=-calt"))
        try settle()
        try pane.applyFontFeatures(features("font-feature=-calt"))
        #expect(wake.wait(timeout: .now() + 0.1) == .timedOut)
        try pane.applyFontFeatures(features("font-feature="))
        try settle()
        let frames = masks.withLock { $0 }
        try #require(frames.count == 3)
        #expect(!frames[0].elementsEqual(frames[1]))
        #expect(frames[0].elementsEqual(frames[2]))
    }

    @Test func featureDefaultsAndCustomDrawer() throws {
        let base = try featurePane()
        defer { base.close() }
        let reference = ReferenceRenderer(base)
        let original = reference.drawer
        let custom = ReferenceRenderer(base, drawer: original)
        try custom.applyFontFeatures(features("theme=Nord"))
        #expect(throws: ReferenceRenderer.Failure.customDrawer) {
            try custom.applyFontFeatures(features("font-feature=-calt"))
        }
        #expect(base.currentFont == base.configuration.font)
        try base.applyFontFeatures(features("font-feature=-liga,-calt"))
        let disabled = reference.drawer
        #expect(base.currentFont != original.font)
        #expect(custom.drawer.font == original.font)
        #expect(custom.drawer.caches === original.caches)
        try base.applyFontFeatures(features("font-feature=-calt"))
        let standard = reference.drawer
        #expect(disabled.font != standard.font)
        try base.applyFontFeatures(features("font-feature=+liga,-calt"))
        #expect(base.currentFont == standard.font)
        #expect(reference.drawer.caches === standard.caches)
    }

    @Test func orderedCoreTextFeatures() throws {
        let pane = try featurePane()
        defer { pane.close() }
        let base = pane.configuration.font.font(bold: false, italic: false)
        for text in ["+calt,-calt", "-calt,+calt", "-liga,-calt,ZZZZ,cv01=2147483647"] {
            let setting = features("font-feature=" + text)
            let ordered: [[String: Any]] = try setting.resolved().map { item in
                let tag = try #require(String(bytes: item.tag, encoding: .ascii))
                let value = try #require(Int32(exactly: item.value))
                return [kCTFontOpenTypeFeatureTag as String: tag, kCTFontOpenTypeFeatureValue as String: value]
            }
            let attrs = CTFontDescriptorCreateWithAttributes([kCTFontFeatureSettingsAttribute: ordered] as CFDictionary)
            let expected = CTFontCreateCopyWithAttributes(base, 13, nil, attrs)
            try pane.applyFontFeatures(setting)
            let actual = pane.currentFont.font(bold: false, italic: false)
            #expect(GlyphRun.shape("->", font: actual) == GlyphRun.shape("->", font: expected))
        }
    }
}

extension GlyphPresenterTests {
    @Test func physicalInkReadback() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let fixtures = try InkFixture.cases()
        for points in [13, 16] {
            let pair = fixtures.filter { $0.points == points }
            let first = try #require(pair.first)
            let presenter = try GlyphPresenter(device: device, physicalData: first.data, points: CGFloat(points))
            for f in pair + [first] {
                let frame = f.frame(decorated: true)
                let bytes = try pixels(frame, f.scale, presenter)
                let width = f.w * frame.cols
                try #require(bytes.count == width * f.h * frame.rows * 4)
                func color(_ x: Int, _ y: Int) -> RGB {
                    let i = (y * width + x) * 4
                    return RGB(bytes[i], bytes[i + 1], bytes[i + 2])
                }
                let mask = try f.reference(77)
                let arrow = try f.reference(62, arrow: true)
                for y in 0..<f.h {
                    for x in 0..<(3 * f.w) {
                        let a = x < f.w ? mask[y * f.w + x] : arrow[2 * y * f.w + x - f.w]
                        #expect(color(x, y) == RGB(a, a, a))
                    }
                    let under = (f.underline..<(f.underline + f.scale)).contains(y)
                    let strike = (f.strike..<(f.strike + f.scale)).contains(y)
                    let expected = under ? RGB(255, 0, 0) : (strike ? frame.foreground : frame.background)
                    #expect(color(f.w + 1, f.h + y) == expected)
                    #expect(color(3 * f.w, f.h + y) == (y == f.underline ? RGB(0, 255, 0) : frame.background))
                }
                #expect(try pixels(frame, f.scale, presenter) == bytes)
            }
        }
    }
}

extension GlyphPresenterTests {
    @Test func physicalFeaturesFollowPaneOnCleanFrame() throws {
        let pane = try featurePane()
        defer { pane.close() }
        let data = try #require(try InkFixture.cases().first).data
        let resolve = try GlyphPresenter.physicalRaster(physicalData: data, points: 13, pane: pane)
        let frame = try pane.capture()
        let original = try resolve(1, nil)
        let arrow = try GlyphPage(raster: original).ligatures(frame.lines[0], cursor: nil)
        try #require(!arrow.isEmpty)
        try pane.applyFontFeatures(features("font-feature=-calt"))
        let clean = try pane.capture()
        try #require(clean.dirty == "clean")
        let changed = try resolve(1, original)
        for raster in [changed, try resolve(1, nil)] {
            let page = try GlyphPage(raster: raster)
            #expect(try page.ligatures(clean.lines[0], cursor: nil).isEmpty)
        }
        try pane.applyFontFeatures(.init())
        let restored = try GlyphPage(raster: resolve(1, changed))
        #expect(try restored.ligatures(clean.lines[0], cursor: nil) == arrow)
    }
}
