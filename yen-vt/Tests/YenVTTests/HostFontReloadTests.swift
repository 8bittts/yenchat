import AppKit
import Foundation
import Metal
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct HostFontReloadTests {
    enum Stage: CaseIterable { case encoding, scheduling }

    /// Keeps the last picture that the pane's own surface drew.
    private final class Shots: Sendable {
        struct Shot: Equatable { var width = 0, pixels: [UInt8] = [] }
        private struct State {
            var surfaces = 0, drawn = 0, encoded = 0, scheduled = 0, count = 0, shown = 0
            var last: PaneSurfaceTests.Rendered?
            var errors: [String] = []
        }
        private let state = Mutex(State())
        private struct Hold {
            var next: Stage?
            var event: (any MTLSharedEvent)?
            var active = false
        }
        private let hold = Mutex(Hold())
        private let released = DispatchSemaphore(value: 0)
        var count: Int { state.withLock { $0.count } }
        var errors: [String] { state.withLock { $0.errors } }
        /// Reads the pixels here. A read of each frame in the completion handler keeps all later frames of the queue
        /// waiting, and the thread sanitizer makes one read take up to half a second.
        var last: Shot {
            guard let last = state.withLock({ $0.last }) else { return Shot() }
            return Shot(width: last.texture.width, pixels: last.rgba())
        }
        /// The newest surface has drawn a frame.
        var hasDrawn: Bool { state.withLock { $0.drawn == $0.surfaces } }

        /// Grows when a frame moves on. A new surface alone is no progress.
        var moved: Int { state.withLock { $0.encoded + $0.scheduled + $0.count } }
        /// What the surfaces did, for the text of a failure.
        var progress: String {
            state.withLock {
                "surfaces \($0.surfaces), newest drawn \($0.drawn), frames encoded \($0.encoded), "
                    + "scheduled \($0.scheduled), completed \($0.count), errors \($0.errors)"
            }
        }

        func failed(_ error: Error) { state.withLock { $0.errors.append("\(error)") } }

        /// A new surface asks for its place on the layer. Its number tells its frames from those of the one before it.
        func newSurface() -> Int {
            state.withLock { state in
                state.surfaces += 1
                return state.surfaces
            }
        }

        /// Stops the next frame before it reaches the screen.
        func hold(at stage: Stage) throws {
            let event: (any MTLSharedEvent)?
            if stage == .scheduling {
                let device = try #require(MTLCreateSystemDefaultDevice())
                event = device.makeSharedEvent()
            } else {
                event = nil
            }
            hold.withLock { $0 = Hold(next: stage, event: event) }
        }
        var holdsFrame: Bool { hold.withLock { $0.active } }

        func release() {
            hold.withLock { $0.event }?.signaledValue = 1
            released.signal()
        }

        /// Metal does not schedule a frame that waits for an event.
        private func wait(_ commands: any MTLCommandBuffer) {
            let stage = hold.withLock { hold in
                guard let stage = hold.next else { return Stage?.none }
                if let event = hold.event { commands.encodeWaitForEvent(event, value: 1) }
                (hold.next, hold.active) = (nil, true)
                return stage
            }
            if stage == .encoding { released.wait() }
        }

        func encode(_ surface: Int, _ output: MetalDrawable, _ source: any MTLTexture, _ commands: any MTLCommandBuffer) throws {
            state.withLock { $0.encoded += 1 }
            wait(commands)
            // `present` gives the drawable to the screen at this moment, which can differ from the order of encoding.
            let place = Mutex(0)
            commands.addScheduledHandler { [self] _ in
                let next = state.withLock { state in
                    state.scheduled += 1
                    return state.scheduled
                }
                place.withLock { $0 = next }
            }
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: source.width,
                                                                      height: source.height, mipmapped: false)
            descriptor.usage = .renderTarget
            descriptor.storageMode = .shared
            let result = PaneSurfaceTests.Rendered(texture: try #require(source.device.makeTexture(descriptor: descriptor)))
            try output.encode(source: source, destination: result.texture, commands: commands)
            commands.addCompletedHandler { [self] buffer in
                guard buffer.status == .completed else { return }
                let place = place.withLock { $0 }
                state.withLock { state in
                    if place > state.shown { (state.shown, state.last) = (place, result) }
                    state.drawn = max(state.drawn, surface)
                    state.count += 1
                }
            }
        }
    }

    /// Fails after 30 s in which no frame moved on, and after 5 minutes when old frames go on and the new one never comes.
    private struct Patience {
        private var seen = -1
        private var limit = ContinuousClock.now
        private let end = ContinuousClock.now + .seconds(300)

        @MainActor
        mutating func check(_ view: PaneView, _ shots: Shots, _ note: String = "") throws {
            let moved = shots.moved
            if moved != seen { (seen, limit) = (moved, .now + .seconds(30)) }
            try #require(ContinuousClock.now < min(limit, end), """
                \(note)\(shots.progress), worker \(view.surface?.status ?? "none"), \
                held \(view.pane.renderHoldActive), layout waits \(view.deferredScale != nil)
                """)
        }
    }

    /// Ticks until the surface that `change` made has drawn. Its first frame has the whole screen.
    /// A new font can take long to draw, so a time without a frame does not show that the surface is done.
    private func settle(_ view: PaneView, _ shots: Shots, after change: () -> Void) async throws {
        let old = view.surface
        change()
        try await tick(view, shots) { view.surface != nil && view.surface !== old && shots.hasDrawn }
    }

    private func tick(_ view: PaneView, _ shots: Shots, until done: () -> Bool) async throws {
        var patience = Patience()
        while !done() {
            try patience.check(view, shots)
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    private func show(_ view: PaneView, _ shots: Shots) throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        view.onError = { shots.failed($0) }
        try view.showSurface(device: device, scale: 2) { layer in
            let drawable = try MetalDrawable(device: device, layer: layer), surface = shots.newSurface()
            return { { source, commands in try shots.encode(surface, drawable, source, commands) } }
        }
    }

    /// The font changes at least 60 times while a program writes. Each last picture equals the one of a new surface.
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
        let view = try #require(host.pane.content)
        let shots = Shots()
        try show(view, shots)
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("ital") })

        // The last 2 have the same cell, so only the faces tell them apart.
        let settings = try ["", "font-family = Monaco\nfont-size = 17", "font-family = Skia",
                            "font-family = Courier New\nadjust-cell-height = 6", "font-family = Menlo",
                            "font-family = Menlo\nfont-style-bold = false"].map { try files.load("cursor-style-blink = false\n" + $0) }
        var round = 0, patience = Patience()
        while round < 60 || shots.count <= 5 {
            try patience.check(view, shots, "round \(round): ")
            host.pane.apply(settings[round % settings.count])
            for _ in 0..<(round % 4) {
                view.displayTick()
                try await Task.sleep(for: .milliseconds(4))
            }
            round += 1
        }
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
        #expect(shots.errors.isEmpty)
    }

    /// A new font has a surface of its own, so a frame of the old one can still be on its way.
    @Test(arguments: Stage.allCases)
    func aLateFrameOfTheOldFontStaysUnderTheNewOne(_ stage: Stage) async throws {
        let files = try SettingsFixture()
        let host = try HostFixture("printf DONE; exec sleep 60", settings: files.load("cursor-style-blink = false"))
        defer { host.pane.close() }
        _ = host.pane.resize(to: CGSize(width: 400, height: 200), scale: 2)
        let pane = try #require(host.pane.start()), view = try #require(host.pane.content), shots = Shots()
        #expect(await host.until { host.pane.text(visibleOnly: true).contains("DONE") })
        try await settle(view, shots) { try? show(view, shots) }
        let old = shots.last

        defer { shots.release() }
        try shots.hold(at: stage)
        pane.display.request()
        // The frame before it can still be on its way, and then the first tick only ends that one.
        try await tick(view, shots) { shots.holdsFrame }
        host.pane.apply(try files.load("cursor-style-blink = false\nfont-family = Monaco\nfont-size = 17"))
        // The new surface draws more than one frame when it shows, and the last of them would hide the fault.
        for _ in 0..<100 {
            view.displayTick()
            try await Task.sleep(for: .milliseconds(5))
        }
        let count = shots.count
        shots.release()
        try await tick(view, shots) { shots.count > count && view.surface != nil && shots.hasDrawn }
        let kept = shots.last, size = view.frame.size
        try await settle(view, shots) {
            view.setFrameSize(.zero)
            view.setFrameSize(size)
        }
        let isNew = kept != old, isSame = kept == shots.last
        #expect(isNew && isSame)
    }
}
