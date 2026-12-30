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
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let source = try #require(Bundle.main.url(forResource: "frame-page", withExtension: nil))
        let text = String(decoding: try Data(contentsOf: source), as: UTF8.self)
        try #require(text.contains("X=3"))
        // One pixel further for the last image.
        try Data((moved ? text.replacing("X=3", with: "X=4") : text).utf8).write(to: folder.appending(path: "page"))
        // The page has no wrapped line, so it waits for the last size of the pane.
        try Data("cd '\(folder.path)'; stty -echo\nwhile [ ! -e go ]; do sleep 0.05; done\ncat page\nexec sleep 600\n".utf8)
            .write(to: folder.appending(path: "show"))
        try configure("command = /bin/sh \(folder.path)/show\nshell-integration = none\n"
            + "font-size = 13\nbackground-opacity = 1\nwindow-width = 102\nwindow-height = 34\n\(lines)")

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
        try Data().write(to: folder.appending(path: "go"))

        func now() -> Page? {
            if direct { return taken.surface.flatMap(Page.init) }
            guard let contents = view.layer?.contents, CFGetTypeID(contents as CFTypeRef) == IOSurfaceGetTypeID() else { return nil }
            return Page(contents as! IOSurfaceRef)
        }
        var last: Page?
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(250))
            let page = now()
            if var page, page == last {
                page.text = view.surfaceModel?.contents(visibleOnly: true).components(separatedBy: "\n") ?? []
                return page
            }
            last = page
        }
        throw Unfinished(state: "direct \(direct) width \(last?.width ?? 0) drawable \(taken.state) text \(view.surfaceModel?.contents(visibleOnly: true).prefix(200) ?? "")")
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
