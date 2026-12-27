import AppKit
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct CustomShaderSurfaceTests {
    private final class Screen: Sendable {
        private struct Copy: @unchecked Sendable { let texture: any MTLTexture }
        private let last = Mutex<(count: Int, copy: Copy?)>((0, nil))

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

    private func open(scale: Int) throws -> (Pane, PaneView, Screen) {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        let view = try physicalTestView(pane, scale: scale)
        view.onError = { Issue.record("Display error: \($0)") }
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

    /// Wait for a frame after `count`, then draw until nothing asks for one any more.
    private func settle(_ view: PaneView, _ screen: Screen, after count: Int) async throws {
        try await ticks(view, screen, until: count + 1)
        var seen = -1
        while seen != screen.count {
            seen = screen.count
            try await ticks(view, screen, until: .max, within: .milliseconds(250))
        }
    }

    private func write(_ text: String, to pane: Pane, _ view: PaneView, _ screen: Screen) async throws {
        let count = screen.count
        pane.writeOutput(text)
        pane.display.request()
        try await settle(view, screen, after: count)
    }

    @Test func aShaderCoversThePaddingAndLeavesTheCellsInPlace() async throws {
        for scale in [1, 2] {
            let (pane, view, screen) = try open(scale: scale)
            defer { pane.close(grace: 0) }
            try await settle(view, screen, after: 0)
            try await write("\u{1b}[?25lShader", to: pane, view, screen)
            let grid = scale == 1 ? CGSize(width: 100, height: 63) : CGSize(width: 190, height: 126)
            let plain = screen.pixels()
            #expect(screen.size == grid)
            #expect(try layer(view).frame == view.projection?.layerFrame)

            let copy = try await shader("c = texture(iChannel0, p / iResolution.xy);")
            var count = screen.count
            view.setShaders(copy, animation: .never)
            try await settle(view, screen, after: count)
            // The view is 104.25 by 69.75 points with its cells at 2, 3.
            let whole = scale == 1 ? CGSize(width: 104, height: 69) : CGSize(width: 208, height: 139)
            #expect(screen.size == whole)
            #expect(try layer(view).frame == CGRect(x: 0, y: 0, width: 104, height: scale == 1 ? 69 : 69.5))
            #expect(screen.pixels(CGRect(origin: CGPoint(x: 2 * scale, y: 3 * scale), size: grid)) == plain)
            let paper = try pane.capture().background
            #expect(screen.pixels(CGRect(x: 0, y: 0, width: 1, height: 1)) == [paper.r, paper.g, paper.b, 255])

            count = screen.count
            view.setShaders([], animation: .focused)
            try await settle(view, screen, after: count)
            #expect(screen.size == grid && screen.pixels() == plain)
        }
    }

    @Test func framesRunOnlyWhileAShaderAnimates() async throws {
        let (pane, view, screen) = try open(scale: 1)
        defer { pane.close(grace: 0) }
        try await settle(view, screen, after: 0)
        try await write("\u{1b}[?25l", to: pane, view, screen)
        let shaders = try await shader("c = vec4(fract(iTime));")

        view.setShaders(shaders, animation: .focused)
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
        view.setShaders(shaders, animation: .never)
        try await settle(view, screen, after: screen.count)
        let last = screen.count
        try await write("x", to: pane, view, screen)
        #expect(screen.count == last + 1)
    }

    @Test func aResizeGivesTheShaderTheNewSize() async throws {
        let (pane, view, screen) = try open(scale: 1)
        defer { pane.close(grace: 0) }
        view.setShaders(try await shader("c = vec4(iResolution.xy / 255.0, 0.0, 1.0);"), animation: .never)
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
