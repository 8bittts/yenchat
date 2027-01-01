#if YEN_VT_DEBUG
import AppKit
import IOSurface
import Metal
import QuartzCore
import Testing
import YENKit
import YenVT
@testable import YEN

/// The page of `scripts/rebuild/129-render-compare.ts` in the app's own windows, drawn by both engines and read from
/// the pictures that they hand to the window server. `129` captures whole windows, which needs the screen.
@MainActor
@Suite(.serialized)
struct DirectFrameTests: DirectAppTests {
    /// The page in one picture: its first cell is the first marker, and its last cell the last one.
    private struct Page: Equatable {
        /// Each pixel is blue, green, red and alpha.
        private(set) var pixels: [UInt32] = []
        private(set) var width = 0, left = 0, top = 0
        /// What the pane says is on its screen.
        var text: [String] = []
        /// The rows and columns that the view has.
        var grid: [Int] = []
        var selected: String?

        init?(_ surface: IOSurfaceRef) {
            IOSurfaceLock(surface, .readOnly, nil)
            defer { IOSurfaceUnlock(surface, .readOnly, nil) }
            let columns = IOSurfaceGetWidth(surface), stride = IOSurfaceGetBytesPerRow(surface) / 4
            let all = UnsafeBufferPointer(start: IOSurfaceGetBaseAddress(surface).assumingMemoryBound(to: UInt32.self),
                                          count: stride * IOSurfaceGetHeight(surface))
            // The color of `isMarker` in `scripts/rebuild/lib/render-compare.ts`.
            func isMarker(_ pixel: UInt32) -> Bool { pixel >> 16 & 255 > 200 && pixel >> 8 & 255 < 110 && pixel & 255 > 200 }
            guard let first = all.firstIndex(where: isMarker), let last = all.lastIndex(where: isMarker),
                  last % stride > first % stride, last % stride < columns else { return nil }
            (left, top, width) = (first % stride, first / stride, last % stride - first % stride + 1)
            for row in top...(last / stride) { pixels += all[(row * stride + left)..<(row * stride + left + width)] }
        }

        /// The largest difference of one channel in each cell that differs by more than two rounding steps.
        func different(from other: Self) -> [[Int]: Int] {
            guard pixels.count == other.pixels.count, width == other.width else { return [[]: 255] }
            let cell = (width: width / Self.columns, height: pixels.count / width / Self.rows)
            var found: [[Int]: Int] = [:]
            pixels.withUnsafeBufferPointer { own in other.pixels.withUnsafeBufferPointer { theirs in
                for at in own.indices where own[at] != theirs[at] {
                    let most = [0, 8, 16].map { abs(Int(own[at] >> $0 & 255) - Int(theirs[at] >> $0 & 255)) }.max() ?? 0
                    if most > 2 { found[[at / width / cell.height, at % width / cell.width], default: 0].grow(to: most) }
                }
            } }
            return found
        }

        /// Red, green and blue of the first pixel of a cell.
        func color(_ row: Int, _ column: Int) -> [Int] {
            let at = row * (pixels.count / width / Self.rows) * width + column * width / Self.columns
            return [16, 8, 0].map { Int(pixels[at] >> $0 & 255) }
        }

        func hasSelectionBackground(row: Int, column: Int) -> Bool {
            let w = width / Self.columns, h = pixels.count / width / Self.rows
            for y in (row * h)..<((row + 1) * h) {
                let start = y * width + column * w
                for pixel in pixels[start..<(start + w)] {
                    if [0, 8, 16].allSatisfy({ abs(Int(pixel >> $0 & 255) - 80) <= 2 }) { return true }
                }
            }
            return false
        }

        static let columns = 96
        /// The rows of the page, from the one of the first marker to the one of the last.
        static let rows = 29
    }

    /// The last picture that each pane of YEN's own engine took from its layer.
    private final class Taken: @unchecked Sendable {
        private let lock = NSLock()
        private var drawable: (any CAMetalDrawable)?
        func take(_ next: (any CAMetalDrawable)?) { lock.withLock { drawable = next ?? drawable } }
        var state: String { lock.withLock { "\(drawable.map { "\($0.texture)" } ?? "none")" } }
        var surface: IOSurfaceRef? { lock.withLock { drawable?.texture.iosurface } }
    }

    let app: YEN.App

    init() throws { app = try Self.testedApp() }

    private func page(direct: Bool, _ lines: String = "", moved: Bool = false) async throws -> Page {
        try #require(try await pages(direct: direct, lines, moved: moved).first)
    }

    private struct Drag {
        let row: Int
        let columns: Range<Int>
        let text: String
        let start, end: Double

        init(_ row: Int, _ columns: Range<Int>, _ text: String, from start: Double? = nil, to end: Double? = nil) {
            self.row = row
            self.columns = columns
            self.text = text
            self.start = start ?? Double(columns.lowerBound) + 0.15
            self.end = end ?? Double(columns.upperBound) - 0.15
        }
    }

    /// The page with the first settings, and again after each change of them, with one word selected. The program holds
    /// its output while the settings change (mode 2026), and then reads the size of its terminal.
    private func pages(
        direct: Bool, _ lines: String = "", then changes: [String] = [], moved: Bool = false, selecting drags: [Drag] = []
    ) async throws -> [Page] {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let source = try #require(Bundle.main.url(forResource: "frame-page", withExtension: nil))
        let text = String(decoding: try Data(contentsOf: source), as: UTF8.self)
        try #require(text.contains("X=3"))
        // One pixel further for the last image.
        try Data((moved ? text.replacing("X=3", with: "X=4") : text).utf8).write(to: folder.appending(path: "page"))
        // The page has no wrapped line, so it waits for the last size of the pane.
        try Data(#"""
        cd '\#(folder.path)'; stty -echo
        while [ ! -e go ]; do sleep 0.05; done
        cat page
        for n in \#(changes.indices.map(String.init).joined(separator: " ")); do
          while [ ! -e hold$n ]; do sleep 0.05; done
          printf '\033[?2026h'; : > held$n
          while [ ! -e release$n ]; do sleep 0.05; done
          printf '\033[?2026l'
          while [ ! -e done$n ]; do stty size > size; mv size size$n; sleep 0.05; done
        done
        exec sleep 600

        """#.utf8).write(to: folder.appending(path: "show"))
        func set(_ lines: String) throws {
            try configure("command = /bin/sh \(folder.path)/show\nshell-integration = none\nbackground-opacity = 1\n"
                + "window-width = 102\nwindow-height = 34\n\(lines.contains("font-size") ? "" : "font-size = 13\n")\(lines)")
        }
        func mark(_ name: String) throws { try Data().write(to: folder.appending(path: name)) }
        try set(lines)

        let taken = Taken()
        typealias Next = @convention(c) (CAMetalLayer, Selector) -> (any CAMetalDrawable)?
        let next = #selector(CAMetalLayer.nextDrawable)
        let original = unsafeBitCast(try #require(class_getMethodImplementation(CAMetalLayer.self, next)), to: Next.self)
        let block: @convention(block) @Sendable (CAMetalLayer) -> (any CAMetalDrawable)? = { layer in
            // Only then can the processor read the picture.
            layer.framebufferOnly = false
            let drawable = original(layer, next)
            taken.take(drawable)
            return drawable
        }
        let restore = try replace(CAMetalLayer.self, next, block)
        defer { restore() }

        // macOS says that nobody sees a transparent window, and a pane that nobody sees draws nothing.
        let seen: @convention(block) (NSWindow) -> UInt = { _ in NSWindow.OcclusionState.visible.rawValue }
        let hide = try replace(NSWindow.self, #selector(getter: NSWindow.occlusionState), seen)
        defer { hide() }

        UserDefaults.yen.set(direct, forKey: YEN.DirectSurface.settingKey)
        let controller = TerminalController.newWindow(app)
        UserDefaults.yen.removeObject(forKey: YEN.DirectSurface.settingKey)
        keep(controller)
        defer { close(controller) }
        try #require(await until { controller.focusedSurface?.window != nil })
        let view = try #require(controller.focusedSurface)
        #expect((view.surfaceModel is YEN.DirectSurface) == direct)
        try await Task.sleep(for: .seconds(1))
        if !changes.isEmpty {
            // The initial sizes include different padding. A font comparison needs the same space for both grids.
            let window = try #require(view.window)
            var frame = window.frame
            frame.size.width += 800 - view.bounds.width
            frame.size.height += 570 - view.bounds.height
            window.setFrame(frame, display: true)
            try #require(await until { view.bounds.size == CGSize(width: 800, height: 570) })
        }
        try Data().write(to: folder.appending(path: "go"))

        func now() -> Page? {
            if direct { return taken.surface.flatMap(Page.init) }
            guard let contents = view.layer?.contents, CFGetTypeID(contents as CFTypeRef) == IOSurfaceGetTypeID() else { return nil }
            return Page(contents as! IOSurfaceRef)
        }
        /// The next picture that stays, when it must differ from the one before.
        func settled(after before: Page? = nil) async throws -> Page {
            var last: Page?
            if let before { #expect(await until { now().map { $0.pixels != before.pixels } == true }) }
            for _ in 0..<40 {
                try await Task.sleep(for: .milliseconds(250))
                let page = now()
                if var page, page == last {
                    page.text = view.surfaceModel?.contents(visibleOnly: true).components(separatedBy: "\n") ?? []
                    page.grid = view.surfaceSize.map { [Int($0.rows), Int($0.columns)] } ?? []
                    page.selected = view.surfaceModel?.selectedText
                    return page
                }
                last = page
            }
            throw Unfinished(state: "direct \(direct) width \(last?.width ?? 0) drawable \(taken.state) text \(view.surfaceModel?.contents(visibleOnly: true).prefix(200) ?? "")")
        }
        var pages = [try await settled()]
        if !drags.isEmpty {
            let surface = try #require(view.surfaceModel), first = pages[0]
            let scale = try #require(view.window?.backingScaleFactor)
            try #require(first.selected?.isEmpty ?? true)
            func move(_ row: Int, _ column: Double) {
                surface.sendMousePos(.init(x: Double(first.left) / scale + column * view.cellSize.width,
                                           y: Double(first.top) / scale + (Double(row) + 0.5) * view.cellSize.height))
            }
            for drag in drags {
                let (row, columns, text) = (drag.row, drag.columns, drag.text)
                move(row, drag.start)
                _ = surface.sendMouseButton(.init(action: .press, button: .left))
                move(row, drag.end)
                _ = surface.sendMouseButton(.init(action: .release, button: .left))
                let marked = try await settled(after: first)
                #expect(marked.selected == text)
                #expect(marked.text == first.text && marked.grid == first.grid)
                let changed = Set(marked.different(from: first).keys)
                #expect(changed == Set(columns.map { [row, $0] }), "\(text)")
                for column in columns {
                    #expect(marked.hasSelectionBackground(row: row, column: column), "\(text) \(column)")
                }
                pages.append(marked)

                move(1, 0.5)
                _ = surface.sendMouseButton(.init(action: .press, button: .left))
                _ = surface.sendMouseButton(.init(action: .release, button: .left))
                let cleared = try await settled(after: marked)
                let restored = cleared.pixels == first.pixels && cleared.text == first.text && cleared.grid == first.grid
                #expect(restored && (cleared.selected?.isEmpty ?? true), "\(text)")
            }
        }
        for (n, change) in changes.enumerated() {
            func exists(_ name: String) -> Bool { FileManager.default.fileExists(atPath: folder.appending(path: name).path) }
            if n == 0 {
                try select("quartz", in: view)
                pages = [try await settled(after: pages[0])]
            }
            try mark("hold\(n)")
            try #require(await until { exists("held\(n)") })
            try set(change)
            try mark("release\(n)")
            let page = try await settled(after: pages.last)
            func shell() -> [Int] {
                ((try? String(contentsOf: folder.appending(path: "size\(n)"), encoding: .utf8)) ?? "").split(whereSeparator: \.isWhitespace).compactMap { Int($0) }
            }
            #expect(await until { shell() == page.grid }, "\(shell()) \(page.grid)")
            pages.append(page)
            try mark("done\(n)")
        }
        return pages
    }

    /// Drags over the first place of a word, as a person does.
    private func select(_ word: String, in view: YEN.SurfaceView) throws {
        let surface = try #require(view.surfaceModel), lines = surface.contents(visibleOnly: true).components(separatedBy: "\n")
        let row = try #require(lines.firstIndex { $0.contains(word) })
        let column = try #require(lines[row].range(of: word)).lowerBound.utf16Offset(in: lines[row])
        func point(_ column: Double) -> YEN.Input.MousePosEvent {
            .init(x: 2 + column * view.cellSize.width, y: 2 + (Double(row) + 0.5) * view.cellSize.height)
        }
        surface.sendMousePos(point(Double(column) + 0.1))
        _ = surface.sendMouseButton(.init(action: .press, button: .left))
        surface.sendMousePos(point(Double(column + word.count) - 0.1))
        _ = surface.sendMouseButton(.init(action: .release, button: .left))
        try #require(surface.selectedText == word)
    }

    private struct Unfinished: Error { let state: String }

    /// One color space for both, because the engine turns sRGB into Display P3 before it mixes colors and YEN lets
    /// macOS do it afterwards. Then each cell must be equal, but for two reasons.
    @Test func thePageOfTheFrameComparisonIsTheSameOnBothEngines() async throws {
        let space = "window-colorspace = display-p3\n"
        let engine = try await page(direct: false, space), direct = try await page(direct: true, space)
        #expect((direct.left, direct.top) == (engine.left, engine.top))
        #expect(direct.text == engine.text)
        let found = direct.different(from: engine)
        func row(_ text: String) throws -> Int {
            let lines = engine.text
            return try #require(lines.firstIndex { $0.contains(text) }) - #require(lines.firstIndex { $0.contains("!\"#") }) + 2
        }
        let emoji = try row("😀"), missing = try row("\u{378}")
        print("FRAME cells \(Page.columns * Page.rows) different \(found.count) emoji \(found.filter { $0.key.first == emoji }.values.max() ?? 0)")
        // YEN keeps an emoji's picture in sRGB (GlyphAtlas.emoji), which cuts the colors that only Display P3 has.
        #expect(found.filter { $0.key.first == emoji }.values.allSatisfy { $0 <= 16 })
        // The engine's cache (font/SharedGrid.zig GlyphKey) has no key for the fit of a symbol, so U+0378 gets the smaller
        // replacement sign that the private characters before it left there. YEN draws it as without them.
        #expect(found.filter { $0.key.first != emoji && $0.key != [missing, 9] }.isEmpty)

        let changed = try await page(direct: true, space + "font-feature = -calt", moved: true)
        let rows = Set(changed.different(from: direct).compactMap(\.key.first))
        #expect(try rows.isSuperset(of: [row("www 0xFF"), row("cut and moved")]) && !rows.contains(emoji), "\(rows)")
    }

    /// Fonts, their size and style, and colors change in a running pane while its program holds the output. Both engines
    /// then show the same page and give the program the same size, and the first settings bring the first page back.
    @Test func newFontsAndColorsInARunningPaneAreTheSameOnBothEngines() async throws {
        let space = "window-colorspace = display-p3\n", changes = [space + """
            font-size = 11
            font-family = Menlo
            font-family-bold = Courier New
            font-style-italic = false
            selection-background = #204060
            selection-foreground = #ffee00
            palette = 1=#00aa00

            """, space]
        let engine = try await pages(direct: false, space, then: changes), direct = try await pages(direct: true, space, then: changes)
        try #require(engine.count == 3 && direct.count == 3)
        for (n, (engine, direct)) in zip(engine, direct).enumerated() {
            #expect((direct.left, direct.top, direct.width) == (engine.left, engine.top, engine.width), "\(n)")
            #expect(direct.grid == engine.grid && direct.text == engine.text, "\(n) \(direct.grid) \(engine.grid)")
            #expect(direct.selected == "quartz" && engine.selected == "quartz", "\(n)")
            print("CHANGED \(n) \(direct.grid) different \(direct.different(from: engine))")
        }
        for pages in [engine, direct] {
            #expect(pages[1].grid != pages[0].grid && pages[1].width < pages[0].width)
            #expect(pages[2] == pages[0], "\(pages[2].grid) \(pages[2].different(from: pages[0]))")
        }
    }

    @Test func aPartialSelectionChangesOnlyItsCellsAndClears() async throws {
        let drags = [
            Drag(5, 16..<21, "quart"), Drag(5, 16..<22, "quartz"), Drag(6, 16..<22, "quartz"),
            Drag(7, 13..<18, "nvers"), Drag(7, 10..<14, "s in"), Drag(7, 70..<77, "bold it"),
            // 字 spans cells 2 and 3, か spans 4 and 5 on the page of 129.
            Drag(9, 2..<6, "字か"),
            Drag(9, 2..<4, "字", to: 4.15), Drag(9, 2..<6, "字か", to: 4.85),
            Drag(9, 4..<6, "か", from: 5.85, to: 3.85), Drag(9, 2..<6, "字か", from: 5.85, to: 3.15),
            Drag(9, 2..<6, "字か", from: 3.15, to: 4.85), Drag(9, 2..<6, "字か", from: 4.85, to: 3.15)
        ]
        let settings = """
            window-colorspace = display-p3
            copy-on-select = false
            selection-background = #505050
            selection-foreground = #ffffff

            """
        let engine = try await pages(direct: false, settings, selecting: drags)
        let direct = try await pages(direct: true, settings, selecting: drags)
        try #require(engine.count == drags.count + 1 && direct.count == engine.count)
        let baseline = direct[0].different(from: engine[0])
        let rows = Set(drags.map { $0.row })
        try #require(baseline.keys.allSatisfy { $0.count == 2 && !rows.contains($0[0]) })
        for (index, drag) in drags.enumerated() {
            #expect(direct[index + 1].different(from: engine[index + 1]) == baseline, "\(drag.text)")
        }
    }

    /// The 240 colors of the palette after the first 16, each as macOS shows it on a Display P3 screen.
    @Test func theColorsOfThePageAreTheSameOnTheScreen() async throws {
        let engine = try await page(direct: false), direct = try await page(direct: true)
        for row in 23...25 {
            for column in 0..<80 {
                let own = direct.color(row, column).map { CGFloat($0) / 255 }
                let shown = try #require(NSColor(srgbRed: own[0], green: own[1], blue: own[2], alpha: 1).usingColorSpace(.displayP3))
                let bytes = [shown.redComponent, shown.greenComponent, shown.blueComponent].map { Int(($0 * 255).rounded()) }
                #expect(zip(bytes, engine.color(row, column)).allSatisfy { abs($0 - $1) <= 1 }, "\(row) \(column)")
            }
        }
        #expect(direct.color(25, 0) != engine.color(25, 0))
    }
}

private extension Int {
    mutating func grow(to other: Int) { self = Swift.max(self, other) }
}
#endif
