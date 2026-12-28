import AppKit
import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct HostFontReloadTests {
    /// Keeps the last picture that the pane's own surface drew.
    private final class Shots: Sendable {
        struct Shot: Equatable { var width = 0, pixels: [UInt8] = [] }
        private let state = Mutex((count: 0, last: Shot()))
        var count: Int { state.withLock { $0.count } }
        var last: Shot { state.withLock { $0.last } }

        func encode(_ output: MetalDrawable, _ source: any MTLTexture, _ commands: any MTLCommandBuffer) throws {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: source.width,
                                                                      height: source.height, mipmapped: false)
            descriptor.usage = .renderTarget
            descriptor.storageMode = .shared
            let result = PaneSurfaceTests.Rendered(texture: try #require(source.device.makeTexture(descriptor: descriptor)))
            try output.encode(source: source, destination: result.texture, commands: commands)
            commands.addCompletedHandler { [self] buffer in
                guard buffer.status == .completed else { return }
                let shot = Shot(width: result.texture.width, pixels: result.rgba())
                state.withLock { $0 = ($0.count + 1, shot) }
            }
        }
    }

    /// Ticks until the surface drew a frame after `change` and then draws no more. A loaded Mac can take long for the first.
    private func settle(_ view: PaneView, _ shots: Shots, after change: () -> Void) async throws {
        let first = shots.count, limit = ContinuousClock.now + .seconds(30)
        change()
        var quiet = 0, seen = -1
        while quiet < 40 || shots.count == first {
            try #require(ContinuousClock.now < limit)
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
            quiet = shots.count == seen ? quiet + 1 : 0
            seen = shots.count
        }
    }

    /// The font changes 60 times while a program writes. Each last picture equals the one of a new surface.
    @Test func theFamilyChangesWhileOutputRuns() async throws {
        let files = try SettingsFixture()
        let stop = Fixture.scratch.appendingPathComponent("stop-\(UUID().uuidString)")
        let line = #"\033[?2026h\033[1mbold \033[3mboth \033[22mital\033[0m \#u{1F642} \#u{2500} \#u{F015} %d\n\033[?2026l"#
        let host = try HostFixture("""
            i=0; while [ ! -e '\(stop.path)' ]; do i=$((i+1)); printf '\(line)' $i; done
            printf '\\033[1mDONE \\033[3mend \\033[0m\u{1F642} \u{2500}'; exec sleep 60
            """, settings: files.load("cursor-style-blink = false"))
        defer {
            host.pane.close()
            try? FileManager.default.removeItem(at: stop)
        }
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        host.pane.start()
        let view = try #require(host.pane.content), device = try #require(MTLCreateSystemDefaultDevice())
        var errors: [String] = []
        view.onError = { errors.append("\($0)") }
        let shots = Shots()
        try view.showSurface(device: device, scale: 2) { layer in
            let drawable = try MetalDrawable(device: device, layer: layer)
            return { { source, commands in try shots.encode(drawable, source, commands) } }
        }
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("ital") })

        // The last 2 have the same cell, so only the faces tell them apart.
        let settings = try ["", "font-family = Monaco\nfont-size = 17", "font-family = Skia",
                            "font-family = Courier New\nadjust-cell-height = 6", "font-family = Menlo",
                            "font-family = Menlo\nfont-style-bold = false"].map { try files.load("cursor-style-blink = false\n" + $0) }
        for round in 0..<60 {
            host.pane.apply(settings[round % settings.count])
            for _ in 0..<(round % 4) {
                view.displayTick()
                try await Task.sleep(for: .milliseconds(4))
            }
        }
        #expect(shots.count > 5)
        FileManager.default.createFile(atPath: stop.path, contents: nil)
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("DONE") })

        var pictures: [Shots.Shot] = []
        for (index, one) in settings.enumerated() {
            try await settle(view, shots) { host.pane.apply(one) }
            let kept = shots.last
            let size = view.frame.size
            try await settle(view, shots) {
                view.setFrameSize(.zero)
                view.setFrameSize(size)
            }
            let isSame = shots.last == kept
            #expect(isSame, "font \(index)")
            let isNew = !pictures.contains(kept)
            #expect(isNew, "font \(index)")
            pictures.append(kept)
        }
        #expect(errors.isEmpty)
    }
}
