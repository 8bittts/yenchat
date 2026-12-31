import CoreText
import Foundation
import Testing
@testable import YenVT

/// Each test reads a configuration file and looks at the pane that uses it, at the start and after a reload.
/// The rules are `collection` in the engine's font/SharedGridSet.zig and completeStyles in font/Collection.zig.
/// Menlo is one collection file with 4 faces. Monaco has 1 face. Skia has axes and no italic.
@MainActor
struct HostFontSettingsTests {
    private let files: SettingsFixture

    init() throws { files = try SettingsFixture() }

    /// The first face of each text style, by its flag bits.
    private func faces(_ font: PhysicalFont?) throws -> [TextFace] {
        let list = try FaceList(try #require(font))
        return (0..<4).map { list.face($0, 0) }
    }

    private func names(_ faces: [TextFace]) -> [String] { faces.map { CTFontCopyPostScriptName($0.font) as String } }

    private func slanted(_ face: TextFace) -> Bool { CTFontGetMatrix(face.font).c != 0 }

    /// The first faces of one configuration, from a pane that starts with it and from a pane that reloads it.
    private func used(_ text: String) throws -> [TextFace] {
        let settings = try files.load(text)
        let started = try HostFixture("exec sleep 60", settings: settings)
        defer { started.pane.close() }
        let reloaded = try HostFixture("exec sleep 60", settings: files.load(""))
        defer { reloaded.pane.close() }
        for host in [started, reloaded] {
            _ = host.pane.resize(to: CGSize(width: 200, height: 100), scale: 2)
            host.pane.start()
        }
        reloaded.pane.apply(settings)
        let first = try faces(started.pane.content?.physical?.font)
        let later = try faces(reloaded.pane.content?.physical?.font)
        #expect(names(first) == names(later), "\(text)")
        #expect(first.map(\.stroke) == later.map(\.stroke) && first.map(slanted) == later.map(slanted), "\(text)")
        return first
    }

    /// The cells at every second column that change with each setting. A reload without it draws the first picture again.
    private func redraws(_ text: String, shows: String, with base: String = "", cursor: Bool = false,
                         _ cases: [(String, [Int])]) async throws {
        let hide = cursor ? "" : "\u{1B}[?25l"
        let host = try HostFixture("printf '%s' '\u{1B}[H\u{1B}[2J\(hide)\(text)'; exec sleep 60", settings: files.load(base))
        defer { host.pane.close() }
        // The test screen has 9 columns and 3 rows.
        let used = try files.load(base).dark.face
        let cell = try used.settings.measure(data: used.data, points: used.points, scale: 2)
        _ = host.pane.resize(to: CGSize(width: CGFloat(9 * cell.width) / 2 + 4, height: CGFloat(3 * cell.height) / 2 + 4), scale: 2)
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: true).hasPrefix(shows) })
        let count = (shows.count + 1) / 2
        func cells() throws -> [[UInt8]] {
            let face = try #require(host.pane.content?.physical?.font)
            let frame = try #require(host.pane.pane).capture()
            if cursor { #expect(frame.cursor?.visible == true && !frame.cursorBlinks) }
            let picture = try PhysicalDoubleUnderlineTests.Screen(face).readback(frame)
            return (0..<count).map { cell in
                (0..<face.height).flatMap { y in
                    (2 * cell * face.width..<(2 * cell + 1) * face.width).flatMap { x -> [UInt8] in
                        let color = picture.pixel(x: x, y: y)
                        return [color.r, color.g, color.b]
                    }
                }
            }
        }
        let first = try cells()
        #expect(first.allSatisfy { Set($0).count > 1 })
        for (setting, changed) in cases {
            host.pane.apply(try files.load(base + "\n" + setting))
            let next = try cells()
            #expect((0..<count).filter { next[$0] != first[$0] } == changed, "\(setting)")
            host.pane.apply(try files.load(base))
            #expect(try cells() == first, "\(setting)")
        }
    }

    // MARK: Families and styles

    @Test func eachStyleComesFromTheUsersFamily() throws {
        let menlo = ["Menlo-Regular", "Menlo-Bold", "Menlo-Italic", "Menlo-BoldItalic"]
        #expect(try names(used("font-family = Menlo")) == menlo)
        #expect(try names(used("font-family = YenNoSuchFamily\nfont-family = menlo")) == menlo)
        #expect(try names(used("font-family = Menlo\nfont-family = Monaco")) == menlo)
    }

    @Test func withoutAFamilyEachStyleIsTheFontOfYen() throws {
        // Axis values are for the user's family.
        for text in ["", "font-family = YenNoSuchFamily", "font-variation = wght=800\nfont-variation-bold = wght=300"] {
            let faces = try used(text)
            // The bold and italic faces are real ones, so nothing is thickened or slanted.
            #expect(faces.allSatisfy { $0.stroke == nil && !slanted($0) }, "\(text)")
            #expect(faces.allSatisfy { CTFontCopyFamilyName($0.font) as String == "JetBrains Mono" }, "\(text)")
            #expect(faces.map { CTFontGetSymbolicTraits($0.font).contains(.traitItalic) } == [false, false, true, true])
            let weights = faces.map { (CTFontCopyVariation($0.font) as? [UInt32: Double])?[0x77676874] ?? 400 }
            #expect(weights == [400, 700, 400, 700], "\(text)")
        }
    }

    @Test func oneStyleCanHaveItsOwnFamily() throws {
        for (style, key) in ["bold", "italic", "bold-italic"].enumerated() {
            let names = try names(used("font-family = Menlo\nfont-family-\(key) = Courier New"))
            let courier = ["CourierNewPS-BoldMT", "CourierNewPS-ItalicMT", "CourierNewPS-BoldItalicMT"]
            #expect(names[style + 1] == courier[style])
            #expect(names.filter { $0.hasPrefix("Menlo") }.count == 3)
            // The other styles stay YEN's when only this one has a family.
            let alone = try used("font-family-\(key) = Courier New")
            #expect(CTFontCopyPostScriptName(alone[style + 1].font) as String == courier[style])
            #expect(alone.filter { CTFontCopyFamilyName($0.font) as String == "JetBrains Mono" }.count == 3)
        }
    }

    /// A style name takes the place of the search by weight and slant.
    @Test func aStyleNameChoosesTheFace() throws {
        let base = "font-family = Menlo\n"
        #expect(try names(used(base + "font-style = Bold"))[0] == "Menlo-Bold")
        #expect(try names(used(base + "font-style-bold = italic"))[1] == "Menlo-Italic")
        #expect(try names(used(base + "font-style-italic = Bold Italic"))[2] == "Menlo-BoldItalic")
        #expect(try names(used(base + "font-style-bold-italic = Regular"))[3] == "Menlo-Regular")
    }

    @Test func aStyleThatIsOffDrawsTheRegularText() async throws {
        try await redraws("H \u{1B}[1mH \u{1B}[0;3mH \u{1B}[1mH", shows: "H H H H", with: "font-family = Menlo",
                          [("font-style-bold = false", [1]), ("font-style-italic = false", [2]),
                           ("font-style-bold-italic = false", [3])])
    }

    @Test func aMissingStyleIsMadeFromTheRegularFace() throws {
        func made(_ setting: String) throws -> [[Bool]] {
            let faces = try used("font-family = Monaco\n" + setting)
            #expect(names(faces) == Array(repeating: "Monaco", count: 4), "\(setting)")
            return faces.map { [$0.stroke != nil, slanted($0)] }
        }
        let plain = [false, false], bold = [true, false], italic = [false, true], both = [true, true]
        #expect(try made("") == [plain, bold, italic, both])
        #expect(try made("font-synthetic-style = false") == [plain, plain, plain, plain])
        #expect(try made("font-synthetic-style = no-bold") == [plain, plain, italic, both])
        #expect(try made("font-synthetic-style = no-italic") == [plain, bold, plain, bold])
        #expect(try made("font-synthetic-style = no-bold-italic") == [plain, bold, italic, plain])
    }

    /// A made style keeps the axis values of its base. Skia has no italic, so its axis values find the regular face again.
    @Test func axisValuesApplyToTheUsersFamily() async throws {
        try await redraws("H \u{1B}[1mH \u{1B}[0;3mH \u{1B}[1mH", shows: "H H H H", with: "font-family = Skia",
                          [("font-variation-bold = wght=0.5", [1, 3]),
                           ("font-variation-italic = wght=3", [2]), ("font-variation-bold-italic = wght=0.5", [3])])
        #expect(try used("font-family = Skia\nfont-variation-italic = wght=3").map(slanted) == [false, false, false, true])
        // These values change the cell, so the pictures cannot be compared.
        let heavy = try used("font-family = Skia\nfont-variation = wght=3").map { face in
            (CTFontCopyVariation(face.font) as? [UInt32: Double])?[0x77676874] == 3
        }
        #expect(heavy == [true, false, true, false])
    }

    // MARK: Drawing

    @Test func aFeatureAppliesToTheUsersText() async throws {
        // The slashed zero of JetBrains Mono.
        try await redraws("H 0", shows: "H 0", [("font-feature = zero", [1])])
    }

    @Test func theUserChoosesAFamilyForSomeCharacters() async throws {
        try await redraws("H X \u{2500}", shows: "H X \u{2500}",
                          [("font-codepoint-map = U+0048=Menlo", [0]), ("font-codepoint-map = U+0048,U+2500=Menlo", [0, 2]),
                           ("font-codepoint-map = U+0048-U+0058=Menlo", [0, 1]),
                           ("font-codepoint-map = U+0048=YenNoSuchFamily", [])])
    }

    @Test func thickTextHasTheStrengthOfTheUser() async throws {
        try await redraws("H \u{2500}", shows: "H \u{2500}",
                          [("font-thicken = true", [0]), ("font-thicken = true\nfont-thicken-strength = 0", [0]),
                           ("font-thicken-strength = 0", [])])
        try await redraws("H \u{2500}", shows: "H \u{2500}", with: "font-thicken = true",
                          [("font-thicken-strength = 0", [0]), ("font-thicken-strength = 255", [])])
    }

    /// The cursor is on the first character of an arrow. The arrow is one glyph over 2 cells when the cursor does not cut it.
    @Test func theCursorCutsALigature() async throws {
        try await redraws("-> x\u{1B}[H", shows: "-> x", with: "cursor-style-blink = false", cursor: true,
                          [("font-shaping-break = no-cursor", [0]), ("font-shaping-break = cursor", [])])
    }

    // MARK: Metrics

    @Test func anAdjustedCellChangesTheGrid() throws {
        let host = try HostFixture("exec sleep 60", settings: files.load(""))
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 200, height: 100), scale: 2)
        host.pane.start()
        func cell() throws -> [Int] {
            let grid = try #require(host.pane.pane).core.geometry
            return [Int(grid.cellWidth), Int(grid.cellHeight)]
        }
        let first = try cell()
        for (setting, wanted) in [("adjust-cell-width = 4", [first[0] + 4, first[1]]),
                                  ("adjust-cell-height = 6", [first[0], first[1] + 6]),
                                  ("adjust-cell-height = 50%", [first[0], Int((Double(first[1]) * 1.5).rounded())])] {
            let settings = try files.load(setting)
            host.pane.apply(settings)
            #expect(try cell() == wanted, "\(setting)")
            let started = try HostFixture("exec sleep 60", settings: settings)
            defer { started.pane.close() }
            _ = started.pane.resize(to: CGSize(width: 200, height: 100), scale: 2)
            started.pane.start()
            #expect(started.pane.pane.map { [Int($0.core.geometry.cellWidth), Int($0.core.geometry.cellHeight)] } == wanted)
            host.pane.apply(try files.load(""))
            #expect(try cell() == first)
        }
    }

    @Test func eachAdjustedLineMovesOnlyItself() async throws {
        try await redraws("\u{1B}[4mx\u{1B}[0m \u{1B}[9mx\u{1B}[0m \u{1B}[53mx\u{1B}[0m \u{2500} \u{F015}",
                          shows: "x x x \u{2500} \u{F015}",
                          [("adjust-underline-position = 2", [0]), ("adjust-underline-thickness = 2", [0]),
                           ("adjust-strikethrough-position = 2", [1]), ("adjust-strikethrough-thickness = 2", [1]),
                           ("adjust-overline-position = 2", [2]), ("adjust-overline-thickness = 2", [2]),
                           ("adjust-box-thickness = 3", [3]), ("adjust-icon-height = -50%", [4])])
        // The baseline carries the text and the icon, and not the lines or the sprites.
        try await redraws("H \u{2500}", shows: "H \u{2500}", [("adjust-font-baseline = 3", [0])])
    }

    /// The sizes and places are font/sprite/draw/special.zig and the centering in font/sprite/Face.zig.
    @Test(arguments: [("bar", CGRect(x: 14, y: 0, width: 3, height: 34)), ("block", CGRect(x: 16, y: 0, width: 16, height: 34)),
                      ("underline", CGRect(x: 16, y: 30, width: 16, height: 3))])
    func aThickerCursorIsInTheEnginesPlace(style: String, thick: CGRect) throws {
        let settings = try files.load("adjust-cursor-thickness = 2").dark.face
        let tall = try files.load("adjust-cursor-height = 5").dark.face
        let short = try files.load("adjust-cursor-height = -5").dark.face
        func rectangle(_ face: HostSettings.Face) throws -> CGRect {
            let font = try face.settings.measure(data: face.data, points: 13, scale: 2)
            let core = try TerminalCore(geometry: Geometry(cols: 4, rows: 2, cellWidth: UInt32(font.width), cellHeight: UInt32(font.height)),
                                        scrollback: .reference, label: "cursor")
            let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            core.write(Array("\u{1B}[\(["block": 2, "underline": 4, "bar": 6][style]!) q\u{1B}[1;2H".utf8))
            var frame = try pipe.capture()
            frame.focused = true
            let paint = try #require(CursorPaint(frame, scale: 1, font: font.font, physical: font))
            return try #require(paint.rectangles.count == 1 ? paint.rectangles[0] : nil)
        }
        #expect(try rectangle(settings) == thick)
        guard style != "underline" else { return }
        #expect(try rectangle(tall).minY == -3 && rectangle(tall).height == 39)
        #expect(try rectangle(short).minY == 3 && rectangle(short).height == 29)
    }

    /// A line or cursor that leaves its row is drawn there, and goes away with its row.
    @Test(arguments: [("adjust-overline-position = -6", "\u{1B}[53mx"),
                      ("adjust-strikethrough-position = 18", "\u{1B}[9mx"), ("adjust-cursor-height = 12", "x\u{1B}[?25h")])
    func inkOutsideItsRowIsRepainted(setting: String, text: String) throws {
        let face = try files.load(setting).dark.face
        let font = try face.settings.measure(data: face.data, points: 13, scale: 2)
        let start = "\u{1B}[?25l\u{1B}[H\u{1B}[2J", marked = "\u{1B}[2;1H" + text
        let kept = try PhysicalDoubleUnderlineTests.Screen(font), fresh = try PhysicalDoubleUnderlineTests.Screen(font)
        let empty = try kept.readback(start)
        let drawn = try kept.readback(marked)
        #expect(try drawn.rgba.elementsEqual(fresh.readback(start + marked).rgba))
        let outside = (0..<drawn.height).filter { !(font.height..<2 * font.height).contains($0) }
        #expect(outside.contains { y in (0..<drawn.width).contains { drawn.pixel(x: $0, y: y) != empty.pixel(x: $0, y: y) } })
        #expect(try kept.readback("\u{1B}[?25l\u{1B}[0m\u{1B}[2;1H\u{1B}[2K").rgba.elementsEqual(empty.rgba))
    }

    @Test func theCursorHasTheSizeOfTheUser() async throws {
        try await redraws("H x\u{1B}[H", shows: "H x", with: "cursor-style = bar\ncursor-style-blink = false", cursor: true,
                          [("adjust-cursor-thickness = 3", [0]), ("adjust-cursor-height = -50%", [0])])
    }
}
