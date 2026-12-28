import AppKit
import ImageIO
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct CustomShaderSurfaceTests {
    private final class Screen: Sendable {
        private struct Copy: @unchecked Sendable { let texture: any MTLTexture }
        private let last = Mutex<(count: Int, copy: Copy?)>((0, nil))
        private struct Source: @unchecked Sendable { weak var texture: (any MTLTexture)? }
        private let source = Mutex(Source())

        /// The pane still holds the texture that it showed last.
        var isHeld: Bool { source.withLock { $0.texture != nil } }

        var count: Int { last.withLock { $0.count } }
        var size: CGSize {
            last.withLock { CGSize(width: $0.copy?.texture.width ?? 0, height: $0.copy?.texture.height ?? 0) }
        }

        func take(_ source: any MTLTexture, _ commands: any MTLCommandBuffer) throws {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: source.width,
                                                                      height: source.height, mipmapped: false)
            descriptor.storageMode = .shared
            let copy = Copy(texture: try #require(source.device.makeTexture(descriptor: descriptor)))
            let blit = try #require(commands.makeBlitCommandEncoder())
            blit.copy(from: source, to: copy.texture)
            self.source.withLock { $0.texture = source }
            blit.endEncoding()
            commands.addCompletedHandler { [self] _ in last.withLock { $0 = ($0.count + 1, copy) } }
        }

        func pixels(_ area: CGRect? = nil) -> [UInt8] {
            guard let texture = last.withLock({ $0.copy })?.texture else { return [] }
            let area = area ?? CGRect(x: 0, y: 0, width: texture.width, height: texture.height)
            let width = Int(area.width), height = Int(area.height)
            var bytes = [UInt8](repeating: 0, count: width * height * 4)
            texture.getBytes(&bytes, bytesPerRow: width * 4,
                             from: MTLRegionMake2D(Int(area.minX), Int(area.minY), width, height), mipmapLevel: 0)
            return bytes
        }
    }

    private func shader(_ body: String) async throws -> [String] {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let path = root + "/surface-\(UUID().uuidString)"
        try Data("void mainImage(out vec4 c, in vec2 p) { \(body) }".utf8).write(to: URL(fileURLWithPath: path))
        return try await CustomShaders.load([.init(path: Array(path.utf8), optional: false)])
    }

    private func open(scale: Int, compiler: @escaping PaneEffects.Compile = PaneEffects.pipelines) throws -> (Pane, PaneView, Screen) {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        let view = try physicalTestView(pane, scale: scale)
        view.onError = { Issue.record("Display error: \($0)") }
        view.shaderCompiler = compiler
        let screen = Screen()
        try view.showSurface(device: #require(MTLCreateSystemDefaultDevice()), scale: scale) { _ in { screen.take } }
        return (pane, view, screen)
    }

    private func layer(_ view: PaneView) throws -> CALayer { try #require(view.layer?.sublayers?.first) }

    /// Tick until the screen holds `count` frames or the time is over.
    private func ticks(_ view: PaneView, _ screen: Screen, until count: Int, within limit: Duration = .seconds(5)) async throws {
        let end = ContinuousClock.now + limit
        while screen.count < count && ContinuousClock.now < end {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(2))
        }
    }

    /// Wait for a frame after `count`, then draw until Metal is done and nothing asks for a frame any more.
    private func settle(_ view: PaneView, _ screen: Screen, after count: Int) async throws {
        try await ticks(view, screen, until: count + 1)
        var seen = -1, compiling = true
        while seen != screen.count || compiling {
            seen = screen.count
            compiling = !view.effects.shaders.isEmpty && !view.effects.run
            try await ticks(view, screen, until: .max, within: .milliseconds(250))
        }
    }

    private func write(_ text: String, to pane: Pane, _ view: PaneView, _ screen: Screen) async throws {
        let count = screen.count
        pane.writeOutput(text)
        pane.display.request()
        try await settle(view, screen, after: count)
    }

    @Test func aShaderCoversThePaddingAndLeaves() async throws {
        for scale in [1, 2] {
            let (pane, view, screen) = try open(scale: scale)
            defer { pane.close(grace: 0) }
            try await settle(view, screen, after: 0)
            try await write("\u{1b}[?25lShader", to: pane, view, screen)
            let plain = screen.pixels()
            #expect(screen.size == (scale == 1 ? CGSize(width: 104, height: 69) : CGSize(width: 208, height: 139)))
            #expect(Set(plain).count > 2)

            let inverse = try await shader("c = vec4(1.0 - texture(iChannel0, p / iResolution.xy).rgb, 1.0);")
            var count = screen.count
            view.setShaders(inverse, animation: .false)
            try await settle(view, screen, after: count)
            let changed = screen.pixels()
            #expect(changed.count == plain.count && plain.indices.allSatisfy { $0 % 4 == 3 || changed[$0] == 255 - plain[$0] })

            count = screen.count
            view.setShaders([], animation: .true)
            try await settle(view, screen, after: count)
            #expect(screen.pixels() == plain)
        }
    }

    @Test func aBackgroundImageShowsUnderTheCellsOfATranslucentPane() async throws {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let path = root + "/surface-\(UUID().uuidString).png"
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(data: nil, width: 512, height: 512, bitsPerComponent: 8, bytesPerRow: 2048,
                                             space: space,
                                             bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(red: 200 / 255, green: 100 / 255, blue: 50 / 255, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 512, height: 512))
        let picture = try #require(context.makeImage())
        let file = try #require(CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(file, picture, nil)
        try #require(CGImageDestinationFinalize(file))
        let image = try await BackgroundImage.load(Array(path.utf8))

        let (pane, view, screen) = try open(scale: 2)
        defer { pane.close(grace: 0) }
        try await settle(view, screen, after: 0)
        try await write("\u{1b}[?25l \u{1b}[48;2;0;200;0m ", to: pane, view, screen)
        let plain = screen.pixels()
        let cell = Int(pane.geometry.cellWidth)
        func pixel(_ x: Int, _ y: Int) -> [UInt8] { screen.pixels(CGRect(x: x, y: y, width: 1, height: 1)) }
        for (opacity, wanted) in [(1.0, [200, 100, 50, 255] as [UInt8]), (0.5, [100, 50, 25, 128])] {
            let count = screen.count
            view.paint.picture = .init(image: image, fit: .none)
            view.paint.backgroundOpacity = opacity
            try await settle(view, screen, after: count)
            // The padding, the first cell and the last pixel show the image; the second cell keeps its color.
            for (x, y) in [(0, 0), (6, 8), (207, 138)] {
                #expect(zip(pixel(x, y), wanted).allSatisfy { abs(Int($0) - Int($1)) <= 1 }, "\(x), \(y): \(pixel(x, y))")
            }
            #expect(pixel(4 + cell + 2, 8) == [0, 200, 0, 255])
        }
        #expect(try !layer(view).isOpaque)
        let count = screen.count
        view.paint = PaintSettings()
        try await settle(view, screen, after: count)
        #expect(screen.pixels() == plain)
    }

    @Test func framesRunOnlyWhileAShaderAnimates() async throws {
        let (pane, view, screen) = try open(scale: 1)
        defer { pane.close(grace: 0) }
        try await settle(view, screen, after: 0)
        try await write("\u{1b}[?25l", to: pane, view, screen)
        let shaders = try await shader("c = vec4(fract(iTime));")

        view.setShaders(shaders, animation: .true)
        let start = screen.count
        try await ticks(view, screen, until: start + 20)
        #expect(screen.count >= start + 20)
        try pane.focus(false)
        try await settle(view, screen, after: screen.count)
        let still = screen.count
        try pane.focus(true)
        try await ticks(view, screen, until: still + 20)
        #expect(screen.count >= still + 20)

        try pane.focus(false)
        view.setShaders(shaders, animation: .always)
        let always = screen.count
        try await ticks(view, screen, until: always + 20)
        #expect(screen.count >= always + 20)

        try pane.focus(true)
        view.setShaders(shaders, animation: .false)
        try await settle(view, screen, after: screen.count)
        let last = screen.count
        try await write("x", to: pane, view, screen)
        #expect(screen.count == last + 1)
    }

    /// generic.zig setVisible: a hidden surface releases its custom shader textures.
    @Test func aHiddenPaneHoldsNoShaderTexture() async throws {
        let (pane, view, screen) = try open(scale: 2)
        defer { pane.close(grace: 0) }
        view.setShaders(try await shader("c = vec4(1.0, 0.0, 0.0, 1.0);"), animation: .always)
        try await ticks(view, screen, until: 5)
        #expect(screen.isHeld)

        view.isHidden = true
        view.viewDidHide()
        let end = ContinuousClock.now + .seconds(5)
        while screen.isHeld && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(5)) }
        #expect(!screen.isHeld)

        let hidden = screen.count
        view.isHidden = false
        view.viewDidUnhide()
        try await ticks(view, screen, until: hidden + 2)
        #expect(screen.isHeld && Array(screen.pixels().prefix(4)) == [255, 0, 0, 255])
    }

    @Test func outputAppearsWhileMetalCompilesAndThenTheShader() async throws {
        let compiler = SlowCompiler()
        let (pane, view, screen) = try open(scale: 1, compiler: compiler.compile)
        defer { pane.close(grace: 0) }
        try await settle(view, screen, after: 0)
        try await write("\u{1b}[?25l", to: pane, view, screen)
        let empty = screen.pixels(), start = screen.count
        view.setShaders(try await shader("c = vec4(1.0, 0.0, 0.0, 1.0);"), animation: .always)
        try await ticks(view, screen, until: start + 1)
        #expect(screen.pixels() == empty)
        pane.writeOutput("Output")
        pane.display.request()
        try await ticks(view, screen, until: start + 2)
        let written = screen.pixels()
        #expect(written != empty && Array(written.prefix(4)) == Array(empty.prefix(4)))
        // An animation starts with the shader, not with the wait for it.
        try await ticks(view, screen, until: .max, within: .milliseconds(200))
        #expect(screen.count == start + 2 && compiler.ended == 0)

        // Nothing else asks for this frame.
        compiler.open()
        try await ticks(view, screen, until: start + 5)
        #expect(Array(screen.pixels().prefix(4)) == [255, 0, 0, 255] && screen.count >= start + 5)
    }

    @Test func aResizeGivesTheShaderTheNewSize() async throws {
        let (pane, view, screen) = try open(scale: 1)
        defer { pane.close(grace: 0) }
        view.setShaders(try await shader("c = vec4(iResolution.xy / 255.0, 0.0, 1.0);"), animation: .false)
        try await settle(view, screen, after: 0)
        #expect(screen.pixels(CGRect(x: 0, y: 0, width: 1, height: 1)) == [104, 69, 0, 255])
        // The grid stays 10 by 3 cells here, so only the padding grows.
        let grid = pane.geometry
        let resized = screen.count
        view.setFrameSize(CGSize(width: 110, height: 72))
        try await settle(view, screen, after: resized)
        #expect(pane.geometry == grid)
        #expect(screen.pixels(CGRect(x: 0, y: 0, width: 1, height: 1)) == [110, 72, 0, 255])
    }
}
