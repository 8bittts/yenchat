import AppKit
import Foundation
import ImageIO
import Metal
import Synchronization
import Testing
@testable import YenVT

/// `background-image` and `custom-shader` from the configuration to the pane (src/renderer/generic.zig changeConfig).
@MainActor
struct HostEffectsTests {
    private let picture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Effects/background-image.png").path
    private let shader = "void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }"

    private func path(_ name: String) throws -> ConfigurationValues.Path {
        try #require(ConfigurationValues.Path(Array(name.utf8)))
    }

    private func shaders(_ names: String...) -> ConfigurationValues.Paths {
        var paths = ConfigurationValues.Paths()
        for name in names { paths.update(Array(name.utf8)) }
        return paths
    }

    private func store(_ text: String) throws -> String {
        let file = Fixture.scratch.deletingLastPathComponent().appendingPathComponent("host-\(UUID().uuidString).glsl")
        try Data(text.utf8).write(to: file)
        return file.path
    }

    private func open(_ change: (inout ConfigurationValues) throws -> Void) throws -> (HostFixture, PaneView) {
        let host = try HostFixture("sleep 60", settings: settings(change))
        host.pane.start()
        return (host, try #require(host.pane.content))
    }

    private func settings(_ change: (inout ConfigurationValues) throws -> Void) throws -> HostSettings {
        var values = ConfigurationValues()
        try change(&values)
        return try HostFixture.settings { $0.values = values }
    }

    private func failures(_ host: HostFixture) -> [String] {
        host.recorder.events.compactMap { if case .failed(let reason) = $0 { reason } else { nil } }
    }

    @Test func theImageAndItsSettingsReachThePane() async throws {
        let (host, view) = try open {
            $0.backgroundImage = try path(picture)
            $0.backgroundImageOpacity = 0.4
            $0.backgroundImagePosition = .bottomRight
            $0.backgroundImageFit = .cover
            $0.backgroundImageRepeat = true
        }
        defer { host.pane.close() }
        #expect(await host.until { view.paint.picture != nil })
        let first = try #require(view.paint.picture)
        #expect(first == .init(image: first.image, opacity: 0.4, position: .bottomRight, fit: .cover, repeats: true))
        #expect(first.image.texture.width == 576)

        // A reload with the same path keeps the picture and changes the rest at once.
        host.pane.apply(try settings { $0.backgroundImage = try path(picture) })
        #expect(view.paint.picture == .init(image: first.image))
        host.pane.apply(try settings { _ in })
        #expect(view.paint.picture == nil && failures(host).isEmpty)
    }

    /// The renderer reads the paint at any time, so a frame without the picture would flash.
    @Test func aReloadNeverPaintsWithoutTheImage() async throws {
        let change = { (values: inout ConfigurationValues) in values.backgroundImage = try path(picture) }
        let (host, view) = try open(change)
        defer { host.pane.close() }
        try #require(await host.until { view.paint.picture != nil })
        let core = view.pane.core, seen = Mutex((stop: false, read: 0, missing: 0))
        let reader = Task.detached {
            while !seen.withLock({ $0.stop }) {
                let shown = core.perform { _ in core.paint.picture != nil }
                seen.withLock { $0.read += 1; $0.missing += shown ? 0 : 1 }
            }
        }
        let loaded = try settings(change)
        for _ in 0..<500 { host.pane.apply(loaded) }
        seen.withLock { $0.stop = true }
        await reader.value
        let (_, read, missing) = seen.withLock { $0 }
        #expect(read > 100 && missing == 0)
    }

    @Test func aBadImageIsReportedAndTheOldOneStays() async throws {
        let (host, view) = try open { $0.backgroundImage = try path(picture) }
        defer { host.pane.close() }
        #expect(await host.until { view.paint.picture != nil })
        let old = view.paint.picture
        host.pane.apply(try settings { $0.backgroundImage = try path("/dev/yen-missing.png") })
        #expect(await host.until { !failures(host).isEmpty })
        #expect(failures(host) == ["background-image /dev/yen-missing.png: No such file or directory"])
        #expect(view.paint.picture == old)
    }

    /// A picture that is cut off costs only the picture. The engine logs it and goes on (src/renderer/generic.zig).
    @Test(arguments: ["public.png", "public.jpeg"]) func aCutImageLeavesThePaneRunning(_ type: String) async throws {
        let source = try #require(CGImageSourceCreateWithURL(URL(fileURLWithPath: picture) as CFURL, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil)), data = NSMutableData()
        let file = try #require(CGImageDestinationCreateWithData(data, type as CFString, 1, nil))
        CGImageDestinationAddImage(file, image, nil)
        try #require(CGImageDestinationFinalize(file))
        let cut = Fixture.scratch.deletingLastPathComponent().appendingPathComponent("cut-\(UUID().uuidString)")
        try data.subdata(with: NSRange(location: 0, length: data.length / 2)).write(to: cut)
        let host = try HostFixture("read line; echo got-$line; sleep 60",
                                   settings: settings { $0.backgroundImage = try path(cut.path) })
        defer { host.pane.close() }
        host.pane.start()
        #expect(await host.until { !failures(host).isEmpty })
        #expect(failures(host) == ["background-image \(cut.path): cannot be decoded"])
        #expect(try #require(host.pane.content).paint.picture == nil)
        host.pane.send(text: "typed\r")
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("got-typed") })
    }

    @Test func theShadersReachThePaneInTheirOrder() async throws {
        let one = try store(shader), two = try store(shader.replacingOccurrences(of: "1.0", with: "0.5"))
        let (host, view) = try open { $0.customShader = shaders(one, two); $0.customShaderAnimation = .always }
        defer { host.pane.close() }
        try #require(await host.until { view.effects.shaders.count == 2 })
        let loaded = view.effects.shaders
        #expect(loaded[0].contains("float4(1.0)") && loaded[1].contains("float4(0.5)"))
        #expect(view.effects.animates(focused: false))

        host.pane.apply(try settings { $0.customShader = shaders(one, two); $0.customShaderAnimation = .false })
        #expect(view.effects.shaders == loaded && !view.effects.animates(focused: true))
        host.pane.apply(try settings { $0.customShader = shaders(two) })
        #expect(await host.until { view.effects.shaders == [loaded[1]] })
        #expect(view.effects.animates(focused: true) && !view.effects.animates(focused: false))
        host.pane.apply(try settings { _ in })
        #expect(view.effects.shaders.isEmpty && failures(host).isEmpty)
    }

    @Test func aBadShaderIsReportedAndNoShaderRuns() async throws {
        let good = try store(shader), bad = try store("void mainImage() { oops }")
        let (host, view) = try open { $0.customShader = shaders(good) }
        defer { host.pane.close() }
        #expect(await host.until { view.effects.shaders.count == 1 })
        host.pane.apply(try settings { $0.customShader = shaders(good, bad) })
        #expect(await host.until { !failures(host).isEmpty })
        #expect(failures(host).count == 1 && failures(host).allSatisfy { $0.contains("custom-shader \(bad): ") })
        #expect(view.effects.shaders.isEmpty)
    }

    /// A reload can reach a pane that has no layout yet, so its files can end before there is a view.
    @Test func settingsBeforeTheStartReachThePane() async throws {
        let host = try HostFixture("sleep 60")
        defer { host.pane.close() }
        host.pane.apply(try settings {
            $0.backgroundImage = try path(picture)
            $0.customShader = shaders(try store(shader))
        })
        await host.pane.effects.loads.picture?.value
        await host.pane.effects.loads.shaders?.value
        host.pane.start()
        let view = try #require(host.pane.content)
        #expect(await host.until { view.effects.shaders.count == 1 && view.paint.picture != nil })
        #expect(failures(host).isEmpty)
    }

    /// renderer/generic.zig draw_interval_ms: without the display's refreshes a shader moves at most each 8 ms.
    @Test func aShaderWithoutVsyncKeepsThePaceOfTheEngine() async throws {
        let host = try HostFixture("sleep 60", settings: settings {
            $0.customShader = shaders(try store(shader))
            $0.customShaderAnimation = .always
            $0.windowVsync = false
            $0.cursorStyleBlink = false
        })
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        host.pane.start()
        let view = try #require(host.pane.content), drawn = Mutex(0)
        try view.showSurface(device: #require(MTLCreateSystemDefaultDevice()), scale: 2) { _ in
            { { _, _ in drawn.withLock { $0 += 1 } } }
        }
        try #require(await host.until { view.effects.shaders.count == 1 })
        let start = ContinuousClock.now, before = drawn.withLock { $0 }
        #expect(await host.until { drawn.withLock { $0 } >= before + 50 })
        #expect(ContinuousClock.now - start >= .milliseconds(8 * 45))
    }

    /// The panes of one load share the texture, and a late file of an old load changes nothing.
    @Test func thePanesOfOneLoadShareTheFiles() async throws {
        let settings = try settings { $0.backgroundImage = try path(picture) }
        let hosts = try (0..<2).map { _ in try HostFixture("sleep 60", settings: settings) }
        defer { hosts.forEach { $0.pane.close() } }
        for host in hosts { host.pane.start() }
        let views = try hosts.map { try #require($0.pane.content) }
        #expect(await hosts[0].until { views.allSatisfy { $0.paint.picture != nil } })
        #expect(views[0].paint.picture == views[1].paint.picture)

        let (late, view) = try open { $0.backgroundImage = try path(picture) }
        defer { late.pane.close() }
        late.pane.apply(try self.settings { _ in })
        try await Task.sleep(for: .milliseconds(300))
        #expect(view.paint.picture == nil)
    }
}
