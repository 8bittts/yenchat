import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

struct DisabledFaceTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let variations = """
        font-variation=wght=425
        font-variation-bold=wght=780
        font-variation-italic=wght=510
        font-variation-bold-italic=wght=725
        """
    private let keys = ["font-style-bold", "font-style-italic", "font-style-bold-italic"]

    private func mono(_ italic: Bool = false) throws -> Data {
        let library = try #require(FileManager.default.urls(for: .libraryDirectory, in: .systemDomainMask).first)
        let file = italic ? "SFNSMonoItalic.ttf" : "SFNSMono.ttf"
        return try Data(contentsOf: library.appending(component: "Fonts").appending(component: file))
    }

    private func settings(_ text: String, matched: Bool = true) throws -> PhysicalPaneSettings {
        let file = ConfigurationFile(variations + "\n" + text, source: "faces")
        try #require(file.errors.isEmpty)
        guard matched else { return PhysicalPaneSettings(configuration: file) }
        let italic = try mono(true)
        return PhysicalPaneSettings(configuration: file, bold: try mono(), italic: italic, boldItalic: italic)
    }

    @Test func disabledRolesDrawTheRegularFaceAndLeaveTheOtherSpansAlone() throws {
        let data = try mono()
        for scale in [1, 2] {
            let base = try settings("").measure(data: data, points: 16, scale: scale)
            let compact = "H\u{1b}[1mH\u{1b}[0;3mH\u{1b}[1mH"
            let spaced = "H \u{1b}[1mH \u{1b}[0;3mH \u{1b}[1mH"
            let output = "\u{1b}[?25l" + compact + "\u{1b}[0m\r\n" + spaced
            var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                           identity: Fixture.identity)
            config.initialCellPixels = (UInt32(base.width), UInt32(base.height))
            let pane = try Pane(configuration: config, sink: EventRecorder().sink)
            defer { #expect(pane.close() != nil) }
            try #require(waitUntil { pane.title == "ready" })
            let frame = try pane.capture()
            try #require(frame.lines[0].text == "HHHH")
            try #require(frame.lines[0].cells.prefix(4).map { $0.flags & 3 } == [0, 1, 2, 3])

            try #require(frame.lines[1].text == "H H H H")
            func pixels(_ settings: PhysicalPaneSettings, _ input: FrameModel) throws -> Bitmap {
                let face = try settings.measure(data: data, points: 16, scale: scale)
                try #require(face.width == base.width && face.height == base.height)
                return try Screen(face).readback(input)
            }
            let ordinary = try settings("")
            let original = try pixels(ordinary, frame)
            func reference(_ columns: [Int]) throws -> Bitmap {
                var control = frame
                for i in columns {
                    control.lines[0].cells[i].flags &= ~3
                    control.lines[1].cells[i * 2].flags &= ~3
                }
                return try pixels(ordinary, control)
            }
            for (i, key) in keys.enumerated() {
                let option = key + "=false"
                let expected = try reference([i + 1])
                try #require(!expected.rgba.elementsEqual(original.rgba))
                let disabled = try pixels(settings(option), frame)
                #expect(disabled.rgba.elementsEqual(expected.rgba), "\(option) at \(scale)x")
                let restored = try pixels(settings(option + "\n" + key + "=default"), frame)
                #expect(restored.rgba.elementsEqual(original.rgba))
            }
            let all = keys.map { $0 + "=false" }.joined(separator: "\n")
            let fallback = try pixels(settings(all, matched: false), frame)
            let plain = try reference([1, 2, 3])
            #expect(fallback.rgba.elementsEqual(plain.rgba))
        }
    }

    @Test func changingOnlyTheDisabledRoleInvalidatesCachedStyles() throws {
        let data = try mono()
        let initial = try settings("").styles
        let state = Mutex(initial)
        let raster = try GlyphPresenter.physicalRaster(physicalData: data, points: 16,
                                                        styles: { state.withLock { $0 } })
        let enabled = try raster(1, nil)
        func masks(_ input: GlyphRaster) throws -> [[UInt8]] {
            let page = try GlyphPage(raster: input)
            return try (UInt16(0)...3).map { flags in
                let tile = try page.tile("H", flags: flags)
                let mask = try #require(page.pending.first { $0.tile == tile }).pixels
                try #require(mask.contains { $0 != 0 })
                return mask
            }
        }
        let original = try masks(enabled)
        try #require(Set(original).count == 4)
        for (i, key) in keys.enumerated() {
            let disabled = try settings(key + "=false").styles
            state.withLock { $0 = disabled }
            let next = try raster(1, enabled)
            var expected = original
            expected[i + 1] = original[0]
            #expect(try masks(next) == expected)
            #expect(next != enabled)
            #expect(try raster(1, next) == next)
            state.withLock { $0 = initial }
            let restored = try raster(1, next)
            #expect(restored != next)
            #expect(try masks(restored) == original)
        }
    }

    @Test func togglingDisabledStylesRepaintsUnchangedText() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let data = try mono()
        let original = try settings("")
        let output = "\u{1b}[?25lH \u{1b}[1mH \u{1b}[0;3mH \u{1b}[1mH"
        for scale in [1, 2] {
            let face = try original.measure(data: data, points: 16, scale: scale)
            var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                           identity: Fixture.identity)
            config.initialCellPixels = (UInt32(face.width), UInt32(face.height))
            let pane = try Pane(configuration: config, sink: EventRecorder().sink)
            defer { #expect(pane.close() != nil) }
            try #require(waitUntil { pane.title == "ready" })
            let initial = try pane.capture()
            try #require(initial.lines[0].text == "H H H H")
            let frame = try pane.capture()
            try #require(frame.dirty == "clean")
            let state = Mutex(original.styles)
            let presenter = try GlyphPresenter(device: device, physicalData: data, points: 16,
                                               styles: { state.withLock { $0 } })
            let helper = GlyphPresenterTests()
            let start = try helper.pixels(initial, scale, presenter)
            var last = start
            for disabled in [2, 1, 3, 0] {
                let next = try settings(disabled == 0 ? "" : keys[disabled - 1] + "=false").styles
                state.withLock { $0 = next }
                var reference = frame
                if disabled != 0 { reference.lines[0].cells[disabled * 2].flags &= ~3 }
                let ordinary = original.styles
                let fresh = try GlyphPresenter(device: device, physicalData: data, points: 16,
                                               styles: { ordinary })
                let expected = try helper.pixels(reference, scale, fresh)
                try #require(!last.elementsEqual(expected))
                let actual = try helper.pixels(frame, scale, presenter)
                #expect(actual.elementsEqual(expected))
                if disabled == 0 { #expect(actual.elementsEqual(start)) }
                last = expected
            }
        }
    }

    @Test func aDisabledStyleIgnoresItsOwnFace() throws {
        let file = ConfigurationFile("font-style-italic=false", source: "faces")
        try #require(file.errors.isEmpty)
        let settings = PhysicalPaneSettings(configuration: file, italic: Data())
        let face = try settings.measure(data: mono(), points: 16, scale: 2)
        #expect(try face.styled(.italic).font == face.font)
    }
}
